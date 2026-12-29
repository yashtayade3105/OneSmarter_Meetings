/** Real PostgreSQL fixtures. These tests verify control-plane policy, not recording or live media. */
import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {trackedPool,closeTrackedPool} from "./helpers/tracked-pool.mjs";
import {temporaryPostgres} from "./helpers/temporary-postgres.mjs";
import {migrate,ServiceError} from "../packages/persistence/src/database.ts";
import {tokenDigest,IdentityService} from "../packages/auth/src/identity.ts";
import {CollaborationService,REACTION_EMOJIS} from "../packages/collaboration/src/service.ts";
import {Scheduler} from "../packages/scheduling/src/scheduler.ts";
import {MeetingWorkerRepository} from "../packages/persistence/src/meeting-repository.ts";

let db,pool,service,scheduler,occurrence,roomId,second,secondRoom;
const org="collab_org",other="another_collab_org";
const sessions=new Map();
const session=(person,organization=org)=>sessions.get(organization+":"+person);
const errorCode=(p,code)=>assert.rejects(p,e=>e instanceof ServiceError && e.code===code);
async function employee(person,role="employee",organization=org) {
  await pool.query("INSERT INTO employees(organization_id,employee_id,email,role) VALUES($1,$2,$3,$4)",[organization,person,person+"@example.test",role]);
  return newSession(person,organization);
}
async function newSession(person,organization=org) {
  const raw=randomBytes(32).toString("hex");
  await pool.query("INSERT INTO sessions(token_digest,organization_id,employee_id,assurance,expires_at) VALUES($1,$2,$3,'mfa',clock_timestamp()+interval '60 minutes')",[tokenDigest(raw),organization,person]);
  sessions.set(organization+":"+person,raw);
  return raw;
}
async function makeRoom(host) {
  const now=new Date(Date.now()+120000);
  const made=await scheduler.create(session(host),{title:"Synthetic collaboration",localStart:now.toISOString().slice(0,16),timezone:"UTC",durationMinutes:60,recurrence:{frequency:"once",interval:1,count:1}});
  const id=made.occurrences[0].id;
  const r=await scheduler.reserveOccurrence(session(host),id);
  await new MeetingWorkerRepository(pool).confirmActive(org,r.roomId);
  return {id,roomId:r.roomId};
}
async function invite(host,id,person,admit=true) {
  await scheduler.invite(session(host),id,person);
  await scheduler.requestJoin(session(person),id);
  if(admit)await scheduler.decideJoin(session(host),id,person,"admit");
}
async function snapshot(person="host") {
  return service.snapshot(session(person),occurrence);
}
async function resetRates(action) {
  await pool.query("DELETE FROM meeting_collaboration_rates WHERE organization_id=$1 AND room_id=$2 AND action=$3",[org,roomId,action]);
}
before(async()=>{
  db=await temporaryPostgres();pool=trackedPool({...db.options,max:20,connectionTimeoutMillis:5000});
  await migrate(pool);scheduler=new Scheduler(pool);service=new CollaborationService(pool);
  await pool.query("INSERT INTO organizations(id) VALUES($1),($2)",[org,other]);
  await employee("host","host");await employee("second_host","host");
  for(const name of ["admitted","waiting","outsider","newcomer","second_guest"])await employee(name);
  await employee("host","host",other);
  const a=await makeRoom("host");occurrence=a.id;roomId=a.roomId;
  const b=await makeRoom("second_host");second=b.id;secondRoom=b.roomId;
  await invite("host",occurrence,"admitted");
  await invite("host",occurrence,"waiting",false);
  await invite("second_host",second,"second_guest");
});
after(async()=>{try{await closeTrackedPool(pool);}finally{if(db)await db.stop();}});

test("collaboration authorization uses active occurrence + admitted seat + valid session + tenant",async()=>{
  assert.deepEqual((await snapshot()).people,["host","admitted"]);
  assert.deepEqual((await snapshot("admitted")).people,["host","admitted"]);
  for(const op of [
    () => service.snapshot(session("waiting"),occurrence),
    () => service.sendMessage(session("waiting"),occurrence,"not admitted"),
    () => service.setHand(session("waiting"),occurrence,true),
    () => service.react(session("waiting"),occurrence,"👍"),
    () => service.recordingConsent(session("waiting"),occurrence,true,randomUUID()),
  ]) await errorCode(op(),"FORBIDDEN");
  await errorCode(service.snapshot(session("outsider"),occurrence),"ROOM_NOT_FOUND");
  await errorCode(service.snapshot(session("host",other),occurrence),"ROOM_NOT_FOUND");
  await errorCode(service.snapshot(session("admitted"),second),"ROOM_NOT_FOUND");
  await errorCode(service.snapshot("invalid",occurrence),"UNAUTHORIZED");
  await errorCode(service.snapshot(session("host"),occurrence,-1),"INVALID_REQUEST");
  await errorCode(service.snapshot(session("host"),occurrence,Number.MAX_SAFE_INTEGER+1),"INVALID_REQUEST");
});
test("chat is plaintext, tenant/room-local and incremental; input is bounded",async()=>{
  const message="<script>not interpreted</script>";
  await service.sendMessage(session("admitted"),occurrence,message);
  await service.sendMessage(session("host"),occurrence,"नमस्कार");
  await service.sendMessage(session("second_guest"),second,"room two");
  const list=await snapshot();
  assert.deepEqual(list.messages.map(m=>[m.employeeId,m.text]),[["admitted",message],["host","नमस्कार"]]);
  assert.ok(list.messages.every(m=>Number.isSafeInteger(m.id)&&typeof m.createdAt==="string"));
  const delta=await service.snapshot(session("admitted"),occurrence,list.messages[0].id);
  assert.deepEqual(delta.messages.map(m=>m.text),["नमस्कार"]);assert.equal(delta.cursor,list.cursor);
  const empty=await service.snapshot(session("host"),occurrence,list.cursor);
  assert.deepEqual(empty.messages,[]);assert.equal(empty.cursor,list.cursor);
  assert.deepEqual((await service.snapshot(session("second_host"),second)).messages.map(m=>m.text),["room two"]);
  for(const txt of ["   ","a".repeat(501),"😀".repeat(251),"\u0000","\ud800"])await errorCode(service.sendMessage(session("admitted"),occurrence,txt),"INVALID_REQUEST");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE target_id=$1",[message])).rows[0].n,0);
});
test("concurrent writers are limited by employee not session and rate resets",async()=>{
  await resetRates("message");
  const old=session("admitted"),fresh=await newSession("admitted");
  const result=await Promise.allSettled(Array.from({length:10},(_,i)=>service.sendMessage(i%2?old:fresh,occurrence,"Race "+i)));
  assert.equal(result.filter(x=>x.status==="fulfilled").length,5);
  assert.ok(result.filter(x=>x.status==="rejected").every(x=>x.reason.code==="COLLABORATION_RATE_LIMITED"));
  await pool.query("UPDATE meeting_collaboration_rates SET window_started_at=clock_timestamp()-interval '11 seconds' WHERE organization_id=$1 AND room_id=$2 AND action='message'",[org,roomId]);
  await service.sendMessage(session("admitted"),occurrence,"after limit reset");
});
test("chat storage rolling limit and cursor pagination stay bounded",async()=>{
  await pool.query("INSERT INTO meeting_messages(organization_id,room_id,employee_id,body) SELECT $1,$2,'host','Fixture '||n FROM generate_series(1,1000) n",[org,roomId]);
  await service.sendMessage(session("host"),occurrence,"rolling");
  const stored=await pool.query("SELECT count(*)::int AS n FROM meeting_messages WHERE organization_id=$1 AND room_id=$2",[org,roomId]);
  assert.equal(stored.rows[0].n,1000);
  const first=await snapshot();assert.equal(first.messages.length,100);
  const next=await service.snapshot(session("admitted"),occurrence,first.cursor);assert.equal(next.messages.length,100);
  assert.ok(next.messages[0].id>first.cursor);
});
test("hand and reactions are visible in same room only with allowlist, rate and freshness limits",async()=>{
  await service.setHand(session("admitted"),occurrence,true);
  await service.setHand(session("host"),occurrence,true);
  assert.deepEqual((await snapshot()).hands,["admitted","host"]);
  await service.setHand(session("admitted"),occurrence,false);
  assert.deepEqual((await snapshot()).hands,["host"]);
  assert.deepEqual((await service.snapshot(session("second_host"),second)).hands,[]);
  await errorCode(service.setHand(session("admitted"),occurrence,"true"),"INVALID_REQUEST");
  for(const emoji of REACTION_EMOJIS)await service.react(session("host"),occurrence,emoji);
  assert.deepEqual((await snapshot()).reactions.map(r=>r.emoji),REACTION_EMOJIS);
  await errorCode(service.react(session("admitted"),occurrence,"custom"),"INVALID_REQUEST");
  const reactionWrites=await Promise.allSettled(Array.from({length:11},()=>service.react(session("admitted"),occurrence,"👍")));
  assert.equal(reactionWrites.filter(x=>x.status==="fulfilled").length,10);
  assert.equal(reactionWrites.find(x=>x.status==="rejected").reason.code,"COLLABORATION_RATE_LIMITED");
  assert.deepEqual((await service.snapshot(session("second_host"),second)).reactions,[]);
  await pool.query("UPDATE meeting_reactions SET created_at=clock_timestamp()-interval '31 seconds' WHERE organization_id=$1 AND room_id=$2",[org,roomId]);
  assert.deepEqual((await snapshot()).reactions,[]);
});
test("recording policy is host-only, explicit, unanimous and requires host consent too",async()=>{
  await errorCode(service.recordingRequest(session("admitted"),occurrence),"FORBIDDEN");
  await errorCode(service.recordingStart(session("admitted"),occurrence,randomUUID()),"FORBIDDEN");
  await errorCode(service.recordingStop(session("admitted"),occurrence,randomUUID()),"FORBIDDEN");
  const {requestId}=await service.recordingRequest(session("host"),occurrence);
  assert.deepEqual((await snapshot()).recording,{state:"requested",requestId,consented:[],required:["host","admitted"]});
  await errorCode(service.recordingStart(session("host"),occurrence,requestId),"RECORDING_CONSENT_REQUIRED");
  await service.recordingConsent(session("admitted"),occurrence,true,requestId);
  await errorCode(service.recordingStart(session("host"),occurrence,requestId),"RECORDING_CONSENT_REQUIRED");
  await service.recordingConsent(session("host"),occurrence,true,requestId);
  assert.equal((await service.recordingRequest(session("host"),occurrence)).requestId,requestId);
  await service.recordingStart(session("host"),occurrence,requestId);
  await errorCode(service.recordingStart(session("host"),occurrence,requestId),"INVALID_ROOM_STATE"); // one authorization only
  assert.deepEqual((await snapshot()).recording,{state:"recording",requestId,consented:["admitted","host"],required:["host","admitted"]});
  await service.recordingConsent(session("admitted"),occurrence,false,requestId);
  assert.deepEqual((await snapshot()).recording,{state:"idle",requestId:null,consented:[],required:["host","admitted"]});
  await errorCode(service.recordingStart(session("host"),occurrence,requestId),"STALE_RECORDING_REQUEST");
});
test("recording request and active state block new admission; stop then admit requires new consent",async()=>{
  await resetRates("recording");
  const original=(await service.recordingRequest(session("host"),occurrence)).requestId;
  await invite("host",occurrence,"newcomer",false);
  await errorCode(scheduler.decideJoin(session("host"),occurrence,"newcomer","admit"),"RECORDING_POLICY_ACTIVE");
  await assert.rejects(pool.query("INSERT INTO participants(organization_id,room_id,employee_id,seat_no,role) VALUES($1,$2,'newcomer',3,'employee')",[org,roomId]),e=>e.code==="23514");
  await service.recordingConsent(session("host"),occurrence,true,original);
  await service.recordingConsent(session("admitted"),occurrence,true,original);
  await service.recordingStart(session("host"),occurrence,original);
  await errorCode(scheduler.decideJoin(session("host"),occurrence,"newcomer","admit"),"RECORDING_POLICY_ACTIVE");
  assert.deepEqual((await snapshot()).people,["host","admitted"]);
  await service.recordingStop(session("host"),occurrence,original);
  await scheduler.decideJoin(session("host"),occurrence,"newcomer","admit");
  assert.deepEqual((await snapshot("newcomer")).recording,{state:"idle",requestId:null,consented:[],required:["host","admitted","newcomer"]});
  const {requestId}=await service.recordingRequest(session("host"),occurrence);
  assert.notEqual(requestId,original);
  await service.recordingConsent(session("host"),occurrence,true,requestId);
  await service.recordingConsent(session("admitted"),occurrence,true,requestId);
  await errorCode(service.recordingStart(session("host"),occurrence,requestId),"RECORDING_CONSENT_REQUIRED");
  await errorCode(service.recordingConsent(session("newcomer"),occurrence,true,original),"STALE_RECORDING_REQUEST");
  await service.recordingConsent(session("newcomer"),occurrence,true,requestId);
  await service.recordingStart(session("host"),occurrence,requestId);
  assert.equal((await snapshot()).recording.state,"recording");
  await errorCode(service.recordingStop(session("host"),occurrence,original),"STALE_RECORDING_REQUEST");
  // A trusted administrative roster update still invalidates policy.
  await pool.query("UPDATE participants SET admitted_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2 AND employee_id='newcomer'",[org,roomId]);
  assert.equal((await snapshot()).recording.state,"idle");
});
test("a stale or replayed generation cannot grant/withdraw consent, start or stop a later policy",async()=>{
  await resetRates("recording");
  const old=(await service.recordingRequest(session("host"),occurrence)).requestId;
  await service.recordingStop(session("host"),occurrence,old);
  const {requestId}=await service.recordingRequest(session("host"),occurrence);
  assert.notEqual(old,requestId);
  for(const invalid of [null,"random-id",requestId.toUpperCase()]){
    await errorCode(service.recordingConsent(session("host"),occurrence,true,invalid),"INVALID_REQUEST");
  }
  await service.recordingConsent(session("host"),occurrence,true,requestId);
  await errorCode(service.recordingConsent(session("admitted"),occurrence,true,old),"STALE_RECORDING_REQUEST");
  await errorCode(service.recordingConsent(session("host"),occurrence,false,old),"STALE_RECORDING_REQUEST");
  await errorCode(service.recordingStart(session("host"),occurrence,old),"STALE_RECORDING_REQUEST");
  await errorCode(service.recordingStop(session("host"),occurrence,old),"STALE_RECORDING_REQUEST");
  assert.deepEqual((await snapshot()).recording,{state:"requested",requestId,consented:["host"],required:["host","admitted","newcomer"]});
  for(const p of ["admitted","newcomer"])await service.recordingConsent(session(p),occurrence,true,requestId);
  const simultaneous=await Promise.allSettled(Array.from({length:2},()=>service.recordingStart(session("host"),occurrence,requestId)));
  assert.equal(simultaneous.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(simultaneous.find(r=>r.status==="rejected").reason.code,"INVALID_ROOM_STATE");
  await errorCode(service.recordingConsent(session("admitted"),occurrence,false,old),"STALE_RECORDING_REQUEST");
  await errorCode(service.recordingStop(session("host"),occurrence,old),"STALE_RECORDING_REQUEST");
  assert.equal((await snapshot()).recording.state,"recording");
  await service.recordingStop(session("host"),occurrence,requestId);
  await errorCode(service.recordingStop(session("host"),occurrence,requestId),"STALE_RECORDING_REQUEST");
});
test("negative consent cancels requested generation and delayed positive consent cannot override it",async()=>{
  await resetRates("recording");
  const first=(await service.recordingRequest(session("host"),occurrence)).requestId;
  await service.recordingConsent(session("host"),occurrence,true,first);
  // A different employee declining before granting any consent cancels it.
  await service.recordingConsent(session("admitted"),occurrence,false,first);
  assert.deepEqual((await snapshot()).recording,{state:"idle",requestId:null,consented:[],required:["host","admitted","newcomer"]});
  await errorCode(service.recordingConsent(session("admitted"),occurrence,true,first),"STALE_RECORDING_REQUEST");
  const second=(await service.recordingRequest(session("host"),occurrence)).requestId;
  await errorCode(service.recordingConsent(session("admitted"),occurrence,true,first),"STALE_RECORDING_REQUEST");
  assert.equal((await snapshot()).recording.requestId,second);
  await service.recordingStop(session("host"),occurrence,second);
});
test("recording admission and start racing under the same org lock blocks admission safely",async()=>{
  await resetRates("recording");
  const {requestId}=await service.recordingRequest(session("host"),occurrence);
  for(const p of ["host","admitted","newcomer"]) await service.recordingConsent(session(p),occurrence,true,requestId);
  const both=await Promise.allSettled([
    service.recordingStart(session("host"),occurrence,requestId),
    scheduler.decideJoin(session("host"),occurrence,"waiting","admit")
  ]);
  assert.equal(both[0].status,"fulfilled");
  assert.equal(both[1].reason.code,"RECORDING_POLICY_ACTIVE");
  assert.equal((await snapshot()).recording.state,"recording");
  await service.recordingStop(session("host"),occurrence,requestId);
  await scheduler.decideJoin(session("host"),occurrence,"waiting","admit");
  assert.deepEqual((await snapshot()).recording,{state:"idle",requestId:null,consented:[],required:["host","admitted","newcomer","waiting"]});
});
test("explicit revoke and expired consent session fail closed",async()=>{
  await resetRates("recording");
  const first=(await service.recordingRequest(session("host"),occurrence)).requestId;
  for(const p of ["host","admitted","newcomer","waiting"])await service.recordingConsent(session(p),occurrence,true,first);
  await service.recordingStart(session("host"),occurrence,first);
  const revoked=session("admitted");await new IdentityService(pool).revokeSession(revoked);
  await errorCode(service.snapshot(revoked,occurrence),"UNAUTHORIZED");
  assert.equal((await snapshot()).recording.state,"idle");
  await newSession("admitted");
  const second=(await service.recordingRequest(session("host"),occurrence)).requestId;
  for(const p of ["host","admitted","newcomer","waiting"])await service.recordingConsent(session(p),occurrence,true,second);
  await service.recordingStart(session("host"),occurrence,second);
  await pool.query("UPDATE sessions SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 second' WHERE token_digest=$1",[tokenDigest(session("admitted"))]);
  assert.equal((await snapshot()).recording.state,"idle");
  await errorCode(service.sendMessage(session("admitted"),occurrence,"expired"),"UNAUTHORIZED");
});
test("ending a room clears ephemeral collaboration, blocks new actions and never exposes consent secrets",async()=>{
  await pool.query("UPDATE rooms SET status='ending' WHERE organization_id=$1 AND room_id=$2",[org,roomId]);
  await errorCode(service.snapshot(session("host"),occurrence),"INVALID_ROOM_STATE");
  for(const table of ["meeting_messages","meeting_hands","meeting_reactions","meeting_collaboration_rates","meeting_recording_policy","meeting_recording_consents"]){
    const r=await pool.query("SELECT count(*)::int AS n FROM "+table+" WHERE organization_id=$1 AND room_id=$2",[org,roomId]);assert.equal(r.rows[0].n,0,table);
  }
  assert.deepEqual((await service.snapshot(session("second_host"),second)).messages.map(m=>m.text),["room two"]);
  const audits=await pool.query("SELECT target_id,action FROM audit_events WHERE organization_id=$1 AND action LIKE 'room.recording%' ",[org]);
  assert.ok(audits.rowCount>0);assert.ok(audits.rows.every(row=>row.target_id===roomId));
});
