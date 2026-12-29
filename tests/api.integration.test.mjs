import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {trackedPool,closeTrackedPool} from "./helpers/tracked-pool.mjs";
import {temporaryPostgres} from "./helpers/temporary-postgres.mjs";
import {migrate} from "../packages/persistence/src/database.ts";
import {tokenDigest} from "../packages/auth/src/identity.ts";
import {Scheduler} from "../packages/scheduling/src/scheduler.ts";
import {MeetingWorkerRepository} from "../packages/persistence/src/meeting-repository.ts";
import {createApi} from "../dist/apps/api/src/app.js";
let server,pool,app,base,scheduler,worker,first,second;
const origin="https://connect.example.test",org="synthetic_org",other="synthetic_other";
const sessions=new Map(),sent=[];
const session=(id,organization=org)=>sessions.get(organization+":"+id);
const cookie=t=>"__Host-onesmarter_session="+t;
async function seed(organization,id,role="employee",assurance="mfa"){
  await pool.query("INSERT INTO employees(organization_id,employee_id,email,role) VALUES($1,$2,$3,$4)",[organization,id,id+"@example.test",role]);
  const raw=randomBytes(32).toString("hex");
  await pool.query("INSERT INTO sessions(token_digest,organization_id,employee_id,assurance,expires_at) VALUES($1,$2,$3,$4,clock_timestamp()+interval '1 hour')",[tokenDigest(raw),organization,id,assurance]);
  sessions.set(organization+":"+id,raw);
}
async function http(path,{method="GET",token,body,headers={}}={}){
  const h={...headers};
  if(token) h.cookie=cookie(token);
  if(method==="POST"){h.origin??=origin;h["x-onesmarter-csrf"]??="1";h["content-type"]??="application/json";}
  const res=await fetch(base+path,{method,headers:h,...(method==="POST"?{body:typeof body==="string"?body:JSON.stringify(body??{})}:{})});
  const contentType=res.headers.get("content-type")??"";
  return {status:res.status,headers:res.headers,body:contentType.includes("json")?await res.json():await res.text()};
}
function starts(minutes){return new Date(Date.now()+minutes*60000).toISOString().slice(0,16);}
function payload(localStart,title="Planning"){return {title,localStart,timezone:"UTC",durationMinutes:30,recurrence:{frequency:"once",interval:1,count:1}};}
before(async()=>{
  server=await temporaryPostgres();
  pool=trackedPool({...server.options,max:30});
  await migrate(pool);
  await pool.query("INSERT INTO organizations(id,email_login_enabled) VALUES($1,true),($2,false)",[org,other]);
  for(const id of ["host_a","host_b","host_c"]) await seed(org,id,"host");
  await seed(org,"employee_a");await seed(org,"employee_b");await seed(org,"uninvolved");await seed(org,"email_user");
  await seed(other,"other_host","host");
  scheduler=new Scheduler(pool);worker=new MeetingWorkerRepository(pool);
  app=await createApi({pool,origin,delivery:{send:async x=>sent.push(x)}});
  await app.listen(0,"127.0.0.1");base=await app.getUrl();
});
after(async()=>{try{if(app) await app.close();}finally{try{if(pool) await closeTrackedPool(pool);}finally{if(server) await server.stop();}}});

test("HTTP health is minimal, cache disabled and session absent fails closed",async()=>{
  const h=await http("/v1/health");assert.equal(h.status,200);assert.equal(h.body.media,"not_configured");
  assert.equal(h.headers.get("cache-control"),"no-store");assert.equal(h.headers.get("x-content-type-options"),"nosniff");
  assert.equal((await http("/v1/meetings?from=2027-01-01T00:00:00Z&to=2027-02-01T00:00:00Z")).status,401);
});
test("HTTP rejects forged origin, missing CSRF header, duplicate session cookies and unsupported content type",async()=>{
  const path="/v1/meetings";
  assert.equal((await http(path,{method:"POST",token:session("host_a"),body:payload(starts(10)),headers:{origin:"https://attacker.example"}})).status,403);
  assert.equal((await http(path,{method:"POST",token:session("host_a"),body:payload(starts(10)),headers:{"x-onesmarter-csrf":"bad"}})).status,403);
  assert.equal((await http(path,{method:"POST",token:session("host_a"),body:"test",headers:{"content-type":"text/plain"}})).status,415);
  assert.equal((await http("/v1/me",{headers:{cookie:cookie(session("host_a"))+"; "+cookie(session("host_b"))}})).status,401);
});
test("HTTP malformed and oversized JSON rejected; unauthorized employee cannot schedule",async()=>{
  assert.equal((await http("/v1/meetings",{method:"POST",token:session("host_a"),body:"{"})).status,400);
  assert.equal((await http("/v1/meetings",{method:"POST",token:session("host_a"),body:JSON.stringify({x:"x".repeat(20000)})})).status,413);
  assert.equal((await http("/v1/meetings",{method:"POST",token:session("employee_a"),body:payload(starts(10))})).status,403);
});
test("two scheduled reservations win concurrent overlap race; third rejected",async()=>{
  const input=payload(starts(10),"Concurrent meeting, private");
  const results=await Promise.all(["host_a","host_b","host_c"].map(async id=>({id,response:await http("/v1/meetings",{method:"POST",token:session(id),body:input})})));
  const winners=results.filter(x=>x.response.status===201);
  assert.equal(winners.length,2);assert.equal(results.filter(x=>x.response.status===409&&x.response.body.error.code==="SCHEDULE_CAPACITY_REACHED").length,1);
  first={host:winners[0].id,id:winners[0].response.body.occurrences[0].id};
  second={host:winners[1].id,id:winners[1].response.body.occurrences[0].id};
  const duplicate=await http("/v1/meetings",{method:"POST",token:session(first.host),body:input});
  assert.equal(duplicate.body.error.code,"HOST_SCHEDULE_CONFLICT");
});
test("cross-tenant and unrelated access denied; invitation scoped and idempotent",async()=>{
  assert.equal((await http("/v1/occurrences/"+first.id,{token:session("other_host",other)})).status,404);
  assert.equal((await http("/v1/occurrences/"+first.id,{token:session("uninvolved")})).status,404);
  for(let i=0;i<2;i++) assert.equal((await http("/v1/occurrences/"+first.id+"/invitations",{token:session(first.host),method:"POST",body:{employeeId:"employee_a"}})).status,201);
  assert.equal((await http("/v1/occurrences/"+first.id,{token:session("employee_a")})).status,200);
  assert.equal((await http("/v1/occurrences/"+first.id+"/invitations",{token:session("employee_a"),method:"POST",body:{employeeId:"employee_b"}})).status,403);
});
test("invited employee can request waiting room, admit without media fails, then trusted internal worker admission succeeds",async()=>{
  const waiting="/v1/occurrences/"+first.id+"/waiting-room";
  assert.equal((await http(waiting,{method:"POST",token:session("uninvolved"),body:{}})).status,404);
  for(let i=0;i<2;i++){const r=await http(waiting,{method:"POST",token:session("employee_a"),body:{}});assert.equal(r.status,200);assert.equal(r.body.status,"pending");}
  assert.equal((await http(waiting,{token:session("employee_a")})).status,403);
  assert.equal((await http(waiting,{token:session(first.host)})).body.length,1);
  const decision=waiting+"/employee_a/decision";
  assert.equal((await http(decision,{method:"POST",token:session(first.host),body:{decision:"admit"}})).status,503);
  // Test-only trusted orchestration; there is NO public fake media confirmation endpoint.
  const room=await scheduler.reserveOccurrence(session(first.host),first.id);
  await worker.confirmActive(org,room.roomId);
  const r=await http(decision,{method:"POST",token:session(first.host),body:{decision:"admit"}});
  assert.equal(r.status,200);assert.equal(r.body.status,"admitted");
  const seats=await pool.query("SELECT count(*)::int AS n FROM participants WHERE organization_id=$1 AND room_id=$2",[org,room.roomId]);
  assert.equal(seats.rows[0].n,2);
});
test("private ICS and calendar list are available only to authorized participants; cancellation does not end active room",async()=>{
  const path="/v1/occurrences/"+first.id+"/calendar.ics";
  assert.equal((await http(path,{token:session("uninvolved")})).status,404);
  const calendar=await http(path,{token:session("employee_a")});
  assert.equal(calendar.status,200);assert.match(calendar.body,/BEGIN:VCALENDAR/);assert.match(calendar.body,/Concurrent meeting\\, private/);assert.match(calendar.body,/CLASS:PRIVATE/);
  const from=new Date(Date.now()-86400000).toISOString(),to=new Date(Date.now()+86400000).toISOString();
  const list=await http("/v1/meetings?from="+encodeURIComponent(from)+"&to="+encodeURIComponent(to),{token:session("employee_a")});
  assert.equal(list.body.length,1);assert.equal(list.body[0].id,first.id);
  assert.equal((await http("/v1/occurrences/"+first.id+"/cancel",{method:"POST",token:session(first.host),body:{}})).status,409);
  assert.equal((await http("/v1/occurrences/"+second.id+"/cancel",{method:"POST",token:session(second.host),body:{}})).body.status,"cancelled");
});
test("email authentication returns secure HttpOnly cookie, no bearer token in response; logout revokes it",async()=>{
  const r=await http("/v1/auth/email/request",{method:"POST",body:{organizationId:org,email:"email_user@example.test"}});
  assert.equal(r.status,202);assert.deepEqual(r.body,{accepted:true});
  const raw=sent.at(-1).token;const redeem=await http("/v1/auth/email/redeem",{method:"POST",body:{token:raw}});
  assert.equal(redeem.status,200);assert.deepEqual(redeem.body,{authenticated:true});
  const c=redeem.headers.get("set-cookie");
  assert.match(c,/HttpOnly/i);assert.match(c,/Secure/i);assert.match(c,/SameSite=Strict/i);
  const t=/__Host-onesmarter_session=([a-f0-9]{64})/.exec(c)[1];
  assert.equal((await http("/v1/me",{token:t})).body.employeeId,"email_user");
  assert.equal((await http("/v1/auth/email/redeem",{method:"POST",body:{token:raw}})).status,401);
  assert.equal((await http("/v1/auth/logout",{method:"POST",token:t,body:{}})).status,200);
  assert.equal((await http("/v1/me",{token:t})).status,401);
});
test("recurring schedule is persisted; cancelling one occurrence preserves other occurrences",async()=>{
  const body={...payload(starts(1440),"Recurring office sync"),recurrence:{frequency:"daily",interval:1,count:3}};
  const r=await http("/v1/meetings",{method:"POST",token:session("host_a"),body});
  assert.equal(r.status,201);assert.equal(r.body.occurrences.length,3);
  const ids=r.body.occurrences.map(x=>x.id);
  assert.equal((await http("/v1/occurrences/"+ids[1]+"/cancel",{token:session("host_a"),method:"POST",body:{}})).body.status,"cancelled");
  assert.equal((await http("/v1/occurrences/"+ids[0],{token:session("host_a")})).body.status,"scheduled");
  assert.equal((await http("/v1/occurrences/"+ids[2],{token:session("host_a")})).body.status,"scheduled");
  const rows=await pool.query("SELECT count(*)::int AS n FROM meeting_occurrences WHERE organization_id=$1 AND series_id=$2",[org,r.body.seriesId]);
  assert.equal(rows.rows[0].n,3);
});
test("cancelled calendar capacity can be reused; waiting rejection is idempotent and cannot allocate a seat",async()=>{
  const otherHost=["host_a","host_b","host_c"].find(id=>id!==first.host&&id!==second.host);
  const initial=await http("/v1/occurrences/"+second.id,{token:session(second.host)});
  const r=await http("/v1/meetings",{method:"POST",token:session(otherHost),body:payload(initial.body.startsAt.slice(0,16),"Rescheduled slot")});
  assert.equal(r.status,201);
  const id=r.body.occurrences[0].id;
  await http("/v1/occurrences/"+id+"/invitations",{method:"POST",token:session(otherHost),body:{employeeId:"employee_b"}});
  await http("/v1/occurrences/"+id+"/waiting-room",{method:"POST",token:session("employee_b"),body:{}});
  const path="/v1/occurrences/"+id+"/waiting-room/employee_b/decision";
  for(let i=0;i<2;i++) assert.equal((await http(path,{method:"POST",token:session(otherHost),body:{decision:"reject"}})).body.status,"rejected");
  assert.equal((await http(path,{method:"POST",token:session(otherHost),body:{decision:"admit"}})).status,409);
});
test("bounded authentication rate limiter returns Retry-After",async()=>{
  let last;
  for(let i=0;i<12;i++) last=await http("/v1/auth/email/request",{method:"POST",body:{organizationId:org,email:"unknown@example.test"}});
  assert.equal(last.status,429);assert.ok(Number(last.headers.get("retry-after"))>0);
});

test("host directory is tenant-scoped, omits emails and denies non-host identities",async()=>{
  const r=await http("/v1/directory",{token:session("host_a")});
  assert.equal(r.status,200);
  assert.ok(r.body.some(x=>x.employeeId==="employee_a"));
  assert.ok(r.body.every(x=>x.employeeId!=="other_host"&&x.employeeId!=="host_a"&&!Object.hasOwn(x,"email")));
  assert.equal((await http("/v1/directory",{token:session("employee_a")})).status,403);
  assert.equal((await http("/v1/directory")).status,401);
});
