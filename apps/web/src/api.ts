export type Principal={organizationId:string;employeeId:string;role:"host"|"employee"|"admin"};
export type Meeting={id:string;seriesId:string;hostId:string;title:string;timezone:string;startsAt:string;endsAt:string;status:"scheduled"|"cancelled";roomId:string|null};
export type Employee={employeeId:string;role:"employee"|"host"|"admin"};
export type Waiting={employeeId:string;status:"pending"|"admitted"|"rejected";requestedAt:string};
export type MediaState={state:"not_started"|"starting"|"active"|"ending"|"ended";canJoin:boolean;host:boolean;startsAt:string;endsAt:string};
export type JoinCredential={url:string;token:string;expiresIn:number};
export type Health={status:string;stage:string;media:string};
export type Schedule={title:string;localStart:string;timezone:string;durationMinutes:number;recurrence:{frequency:"once"|"daily"|"weekly";interval:number;count:number}};
const messages:Record<string,string>={UNAUTHORIZED:"Your session has expired or the code is invalid.",FORBIDDEN:"You do not have permission to perform this action.",ROOM_NOT_FOUND:"This meeting is unavailable or you are not invited.",SCHEDULE_CAPACITY_REACHED:"Both meeting slots are already reserved for this time. Choose another time.",HOST_SCHEDULE_CONFLICT:"You already have a meeting during this time.",INVALID_REQUEST:"Check the information you entered and try again.",INVALID_LOCAL_TIME:"Choose a valid local date and time.",AMBIGUOUS_OR_NONEXISTENT_LOCAL_TIME:"This local time is ambiguous. Choose a different time.",SCHEDULE_OUT_OF_RANGE:"Choose a future time within the next 366 days.",WAITING_ROOM_NOT_OPEN:"The waiting room opens 15 minutes before the meeting.",INVALID_ROOM_STATE:"This action is not available for the meeting's current state.",MEDIA_NOT_CONFIGURED:"Live calling is not configured yet. No video connection has been started.",MEDIA_PROVIDER_UNAVAILABLE:"The media server did not respond. Retry; your reserved room slot is protected.",MEDIA_ROOM_UNAVAILABLE:"The reserved media room is unavailable. Ask the host to end the room and schedule a new meeting.",AUTH_DELIVERY_NOT_CONFIGURED:"Company email delivery is not configured yet. Ask your administrator.",RATE_LIMITED:"Too many requests. Wait a minute and try again.",ORIGIN_REJECTED:"The workspace origin is not authorized. Contact your administrator.",QUERY_RANGE_TOO_LARGE:"Too many meetings to display. Select a smaller date range."};
export class ApiError extends Error{constructor(public readonly status:number, public readonly code:string){super(messages[code]??"The service could not complete this request. Try again.");}}
async function request<T>(path:string,body?:unknown,signal?:AbortSignal):Promise<T>{
  const options:RequestInit={credentials:"same-origin",cache:"no-store",headers:{"Accept":"application/json"}};
  if(signal)options.signal=signal;
  if(body!==undefined){options.method="POST";options.headers={"Accept":"application/json","Content-Type":"application/json","X-OneSmarter-CSRF":"1"};options.body=JSON.stringify(body);}
  let r:Response;
  try{r=await fetch("/v1"+path,options);}catch(e){if(e instanceof DOMException&&e.name==="AbortError")throw e;throw new Error("Unable to connect to the workspace. Check your connection and retry.");}
  if(!r.ok){const data=await r.json().catch(()=>null);throw new ApiError(r.status,typeof data?.error?.code==="string"?data.error.code:"UNKNOWN");}
  return await r.json() as T;
}
const occurrence=(id:string)=>"/occurrences/"+encodeURIComponent(id);
export const api={
  health:(s?:AbortSignal)=>request<Health>("/health",undefined,s),
  me:(s?:AbortSignal)=>request<Principal>("/me",undefined,s),
  requestLogin:(organizationId:string,email:string)=>request<{accepted:true}>("/auth/email/request",{organizationId,email}),
  redeem:(token:string)=>request<{authenticated:true}>("/auth/email/redeem",{token}),
  logout:()=>request<{authenticated:false}>("/auth/logout",{}),
  list:(from:Date,to:Date,s?:AbortSignal)=>request<Meeting[]>("/meetings?"+new URLSearchParams({from:from.toISOString(),to:to.toISOString()}),undefined,s),
  get:(id:string,s?:AbortSignal)=>request<Meeting>(occurrence(id),undefined,s),
  create:(value:Schedule)=>request<{seriesId:string;occurrences:Meeting[]}>("/meetings",value),
  cancel:(id:string)=>request<Meeting>(occurrence(id)+"/cancel",{}),
  directory:(s?:AbortSignal)=>request<Employee[]>("/directory",undefined,s),
  invite:(id:string,employeeId:string)=>request(occurrence(id)+"/invitations",{employeeId}),
  join:(id:string)=>request<{status:string}>(occurrence(id)+"/waiting-room",{}),
  waiting:(id:string,s?:AbortSignal)=>request<Waiting[]>(occurrence(id)+"/waiting-room",undefined,s),
  decide:(id:string,employeeId:string,decision:"admit"|"reject")=>request(occurrence(id)+"/waiting-room/"+encodeURIComponent(employeeId)+"/decision",{decision}),
  mediaStatus:(id:string,s?:AbortSignal)=>request<MediaState>(occurrence(id)+"/media/status",undefined,s),
  mediaStart:(id:string)=>request<{state:"active"}>(occurrence(id)+"/media/start",{}),
  mediaToken:(id:string,s?:AbortSignal)=>request<JoinCredential>(occurrence(id)+"/media/token",{},s),
  mediaEnd:(id:string)=>request<{state:"ended"}>(occurrence(id)+"/media/end",{}),
  calendar:(id:string)=>"/v1"+occurrence(id)+"/calendar.ics",
};
export const errorMessage=(e:unknown)=>e instanceof Error?e.message:"Something went wrong. Please retry.";
export const nameOf=(id:string)=>id.replace(/[_-]+/g," ").replace(/\b\w/g,x=>x.toUpperCase());
