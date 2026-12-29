/** Real PostgreSQL/HTTP, deterministic simulated SFU control plane, actual SDK JWT signature verification.
 * Never equate these with video transmission or live SFU tests.
 */
import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {trackedPool,closeTrackedPool} from "./helpers/tracked-pool.mjs";
import {TokenVerifier} from "livekit-server-sdk";
import {temporaryPostgres} from "./helpers/temporary-postgres.mjs";
import {migrate,ServiceError} from "../dist/packages/persistence/src/database.js";
import {tokenDigest} from "../dist/packages/auth/src/identity.js";
import {readMediaConfig,LiveKitProvider,roomName,participantIdentity} from "../dist/packages/media/src/provider.js";
import {MediaCoordinator} from "../dist/packages/media/src/coordinator.js";
import {createApi} from "../dist/apps/api/src/app.js";
const key="synthetic_media_key",secret=randomBytes(32).toString("hex"),signer=new LiveKitProvider({internalUrl:"http://127.0.0.1:1",publicUrl:"wss://media.example.test",apiKey:key,apiSecret:secret});
class FakeProvider{
 publicUrl=signer.publicUrl;rooms=new Map();members=new Map();creates=0;failCreate=false;failDelete=false;failFind=false;badCapacity=false;
 async find(name){if(this.failFind)throw new ServiceError("MEDIA_PROVIDER_UNAVAILABLE");return this.rooms.get(name)??null;}
 async create(name){this.creates++;if(this.failCreate)throw new ServiceError("MEDIA_PROVIDER_UNAVAILABLE");const room={name,maxParticipants:this.badCapacity?99:13};this.rooms.set(name,room);this.members.set(name,[]);return room;}
 async remove(name){if(this.failDelete)throw new ServiceError("MEDIA_PROVIDER_UNAVAILABLE");this.rooms.delete(name);this.members.delete(name);}
 async participants(name){return this.members.get(name)??[];}
 async disconnect(name,id){this.members.set(name,(this.members.get(name)??[]).filter(x=>x!==id));}
 token(...args){return signer.token(...args);}
}
let db,pool,app,base,provider,coordinator,first,second,third;
const org="media_test",other="other_media",origin="https://connect.example.test",sessions=new Map();
const raw=id=>sessions.get(id);
async function seed(id,role="employee",organization=org){
 await pool.query("INSERT INTO employees(organization_id,employee_id,email,role) VALUES($1,$2,$3,$4)",[organization,id,id+"@example.test",role]);
 const s=randomBytes(32).toString("hex");await pool.query("INSERT INTO sessions(token_digest,organization_id,employee_id,assurance,expires_at) VALUES($1,$2,$3,'mfa',clock_timestamp()+interval '1 hour')",[tokenDigest(s),organization,id]);sessions.set(id,s);
}
async function http(path,id,body,extra={}){
 const headers={...(id?{cookie:"__Host-onesmarter_session="+raw(id)}:{}),...extra};
 if(body!==undefined)Object.assign(headers,{origin:headers.origin??origin,"x-onesmarter-csrf":"1","content-type":"application/json"});
 const r=await fetch(base+"/v1"+path,{headers,...(body!==undefined?{method:"POST",body:JSON.stringify(body)}:{})});
 return {status:r.status,body:await r.json(),headers:r.headers};
}
const mp=(id,action)=>"/occurrences/"+id+"/media/"+action;
async function schedule(host,offset){const d=new Date(Date.now()+offset*60000);const r=await http("/meetings",host,{title:"Synthetic media "+host,localStart:d.toISOString().slice(0,16),timezone:"UTC",durationMinutes:5,recurrence:{frequency:"once",interval:1,count:1}});assert.equal(r.status,201,JSON.stringify(r.body));return r.body.occurrences[0].id;}
before(async()=>{
 db=await temporaryPostgres();pool=trackedPool({...db.options,max:20});await migrate(pool);await pool.query("INSERT INTO organizations(id) VALUES($1),($2)",[org,other]);
 for(const h of ["host_a","host_b","host_c"])await seed(h,"host");await seed("employee_a");await seed("employee_b");await seed("other_host","host",other);
 provider=new FakeProvider();coordinator=new MediaCoordinator(pool,provider);app=await createApi({pool,origin,mediaProvider:provider,reconcileIntervalMs:0});await app.listen(0,"127.0.0.1");base=await app.getUrl();
 first=await schedule("host_a",2);second=await schedule("host_b",2);third=await schedule("host_c",8);
});
after(async()=>{try{if(app)await app.close();}finally{try{if(pool)await closeTrackedPool(pool);}finally{if(db)await db.stop();}}});
test("media configuration rejects weak, partial and non-loopback local admin config",()=>{
 assert.equal(readMediaConfig({}),undefined);
 for(const e of [{LIVEKIT_API_KEY:key},{LIVEKIT_INTERNAL_URL:"http://remote.test",LIVEKIT_PUBLIC_URL:"wss://media.example.test",LIVEKIT_API_KEY:key,LIVEKIT_API_SECRET:secret},{LIVEKIT_INTERNAL_URL:"http://localhost:7880",LIVEKIT_PUBLIC_URL:"ws://media.example.test",LIVEKIT_API_KEY:key,LIVEKIT_API_SECRET:secret}])assert.throws(()=>readMediaConfig(e));
 assert.equal(readMediaConfig({LIVEKIT_INTERNAL_URL:"http://localhost:7880",LIVEKIT_PUBLIC_URL:"wss://media.example.test",LIVEKIT_API_KEY:key,LIVEKIT_API_SECRET:secret}).publicUrl,"wss://media.example.test");
});
test("API authenticates media routes; CSRF and cross-tenant start fail closed",async()=>{
 assert.equal((await http(mp(first,"status"),null)).status,401);
 assert.equal((await http(mp(first,"start"),"other_host",{})).status,404);
 assert.equal((await http(mp(first,"start"),"host_a",{}, {origin:"https://evil.example"})).status,403);
 assert.equal((await http(mp(first,"start"),"employee_a",{})).status,404);
 assert.equal((await http("/health",null)).body.media,"configured");
});
test("SFU start failure reserves a slot but never marks it active or issues a JWT",async()=>{
 provider.failCreate=true;const r=await http(mp(first,"start"),"host_a",{});assert.equal(r.status,503);
 assert.equal((await http(mp(first,"status"),"host_a")).body.state,"starting");
 assert.equal((await http(mp(first,"token"),"host_a",{})).status,409);
 provider.failCreate=false;
});
test("repeat concurrent start is idempotent and validates provider capacity",async()=>{
 const before=provider.creates;const both=await Promise.all([http(mp(first,"start"),"host_a",{}),http(mp(first,"start"),"host_a",{})]);assert.ok(both.every(x=>x.status===200));assert.equal(provider.creates-before,1);
 const state=await http(mp(first,"status"),"host_a");assert.equal(state.body.canJoin,true);
 provider.badCapacity=true;assert.equal((await http(mp(second,"start"),"host_b",{})).status,409);assert.equal((await http(mp(second,"status"),"host_b")).body.state,"starting");
 const r=await pool.query("SELECT live_room_id FROM meeting_occurrences WHERE occurrence_id=$1",[second]);const name=roomName(org,r.rows[0].live_room_id);provider.rooms.delete(name);provider.badCapacity=false;
 assert.equal((await http(mp(second,"start"),"host_b",{})).status,200);
 assert.equal((await http(mp(third,"start"),"host_c",{})).body.error.code,"ROOM_CAPACITY_REACHED");
});
test("invitation does not grant media access; admission and seat do; JWT is signed, narrow and short-lived",async()=>{
 const wait="/occurrences/"+first+"/waiting-room";
 assert.equal((await http("/occurrences/"+first+"/invitations","host_a",{employeeId:"employee_a"})).status,201);
 assert.equal((await http(mp(first,"token"),"employee_a",{})).status,403);
 assert.equal((await http(wait,"employee_a",{})).body.status,"pending");
 assert.equal((await http(mp(first,"token"),"employee_a",{})).status,403);
 assert.equal((await http(wait+"/employee_a/decision","host_a",{decision:"admit"})).body.status,"admitted");
 const token=await http(mp(first,"token"),"employee_a",{});assert.equal(token.status,200);assert.equal(token.headers.get("cache-control"),"no-store");assert.ok(token.body.expiresIn<=60);
 const claims=await new TokenVerifier(key,secret).verify(token.body.token);
 assert.equal(claims.sub,participantIdentity(org,"employee_a"));assert.equal(claims.video.roomJoin,true);assert.equal(claims.video.roomAdmin,false);assert.equal(claims.video.roomCreate,false);assert.equal(claims.video.roomRecord,false);assert.equal(claims.video.canPublishData,false);assert.ok(claims.exp-Math.floor(Date.now()/1000)<=60);
 const row=await pool.query("SELECT live_room_id FROM meeting_occurrences WHERE occurrence_id=$1",[first]);assert.equal(claims.video.room,roomName(org,row.rows[0].live_room_id));assert.equal(claims.video.canPublishSources.length,4);
 assert.equal((await http(mp(second,"token"),"employee_a",{})).status,404);
 const stored=await pool.query("SELECT session_digest FROM media_access WHERE employee_id='employee_a'");assert.equal(stored.rows[0].session_digest,tokenDigest(raw("employee_a")));assert.notEqual(stored.rows[0].session_digest,raw("employee_a"));
});
test("reconciliation evicts revoked and unknown media identities",async()=>{
 const hostToken=await http(mp(first,"token"),"host_a",{});assert.equal(hostToken.status,200);const claims=await new TokenVerifier(key,secret).verify(hostToken.body.token);const name=claims.video.room;
 provider.members.set(name,[participantIdentity(org,"host_a"),participantIdentity(org,"employee_a"),"unknown"]);
 await pool.query("UPDATE sessions SET revoked_at=clock_timestamp() WHERE token_digest=$1",[tokenDigest(raw("employee_a"))]);
 const result=await coordinator.reconcile();assert.equal(result.failures,0);assert.deepEqual(provider.members.get(name),[participantIdentity(org,"host_a")]);
 assert.equal((await http(mp(first,"token"),"employee_a",{})).status,401);
});
test("end failure remains ending, no token, no capacity release; verified deletion frees slot",async()=>{
 provider.failDelete=true;assert.equal((await http(mp(first,"end"),"host_a",{})).status,503);
 assert.equal((await http(mp(first,"status"),"host_a")).body.state,"ending");assert.equal((await http(mp(first,"token"),"host_a",{})).status,409);
 assert.equal((await http(mp(third,"start"),"host_c",{})).body.error.code,"ROOM_CAPACITY_REACHED");
 provider.failDelete=false;assert.equal((await http(mp(first,"end"),"host_a",{})).body.state,"ended");
 assert.equal((await http(mp(first,"end"),"host_a",{})).body.state,"ended");
 assert.equal((await http(mp(third,"start"),"host_c",{})).status,200);
});
test("expired meeting is retired by reconciliation and cannot issue tokens",async()=>{
 await pool.query("UPDATE meeting_occurrences SET starts_at=clock_timestamp()-interval '10 minutes',ends_at=clock_timestamp()-interval '1 second' WHERE occurrence_id=$1",[second]);
 assert.equal((await http(mp(second,"token"),"host_b",{})).status,409);assert.equal((await coordinator.reconcile()).failures,0);assert.equal((await http(mp(second,"status"),"host_b")).body.state,"ended");
});
test("provider unavailable health and fresh token fail closed",async()=>{
 provider.failFind=true;assert.equal((await http("/health",null)).body.media,"unavailable");assert.equal((await http(mp(third,"token"),"host_c",{})).status,503);provider.failFind=false;
});

test("26 authenticated employees behind one proxy socket can poll without sharing a 180-request bucket",async()=>{
 const ids=Array.from({length:26},(_,i)=>"poller_"+i);
 for(const id of ids)await seed(id);
 for(let i=0;i<8;i++){
  const results=await Promise.all(ids.map(id=>http("/me",id)));
  assert.ok(results.every(x=>x.status===200),"26 identities each need independent polling budgets");
 }
});
