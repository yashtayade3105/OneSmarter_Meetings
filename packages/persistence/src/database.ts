import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";

export class ServiceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "ServiceError";
  }
}
export function reject(code: string): never { throw new ServiceError(code); }
export function validateId(id: string): void {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) reject("INVALID_ID");
}

/** All organization mutations must acquire this row lock before changing data. */
export async function lockOrganization(tx: PoolClient, organizationId: string): Promise<void> {
  const found = await tx.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [organizationId]);
  if (found.rowCount !== 1) reject("FORBIDDEN");
}

export async function transaction<T>(pool: Pool, operation: (tx: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '15s'");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); }
    catch (rollbackError) {
      releaseError = rollbackError instanceof Error ? rollbackError : new Error("Rollback failure");
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

const migrations = [
  { id: "001_identity_and_rooms", url: new URL("../../../database/migrations/001_identity_and_rooms.sql", import.meta.url) },
  { id: "002_audit_and_host_integrity", url: new URL("../../../database/migrations/002_audit_and_host_integrity.sql", import.meta.url) },
  { id: "003_scheduling_and_waiting", url: new URL("../../../database/migrations/003_scheduling_and_waiting.sql", import.meta.url) },
  { id: "004_media_access", url: new URL("../../../database/migrations/004_media_access.sql", import.meta.url) },
  { id: "005_collaboration", url: new URL("../../../database/migrations/005_collaboration.sql", import.meta.url) },
  { id: "006_media_presence", url: new URL("../../../database/migrations/006_media_presence.sql", import.meta.url) },
] as const;

export async function migrate(pool: Pool): Promise<void> {
  await transaction(pool, async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(746215, 1)");
    await tx.query("CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())");
    for (const migration of migrations) {
      const sql = await readFile(migration.url, "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const existing = await tx.query<{ checksum: string }>("SELECT checksum FROM schema_migrations WHERE id=$1", [migration.id]);
      if (existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum) reject("MIGRATION_CHECKSUM_MISMATCH");
        continue;
      }
      await tx.query(sql);
      await tx.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2)", [migration.id, checksum]);
    }
  });
}

export type AuditAction = "room.reserved" | "room.employee_admitted" | "room.end_requested" |
  "identity.email_redeemed" | "identity.session_revoked" | "directory.employee_disabled" | "schedule.created" | "schedule.cancelled" | "schedule.invited" | "schedule.join_requested" | "schedule.join_rejected" | "schedule.join_admitted" | "schedule.room_reserved" | "room.media_started" | "room.media_ended" | "room.microphone_muted" |
  "room.recording_policy_requested" | "room.recording_consent_granted" | "room.recording_consent_withdrawn" |
  "room.recording_policy_started" | "room.recording_policy_stopped";

/** Internal append only. Never include bearer tokens, invitation URLs or email addresses. */
export async function audit(tx: PoolClient, org: string, actor: string, action: AuditAction, target: string, roomId?: string): Promise<void> {
  await tx.query("INSERT INTO audit_events (organization_id,actor_employee_id,action,target_id,room_id) VALUES ($1,$2,$3,$4,$5)",
    [org,actor,action,target,roomId ?? null]);
}
