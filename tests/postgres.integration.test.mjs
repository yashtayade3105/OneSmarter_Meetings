import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { temporaryPostgres } from "./helpers/temporary-postgres.mjs";
import {trackedPool,closeTrackedPool} from "./helpers/tracked-pool.mjs";
import { migrate, ServiceError } from "../packages/persistence/src/database.ts";
import { DirectoryService } from "../packages/auth/src/directory.ts";
import { IdentityService, tokenDigest } from "../packages/auth/src/identity.ts";
import { MeetingRepository, MeetingWorkerRepository } from "../packages/persistence/src/meeting-repository.ts";

let pgServer, pool, repository, worker;
const token = () => randomBytes(32).toString("hex");
const login = new Map();
const org = "org_synthetic";
const other = "org_other_synthetic";
const checkError = (promise, code) => assert.rejects(promise, e => e instanceof ServiceError && e.code === code);
const session = (id, organization = org) => login.get(organization + ":" + id);
async function employee(organization, id, role = "employee", active = true, assurance = "mfa") {
  await pool.query("INSERT INTO employees (organization_id, employee_id,email,role,active) VALUES ($1,$2,$3,$4,$5)",
    [organization,id,id+"@example.test",role,active]);
  const raw = token();
  // Test-only fixture: production MFA token issuance is intentionally absent.
  await pool.query("INSERT INTO sessions (token_digest,organization_id,employee_id,assurance,expires_at) VALUES ($1,$2,$3,$4,clock_timestamp()+interval '1 hour')",
    [tokenDigest(raw),organization,id,assurance]);
  login.set(organization+":"+id,raw);
}
before(async () => {
  pgServer = await temporaryPostgres();
  pool = trackedPool({...pgServer.options,max:30,connectionTimeoutMillis:5000});
  await migrate(pool);
  repository = new MeetingRepository(pool);
  worker = new MeetingWorkerRepository(pool);
  await pool.query("INSERT INTO organizations (id,email_login_enabled) VALUES ($1,true),($2,false)",[org,other]);
  await employee(org,"host_1","host");
  await employee(org,"host_2","host");
  await employee(org,"host_3","host");
  await employee(org,"admin_1","admin");
  await employee(org,"email_host","host",true,"email");
  await employee(org,"inactive","employee",false);
  await employee(other,"other_host","host");
  await employee(other,"other_employee");
  // Independent synthetic identities for room stress/concurrency checks.
  for (let i=1;i<=19;i++) await employee(org,"person_"+i);
  await employee(org,"email_user");
  await employee(org,"replay_user");
  await employee(org,"expire_user");
  await employee(org,"policy_user");
  await employee(org,"disable_user");
});
after(async () => {
  try { if (pool) await closeTrackedPool(pool); }
  finally { if (pgServer) await pgServer.stop(); }
});

test("actual PostgreSQL migration applies once, checksum present", async () => {
  const server = await pool.query("SELECT version()");
  assert.match(server.rows[0].version,/PostgreSQL 17\./);
  await migrate(pool);
  const result = await pool.query("SELECT id,checksum FROM schema_migrations");
  assert.equal(result.rowCount,6);
  for (const row of result.rows) assert.match(row.checksum,/^[a-f0-9]{64}$/);
});
test("three independent connections race for two slots: exactly two accepted", async () => {
  const results = await Promise.allSettled([
    repository.reserveRoom(session("host_1"),"room_a"),
    repository.reserveRoom(session("host_2"),"room_b"),
    repository.reserveRoom(session("host_3"),"room_c"),
  ]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,2);
  const failed=results.find(r=>r.status==="rejected");
  assert.equal(failed.reason.code,"ROOM_CAPACITY_REACHED");
  const state=await pool.query("SELECT room_id,host_id FROM rooms WHERE organization_id=$1 ORDER BY room_id",[org]);
  assert.equal(state.rowCount,2);
  for (const room of state.rows) {
    await worker.confirmActive(org,room.room_id);
    assert.equal((await repository.reserveRoom(session(room.host_id),room.room_id)).participants.length,1);
  }
});
test("concurrent admissions across 2 rooms enforce 13 seats per room with DB locks", async () => {
  const state=await pool.query("SELECT room_id,host_id FROM rooms WHERE organization_id=$1 ORDER BY room_id",[org]);
  const results = await Promise.all(state.rows.map(async room => {
    const attempts=await Promise.allSettled(Array.from({length:19},(_,i)=>repository.admitEmployee(session(room.host_id),room.room_id,"person_"+(i+1))));
    assert.equal(attempts.filter(r=>r.status==="fulfilled").length,12);
    assert.equal(attempts.filter(r=>r.status==="rejected" && r.reason.code==="PARTICIPANT_CAPACITY_REACHED").length,7);
    const count=await pool.query("SELECT count(*)::int AS n FROM participants WHERE organization_id=$1 AND room_id=$2",[org,room.room_id]);
    return count.rows[0].n;
  }));
  assert.deepEqual(results,[13,13]);
});
test("duplicate admission reuses existing seat even when room full", async () => {
  const q=await pool.query("SELECT r.room_id,r.host_id,p.employee_id FROM rooms r JOIN participants p USING(organization_id,room_id) WHERE r.organization_id=$1 AND p.seat_no=2 LIMIT 1",[org]);
  const row=q.rows[0];
  const duplicate=await Promise.all(Array.from({length:8},()=>repository.admitEmployee(session(row.host_id),row.room_id,row.employee_id)));
  assert.ok(duplicate.every(r=>r.participants.length===13));
});
test("database rejects an extra live slot and an out-of-range seat independently", async () => {
  await assert.rejects(pool.query("INSERT INTO rooms (organization_id,room_id,host_id,slot_no,status) VALUES ($1,'illegal_room','host_1',3,'active')",[org]),e=>e.code==="23514");
  const r=await pool.query("SELECT room_id,slot_no FROM rooms WHERE organization_id=$1 LIMIT 1",[org]);
  await assert.rejects(pool.query("INSERT INTO rooms (organization_id,room_id,host_id,slot_no,status) VALUES ($1,'illegal_duplicate','host_1',$2,'active')",[org,r.rows[0].slot_no]),e=>e.code==="23505");
  await assert.rejects(pool.query("INSERT INTO participants (organization_id,room_id,employee_id,seat_no,role) VALUES ($1,$2,'person_19',14,'employee')",[org,r.rows[0].room_id]),e=>e.code==="23514");
});
test("host seat identity is guarded by database independently", async () => {
  const r=(await pool.query("SELECT room_id FROM rooms WHERE organization_id=$1 LIMIT 1",[org])).rows[0];
  await assert.rejects(pool.query("UPDATE participants SET employee_id='person_19' WHERE organization_id=$1 AND room_id=$2 AND seat_no=1",[org,r.room_id]),e=>e.code==="23514");
});
test("database disallows premature slot release and mutation of the assigned host", async () => {
  const r=(await pool.query("SELECT room_id FROM rooms WHERE organization_id=$1 LIMIT 1",[org])).rows[0];
  await assert.rejects(pool.query("UPDATE rooms SET status='ended' WHERE organization_id=$1 AND room_id=$2",[org,r.room_id]),e=>e.code==="23514");
  await assert.rejects(pool.query("UPDATE rooms SET host_id='host_3' WHERE organization_id=$1 AND room_id=$2",[org,r.room_id]),e=>e.code==="23514");
});
test("wrong host, employee, admin, disabled identity and email-only host denied", async () => {
  const r=(await pool.query("SELECT room_id,host_id FROM rooms WHERE organization_id=$1 LIMIT 1",[org])).rows[0];
  const wrongHost=["host_1","host_2","host_3"].find(h=>h!==r.host_id);
  await checkError(repository.requestEndRoom(session(wrongHost),r.room_id),"FORBIDDEN");
  await checkError(repository.requestEndRoom(session("person_1"),r.room_id),"FORBIDDEN");
  await checkError(repository.reserveRoom(session("admin_1"),"admin_room"),"FORBIDDEN");
  await checkError(repository.reserveRoom(session("email_host"),"bad_room"),"UNAUTHORIZED");
  await checkError(repository.reserveRoom(session("inactive"),"bad_room"),"UNAUTHORIZED");
  await checkError(repository.admitEmployee(session(r.host_id),r.room_id,"other_employee"),"FORBIDDEN");
  await checkError(repository.requestEndRoom(session("other_host",other),r.room_id),"ROOM_NOT_FOUND");
  await checkError(repository.reserveRoom(token(),"bad_room"),"UNAUTHORIZED");
});
test("ending holds slot until verified internal termination, then new room may start", async () => {
  const r=(await pool.query("SELECT room_id,host_id FROM rooms WHERE organization_id=$1 ORDER BY room_id LIMIT 1",[org])).rows[0];
  await repository.requestEndRoom(session(r.host_id),r.room_id);
  await checkError(repository.reserveRoom(session(r.host_id),"replacement"),"ROOM_CAPACITY_REACHED");
  await worker.confirmEnded(org,r.room_id);
  await worker.confirmEnded(org,r.room_id);
  const replacement=await repository.reserveRoom(session(r.host_id),"replacement");
  assert.equal(replacement.status,"starting");
});
test("email sign-in disabled without explicitly configured delivery", async () => {
  await checkError(new IdentityService(pool).requestEmailLogin(org,"email_user@example.test"),"AUTH_DELIVERY_NOT_CONFIGURED");
});
const sent=[];
const identity=()=>new IdentityService(pool,{send:async x=>sent.push(x)});
test("only approved active ordinary employees receive challenge; unknown, disabled, privileged and policy-disabled do not", async () => {
  const service=identity();
  const previous=sent.length;
  for (const email of ["missing@example.test","inactive@example.test","host_1@example.test","admin_1@example.test"])
    assert.deepEqual(await service.requestEmailLogin(org,email),{accepted:true});
  assert.deepEqual(await service.requestEmailLogin(other,"other_employee@example.test"),{accepted:true});
  assert.equal(sent.length,previous);
  assert.deepEqual(await service.requestEmailLogin(org," EMAIL_USER@EXAMPLE.TEST "),{accepted:true});
  assert.equal(sent.length,previous+1);
  await service.requestEmailLogin(org,"email_user@example.test");
  assert.equal(sent.length,previous+1);
  const challenge=sent.at(-1);
  const stored=await pool.query("SELECT token_digest FROM email_login_challenges WHERE employee_id='email_user'");
  assert.equal(stored.rows[0].token_digest,tokenDigest(challenge.token));
  assert.notEqual(stored.rows[0].token_digest,challenge.token);
  const result=await service.redeemEmailLogin(challenge.token);
  assert.deepEqual(await service.authenticate(result.sessionToken),{organizationId:org,employeeId:"email_user",role:"employee"});
  const persisted=await pool.query("SELECT token_digest FROM sessions WHERE token_digest=$1",[tokenDigest(result.sessionToken)]);
  assert.equal(persisted.rowCount,1);
  await checkError(service.redeemEmailLogin(challenge.token),"UNAUTHORIZED");
  await checkError(repository.reserveRoom(result.sessionToken,"forbidden_host"),"FORBIDDEN");
  await service.revokeSession(result.sessionToken);
  await checkError(service.authenticate(result.sessionToken),"UNAUTHORIZED");
});
test("one-time link redemption race creates exactly one session", async () => {
  const service=identity();
  await service.requestEmailLogin(org,"replay_user@example.test");
  const raw=sent.at(-1).token;
  const results=await Promise.allSettled(Array.from({length:8},()=>service.redeemEmailLogin(raw)));
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.filter(r=>r.status==="rejected" && r.reason.code==="UNAUTHORIZED").length,7);
});
test("expired challenge, expired session, and policy revocation fail closed", async () => {
  const service=identity();
  await service.requestEmailLogin(org,"expire_user@example.test");
  const expiredChallenge=sent.at(-1).token;
  await pool.query("UPDATE email_login_challenges SET created_at=clock_timestamp()-interval '20 minutes', expires_at=clock_timestamp()-interval '10 minutes' WHERE token_digest=$1",[tokenDigest(expiredChallenge)]);
  await checkError(service.redeemEmailLogin(expiredChallenge),"UNAUTHORIZED");
  await pool.query("UPDATE sessions SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour' WHERE token_digest=$1",[tokenDigest(session("expire_user"))]);
  await checkError(service.authenticate(session("expire_user")),"UNAUTHORIZED");
  await service.requestEmailLogin(org,"policy_user@example.test");
  const result=await service.redeemEmailLogin(sent.at(-1).token);
  await pool.query("UPDATE organizations SET email_login_enabled=false WHERE id=$1",[org]);
  await checkError(service.authenticate(result.sessionToken),"UNAUTHORIZED");
});

test("admin disable is atomic, revokes session and outstanding invite, and denies non-admin/cross-tenant", async () => {
  const service=identity();
  const directory=new DirectoryService(pool);
  // Re-enable approved synthetic org policy for this isolated test.
  await pool.query("UPDATE organizations SET email_login_enabled=true WHERE id=$1",[org]);
  await service.requestEmailLogin(org,"disable_user@example.test");
  const raw=sent.at(-1).token;
  await checkError(directory.disableEmployee(session("person_1"),"disable_user"),"FORBIDDEN");
  await checkError(directory.disableEmployee(session("admin_1"),"other_employee"),"FORBIDDEN");
  await checkError(directory.disableEmployee(session("admin_1"),"admin_1"),"FORBIDDEN");
  await directory.disableEmployee(session("admin_1"),"disable_user");
  await directory.disableEmployee(session("admin_1"),"disable_user");
  await checkError(service.authenticate(session("disable_user")),"UNAUTHORIZED");
  await checkError(service.redeemEmailLogin(raw),"UNAUTHORIZED");
  const row=await pool.query("SELECT active FROM employees WHERE organization_id=$1 AND employee_id='disable_user'",[org]);
  assert.equal(row.rows[0].active,false);
  const audit=await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE organization_id=$1 AND action='directory.employee_disabled' AND target_id='disable_user'",[org]);
  assert.equal(audit.rows[0].n,1);
});
test("audit events contain only scoped opaque identifiers and no bearer tokens", async () => {
  const audit=await pool.query("SELECT action,actor_employee_id,target_id,room_id FROM audit_events WHERE organization_id=$1",[org]);
  const actions=new Set(audit.rows.map(x=>x.action));
  for (const action of ["room.reserved","room.employee_admitted","room.end_requested","identity.email_redeemed","identity.session_revoked","directory.employee_disabled"])
    assert.ok(actions.has(action));
  assert.ok(audit.rows.filter(row=>row.action.startsWith("room.")).every(row=>row.room_id));
  const data=JSON.stringify(audit.rows);
  assert.ok(!data.includes("@"));
  for (const raw of login.values()) assert.ok(!data.includes(raw));
});
