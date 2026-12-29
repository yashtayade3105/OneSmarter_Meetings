import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { EmployeePrincipal } from "../../contracts/src/meeting.ts";
import { authorizeMutation } from "../../auth/src/identity.ts";
import { audit, reject, transaction, validateId } from "../../persistence/src/database.ts";
import { admitEmployeeInTransaction, reserveRoomInTransaction } from "../../persistence/src/meeting-repository.ts";
import { expandSchedule, wouldExceedTwo } from "./recurrence.ts";

type Occurrence = {
  occurrence_id:string; series_id:string; host_id:string; title:string; timezone:string;
  starts_at:Date; ends_at:Date; created_at:Date; status:"scheduled"|"cancelled"; live_room_id:string|null;
};
const columns="o.occurrence_id,o.series_id,s.host_id,s.title,s.timezone,o.starts_at,o.ends_at,s.created_at,o.status,o.live_room_id";
function present(r:Occurrence) {
  return {id:r.occurrence_id,seriesId:r.series_id,hostId:r.host_id,title:r.title,timezone:r.timezone,
    startsAt:r.starts_at.toISOString(),endsAt:r.ends_at.toISOString(),status:r.status,roomId:r.live_room_id};
}
async function occurrence(tx:PoolClient, actor:EmployeePrincipal, id:string):Promise<Occurrence> {
  validateId(id);
  const r=await tx.query<Occurrence>(`SELECT ${columns} FROM meeting_occurrences o JOIN meeting_series s USING(organization_id,series_id)
    WHERE o.organization_id=$1 AND o.occurrence_id=$2 AND (s.host_id=$3 OR EXISTS(
      SELECT 1 FROM meeting_invitations i WHERE i.organization_id=o.organization_id AND i.occurrence_id=o.occurrence_id AND i.employee_id=$3))`,
    [actor.organizationId,id,actor.employeeId]);
  return r.rows[0]??reject("ROOM_NOT_FOUND");
}
function hostOnly(actor:EmployeePrincipal, o?:Occurrence) {
  if(actor.role!=="host" || (o && o.host_id!==actor.employeeId)) reject("FORBIDDEN");
}
function available(o:Occurrence) {
  const now=Date.now();
  if(o.status!=="scheduled" || now>=o.ends_at.getTime()) reject("INVALID_ROOM_STATE");
}
export class Scheduler {
  private readonly pool:Pool;
  constructor(pool:Pool){this.pool=pool;}

  async create(session:string, input:unknown) {
    const parsed=expandSchedule(input);
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session);
      hostOnly(a);
      // Revalidate after locking. All schedules use the same org-level lock as admission.
      const {input:i,windows}=expandSchedule(parsed.input);
      for(const w of windows){
        const overlaps=await tx.query<{starts_at:Date;ends_at:Date;host_id:string}>(`SELECT o.starts_at,o.ends_at,s.host_id
          FROM meeting_occurrences o JOIN meeting_series s USING(organization_id,series_id)
          WHERE o.organization_id=$1 AND o.status='scheduled' AND o.starts_at<$2 AND o.ends_at>$3`,
          [a.organizationId,w.endsAt,w.startsAt]);
        if(overlaps.rows.some(row=>row.host_id===a.employeeId)) reject("HOST_SCHEDULE_CONFLICT");
        if(wouldExceedTwo(w,overlaps.rows.map(r=>({startsAt:r.starts_at,endsAt:r.ends_at})))) reject("SCHEDULE_CAPACITY_REACHED");
      }
      const seriesId=randomUUID();
      await tx.query(`INSERT INTO meeting_series(organization_id,series_id,host_id,title,timezone,first_local_start,duration_minutes,frequency,repeat_interval,occurrence_count)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [a.organizationId,seriesId,a.employeeId,i.title,i.timezone,i.localStart,i.durationMinutes,i.recurrence.frequency,i.recurrence.interval,i.recurrence.count]);
      const ids:string[]=[];
      for(const [index,w] of windows.entries()){
        const id=randomUUID();ids.push(id);
        await tx.query("INSERT INTO meeting_occurrences(organization_id,occurrence_id,series_id,occurrence_no,starts_at,ends_at) VALUES($1,$2,$3,$4,$5,$6)",
          [a.organizationId,id,seriesId,index+1,w.startsAt,w.endsAt]);
      }
      await audit(tx,a.organizationId,a.employeeId,"schedule.created",seriesId);
      const occurrences:Occurrence[]=[];for(const id of ids) occurrences.push(await occurrence(tx,a,id));
      return {seriesId,occurrences:occurrences.map(present)};
    });
  }
  async list(session:string, from:Date, to:Date) {
    if(!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from>=to || to.getTime()-from.getTime()>93*86400000) reject("INVALID_REQUEST");
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session);
      const rows=await tx.query<Occurrence>(`SELECT ${columns} FROM meeting_occurrences o JOIN meeting_series s USING(organization_id,series_id)
        WHERE o.organization_id=$1 AND o.starts_at<$2 AND o.ends_at>$3
        AND(s.host_id=$4 OR EXISTS(SELECT 1 FROM meeting_invitations i WHERE i.organization_id=o.organization_id AND i.occurrence_id=o.occurrence_id AND i.employee_id=$4))
        ORDER BY o.starts_at,o.occurrence_id LIMIT 501`,[a.organizationId,to,from,a.employeeId]);
      if(rows.rows.length>500) reject("QUERY_RANGE_TOO_LARGE");
      return rows.rows.map(present);
    });
  }
  /** Host-scoped directory for invitation selection: no email addresses or inactive accounts. */
  async directory(session:string) {
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session);hostOnly(a);
      const r=await tx.query<{employeeId:string;role:"employee"|"host"|"admin"}>(
        'SELECT employee_id AS "employeeId",role FROM employees WHERE organization_id=$1 AND active AND employee_id<>$2 ORDER BY employee_id LIMIT 501',[a.organizationId,a.employeeId]);
      if(r.rows.length>500) reject("QUERY_RANGE_TOO_LARGE");
      return r.rows;
    });
  }
  async get(session:string,id:string) {
    return transaction(this.pool,async tx=>present(await occurrence(tx,await authorizeMutation(tx,session),id)));
  }
  async cancel(session:string,id:string) {
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);
      hostOnly(a,o);
      if(o.status==="cancelled") return present(o);
      if(o.live_room_id) reject("INVALID_ROOM_STATE");
      await tx.query("UPDATE meeting_occurrences SET status='cancelled' WHERE organization_id=$1 AND occurrence_id=$2",[a.organizationId,id]);
      await audit(tx,a.organizationId,a.employeeId,"schedule.cancelled",id);
      return present({...o,status:"cancelled"});
    });
  }
  /** Host-only bounded series view avoids exposing uninvited recurring meetings. */
  async series(session:string,id:string){
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);
      const rows=await tx.query<Occurrence>(`SELECT ${columns} FROM meeting_occurrences o JOIN meeting_series s USING(organization_id,series_id)
        WHERE o.organization_id=$1 AND o.series_id=$2 ORDER BY o.occurrence_no LIMIT 30`,[a.organizationId,o.series_id]);
      return {seriesId:o.series_id,occurrences:rows.rows.map(present)};
    });
  }
  /** Cancel only not-started, unreserved occurrences from the selected session onward.
   * Existing live rooms and historical occurrences are never changed. */
  async cancelRemaining(session:string,id:string){
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);
      const changed=await tx.query<{occurrence_id:string}>(`UPDATE meeting_occurrences SET status='cancelled'
        WHERE organization_id=$1 AND series_id=$2 AND starts_at >= $3 AND starts_at > statement_timestamp()
        AND status='scheduled' AND live_room_id IS NULL RETURNING occurrence_id`,[a.organizationId,o.series_id,o.starts_at]);
      for(const entry of changed.rows)await audit(tx,a.organizationId,a.employeeId,"schedule.cancelled",entry.occurrence_id);
      return {cancelled:changed.rows.length};
    });
  }
  async invite(session:string,id:string,employeeId:string) {
    validateId(employeeId);
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);available(o);
      if(employeeId===a.employeeId) reject("INVALID_REQUEST");
      const employee=await tx.query("SELECT 1 FROM employees WHERE organization_id=$1 AND employee_id=$2 AND active",[a.organizationId,employeeId]);
      if(!employee.rowCount) reject("FORBIDDEN");
      const inserted=await tx.query("INSERT INTO meeting_invitations(organization_id,occurrence_id,employee_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[a.organizationId,id,employeeId]);
      if(inserted.rowCount) await audit(tx,a.organizationId,a.employeeId,"schedule.invited",id);
      return {occurrenceId:id,employeeId,status:"invited"};
    });
  }
  async requestJoin(session:string,id:string) {
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);available(o);
      if(a.employeeId===o.host_id) reject("INVALID_REQUEST");
      if(Date.now()<o.starts_at.getTime()-15*60000) reject("WAITING_ROOM_NOT_OPEN");
      const inserted=await tx.query("INSERT INTO waiting_requests(organization_id,occurrence_id,employee_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[a.organizationId,id,a.employeeId]);
      if(inserted.rowCount) await audit(tx,a.organizationId,a.employeeId,"schedule.join_requested",id);
      const row=await tx.query<{status:string}>("SELECT status FROM waiting_requests WHERE organization_id=$1 AND occurrence_id=$2 AND employee_id=$3",[a.organizationId,id,a.employeeId]);
      return {occurrenceId:id,status:row.rows[0]!.status};
    });
  }
  async waitingList(session:string,id:string) {
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);
      const r=await tx.query<{employeeId:string;status:string;requestedAt:Date}>(`SELECT employee_id AS "employeeId",status,requested_at AS "requestedAt" FROM waiting_requests WHERE organization_id=$1 AND occurrence_id=$2 ORDER BY requested_at LIMIT 500`,
        [a.organizationId,id]);
      return r.rows;
    });
  }
  async decideJoin(session:string,id:string,employeeId:string,decision:"admit"|"reject") {
    validateId(employeeId);
    if(decision!=="admit"&&decision!=="reject") reject("INVALID_REQUEST");
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);available(o);
      const r=await tx.query<{status:string}>("SELECT status FROM waiting_requests WHERE organization_id=$1 AND occurrence_id=$2 AND employee_id=$3",[a.organizationId,id,employeeId]);
      const current=r.rows[0];if(!current) reject("ROOM_NOT_FOUND");
      const next=decision==="admit"?"admitted":"rejected";
      if(current.status===next) return {occurrenceId:id,employeeId,status:next};
      if(current.status!=="pending") reject("INVALID_ROOM_STATE");
      if(decision==="admit"){
        if(!o.live_room_id) reject("MEDIA_NOT_CONFIGURED");
        await admitEmployeeInTransaction(tx,a,o.live_room_id,employeeId);
      }
      await tx.query("UPDATE waiting_requests SET status=$4,decided_at=clock_timestamp() WHERE organization_id=$1 AND occurrence_id=$2 AND employee_id=$3",[a.organizationId,id,employeeId,next]);
      await audit(tx,a.organizationId,a.employeeId,decision==="admit"?"schedule.join_admitted":"schedule.join_rejected",id);
      return {occurrenceId:id,employeeId,status:next};
    });
  }
  /** INTERNAL: later media orchestrator calls this; never expose before a real worker is wired. */
  async reserveOccurrence(session:string,id:string) {
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);hostOnly(a,o);available(o);
      if(Date.now()<o.starts_at.getTime()-15*60000) reject("WAITING_ROOM_NOT_OPEN");
      const roomId=o.live_room_id??randomUUID();
      const room=await reserveRoomInTransaction(tx,a,roomId);
      if(!o.live_room_id){
        await tx.query("UPDATE meeting_occurrences SET live_room_id=$3 WHERE organization_id=$1 AND occurrence_id=$2",[a.organizationId,id,roomId]);
        await audit(tx,a.organizationId,a.employeeId,"schedule.room_reserved",id);
      }
      return room;
    });
  }
  async calendar(session:string,id:string):Promise<string>{
    return transaction(this.pool,async tx=>{
      const a=await authorizeMutation(tx,session),o=await occurrence(tx,a,id);
      const stamp=(d:Date)=>d.toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
      const escape=(s:string)=>s.replace(/\\/g,"\\\\").replace(/;/g,"\\;").replace(/,/g,"\\,").replace(/[\r\n]/g," ");
      const fold=(line:string)=>{
        let out="",current="";
        for(const ch of line){if(Buffer.byteLength(current+ch,"utf8")>75){out+=current+"\r\n";current=" ";}current+=ch;}
        return out+current;
      };
      return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//OneSmarter Connect//Calendar//EN","CALSCALE:GREGORIAN",
        "BEGIN:VEVENT","UID:"+o.occurrence_id+"@onesmarter-connect.invalid","DTSTAMP:"+stamp(o.created_at),
        "DTSTART:"+stamp(o.starts_at),"DTEND:"+stamp(o.ends_at),"SUMMARY:"+escape(o.title),"CLASS:PRIVATE",
        "STATUS:"+(o.status==="cancelled"?"CANCELLED":"CONFIRMED"),"END:VEVENT","END:VCALENDAR"].map(fold).join("\r\n")+"\r\n";
    });
  }
}
