import {useCallback,useEffect,useRef,useState} from "react";
import {api,errorMessage} from "./api";
import type {CollaborationSnapshot} from "./api";

const POLL_DELAY_MS=4000, MAX_MESSAGES=100;
type Session={controller:AbortController;mutation:number;pending:boolean;cursor:number;snapshot:CollaborationSnapshot|null;revision:number;fresh:boolean;receivedAt:number};
type View={snapshot:CollaborationSnapshot|null;error:string;fresh:boolean;revision:number;busy:boolean;loading:boolean};
const initial:View={snapshot:null,error:"",fresh:false,revision:0,busy:false,loading:true};

/** One sequential poll per connected room, abort all work on a session change. */
export function useCollaboration(id:string,connected:boolean){
 const session=useRef<Session|null>(null);
 const [view,setView]=useState<View>(initial);
 useEffect(()=>{
  setView({...initial,loading:connected});
  if(!connected)return;
  const active:Session={controller:new AbortController(),mutation:0,pending:false,cursor:0,snapshot:null,revision:0,fresh:false,receivedAt:0};
  session.current=active;
  const valid=()=>session.current===active&&!active.controller.signal.aborted;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const poll=async()=>{
   const stamp=active.mutation;
   try{
    if(active.pending||!valid())return;
    const request=new AbortController();
    const abort=()=>request.abort();
    active.controller.signal.addEventListener("abort",abort,{once:true});
    const timeout=setTimeout(abort,6000);
    let data:CollaborationSnapshot;
    try{data=await api.collaboration(id,active.cursor,request.signal);}
    finally{clearTimeout(timeout);active.controller.signal.removeEventListener("abort",abort);}
    if(!valid()||active.pending||stamp!==active.mutation)return;
    const prior=active.snapshot?.messages??[];
    const messages=[...new Map([...prior,...data.messages].map(m=>[m.id,m])).values()].sort((a,b)=>a.id-b.id).slice(-MAX_MESSAGES);
    const snapshot={...data,messages};active.snapshot=snapshot;active.cursor=data.cursor;active.revision++;active.fresh=true;active.receivedAt=Date.now();
    setView(v=>({...v,snapshot,error:"",fresh:true,loading:false,revision:active.revision}));
   }catch(e){
    if(valid()&&stamp===active.mutation&&!active.pending){active.fresh=false;active.revision++;setView(v=>({...v,fresh:false,error:e instanceof DOMException&&e.name==="AbortError"?"Room updates timed out. Retrying…":errorMessage(e),loading:false,revision:active.revision}));}
   }finally{if(valid())timer=setTimeout(()=>void poll(),POLL_DELAY_MS);}
  };
  void poll();
  return()=>{active.controller.abort();if(timer!==undefined)clearTimeout(timer);if(session.current===active)session.current=null;};
 },[id,connected]);

 const current=useCallback(()=>session.current?.fresh&&Date.now()-session.current.receivedAt<15000?session.current.snapshot:null,[]);
 const mutate=useCallback(async(fn:(signal:AbortSignal)=>Promise<unknown>):Promise<boolean>=>{
  const s=session.current;if(!s||s.controller.signal.aborted||s.pending)return false;
  s.pending=true;s.mutation++;
  setView(v=>({...v,busy:true,error:""}));
  try{
   const request=new AbortController();
   const abort=()=>request.abort();
   s.controller.signal.addEventListener("abort",abort,{once:true});
   const timeout=setTimeout(abort,15000);
   try{await fn(request.signal);}finally{clearTimeout(timeout);s.controller.signal.removeEventListener("abort",abort);}
   return session.current===s&&!s.controller.signal.aborted;
  }catch(e){if(session.current===s&&!s.controller.signal.aborted)setView(v=>({...v,error:e instanceof DOMException&&e.name==="AbortError"?"Room action timed out. Check the next status update before retrying.":errorMessage(e)}));return false;}
  finally{s.pending=false;if(session.current===s&&!s.controller.signal.aborted)setView(v=>({...v,busy:false}));}
 },[]);
 return {...(connected?view:{...initial,loading:false}),current,mutate};
}
export type Collaboration=ReturnType<typeof useCollaboration>;
