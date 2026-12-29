import { DateTime, IANAZone } from "luxon";
import { z } from "zod";
import { reject } from "../../persistence/src/database.ts";

export const scheduleInput = z.strictObject({
  title: z.string().trim().min(1).max(100).refine(s=>!/[\x00-\x1f\x7f]/.test(s)),
  localStart: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  timezone: z.string().min(1).max(100).refine(s=>IANAZone.isValidZone(s)),
  durationMinutes: z.number().int().min(5).max(480),
  recurrence: z.strictObject({
    frequency: z.enum(["once","daily","weekly"]),
    interval: z.number().int().min(1).max(4),
    count: z.number().int().min(1).max(30),
  }).refine(r=>r.frequency!=="once" || (r.interval===1 && r.count===1)),
});
export type ScheduleInput = z.infer<typeof scheduleInput>;
export type Window = { startsAt: Date; endsAt: Date };
const FORMAT = "yyyy-MM-dd'T'HH:mm";

export function expandSchedule(raw: unknown, now = new Date()): { input: ScheduleInput; windows: Window[] } {
  const parsed=scheduleInput.safeParse(raw);
  if(!parsed.success) reject("INVALID_REQUEST");
  const input=parsed.data;
  const {frequency,interval,count}=input.recurrence;
  // Calendar arithmetic on a UTC wall-clock template; re-resolve every occurrence
  // in the original IANA zone, rejecting gaps and ambiguous repeated wall times.
  const wall=DateTime.fromFormat(input.localStart,FORMAT,{zone:"UTC"});
  if(!wall.isValid || wall.toFormat(FORMAT)!==input.localStart) reject("INVALID_LOCAL_TIME");
  const step=frequency==="weekly"?7*interval:interval;
  const windows=Array.from({length:count},(_,i)=>{
    const local=wall.plus({days:i*step}).toFormat(FORMAT);
    const zoned=DateTime.fromFormat(local,FORMAT,{zone:input.timezone});
    if(!zoned.isValid || zoned.toFormat(FORMAT)!==local || zoned.getPossibleOffsets().length!==1) reject("AMBIGUOUS_OR_NONEXISTENT_LOCAL_TIME");
    return {startsAt:zoned.toUTC().toJSDate(),endsAt:zoned.plus({minutes:input.durationMinutes}).toUTC().toJSDate()};
  });
  if(windows[0]!.startsAt<=now || windows.at(-1)!.endsAt.getTime()>now.getTime()+366*86400000) reject("SCHEDULE_OUT_OF_RANGE");
  return {input,windows};
}

/** Half-open intervals. Disjoint overlaps with the candidate do not count as three meetings. */
export function wouldExceedTwo(candidate: Window, existing: Window[]): boolean {
  const start=candidate.startsAt.getTime(), end=candidate.endsAt.getTime();
  const events:[number,number][]=[[start,1],[end,-1]];
  for(const w of existing){
    const a=Math.max(start,w.startsAt.getTime()), b=Math.min(end,w.endsAt.getTime());
    if(a<b) events.push([a,1],[b,-1]);
  }
  events.sort((a,b)=>a[0]-b[0] || a[1]-b[1]);
  let count=0;
  return events.some(([,delta])=>{count+=delta; return count>2;});
}
