import { randomBytes, createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { EmployeePrincipal } from "../../contracts/src/meeting.ts";
import { audit, lockOrganization, reject, transaction, validateId } from "../../persistence/src/database.ts";

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
export function tokenDigest(token: string): string {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) reject("UNAUTHORIZED");
  return createHash("sha256").update(token, "utf8").digest("hex");
}
function newToken(): string { return randomBytes(32).toString("hex"); }
type AuthRow = EmployeePrincipal & { assurance: "email" | "mfa"; emailLoginEnabled: boolean };

/** Sessions are server-owned, and privileged identities require MFA assurance. */
async function readAuthorizedSession(tx: PoolClient, digest: string): Promise<EmployeePrincipal> {
  const result = await tx.query<AuthRow>(`
    SELECT e.organization_id AS "organizationId", e.employee_id AS "employeeId", e.role, s.assurance,
      o.email_login_enabled AS "emailLoginEnabled"
    FROM sessions s
    JOIN employees e USING (organization_id, employee_id)
    JOIN organizations o ON o.id=e.organization_id
    WHERE s.token_digest=$1 AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() AND e.active
  `, [digest]);
  const row = result.rows[0];
  if (!row || (row.assurance === "email" && (!row.emailLoginEnabled || row.role !== "employee"))) {
    reject("UNAUTHORIZED");
  }
  return { organizationId: row.organizationId, employeeId: row.employeeId, role: row.role };
}

/** Lock org and re-read session/role in the SAME transaction as a mutation. */
export async function authorizeMutation(tx: PoolClient, rawSession: string): Promise<EmployeePrincipal> {
  const digest = tokenDigest(rawSession);
  const scope = await tx.query<{ organization_id: string }>("SELECT organization_id FROM sessions WHERE token_digest=$1", [digest]);
  if (!scope.rows[0]) reject("UNAUTHORIZED");
  await lockOrganization(tx, scope.rows[0].organization_id);
  return readAuthorizedSession(tx, digest);
}

/** A real delivery adapter must be explicitly configured and secrets must not be logged. */
export interface LoginDelivery {
  send(input: { email: string; token: string; expiresInSeconds: number }): Promise<void>;
}

export class IdentityService {
  private readonly pool: Pool;
  private readonly delivery: LoginDelivery | undefined;
  constructor(pool: Pool, delivery?: LoginDelivery) { this.pool = pool; this.delivery = delivery; }

  /**
   * No public signup. Same result for unknown/disabled accounts. Never returns token.
   * HTTP layer (not implemented) must add global/IP/account throttles and prevent enumeration.
   * Hosts/admins cannot authenticate by email-only; approved MFA integration is required.
   */
  async requestEmailLogin(organizationId: string, email: string): Promise<{ accepted: true }> {
    validateId(organizationId);
    if (!this.delivery) reject("AUTH_DELIVERY_NOT_CONFIGURED");
    const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return { accepted: true };

    const issued = await transaction(this.pool, async tx => {
      const exists = await tx.query("SELECT id FROM organizations WHERE id=$1", [organizationId]);
      if (!exists.rowCount) return null;
      await lockOrganization(tx, organizationId);
      const result = await tx.query<{ employee_id: string; email: string }>(`
        SELECT e.employee_id, e.email FROM employees e JOIN organizations o ON o.id=e.organization_id
        WHERE e.organization_id=$1 AND e.email=$2 AND e.active AND e.role='employee' AND o.email_login_enabled
      `, [organizationId, normalized]);
      const employee = result.rows[0];
      if (!employee) return null;
      const recent = await tx.query(`SELECT 1 FROM email_login_challenges
        WHERE organization_id=$1 AND employee_id=$2 AND created_at > clock_timestamp()-interval '60 seconds' LIMIT 1`,
        [organizationId, employee.employee_id]);
      if (recent.rowCount) return null;
      await tx.query(`UPDATE email_login_challenges SET revoked_at=clock_timestamp()
        WHERE organization_id=$1 AND employee_id=$2 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [organizationId, employee.employee_id]);
      const token = newToken();
      await tx.query(`INSERT INTO email_login_challenges (token_digest, organization_id, employee_id, expires_at)
        VALUES ($1,$2,$3,clock_timestamp()+interval '10 minutes')`, [tokenDigest(token), organizationId, employee.employee_id]);
      return { email: employee.email, token, expiresInSeconds: 600 };
    });
    // Deliver after commit. A failure is not exposed to untrusted callers. The
    // configured adapter must report redacted failure metrics independently.
    if (issued) {
      try { await this.delivery.send(issued); }
      catch { /* Return the same accepted response; don't leak identity or token. */ }
    }
    return { accepted: true };
  }

  async redeemEmailLogin(token: string): Promise<{ sessionToken: string }> {
    const digest = tokenDigest(token);
    return transaction(this.pool, async tx => {
      const scope = await tx.query<{ organization_id: string }>("SELECT organization_id FROM email_login_challenges WHERE token_digest=$1", [digest]);
      if (!scope.rows[0]) reject("UNAUTHORIZED");
      await lockOrganization(tx, scope.rows[0].organization_id);
      const redeemed = await tx.query<{ organization_id: string; employee_id: string }>(`
        UPDATE email_login_challenges c SET consumed_at=clock_timestamp()
        FROM employees e, organizations o WHERE c.token_digest=$1 AND c.consumed_at IS NULL
          AND c.revoked_at IS NULL AND c.expires_at > clock_timestamp()
          AND e.organization_id=c.organization_id AND e.employee_id=c.employee_id AND e.active
          AND e.role='employee' AND o.id=c.organization_id AND o.email_login_enabled
        RETURNING c.organization_id,c.employee_id
      `, [digest]);
      const employee = redeemed.rows[0];
      if (!employee) reject("UNAUTHORIZED");
      const sessionToken = newToken();
      await tx.query(`INSERT INTO sessions (token_digest,organization_id,employee_id,assurance,expires_at)
        VALUES ($1,$2,$3,'email',clock_timestamp()+interval '8 hours')`,
        [tokenDigest(sessionToken), employee.organization_id, employee.employee_id]);
      await audit(tx,employee.organization_id,employee.employee_id,"identity.email_redeemed",employee.employee_id);
      return { sessionToken };
    });
  }

  async authenticate(rawSession: string): Promise<EmployeePrincipal> {
    return transaction(this.pool, tx => authorizeMutation(tx, rawSession));
  }

  async revokeSession(rawSession: string): Promise<void> {
    const digest = tokenDigest(rawSession);
    await transaction(this.pool, async tx => {
      const scope = await tx.query<{ organization_id: string }>("SELECT organization_id FROM sessions WHERE token_digest=$1", [digest]);
      if (!scope.rows[0]) return;
      await lockOrganization(tx, scope.rows[0].organization_id);
      const revoked = await tx.query<{ organization_id: string; employee_id: string }>("UPDATE sessions SET revoked_at=clock_timestamp() WHERE token_digest=$1 AND revoked_at IS NULL RETURNING organization_id,employee_id", [digest]);
      const row = revoked.rows[0];
      if (row) await audit(tx,row.organization_id,row.employee_id,"identity.session_revoked",row.employee_id);
    });
  }
}
