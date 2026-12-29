import type { Pool, PoolClient } from "pg";
import type { EmployeePrincipal, MeetingRoom, RoomStatus } from "../../contracts/src/meeting.ts";
import { authorizeMutation } from "../../auth/src/identity.ts";
import { audit, lockOrganization, reject, transaction, validateId } from "./database.ts";

type RoomRow = { organization_id: string; room_id: string; host_id: string; status: RoomStatus };
async function readRoom(tx: PoolClient, org: string, roomId: string): Promise<RoomRow> {
  const result = await tx.query<RoomRow>("SELECT organization_id,room_id,host_id,status FROM rooms WHERE organization_id=$1 AND room_id=$2", [org, roomId]);
  const room = result.rows[0];
  if (!room) reject("ROOM_NOT_FOUND");
  return room;
}
async function snapshot(tx: PoolClient, row: RoomRow): Promise<MeetingRoom> {
  const p = await tx.query<{ employeeId: string; role: "host"|"employee" }>(`
    SELECT employee_id AS "employeeId", role FROM participants WHERE organization_id=$1 AND room_id=$2 ORDER BY seat_no
  `, [row.organization_id, row.room_id]);
  return { organizationId: row.organization_id, roomId: row.room_id, hostId: row.host_id, status: row.status, participants: p.rows };
}
function hostOnly(principal: EmployeePrincipal, room?: RoomRow): void {
  if (principal.role !== "host" || (room && principal.employeeId !== room.host_id)) reject("FORBIDDEN");
}

/** Internal only: actor must be authenticated and organization lock held in this transaction. */
export async function reserveRoomInTransaction(tx: PoolClient, actor: EmployeePrincipal, roomId: string): Promise<MeetingRoom> {
  validateId(roomId);
      hostOnly(actor);
      const current = await tx.query<RoomRow>("SELECT organization_id,room_id,host_id,status FROM rooms WHERE organization_id=$1 AND room_id=$2", [actor.organizationId, roomId]);
      const existing = current.rows[0];
      if (existing) {
        if (existing.host_id !== actor.employeeId || !["starting", "active"].includes(existing.status)) reject("ROOM_ID_CONFLICT");
        return snapshot(tx, existing);
      }
      const slot = await tx.query<{ slot: number }>(`
        SELECT n::int AS slot FROM generate_series(1,2) n WHERE NOT EXISTS(
          SELECT 1 FROM rooms WHERE organization_id=$1 AND slot_no=n AND status IN ('starting','active','ending')
        ) ORDER BY n LIMIT 1
      `, [actor.organizationId]);
      const available = slot.rows[0];
      if (!available) reject("ROOM_CAPACITY_REACHED");
      const inserted = await tx.query<RoomRow>(`INSERT INTO rooms (organization_id,room_id,host_id,slot_no,status)
        VALUES ($1,$2,$3,$4,'starting') RETURNING organization_id,room_id,host_id,status`,
        [actor.organizationId, roomId, actor.employeeId, available.slot]);
      const row = inserted.rows[0] ?? reject("INTERNAL_ERROR");
      await tx.query("INSERT INTO participants (organization_id,room_id,employee_id,seat_no,role) VALUES ($1,$2,$3,1,'host')",
        [actor.organizationId, roomId, actor.employeeId]);
      await audit(tx, actor.organizationId, actor.employeeId, "room.reserved", roomId, roomId);
      return snapshot(tx, row);
}

/** Internal only: actor must be authenticated and organization lock held in this transaction. */
export async function admitEmployeeInTransaction(tx: PoolClient, actor: EmployeePrincipal, roomId: string, employeeId: string): Promise<MeetingRoom> {
  validateId(roomId); validateId(employeeId);
      hostOnly(actor);
      const room = await readRoom(tx, actor.organizationId, roomId);
      hostOnly(actor, room);
      if (room.status !== "active") reject("INVALID_ROOM_STATE");
      const employee = await tx.query("SELECT employee_id FROM employees WHERE organization_id=$1 AND employee_id=$2 AND active",
        [actor.organizationId, employeeId]);
      if (!employee.rowCount) reject("FORBIDDEN");
      const existing = await tx.query("SELECT 1 FROM participants WHERE organization_id=$1 AND room_id=$2 AND employee_id=$3",
        [actor.organizationId, roomId, employeeId]);
      if (existing.rowCount) return snapshot(tx, room);
      // Prevent admitting an unconsented new seat while an application recording policy is open.
      // Existing participants are not re-admitted; the host must stop the policy before admission.
      const policy=await tx.query("SELECT 1 FROM meeting_recording_policy WHERE organization_id=$1 AND room_id=$2",[actor.organizationId,roomId]);
      if(policy.rowCount)reject("RECORDING_POLICY_ACTIVE");
      const seat = await tx.query<{ seat: number }>(`SELECT n::int AS seat FROM generate_series(2,13) n WHERE NOT EXISTS(
        SELECT 1 FROM participants WHERE organization_id=$1 AND room_id=$2 AND seat_no=n
      ) ORDER BY n LIMIT 1`, [actor.organizationId, roomId]);
      const available = seat.rows[0];
      if (!available) reject("PARTICIPANT_CAPACITY_REACHED");
      await tx.query("INSERT INTO participants (organization_id,room_id,employee_id,seat_no,role) VALUES ($1,$2,$3,$4,'employee')",
        [actor.organizationId, roomId, employeeId, available.seat]);
      await audit(tx, actor.organizationId, actor.employeeId, "room.employee_admitted", employeeId, roomId);
      return snapshot(tx, room);
}

/** Database-backed control-plane operations. Not a public HTTP controller. */
export class MeetingRepository {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async reserveRoom(rawSession: string, roomId: string): Promise<MeetingRoom> {
    validateId(roomId);
    return transaction(this.pool, async tx => {
      const actor = await authorizeMutation(tx, rawSession);
      return reserveRoomInTransaction(tx, actor, roomId);
    });
  }

  async admitEmployee(rawSession: string, roomId: string, employeeId: string): Promise<MeetingRoom> {
    validateId(roomId); validateId(employeeId);
    return transaction(this.pool, async tx => {
      const actor = await authorizeMutation(tx, rawSession);
      return admitEmployeeInTransaction(tx, actor, roomId, employeeId);
    });
  }

  async requestEndRoom(rawSession: string, roomId: string): Promise<MeetingRoom> {
    validateId(roomId);
    return transaction(this.pool, async tx => {
      const actor = await authorizeMutation(tx, rawSession);
      hostOnly(actor);
      const room = await readRoom(tx, actor.organizationId, roomId);
      hostOnly(actor, room);
      if (room.status === "ending" || room.status === "ended") return snapshot(tx, room);
      await tx.query("UPDATE rooms SET status='ending',updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2", [actor.organizationId, roomId]);
      await audit(tx, actor.organizationId, actor.employeeId, "room.end_requested", roomId, roomId);
      return snapshot(tx, { ...room, status: "ending" });
    });
  }
}

/**
 * Internal trusted worker boundary ONLY. No HTTP-exposed API.
 * Future media adapter must authenticate provider events before calling this.
 */
export class MeetingWorkerRepository {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }
  async confirmActive(org: string, roomId: string): Promise<MeetingRoom> {
    return this.transition(org, roomId, "starting", "active");
  }
  async confirmEnded(org: string, roomId: string): Promise<MeetingRoom> {
    return this.transition(org, roomId, "ending", "ended");
  }
  private async transition(org: string, roomId: string, from: RoomStatus, to: RoomStatus): Promise<MeetingRoom> {
    validateId(org); validateId(roomId);
    return transaction(this.pool, async tx => {
      await lockOrganization(tx, org);
      const room = await readRoom(tx, org, roomId);
      if (room.status === to) return snapshot(tx, room);
      if (room.status !== from) reject("INVALID_ROOM_STATE");
      await tx.query("UPDATE rooms SET status=$3,updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2", [org, roomId, to]);
      return snapshot(tx, { ...room, status: to });
    });
  }
}
