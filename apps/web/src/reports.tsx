import {useEffect,useRef,useState} from "react";
import {BarChart3,CalendarDays,CheckCircle2,Download,RefreshCw,UsersRound,Video} from "lucide-react";
import type {Meeting} from "./api";
import {errorMessage,nameOf} from "./api";
import {dayKey,startOf,addDays,dayLabel,timeLabel} from "./dates";
import "./reports.css";

type Presence={employeeId:string;admittedAt:string;firstObserved:string|null;lastObserved:string|null;samples:number};
type Attendance={title:string;invited:number;admitted:number;observed:number;presence:Presence[]};
type Analytics={from:string;to:string;total:number;scheduled:number;cancelled:number;roomsStarted:number;admitted:number;observed:number};
async function call<T>(path:string,signal?:AbortSignal,post=false):Promise<T>{
 const res=await fetch("/v1"+path,{credentials:"same-origin",cache:"no-store",...(signal?{signal}:{}),...(post?{method:"POST",headers:{"Content-Type":"application/json","X-OneSmarter-CSRF":"1"},body:"{}"}:{})});
 if(!res.ok)throw new Error(res.status===401?"Your session expired. Sign in again.":res.status===403||res.status===404?"You do not have access to this report.":res.status===429?"Too many requests. Try again shortly.":"Unable to load this data. Try again.");
 return res.json() as Promise<T>;
}
const base=(id:string)=>"/occurrences/"+encodeURIComponent(id);
const time=(value:string|null)=>value?dayLabel(new Date(value))+" · "+timeLabel(new Date(value)):"Not observed";
function Alert({text}:{text:string}){return <p className="report-error" role="alert">{text}</p>;}
function csvField(value:string|number){let s=String(value);if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function exportAttendance(data:Attendance){
 const rows=[["Employee ID","Admitted at (UTC)","First observed (UTC)","Last observed (UTC)","Provider samples"],...data.presence.map(p=>[p.employeeId,p.admittedAt,p.firstObserved??"",p.lastObserved??"",p.samples])];
 const url=URL.createObjectURL(new Blob([rows.map(r=>r.map(csvField).join(",")).join("\r\n")+"\r\n"],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download="meeting-attendance.csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function AttendanceReport({meetingId}:{meetingId:string}){
 const [open,setOpen]=useState(false),[version,setVersion]=useState(0),[data,setData]=useState<Attendance|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false);
 useEffect(()=>{if(!open){setData(null);return;}const c=new AbortController();setLoading(true);setError("");setData(null);call<Attendance>(base(meetingId)+"/attendance",c.signal).then(d=>{if(!c.signal.aborted)setData(d);}).catch(e=>{if(!c.signal.aborted)setError(errorMessage(e));}).finally(()=>{if(!c.signal.aborted)setLoading(false);});return()=>c.abort();},[open,meetingId,version]);
 return <section className="detail-section"><div className="section-title"><h3>Attendance report</h3><button className="link" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?"Hide report":"View report"}</button></div>
 {open&&<div className="report-content"><p className="muted">Admitted seats are not attendance. Presence shows periodic media-server observations, not exact join or leave times.</p>{loading&&<p role="status">Loading report…</p>}{error&&<Alert text={error}/>}
 {data&&<><div className="report-metrics">{[["Invited guests",data.invited],["Admitted seats",data.admitted],["Observed",data.observed]].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div><div className="row wrap"><button className="button secondary small" onClick={()=>setVersion(v=>v+1)}><RefreshCw size={15}/>Refresh report</button><button className="button secondary small" disabled={!data.presence.length} onClick={()=>exportAttendance(data)}><Download size={15}/>CSV report</button></div>
 {data.presence.length?<div className="report-table-wrap"><table className="report-table"><thead><tr><th>Employee</th><th>First observed</th><th>Last observed</th><th>Samples</th></tr></thead><tbody>{data.presence.map(p=><tr key={p.employeeId}><th>{nameOf(p.employeeId)}</th><td>{time(p.firstObserved)}</td><td>{time(p.lastObserved)}</td><td>{p.samples}</td></tr>)}</tbody></table></div>:<p className="muted">No seats admitted yet.</p>}</>}
 {error&&<button className="link" onClick={()=>setVersion(v=>v+1)}>Retry report</button>}</div>}</section>;
}
export function SeriesManager({meeting,onChanged}:{meeting:Meeting;onChanged:()=>void}){
 const [open,setOpen]=useState(false),[series,setSeries]=useState<Meeting[]|null>(null),[error,setError]=useState(""),[version,setVersion]=useState(0),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[result,setResult]=useState("");
 const pending=useRef(false);
 useEffect(()=>{if(!open)return;const controller=new AbortController();setSeries(null);setError("");call<{occurrences:Meeting[]}>(base(meeting.id)+"/series",controller.signal).then(r=>{if(!controller.signal.aborted)setSeries(r.occurrences);}).catch(e=>{if(!controller.signal.aborted)setError(errorMessage(e));});return()=>controller.abort();},[meeting.id,open,version]);
 const eligible=series?.filter(m=>m.status==="scheduled"&&!m.roomId&&+new Date(m.startsAt)>=+new Date(meeting.startsAt)&&+new Date(m.startsAt)>Date.now())??[];
 async function cancel(){if(pending.current)return;pending.current=true;setBusy(true);setError("");try{const r=await call<{cancelled:number}>(base(meeting.id)+"/series/cancel-remaining",undefined,true);setResult(r.cancelled+" future occurrence(s) cancelled.");setVersion(v=>v+1);setConfirm(false);onChanged();}catch(e){setError(errorMessage(e));}finally{pending.current=false;setBusy(false);}}
 return <section className="detail-section"><div className="section-title"><h3>Meeting series</h3><button className="link" aria-expanded={open} onClick={()=>{setOpen(v=>!v);setConfirm(false);}}>{open?"Hide series":"Manage series"}</button></div>{open&&<div className="report-content">
 {error&&<Alert text={error}/>} {!series&&!error&&<p role="status">Loading series…</p>}{result&&<p role="status">{result}</p>}
 {series&&<><p className="muted">{series.length===1?"This is a one-time meeting.":series.length+" scheduled occurrences in this series."}</p><div className="series-items">{series.map(m=><div key={m.id}><CalendarDays size={16}/><span>{dayLabel(new Date(m.startsAt))} · {timeLabel(new Date(m.startsAt))} IST{m.id===meeting.id?" (selected)":""}</span><b>{m.status==="cancelled"?"Cancelled":m.roomId?"Room reserved":+new Date(m.startsAt)<=Date.now()?"Past / started":"Scheduled"}</b></div>)}</div>{series.length>1&&eligible.length>0&&(confirm?<div className="report-confirm"><p>Cancel the selected and all later unreserved future occurrences? Existing live rooms and historical meetings will not change.</p><div className="row wrap"><button className="button secondary small" disabled={busy} onClick={()=>setConfirm(false)}>Keep series</button><button className="button primary small" disabled={busy} onClick={()=>void cancel()}>{busy?"Cancelling…":"Confirm series cancellation"}</button></div></div>:<button className="button secondary small" onClick={()=>setConfirm(true)}>Cancel remaining future occurrences</button>)}</>}
 {error&&<button className="link" onClick={()=>setVersion(v=>v+1)}>Retry series</button>}</div>}</section>;
}

export function AdminAnalytics(){
 const [from,setFrom]=useState(()=>dayKey(addDays(new Date(),-6))),[to,setTo]=useState(()=>dayKey(new Date())),[data,setData]=useState<Analytics|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false);
 const req=useRef<AbortController|null>(null);useEffect(()=>()=>req.current?.abort(),[]);
 async function load(e:React.FormEvent){e.preventDefault();req.current?.abort();setData(null);setError("");const begin=startOf(from),end=addDays(startOf(to),1);if(!Number.isFinite(+begin)||!Number.isFinite(+end)||+end<=+begin||+end-+begin>31*86400000){setError("Choose an inclusive date range of 1–31 days.");return;}const c=new AbortController();req.current=c;setLoading(true);try{const query=new URLSearchParams({from:begin.toISOString(),to:end.toISOString()});const d=await call<Analytics>("/admin/analytics?"+query,c.signal);if(!c.signal.aborted)setData(d);}catch(e){if(!c.signal.aborted)setError(errorMessage(e));}finally{if(!c.signal.aborted)setLoading(false);}}
 const stats=data?[{label:"All occurrences",count:data.total,desc:"Within the selected start-date range",Icon:CalendarDays},{label:"Scheduled",count:data.scheduled,desc:"Not cancelled (including past sessions)",Icon:CheckCircle2},{label:"Cancelled",count:data.cancelled,desc:"Cancelled occurrences",Icon:CalendarDays},{label:"Rooms started",count:data.roomsStarted,desc:"Confirmed provider creation",Icon:Video},{label:"Admitted seats",count:data.admitted,desc:"Across started rooms",Icon:UsersRound},{label:"Observed attendance",count:data.observed,desc:"Distinct employee-room presence samples",Icon:BarChart3}]:[];
 return <><div className="page-heading"><div><h1>Admin analytics</h1><p>Review organization-level meeting activity. All dates use IST.</p></div></div><section className="panel reports-admin"><form className="reports-range" onSubmit={load}><label>From date<input type="date" required value={from} onChange={e=>setFrom(e.target.value)}/></label><label>Through date<input type="date" required value={to} onChange={e=>setTo(e.target.value)}/></label><button className="button primary" type="submit" disabled={loading}><BarChart3 size={18}/>{loading?"Loading…":"Generate analytics"}</button></form>{error&&<Alert text={error}/>}</section>
 {data&&<><p className="muted reports-period">Report: {dayKey(new Date(data.from))} through {dayKey(addDays(new Date(data.to),-1))}</p><div className="reports-admin-grid">{stats.map(({label,count,desc,Icon})=><section key={label} className="panel report-stat"><Icon size={22}/><small>{label}</small><strong>{count}</strong><p>{desc}</p></section>)}</div><section className="panel"><h2>How attendance is measured</h2><p className="muted">Presence counts authenticated identities observed on the media server during periodic reconciliation. A participant can attend briefly between observations without appearing here. No recording or chat content is included.</p></section></>}</>;
}
