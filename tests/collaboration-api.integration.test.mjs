/** Real NestJS, PostgreSQL and auth; explicitly simulated SFU control plane, not live media. */
import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {trackedPool,closeTrackedPool} from "./helpers/tracked-pool.mjs";
import {temporaryPostgres} from "./helpers/temporary-postgres.mjs";
import {migrate} from "../dist/packages/persistence/src/database.js";
import {tokenDigest} from "../dist/packages/auth/src/identity.js";
import {createApi} from "../dist/apps/api/src/app.js";
import {MediaCoordinator} from "../dist/packages/media/src/coordinator.js";
import {LiveKitProvider,roomName,participantIdentity} from "../dist/packages/media/src/provider.js";
const origin="https://connect.example.test",org="collab_http",other="collab_elsewhere";
const keys=new Map(),rooms=new Map(),members=new Map(),muted=[];
const signer=new LiveKitProvider({internalUrl:"http://127.0.0.1:1",publicUrl:"wss://media.example.test",apiKey:"fixture_media",apiSecret:randomBytes(32).toString("hex")});
const provider={publicUrl:signer.publicUrl,async find(n){return rooms.get(n)??null;},async create(n){const room={name:n,maxParticipants:13};rooms.set(n,room);members.set(n,[]);return room;},async remove(n){rooms.delete(n);members.delete(n);},async participants(n){return members.get(n)??[];},async disconnect(n,i){members.set(n,(members.get(n)??[]).filter(x=>x!==i));},async muteMicrophone(n,i){muted.push({n,i});return "muted";},token:(...args)=>signer.token(...args)};
let db,pool,server,base,coordinator,occurrence,room;
async function seed(id,role,tenant=org){const token=randomBytes(32).toString("hex");keys.set(id,token);await pool.query("INSERT INTO employees(organization_id,employee_id,email,role) VALUES($1,$2,$3,$4)",[tenant,id,id+"@example.test",role]);await pool.query("INSERT INTO sessions(token_digest,organization_id,employee_id,assurance,expires_at) VALUES($1,$2,$3,'mfa',clock_timestamp()+interval '1 hour')",[tokenDigest(token),tenant,id]);}
async function req(path,user,body,extra={}){
 const headers={...(user?{cookie:"__Host-onesmarter_session="+keys.get(user)}:{}),...extra};
 if(body!==undefined)Object.assign(headers,{origin:headers.origin??origin,"x-onesmarter-csrf":"1","content-type":"application/json"});
 const r=await fetch(base+"/v1"+path,{headers,...(body!==undefined?{method:"POST",body:JSON.stringify(body)}:{})});
 return {status:r.status,data:await r.json(),headers:r.headers};
}
const route=(suffix="")=>"/occurrences/"+occurrence+suffix;
const coll=(suffix="")=>route("/collaboration"+suffix);
const post=async(path,user,body={})=>{const r=await req(path,user,body);assert.ok(r.status>=200&&r.status<300,JSON.stringify(r));return r.data;};
before(async()=>{
 db=await temporaryPostgres();pool=trackedPool({...db.options,max:12});await migrate(pool);
 await pool.query("INSERT INTO organizations(id) VALUES($1),($2)",[org,other]);
 for(const [id,role,tenant] of [["host","host",org],["employee","employee",org],["pending","employee",org],["admin","admin",org],["outsider","admin",other]])await seed(id,role,tenant);
 server=await createApi({pool,origin,mediaProvider:provider,reconcileIntervalMs:0});await server.listen(0,"127.0.0.1");base=await server.getUrl();coordinator=new MediaCoordinator(pool,provider);
 const d=new Date(Date.now()+2*60000);const result=await post("/meetings","host",{title:"Collaboration QA",localStart:d.toISOString().slice(0,16),durationMinutes:30,timezone:"UTC",recurrence:{frequency:"once",interval:1,count:1}});
 occurrence=result.occurrences[0].id;
 for(const e of ["employee","pending"]){await post(route("/invitations"),"host",{employeeId:e});await post(route("/waiting-room"),e);}
 await post(route("/media/start"),"host");await post(route("/waiting-room/employee/decision"),"host",{decision:"admit"});
 room=roomName(org,(await req(route(),"host")).data.roomId);
});
after(async()=>{try{await server?.close();}finally{try{await closeTrackedPool(pool);}finally{await db?.stop();}}});
test("collaboration HTTP denies unauthorized and waiting-only access, CSRF and malformed input",async()=>{
 assert.equal((await req(coll(),null)).status,401);
 assert.equal((await req(coll(),"outsider")).status,404);
 assert.equal((await req(coll(),"pending")).status,403);
 assert.equal((await req(coll("/chat"),"employee",{text:"text"},{origin:"https://evil.example"})).status,403);
 assert.equal((await req(coll("/chat"),"employee",{text:"text",employeeId:"host"})).status,400);
 assert.equal((await req(coll("?after=-1"),"employee")).status,400);
 assert.equal((await req(coll("/reaction"),"employee",{emoji:"not allowed"})).status,400);
});
test("chat, incremental cursor, hand and reaction are scoped to active room",async()=>{
 const text="<script>alert('plain text')</script>";
 await post(coll("/chat"),"employee",{text});
 const first=await req(coll(),"host");assert.equal(first.status,200);assert.equal(first.headers.get("cache-control"),"no-store");
 assert.ok(first.data.messages.some(m=>m.employeeId==="employee"&&m.text===text));
 assert.equal((await req(coll("?after="+first.data.cursor),"host")).data.messages.length,0);
 await post(coll("/hand"),"employee",{raised:true});assert.ok((await req(coll(),"host")).data.hands.includes("employee"));
 await post(coll("/reaction"),"employee",{emoji:"👍"});assert.ok((await req(coll(),"host")).data.reactions.some(r=>r.employeeId==="employee"&&r.emoji==="👍"));
 await post(coll("/hand"),"employee",{raised:false});assert.equal((await req(coll(),"host")).data.hands.includes("employee"),false);
});
test("recording API prevents host pre-consent start and employee misuse; consent is revocable",async()=>{
 assert.equal((await req(coll("/recording/request"),"employee",{})).status,403);
 const {requestId}=await post(coll("/recording/request"),"host");assert.match(requestId,/^[a-f0-9-]{36}$/);
 assert.equal((await req(coll("/recording/start"),"host",{requestId})).status,409);
 await post(coll("/recording/consent"),"host",{consent:true,requestId});
 await post(coll("/recording/consent"),"employee",{consent:true,requestId});
 await post(coll("/recording/start"),"host",{requestId});
 const snap=(await req(coll(),"employee")).data;
 assert.equal(snap.recording.state,"recording");assert.equal(snap.recording.consented.length,2);
 assert.equal((await req(route("/waiting-room/pending/decision"),"host",{decision:"admit"})).data.error.code,"RECORDING_POLICY_ACTIVE");
 await post(coll("/recording/consent"),"employee",{consent:false,requestId});
 assert.equal((await req(coll(),"host")).data.recording.state,"idle");
});
test("moderation only mutes admitted connected microphones and does not grant employee authority",async()=>{
 const employee=participantIdentity(org,"employee"),host=participantIdentity(org,"host"),pending=participantIdentity(org,"pending");
 members.set(room,[employee,host,pending]);
 assert.equal((await req(route("/media/mute"),"employee",{identity:host})).status,403);
 assert.equal((await req(route("/media/mute"),"host",{identity:pending})).status,403);
 assert.equal((await req(route("/media/mute"),"host",{identity:employee,muted:false})).status,400);
 const res=await post(route("/media/mute"),"host",{identity:employee});assert.equal(res.status,"muted");assert.deepEqual(muted,[{n:room,i:employee}]);
});
test("attendance uses verified presence only, does not count credentials as attendance and keeps reports private",async()=>{
 await post(route("/media/token"),"host");await post(route("/media/token"),"employee");
 const pre=await req(route("/attendance"),"host");assert.equal(pre.data.admitted,2);assert.equal(pre.data.observed,0);assert.equal(pre.data.invited,2);
 members.set(room,[participantIdentity(org,"employee"),participantIdentity(org,"pending")]);
 const r=await coordinator.reconcile();assert.equal(r.failures,0);
 const report=await req(route("/attendance"),"host");assert.equal(report.status,200);assert.equal(report.data.observed,1);
 assert.equal(report.data.presence.find(p=>p.employeeId==="employee").samples,1);
 assert.equal(report.data.presence.find(p=>p.employeeId==="host").firstObserved,null);
 assert.equal((await req(route("/attendance"),"admin")).status,200);
 assert.equal((await req(route("/attendance"),"employee")).status,404);
 assert.equal((await req(route("/attendance"),"outsider")).status,404);
 assert.deepEqual(members.get(room),[participantIdentity(org,"employee")]);
 const dates="?"+new URLSearchParams({from:new Date(Date.now()-86400000).toISOString(),to:new Date(Date.now()+86400000).toISOString()});
 const analytics=await req("/admin/analytics"+dates,"admin");assert.equal(analytics.status,200);assert.equal(analytics.data.roomsStarted,1);assert.equal(analytics.data.admitted,2);assert.equal(analytics.data.observed,1);
 const elsewhere=await req("/admin/analytics"+dates,"outsider");assert.equal(elsewhere.data.total,0);
 assert.equal((await req("/admin/analytics"+dates,"host")).status,403);
});
test("series cancellation is host-only, idempotent and leaves earlier occurrences intact",async()=>{
 const start=new Date(Date.now()+2*86400000);const m=await post("/meetings","host",{title:"Recurring QA",localStart:start.toISOString().slice(0,16),durationMinutes:30,timezone:"UTC",recurrence:{frequency:"daily",interval:1,count:3}});
 const [earlier,selected,later]=m.occurrences;
 const url="/occurrences/"+selected.id+"/series";
 assert.equal((await req(url,"host")).data.occurrences.length,3);
 assert.equal((await req(url,"outsider")).status,404);
 await post("/occurrences/"+selected.id+"/invitations","host",{employeeId:"employee"});
 assert.equal((await req(url+"/cancel-remaining","employee",{})).status,403);
 assert.equal((await post(url+"/cancel-remaining","host")).cancelled,2);
 assert.equal((await post(url+"/cancel-remaining","host")).cancelled,0);
 const statuses=(await req(url,"host")).data.occurrences.map(x=>[x.id,x.status]);
 assert.deepEqual(statuses,[[earlier.id,"scheduled"],[selected.id,"cancelled"],[later.id,"cancelled"]]);
});
test("ending clears collaboration content while retaining attendance evidence",async()=>{
 await post(route("/media/end"),"host");
 assert.equal((await req(coll(),"host")).status,409);
 const rows=await pool.query("SELECT count(*)::int AS count FROM meeting_messages");
 assert.equal(rows.rows[0].count,0);
 assert.equal((await req(route("/attendance"),"host")).data.observed,1);
});
test("two active synthetic 13-seat rooms isolate chat and serve 26 authenticated polling identities",async()=>{
 // Use a separate tenant so earlier scheduled test occurrences cannot reserve the two time slots.
 const stressOrg="collab_capacity";await pool.query("INSERT INTO organizations(id) VALUES($1)",[stressOrg]);
 const teams=[0,1].map(k=>Array.from({length:13},(_,i)=>`team${k}_person${i}`));
 const rooms=[];
 for(const team of teams){
   for(const [i,person] of team.entries())await seed(person,i===0?"host":"employee",stressOrg);
   const d=new Date(Date.now()+10*60000);
   const scheduled=await post("/meetings",team[0],{title:"Capacity collaboration test",localStart:d.toISOString().slice(0,16),timezone:"UTC",durationMinutes:30,recurrence:{frequency:"once",interval:1,count:1}});
   const roomPath="/occurrences/"+scheduled.occurrences[0].id;rooms.push(roomPath);
   await post(roomPath+"/media/start",team[0]);
   for(const person of team.slice(1)){await post(roomPath+"/invitations",team[0],{employeeId:person});await post(roomPath+"/waiting-room",person);await post(roomPath+"/waiting-room/"+person+"/decision",team[0],{decision:"admit"});}
   await post(roomPath+"/collaboration/chat",team[0],{text:"Private team "+team[0]});
 }
 for(let n=0;n<8;n++){
   const result=await Promise.all(teams.flatMap((team,i)=>team.map(async person=>({i,person,res:await req(rooms[i]+"/collaboration",person)}))));
   for(const {i,person,res} of result){assert.equal(res.status,200,person+JSON.stringify(res.data));assert.equal(res.data.people.length,13);assert.equal(res.data.messages.length,1);assert.equal(res.data.messages[0].text,"Private team "+teams[i][0]);}
 }
 assert.equal((await req(rooms[0]+"/collaboration",teams[1][1])).status,404);
 for(const [i,roomPath] of rooms.entries())await post(roomPath+"/media/end",teams[i][0]);
});
