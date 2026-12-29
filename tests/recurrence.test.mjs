import test from "node:test";
import assert from "node:assert/strict";
import { expandSchedule,wouldExceedTwo } from "../packages/scheduling/src/recurrence.ts";
const fixedNow=new Date("2027-01-01T00:00:00Z");
const input={title:"Daily sync",localStart:"2027-02-01T10:00",timezone:"Asia/Kolkata",durationMinutes:30,recurrence:{frequency:"daily",interval:1,count:3}};
test("daily local recurrence resolves to correct India timezone UTC",()=>{
  const result=expandSchedule(input,fixedNow);
  assert.deepEqual(result.windows.map(x=>x.startsAt.toISOString()),["2027-02-01T04:30:00.000Z","2027-02-02T04:30:00.000Z","2027-02-03T04:30:00.000Z"]);
});
test("weekly interval preserves local hour",()=>{
  const result=expandSchedule({...input,recurrence:{frequency:"weekly",interval:2,count:2}},fixedNow);
  assert.equal(result.windows[1].startsAt.toISOString(),"2027-02-15T04:30:00.000Z");
});
test("DST gap and ambiguous time are rejected",()=>{
  for(const localStart of ["2027-03-14T02:30","2027-11-07T01:30"]){
    assert.throws(()=>expandSchedule({...input,timezone:"America/New_York",localStart,recurrence:{frequency:"once",interval:1,count:1}},fixedNow),e=>e.code==="AMBIGUOUS_OR_NONEXISTENT_LOCAL_TIME");
  }
});
test("daily recurrence that crosses DST keeps wall-time hours",()=>{
  const r=expandSchedule({...input,timezone:"America/New_York",localStart:"2027-03-13T10:00"},fixedNow);
  assert.equal(r.windows[0].startsAt.toISOString(),"2027-03-13T15:00:00.000Z");
  assert.equal(r.windows[1].startsAt.toISOString(),"2027-03-14T14:00:00.000Z");
});
test("strict DTO rejects extra fields and excessive or past recurrence",()=>{
  for(const raw of [{...input,owner:"forged"},{...input,recurrence:{frequency:"daily",interval:1,count:31}},{...input,localStart:"2026-12-01T10:00"},{...input,timezone:"Invalid/Zone"},{...input,title:"foo\r\nbar"}]){
    assert.throws(()=>expandSchedule(raw,fixedNow));
  }
});
test("capacity sweep counts true simultaneous overlaps, not disjoint overlaps",()=>{
  const t=(a,b)=>({startsAt:new Date(a*60000),endsAt:new Date(b*60000)});
  assert.equal(wouldExceedTwo(t(10,30),[t(0,20),t(20,40)]),false);
  assert.equal(wouldExceedTwo(t(10,30),[t(0,21),t(20,40)]),true);
  assert.equal(wouldExceedTwo(t(10,30),[t(0,10),t(30,40)]),false);
});
