import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { EmployeePrincipal } from "../../contracts/src/meeting.ts";
import { authorizeMutation, tokenDigest } from "../../auth/src/identity.ts";
import { audit, reject, transaction, validateId } from "../../persistence/src/database.ts";

export const REACTION_EMOJIS = ["👍", "👏", "❤️", "🎉", "😂", "😮"] as const;
const MAX_MESSAGES = 1000;
const MESSAGE_PAGE = 100;
const REACTION_LIMIT = 200;
const RECENT_REACTION_PAGE = 50;
type Action = "message" | "hand" | "reaction" | "recording";
type RecordingState = "idle" | "requested" | "recording";
type RoomContext = { actor: EmployeePrincipal; roomId: string; hostId: string };
export interface CollaborationEvent {
  id: number;
  employeeId: string;
  createdAt: string;
}
export interface CollaborationSnapshot {
  messages: (CollaborationEvent & { text: string })[];
  cursor: number;
  hands: string[];
  reactions: (CollaborationEvent & { emoji: string })[];
  recording: { state: RecordingState; requestId: string | null; consented: string[]; required: string[] };
  people: string[];
}
type EventRow = { id: string; employeeId: string; createdAt: Date };
type RecordingPolicy =
  | { state: "idle"; requestId: null; consented: string[] }
  | { state: "requested" | "recording"; requestId: string; consented: string[] };

function textInput(text: string): string {
  if (typeof text !== "string" || !text.isWellFormed() || text.length > 1000) reject("INVALID_REQUEST");
  const value = text.replace(/\r\n/g, "\n").trim();
  if (!value || [...value].length > 500 || Buffer.byteLength(value, "utf8") > 1000 ||
    /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)) reject("INVALID_REQUEST");
  return value;
}
function event(row: EventRow): CollaborationEvent {
  return { id: Number(row.id), employeeId: row.employeeId, createdAt: row.createdAt.toISOString() };
}
function keys(ctx: RoomContext): [string, string] {
  return [ctx.actor.organizationId, ctx.roomId];
}
function actorKeys(ctx: RoomContext): [string, string, string] {
  return [...keys(ctx), ctx.actor.employeeId];
}

async function activeRoom(tx: PoolClient, session: string, occurrenceId: string): Promise<RoomContext> {
  validateId(occurrenceId);
  // Uses the same org-level lock as room admission, session revocation, and ending.
  // Session validity and room membership are checked together, not from browser claims.
  const actor = await authorizeMutation(tx, session);
  const result = await tx.query<{
    roomId: string | null; hostId: string; status: string | null; available: boolean; admitted: boolean;
  }>(`
    SELECT o.live_room_id AS "roomId", s.host_id AS "hostId", r.status,
      (o.status='scheduled' AND clock_timestamp()>=o.starts_at-interval '15 minutes'
       AND clock_timestamp()<o.ends_at) AS available,
      EXISTS(SELECT 1 FROM participants p
        WHERE p.organization_id=o.organization_id AND p.room_id=o.live_room_id AND p.employee_id=$3) AS admitted
    FROM meeting_occurrences o
    JOIN meeting_series s USING(organization_id,series_id)
    LEFT JOIN rooms r ON r.organization_id=o.organization_id AND r.room_id=o.live_room_id
    WHERE o.organization_id=$1 AND o.occurrence_id=$2 AND (
      s.host_id=$3 OR EXISTS(SELECT 1 FROM meeting_invitations i
      WHERE i.organization_id=o.organization_id AND i.occurrence_id=o.occurrence_id AND i.employee_id=$3))
  `, [actor.organizationId, occurrenceId, actor.employeeId]);
  const row = result.rows[0];
  if (!row) reject("ROOM_NOT_FOUND");
  if (!row.roomId || row.status !== "active" || !row.available) reject("INVALID_ROOM_STATE");
  if (!row.admitted) reject("FORBIDDEN");
  return { actor, roomId: row.roomId, hostId: row.hostId };
}
function validateRequestId(requestId: string): void {
  if (typeof requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) {
    reject("INVALID_REQUEST");
  }
}
function requireGeneration(policy: RecordingPolicy, requestId: string): void {
  if (policy.requestId !== requestId) reject("STALE_RECORDING_REQUEST");
}
function hostOnly(ctx: RoomContext): void {
  if (ctx.actor.role !== "host" || ctx.actor.employeeId !== ctx.hostId) reject("FORBIDDEN");
}

async function throttle(tx: PoolClient, ctx: RoomContext, action: Action, limit: number, seconds: number): Promise<void> {
  const r = await tx.query<{ count: number }>(`
    INSERT INTO meeting_collaboration_rates(organization_id,room_id,employee_id,action,count)
    VALUES($1,$2,$3,$4,1)
    ON CONFLICT(organization_id,room_id,employee_id,action) DO UPDATE SET
      count=CASE WHEN meeting_collaboration_rates.window_started_at <= statement_timestamp()-make_interval(secs=>$5)
        THEN 1 ELSE meeting_collaboration_rates.count+1 END,
      window_started_at=CASE WHEN meeting_collaboration_rates.window_started_at <= statement_timestamp()-make_interval(secs=>$5)
        THEN statement_timestamp() ELSE meeting_collaboration_rates.window_started_at END
    RETURNING count
  `, [...actorKeys(ctx), action, seconds]);
  if ((r.rows[0]?.count ?? limit + 1) > limit) reject("COLLABORATION_RATE_LIMITED");
}

async function people(tx: PoolClient, ctx: RoomContext): Promise<string[]> {
  const r = await tx.query<{ employeeId: string }>(`
    SELECT employee_id AS "employeeId" FROM participants
    WHERE organization_id=$1 AND room_id=$2 ORDER BY seat_no
  `, keys(ctx));
  return r.rows.map(row => row.employeeId);
}

async function resetRecording(tx: PoolClient, ctx: RoomContext, requestId: string): Promise<boolean> {
  const r = await tx.query("DELETE FROM meeting_recording_policy WHERE organization_id=$1 AND room_id=$2 AND request_id=$3", [...keys(ctx), requestId]);
  return r.rowCount === 1; // Consent rows cascade.
}

/**
 * Consent is tied to the authenticated employee and session; never return the
 * session digest. Trigger-driven invalidation handles roster/explicit revocation.
 * Expiry and assurance changes are checked here, rather than trusting old consent.
 */
async function recordingPolicy(tx: PoolClient, ctx: RoomContext): Promise<RecordingPolicy> {
  const r = await tx.query<{ state: "requested" | "recording"; requestId: string; consented: string[]; invalid: boolean }>(`
    SELECT p.state,p.request_id AS "requestId", COALESCE(array_agg(c.employee_id ORDER BY c.employee_id)
      FILTER (WHERE c.employee_id IS NOT NULL),ARRAY[]::text[]) AS consented,
      COALESCE(bool_or(c.employee_id IS NOT NULL AND NOT COALESCE(
        s.organization_id=c.organization_id AND s.employee_id=c.employee_id
        AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND e.active
        AND (s.assurance='mfa' OR (s.assurance='email' AND e.role='employee' AND o.email_login_enabled))
      ,false)),false) OR (p.state='recording' AND count(c.employee_id) <> (
        SELECT count(*) FROM participants m WHERE m.organization_id=p.organization_id AND m.room_id=p.room_id
      )) AS invalid
    FROM meeting_recording_policy p
    LEFT JOIN meeting_recording_consents c USING(organization_id,room_id)
    LEFT JOIN sessions s ON s.token_digest=c.session_digest
    LEFT JOIN employees e ON e.organization_id=c.organization_id AND e.employee_id=c.employee_id
    JOIN organizations o ON o.id=p.organization_id
    WHERE p.organization_id=$1 AND p.room_id=$2 GROUP BY p.organization_id,p.room_id,p.state,p.request_id
  `, keys(ctx));
  const row = r.rows[0];
  if (!row) return { state: "idle", requestId: null, consented: [] };
  if (row.invalid) {
    await resetRecording(tx, ctx, row.requestId);
    return { state: "idle", requestId: null, consented: [] };
  }
  return { state: row.state, requestId: row.requestId, consented: row.consented };
}

export class CollaborationService {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  /**
   * Bounded indexed reads under the org serialization boundary. No provider
   * calls or live presence claims: people is the admitted seat roster only.
   */
  async snapshot(session: string, occurrenceId: string, after = 0): Promise<CollaborationSnapshot> {
    if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) reject("INVALID_REQUEST");
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, occurrenceId);
      const p = await people(tx, ctx);
      const recording = await recordingPolicy(tx, ctx);
      const messages = await tx.query<EventRow & { text: string }>(`
        SELECT id,employee_id AS "employeeId",body AS text,created_at AS "createdAt"
        FROM meeting_messages WHERE organization_id=$1 AND room_id=$2 AND id>$3
        ORDER BY id LIMIT $4
      `, [...keys(ctx), after, MESSAGE_PAGE]);
      const hands = await tx.query<{ employeeId: string }>(`
        SELECT h.employee_id AS "employeeId" FROM meeting_hands h
        JOIN employees e USING(organization_id,employee_id)
        WHERE h.organization_id=$1 AND h.room_id=$2 AND h.raised AND e.active
        ORDER BY h.employee_id
      `, keys(ctx));
      const reactions = await tx.query<EventRow & { emoji: string }>(`
        SELECT id,employee_id AS "employeeId",emoji,created_at AS "createdAt"
        FROM meeting_reactions WHERE organization_id=$1 AND room_id=$2
          AND created_at>clock_timestamp()-interval '30 seconds' ORDER BY id DESC LIMIT $3
      `, [...keys(ctx), RECENT_REACTION_PAGE]);
      return {
        messages: messages.rows.map(row => ({ ...event(row), text: row.text })),
        cursor: messages.rows.length ? Number(messages.rows.at(-1)!.id) : after,
        hands: hands.rows.map(row => row.employeeId),
        reactions: reactions.rows.reverse().map(row => ({ ...event(row), emoji: row.emoji })),
        recording: { ...recording, required: p },
        people: p,
      };
    });
  }

  async sendMessage(session: string, id: string, text: string) {
    const body = textInput(text);
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, id);
      await throttle(tx, ctx, "message", 5, 10);
      await tx.query("INSERT INTO meeting_messages(organization_id,room_id,employee_id,body) VALUES($1,$2,$3,$4)", [...actorKeys(ctx), body]);
      // Retain at most the latest 1000 per room. Do not write content into audit logs.
      await tx.query(`
        DELETE FROM meeting_messages WHERE organization_id=$1 AND room_id=$2 AND id<(
          SELECT id FROM meeting_messages WHERE organization_id=$1 AND room_id=$2 ORDER BY id DESC OFFSET $3 LIMIT 1)
      `, [...keys(ctx), MAX_MESSAGES - 1]);
      return { ok: true as const };
    });
  }

  async setHand(session: string, id: string, raised: boolean) {
    if (typeof raised !== "boolean") reject("INVALID_REQUEST");
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, id);
      await throttle(tx, ctx, "hand", 8, 10);
      await tx.query(`
        INSERT INTO meeting_hands(organization_id,room_id,employee_id,raised) VALUES($1,$2,$3,$4)
        ON CONFLICT(organization_id,room_id,employee_id) DO UPDATE SET raised=EXCLUDED.raised
      `, [...actorKeys(ctx), raised]);
      return { ok: true as const };
    });
  }

  async react(session: string, id: string, emoji: string) {
    if (typeof emoji !== "string" || !(REACTION_EMOJIS as readonly string[]).includes(emoji)) reject("INVALID_REQUEST");
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, id);
      await throttle(tx, ctx, "reaction", 10, 10);
      await tx.query("INSERT INTO meeting_reactions(organization_id,room_id,employee_id,emoji) VALUES($1,$2,$3,$4)", [...actorKeys(ctx), emoji]);
      await tx.query(`
        DELETE FROM meeting_reactions WHERE organization_id=$1 AND room_id=$2 AND (
          created_at<=clock_timestamp()-interval '30 seconds' OR id<(
            SELECT id FROM meeting_reactions WHERE organization_id=$1 AND room_id=$2 ORDER BY id DESC OFFSET $3 LIMIT 1))
      `, [...keys(ctx), REACTION_LIMIT - 1]);
      return { ok: true as const };
    });
  }

  async recordingRequest(session: string, id: string) {
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, id);
      hostOnly(ctx);
      const policy = await recordingPolicy(tx, ctx);
      if (policy.state === "recording") reject("INVALID_ROOM_STATE");
      if (policy.state === "requested") return { ok: true as const, requestId: policy.requestId };
      await throttle(tx, ctx, "recording", 12, 60);
      const requestId = randomUUID();
      await tx.query("INSERT INTO meeting_recording_policy(organization_id,room_id,request_id,state) VALUES($1,$2,$3,'requested')", [...keys(ctx), requestId]);
      await audit(tx, ctx.actor.organizationId, ctx.actor.employeeId, "room.recording_policy_requested", ctx.roomId, ctx.roomId);
      return { ok: true as const, requestId };
    });
  }

  async recordingConsent(session: string, id: string, consent: boolean, requestId: string) {
    validateRequestId(requestId);
    if (typeof consent !== "boolean") reject("INVALID_REQUEST");
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, id);
      const policy = await recordingPolicy(tx, ctx);
      requireGeneration(policy, requestId);
      if (consent) {
        if (policy.state === "recording" && policy.consented.includes(ctx.actor.employeeId)) return { ok: true as const };
        if (policy.state !== "requested") reject("INVALID_ROOM_STATE");
        await throttle(tx, ctx, "recording", 12, 60);
        const changed = await tx.query(`
          INSERT INTO meeting_recording_consents(organization_id,room_id,employee_id,session_digest) VALUES($1,$2,$3,$4)
          ON CONFLICT(organization_id,room_id,employee_id) DO UPDATE SET session_digest=EXCLUDED.session_digest
          WHERE meeting_recording_consents.session_digest<>EXCLUDED.session_digest
        `, [...actorKeys(ctx), tokenDigest(session)]);
        if (changed.rowCount) {
          await audit(tx, ctx.actor.organizationId, ctx.actor.employeeId, "room.recording_consent_granted", ctx.roomId, ctx.roomId);
        }
      } else {
        // Declining or withdrawing cancels the whole generation, including
        // when still requested. Delayed positive consent cannot override it.
        // Safety actions are never throttled by the domain service.
        if (!await resetRecording(tx, ctx, requestId)) reject("STALE_RECORDING_REQUEST");
        await audit(tx, ctx.actor.organizationId, ctx.actor.employeeId, "room.recording_consent_withdrawn", ctx.roomId, ctx.roomId);
        await audit(tx, ctx.actor.organizationId, ctx.actor.employeeId, "room.recording_policy_stopped", ctx.roomId, ctx.roomId);
      }
      return { ok: true as const };
    });
  }

  async recordingStart(session: string, id: string, requestId: string) {
    validateRequestId(requestId);
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, id);
      hostOnly(ctx);
      const policy = await recordingPolicy(tx, ctx);
      requireGeneration(policy, requestId);
      // A previous successful authorization cannot launch a second recorder.
      if (policy.state !== "requested") reject("INVALID_ROOM_STATE");
      const required = await people(tx, ctx);
      if (!required.includes(ctx.hostId) || required.length !== policy.consented.length ||
        required.some(employeeId => !policy.consented.includes(employeeId))) reject("RECORDING_CONSENT_REQUIRED");
      await throttle(tx, ctx, "recording", 12, 60);
      const changed = await tx.query("UPDATE meeting_recording_policy SET state='recording' WHERE organization_id=$1 AND room_id=$2 AND request_id=$3 AND state='requested'", [...keys(ctx), requestId]);
      if (changed.rowCount !== 1) reject("STALE_RECORDING_REQUEST");
      await audit(tx, ctx.actor.organizationId, ctx.actor.employeeId, "room.recording_policy_started", ctx.roomId, ctx.roomId);
      return { ok: true as const };
    });
  }

  async recordingStop(session: string, id: string, requestId: string) {
    validateRequestId(requestId);
    return transaction(this.pool, async tx => {
      const ctx = await activeRoom(tx, session, id);
      hostOnly(ctx);
      // Permit an exact-generation stop even if consent is now expired. A
      // delayed stop of an earlier request must never affect a later request.
      if (!await resetRecording(tx, ctx, requestId)) reject("STALE_RECORDING_REQUEST");
      await audit(tx, ctx.actor.organizationId, ctx.actor.employeeId, "room.recording_policy_stopped", ctx.roomId, ctx.roomId);
      return { ok: true as const };
    });
  }
}
