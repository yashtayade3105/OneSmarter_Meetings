import type {Pool} from "pg";
import {authorizeMutation} from "../../auth/src/identity.ts";
import {reject,transaction,validateId} from "../../persistence/src/database.ts";

type Presence={employeeId:string;admittedAt:Date;firstObserved:Date|null;lastObserved:Date|null;samples:number};
type ReportRow={id:string;title:string;startsAt:Date;endsAt:Date;status:string;roomStatus:string|null;hostId:string;roomId:string|null};
/** Reporting deliberately never estimates duration from polling or grants. */
export class ReportService {
 constructor(private readonly pool:Pool){}
 async attendance(session:string,id:string){
  validateId(id);
  return transaction(this.pool,async tx=>{
   const a=await authorizeMutation(tx,session);
   const row=(await tx.query<ReportRow>(`SELECT o.occurrence_id AS id,s.title,o.starts_at AS "startsAt",o.ends_at AS "endsAt",o.status,r.status AS "roomStatus",
      s.host_id AS "hostId",o.live_room_id AS "roomId" FROM meeting_occurrences o JOIN meeting_series s USING(organization_id,series_id)
      LEFT JOIN rooms r ON r.organization_id=o.organization_id AND r.room_id=o.live_room_id
      WHERE o.organization_id=$1 AND o.occurrence_id=$2 AND ($3='admin' OR s.host_id=$4)`,[a.organizationId,id,a.role,a.employeeId])).rows[0];
   if(!row)reject("ROOM_NOT_FOUND");
   if(a.role!=="admin"&&(a.role!=="host"||a.employeeId!==row.hostId))reject("FORBIDDEN");
   const invited=(await tx.query<{count:number}>(`SELECT count(*)::int AS count FROM meeting_invitations WHERE organization_id=$1 AND occurrence_id=$2`,[a.organizationId,id])).rows[0]!.count;
   const presence=(await tx.query<Presence>(`SELECT p.employee_id AS "employeeId",p.admitted_at AS "admittedAt",m.first_observed_at AS "firstObserved",m.last_observed_at AS "lastObserved",coalesce(m.observation_count,0) AS samples
       FROM participants p LEFT JOIN media_presence m USING(organization_id,room_id,employee_id)
       WHERE p.organization_id=$1 AND p.room_id=$2 ORDER BY p.seat_no`,[a.organizationId,row.roomId])).rows;
   return {id:row.id,title:row.title,startsAt:row.startsAt,endsAt:row.endsAt,status:row.status,roomStatus:row.roomStatus,hostId:row.hostId,invited,admitted:presence.length,observed:presence.filter(p=>p.samples>0).length,presence};
  });
 }
 async analytics(session:string,from:Date,to:Date){
  const span=+to-+from;if(!Number.isFinite(span)||span<=0||span>31*86400000)reject("QUERY_RANGE_TOO_LARGE");
  return transaction(this.pool,async tx=>{
   const a=await authorizeMutation(tx,session);if(a.role!=="admin")reject("FORBIDDEN");
   const result=await tx.query<{total:number;scheduled:number;cancelled:number;roomsStarted:number;admitted:number;observed:number}>(`
     WITH scope AS (SELECT o.live_room_id,o.status FROM meeting_occurrences o WHERE o.organization_id=$1 AND o.starts_at >= $2 AND o.starts_at < $3),
     rooms_in_scope AS (SELECT r.room_id FROM rooms r JOIN scope s ON s.live_room_id=r.room_id WHERE r.organization_id=$1 AND r.status IN ('active','ending','ended') AND EXISTS(SELECT 1 FROM audit_events ae WHERE ae.organization_id=r.organization_id AND ae.room_id=r.room_id AND ae.action='room.media_started'))
     SELECT (SELECT count(*)::int FROM scope) AS total,
       (SELECT count(*)::int FROM scope WHERE status='scheduled') AS scheduled,
       (SELECT count(*)::int FROM scope WHERE status='cancelled') AS cancelled,
       (SELECT count(*)::int FROM rooms_in_scope) AS "roomsStarted",
       (SELECT count(*)::int FROM participants p JOIN rooms_in_scope r USING(room_id) WHERE p.organization_id=$1) AS admitted,
       (SELECT count(*)::int FROM media_presence p JOIN rooms_in_scope r USING(room_id) WHERE p.organization_id=$1) AS observed`,[a.organizationId,from,to]);
   return {from:from.toISOString(),to:to.toISOString(),...result.rows[0]!};
  });
 }
}
