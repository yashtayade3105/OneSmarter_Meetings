import type {Pool,PoolClient} from "pg";
import type {EmployeePrincipal} from "../../contracts/src/meeting.ts";
import {authorizeMutation,tokenDigest} from "../../auth/src/identity.ts";
import {audit,lockOrganization,reject,transaction,validateId} from "../../persistence/src/database.ts";
import {Scheduler} from "../../scheduling/src/scheduler.ts";
import {participantIdentity,roomName,ROOM_CAPACITY,TOKEN_TTL_SECONDS} from "./provider.ts";
import type {MediaProvider,ProviderRoom} from "./provider.ts";

type Row={id:string;roomId:string|null;hostId:string;status:"scheduled"|"cancelled";roomStatus:"starting"|"active"|"ending"|"ended"|null;startsAt:Date;endsAt:Date};
type State={state:"not_started"|"starting"|"active"|"ending"|"ended";canJoin:boolean;host:boolean;startsAt:string;endsAt:string};
async function occurrence(tx:PoolClient,a:EmployeePrincipal,id:string):Promise<Row>{
  validateId(id);
  const r=await tx.query<Row>(`SELECT o.occurrence_id AS id,o.live_room_id AS "roomId",s.host_id AS "hostId",o.status,r.status AS "roomStatus",o.starts_at AS "startsAt",o.ends_at AS "endsAt"
    FROM meeting_occurrences o JOIN meeting_series s USING(organization_id,series_id)
    LEFT JOIN rooms r ON r.organization_id=o.organization_id AND r.room_id=o.live_room_id
    WHERE o.organization_id=$1 AND o.occurrence_id=$2 AND(s.host_id=$3 OR EXISTS(SELECT 1 FROM meeting_invitations i WHERE i.organization_id=o.organization_id AND i.occurrence_id=o.occurrence_id AND i.employee_id=$3))`,[a.organizationId,id,a.employeeId]);
  return r.rows[0]??reject("ROOM_NOT_FOUND");
}
function hostOnly(a:EmployeePrincipal,o:Row){if(a.role!=="host"||a.employeeId!==o.hostId)reject("FORBIDDEN");}
function within(o:Row){return o.status==="scheduled"&&Date.now()>=+o.startsAt-15*60000&&Date.now()<+o.endsAt;}
function checkRoom(room:ProviderRoom|null,name:string){if(!room||room.name!==name||room.maxParticipants!==ROOM_CAPACITY)reject("MEDIA_ROOM_UNAVAILABLE");}
async function hasSeat(tx:PoolClient,a:EmployeePrincipal,o:Row){if(!o.roomId||o.roomStatus!=="active"||!within(o))return false;
 const r=await tx.query("SELECT 1 FROM participants WHERE organization_id=$1 AND room_id=$2 AND employee_id=$3",[a.organizationId,o.roomId,a.employeeId]);return r.rowCount===1;}
/** Durable DB reservation -> validated provider creation -> activate -> seat-scoped tokens.
 * A failed/ambiguous provider call retains the reserved DB slot. Never optimistically release.
 */
export class MediaCoordinator{
 private readonly scheduler:Scheduler;
 private readonly pool:Pool;
 readonly provider:MediaProvider;
 constructor(pool:Pool,provider:MediaProvider){this.pool=pool;this.provider=provider;this.scheduler=new Scheduler(pool);}
 async status(session:string,id:string):Promise<State>{return transaction(this.pool,async tx=>{
  const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);
  return {state:o.roomStatus??"not_started",canJoin:await hasSeat(tx,a,o),host:a.role==="host"&&a.employeeId===o.hostId,startsAt:o.startsAt.toISOString(),endsAt:o.endsAt.toISOString()};
 });}
 async start(session:string,id:string){
  // First commit the slot; if the SFU cannot respond, the slot remains starting for safe retry.
  await this.scheduler.reserveOccurrence(session,id);
  return transaction(this.pool,async tx=>{
   const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);
   if(!within(o)||!o.roomId||!["starting","active"].includes(o.roomStatus??""))reject("INVALID_ROOM_STATE");
   const name=roomName(a.organizationId,o.roomId);
   let existing=await this.provider.find(name);
   if(o.roomStatus==="active"){checkRoom(existing,name);return {state:"active" as const};}
   if(!existing)existing=await this.provider.create(name);
   checkRoom(existing,name);
   // No external API, failed/expired schedule, or inactive role can be marked active by the browser.
   if(!within(o))reject("INVALID_ROOM_STATE");
   await tx.query("UPDATE rooms SET status='active',updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2",[a.organizationId,o.roomId]);
   await audit(tx,a.organizationId,a.employeeId,"room.media_started",o.roomId,o.roomId);
   return {state:"active" as const};
  });
 }
 async joinToken(session:string,id:string){return transaction(this.pool,async tx=>{
  const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);
  if(!within(o)||o.roomStatus!=="active"||!o.roomId)reject("INVALID_ROOM_STATE");
  if(!await hasSeat(tx,a,o))reject("FORBIDDEN");
  const name=roomName(a.organizationId,o.roomId);checkRoom(await this.provider.find(name),name);
  const digest=tokenDigest(session);
  const sr=await tx.query<{expires_at:Date}>("SELECT expires_at FROM sessions WHERE token_digest=$1 AND revoked_at IS NULL",[digest]);
  const sessionExpires=sr.rows[0]?.expires_at;if(!sessionExpires)reject("UNAUTHORIZED");
  const ttl=Math.min(TOKEN_TTL_SECONDS,Math.floor((Math.min(+o.endsAt,+sessionExpires)-Date.now())/1000));if(ttl<1)reject("INVALID_ROOM_STATE");
  const identity=participantIdentity(a.organizationId,a.employeeId);
  const token=await this.provider.token(name,identity,a.employeeId.replace(/[_-]+/g," ").slice(0,100),ttl);
  await tx.query(`INSERT INTO media_access(organization_id,room_id,employee_id,session_digest) VALUES($1,$2,$3,$4)
    ON CONFLICT(organization_id,room_id,employee_id) DO UPDATE SET session_digest=EXCLUDED.session_digest,issued_at=clock_timestamp()`,[a.organizationId,o.roomId,a.employeeId,digest]);
  return {url:this.provider.publicUrl,token,expiresIn:ttl};
 });}
 /** Only the verified room host may mute a currently connected admitted employee.
  * Never send an unmute grant/command; the employee can subsequently unmute themselves. */
 async mute(session:string,id:string,identity:string){return transaction(this.pool,async tx=>{
  if(!/^employee_[a-f0-9]{40}$/.test(identity))reject("INVALID_REQUEST");
  const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);
  if(!within(o)||o.roomStatus!=="active"||!o.roomId||!await hasSeat(tx,a,o))reject("INVALID_ROOM_STATE");
  const seats=await tx.query<{employee_id:string}>(`SELECT p.employee_id FROM participants p JOIN employees e USING(organization_id,employee_id)
     WHERE p.organization_id=$1 AND p.room_id=$2 AND p.role='employee' AND e.active`,[a.organizationId,o.roomId]);
  const target=seats.rows.find(p=>participantIdentity(a.organizationId,p.employee_id)===identity);
  if(!target)reject("FORBIDDEN");
  const name=roomName(a.organizationId,o.roomId);checkRoom(await this.provider.find(name),name);
  if(!(await this.provider.participants(name)).includes(identity))reject("MEDIA_ROOM_UNAVAILABLE");
  if(!this.provider.muteMicrophone)reject("MEDIA_NOT_CONFIGURED");
  const status=await this.provider.muteMicrophone(name,identity);
  if(status==="muted")await audit(tx,a.organizationId,a.employeeId,"room.microphone_muted",target.employee_id,o.roomId);
  return {status};
 });}
 async end(session:string,id:string){
  // Commit ending BEFORE touching the provider so no further join credentials can be minted.
  const work=await transaction(this.pool,async tx=>{
   const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);
   if(!o.roomId)reject("INVALID_ROOM_STATE");
   if(o.roomStatus!=="ending"&&o.roomStatus!=="ended"){
    await tx.query("UPDATE rooms SET status='ending',updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2",[a.organizationId,o.roomId]);
    await audit(tx,a.organizationId,a.employeeId,"room.end_requested",o.roomId,o.roomId);
   }
   return {org:a.organizationId,id:o.roomId};
  });
  await this.finish(work.org,work.id);return {state:"ended" as const};
 }
 private async finish(org:string,id:string){await transaction(this.pool,async tx=>{
  await lockOrganization(tx,org);
  const r=await tx.query<{status:string;host_id:string}>("SELECT status,host_id FROM rooms WHERE organization_id=$1 AND room_id=$2",[org,id]);
  const row=r.rows[0];if(!row||row.status==="ended")return;if(row.status!=="ending")reject("INVALID_ROOM_STATE");
  const name=roomName(org,id);if(await this.provider.find(name))await this.provider.remove(name);
  if(await this.provider.find(name))reject("MEDIA_PROVIDER_UNAVAILABLE");
  await tx.query("UPDATE rooms SET status='ended',updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2",[org,id]);
  await audit(tx,org,row.host_id,"room.media_ended",id,id);
 });}
 /** Periodic single-node reconciliation. Short transactions; provider operations bounded to 4s each.
  * Also evicts live media identities when their last grant's employee/session is no longer valid.
  */
 async reconcile(){
  const targets=await this.pool.query<{organization_id:string;room_id:string}>(`SELECT r.organization_id,r.room_id FROM rooms r JOIN meeting_occurrences o ON o.organization_id=r.organization_id AND o.live_room_id=r.room_id
    WHERE r.status IN ('starting','active','ending') ORDER BY r.updated_at LIMIT 100`);
  let failures=0;
  for(const t of targets.rows){try{
   const pending=await transaction(this.pool,async tx=>{
    await lockOrganization(tx,t.organization_id);
    const q=await tx.query<{status:string;host_id:string;ends_at:Date;active:boolean;role:string}>(`SELECT r.status,r.host_id,o.ends_at,e.active,e.role FROM rooms r JOIN meeting_occurrences o ON o.organization_id=r.organization_id AND o.live_room_id=r.room_id JOIN employees e ON e.organization_id=r.organization_id AND e.employee_id=r.host_id WHERE r.organization_id=$1 AND r.room_id=$2`,[t.organization_id,t.room_id]);
    const r=q.rows[0];if(!r||r.status==="ended")return false;
    if(r.status==="ending")return true;
    if(!r.active||r.role!=="host"||+r.ends_at<=Date.now()){
     await tx.query("UPDATE rooms SET status='ending',updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2",[t.organization_id,t.room_id]);await audit(tx,t.organization_id,r.host_id,"room.end_requested",t.room_id,t.room_id);return true;
    }
    if(r.status!=="active")return false;
    const name=roomName(t.organization_id,t.room_id);
    const actual=await this.provider.find(name);
    if(!actual||actual.name!==name||actual.maxParticipants!==ROOM_CAPACITY){
     // No verified active SFU room to resume. Retire it; never recreate an already-active identity.
     await tx.query("UPDATE rooms SET status='ending',updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2",[t.organization_id,t.room_id]);return true;
    }
    const allowed=await tx.query<{employee_id:string}>(`SELECT m.employee_id FROM media_access m JOIN employees e USING(organization_id,employee_id) JOIN sessions s ON s.token_digest=m.session_digest AND s.organization_id=m.organization_id AND s.employee_id=m.employee_id JOIN organizations org ON org.id=m.organization_id
      WHERE m.organization_id=$1 AND m.room_id=$2 AND e.active AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.assurance='mfa' OR (s.assurance='email' AND org.email_login_enabled AND e.role='employee'))`,[t.organization_id,t.room_id]);
    const identities=new Set(allowed.rows.map(a=>participantIdentity(t.organization_id,a.employee_id)));
    const observed=new Set(await this.provider.participants(name));
    const employeeIds=allowed.rows.filter(a=>observed.has(participantIdentity(t.organization_id,a.employee_id))).map(a=>a.employee_id);
    if(employeeIds.length)await tx.query(`INSERT INTO media_presence(organization_id,room_id,employee_id,first_observed_at,last_observed_at,observation_count)
       SELECT $1,$2,employee_id,statement_timestamp(),statement_timestamp(),1 FROM unnest($3::text[]) employee_id
       ON CONFLICT (organization_id,room_id,employee_id) DO UPDATE SET
         last_observed_at=GREATEST(media_presence.last_observed_at,EXCLUDED.last_observed_at),
         observation_count=LEAST(media_presence.observation_count::bigint+1,2147483647)::int`,[t.organization_id,t.room_id,employeeIds]);
    const unauthorized=[...observed].filter(identity=>!identities.has(identity));
    await Promise.all(unauthorized.map(identity=>this.provider.disconnect(name,identity)));
    await tx.query("UPDATE rooms SET updated_at=clock_timestamp() WHERE organization_id=$1 AND room_id=$2",[t.organization_id,t.room_id]);
    return false;
   });
   if(pending)await this.finish(t.organization_id,t.room_id);
  }catch{failures++;}}
  return {checked:targets.rows.length,failures};
 }
}
