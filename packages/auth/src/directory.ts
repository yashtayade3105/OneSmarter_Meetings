import type { Pool } from "pg";
import { authorizeMutation } from "./identity.ts";
import { audit, reject, transaction, validateId } from "../../persistence/src/database.ts";

/**
 * Internal administered identity lifecycle. Provisioning/role changes require a
 * separate approved directory workflow, not public signup. Media eviction must
 * be added before this is wired to a live room.
 */
export class DirectoryService {
  private readonly pool: Pool;
  constructor(pool: Pool) { this.pool=pool; }

  async disableEmployee(adminSession: string, targetEmployeeId: string): Promise<void> {
    validateId(targetEmployeeId);
    await transaction(this.pool, async tx => {
      const actor = await authorizeMutation(tx,adminSession);
      if (actor.role !== "admin" || actor.employeeId===targetEmployeeId) reject("FORBIDDEN");
      const existing = await tx.query<{ active: boolean }>("SELECT active FROM employees WHERE organization_id=$1 AND employee_id=$2",
        [actor.organizationId,targetEmployeeId]);
      const target = existing.rows[0];
      if (!target) reject("FORBIDDEN");
      if (!target.active) return;
      await tx.query("UPDATE employees SET active=false WHERE organization_id=$1 AND employee_id=$2",
        [actor.organizationId,targetEmployeeId]);
      await tx.query("UPDATE sessions SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND employee_id=$2 AND revoked_at IS NULL",
        [actor.organizationId,targetEmployeeId]);
      await tx.query(`UPDATE email_login_challenges SET revoked_at=clock_timestamp()
        WHERE organization_id=$1 AND employee_id=$2 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [actor.organizationId,targetEmployeeId]);
      await audit(tx,actor.organizationId,actor.employeeId,"directory.employee_disabled",targetEmployeeId);
    });
  }
}
