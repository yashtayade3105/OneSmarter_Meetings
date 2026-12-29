export const zone="Asia/Kolkata";
export function parts(date:Date){const p=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);return Object.fromEntries(p.map(x=>[x.type,x.value])) as Record<string,string>;}
export const dayKey=(date:Date)=>{const p=parts(date);return p.year+"-"+p.month+"-"+p.day;};
export const fullDate=(date:Date)=>new Intl.DateTimeFormat("en-IN",{timeZone:zone,weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(date);
export const dayLabel=(date:Date)=>new Intl.DateTimeFormat("en-IN",{timeZone:zone,weekday:"short",day:"numeric",month:"short"}).format(date);
export const timeLabel=(date:Date)=>new Intl.DateTimeFormat("en-IN",{timeZone:zone,hour:"numeric",minute:"2-digit",hour12:true}).format(date);
export const startOf=(key:string)=>new Date(key+"T00:00:00+05:30");
export const addDays=(date:Date,n:number)=>new Date(+date+n*86400000);
export function localDefault(){const d=new Date(Math.ceil((Date.now()+30*60000)/1800000)*1800000);const f=new Intl.DateTimeFormat("en-GB",{timeZone:zone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(d);return dayKey(d)+"T"+f;}
export function monthBounds(month:string){const [y,m]=month.split("-").map(Number);if(!y||!m)throw Error("Invalid month");const from=startOf(month+"-01");const next=new Date(Date.UTC(y,m,1));const to=startOf(next.toISOString().slice(0,10));return {from,to};}
export function shiftMonth(month:string,delta:number){const [y,m]=month.split("-").map(Number);return new Date(Date.UTC(y!,m!-1+delta,1)).toISOString().slice(0,7);}
export function calendarDays(month:string){const {from,to}=monthBounds(month);const start=addDays(from,-((new Date(month+"-01T00:00:00Z").getUTCDay()+6)%7)); // calendar weekday in IST, Monday first
 const cells=Array.from({length:42},(_,i)=>{const date=addDays(start,i);const key=dayKey(date);return {key,date,inside:date>=from&&date<to};});return cells;}
