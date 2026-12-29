import {useCallback,useEffect,useRef,useState} from "react";
import {api,errorMessage} from "./api";
import type {RoomRecording} from "./api";
import type {Collaboration} from "./use-collaboration";
import {BrowserRecorder,supportsLocalRecording} from "./local-recorder";
import type {RecordingSnapshot,RecordingStopReason} from "./local-recorder";

export const allConsented=(r:RoomRecording|undefined):boolean=>!!r?.requestId&&r.required.length>0&&r.required.every(id=>r.consented.includes(id));
const initial:RecordingSnapshot={state:"idle",hasAudio:false,bytes:0,startedAt:null,expiresAt:null,url:null,mimeType:null,reason:null,error:null};

/** Coordinate explicit local capture with the server's advisory consent state.
 * Each operation is bound to a single request ID. No media bytes are sent. */
export function useMeetingRecording(id:string,host:boolean,connected:boolean,collaboration:Collaboration){
 const [local,setLocal]=useState<RecordingSnapshot>(initial),[notice,setNotice]=useState(""),[pending,setPending]=useState(false),[supported,setSupported]=useState(false);
 const latest=useRef({host,connected,collaboration});latest.current={host,connected,collaboration};
 const recorder=useRef<BrowserRecorder|null>(null),mounted=useRef(false),epoch=useRef(0);
 const requestedId=useRef<string|null>(null),attemptId=useRef<string|null>(null),captureId=useRef<string|null>(null),approvedRevision=useRef(-1),requestedRevision=useRef(-1);
 const stopRequests=useRef(new Map<string,Promise<void>>());
 const show=useCallback((s:string)=>{if(mounted.current)setNotice(s);},[]);
 const stopServer=useCallback(async(requestId:string)=>{
  // Never rebind an old stop operation to a new request ID.
  const existing=stopRequests.current.get(requestId);if(existing)return existing;
  const controller=new AbortController();const deadline=setTimeout(()=>controller.abort(),8000);
  const work=(async()=>{try{await api.recordingStop(id,requestId,controller.signal);}
   catch(e){
    const current=latest.current.collaboration.current()?.recording;
    if(!current||current.requestId===requestId)show("Local capture stopped. Unable to confirm the shared recording status: "+errorMessage(e));
   }finally{
    clearTimeout(deadline);stopRequests.current.delete(requestId);
    if(requestedId.current===requestId)requestedId.current=null;
   }
  })();
  stopRequests.current.set(requestId,work);return work;
 },[id,show]);

 const invalidate=useCallback((reason:RecordingStopReason,notifyServer=true)=>{
  const bound=attemptId.current??captureId.current??requestedId.current;
  epoch.current++;captureId.current=null;attemptId.current=null;
  const r=recorder.current;
  if(r?.snapshot.state==="preparing"||r?.snapshot.state==="prepared")r.cancel();
  else if(r?.snapshot.state==="recording"||r?.snapshot.state==="stopping")void r.stop(reason);
  if(mounted.current)setPending(false);
  if(notifyServer&&bound)void stopServer(bound);
  else if(requestedId.current===bound)requestedId.current=null;
 },[stopServer]);

 useEffect(()=>{
  mounted.current=true;setSupported(supportsLocalRecording());
  const r=new BrowserRecorder(s=>{
   if(mounted.current)setLocal(s);
   const captured=captureId.current;
   if(captured&&(s.state==="stopping"||s.state==="error"||s.state==="ready")){
    captureId.current=null;attemptId.current=null;epoch.current++;queueMicrotask(()=>void stopServer(captured));
   }
  });
  recorder.current=r;
  const pagehide=()=>invalidate("exit");
  window.addEventListener("pagehide",pagehide);
  return()=>{window.removeEventListener("pagehide",pagehide);invalidate("exit");mounted.current=false;recorder.current=null;r.dispose();};
 },[id,invalidate,stopServer]);

 // A successful start supersedes the last pre-start snapshot. Every newer
 // snapshot must still show the same recording request with complete consent.
 useEffect(()=>{
  const r=recorder.current;
  if(!connected){invalidate("disconnect");return;}
  if(!host&&(attemptId.current||captureId.current||requestedId.current)){invalidate("invalidated");return;}
  if(!r)return;
  const active=r.snapshot.state==="recording";
  const preparing=r.snapshot.state==="prepared"||r.snapshot.state==="preparing";
  const authoritative=collaboration.current()?.recording;
  if(collaboration.fresh&&collaboration.revision>requestedRevision.current&&requestedId.current&&authoritative?.requestId!==requestedId.current)requestedId.current=null;
  const bound=captureId.current??attemptId.current;
  if((active||preparing)&&(!authoritative||!bound)){
   show("Recording stopped because consent status could not be verified.");invalidate("invalidated");return;
  }
  if((active||preparing)&&authoritative?.requestId!==bound){
   show("Recording stopped because the consent request changed.");invalidate("invalidated",false);return;
  }
  if(active&&collaboration.revision>approvedRevision.current&&(authoritative?.state!=="recording"||!allConsented(authoritative))){
   show("Recording stopped because consent or the meeting state changed.");invalidate("invalidated",false);
  }else if(preparing&&(authoritative?.state!=="requested"||!allConsented(authoritative))){
   show("Recording cancelled because consent or the meeting state changed.");invalidate("invalidated",false);
  }
 },[connected,host,collaboration.revision,collaboration.fresh,collaboration.current,invalidate,show]);

 // A hung request must not leave recording active on an unverified snapshot.
 useEffect(()=>{
  if(!connected||!host)return;
  const timer=setInterval(()=>{const state=recorder.current?.snapshot.state;if((state==="recording"||state==="preparing"||state==="prepared")&&!latest.current.collaboration.current()){
   show("Recording stopped because room status became stale.");invalidate("invalidated");
  }},1000);
  return()=>clearInterval(timer);
 },[connected,host,invalidate,show]);

 const request=async()=>{
  const c=latest.current.collaboration;
  if(!host||!connected||!supported||c.current()?.recording.state!=="idle"||pending||!recorder.current||recorder.current.snapshot.url)return;
  setNotice("");setPending(true);const attempt=++epoch.current;
  let created:string|null=null;
  const ok=await c.mutate(async signal=>{const result=await api.recordingRequest(id,signal);created=result.requestId;});
  if(attempt!==epoch.current||!latest.current.connected||!latest.current.host){if(created)void stopServer(created);return;}
  if(!ok||!created){setPending(false);return;}
  requestedId.current=created;requestedRevision.current=latest.current.collaboration.revision;
  setNotice("Consent request sent. Every admitted participant must agree before capture can begin.");setPending(false);
 };

 const start=async()=>{
  const r=recorder.current,c=latest.current.collaboration,requestId=c.current()?.recording.requestId;
  const check=()=>{const cur=latest.current.collaboration.current()?.recording;return latest.current.host&&latest.current.connected&&cur?.requestId===requestId&&cur?.state==="requested"&&allConsented(cur);};
  if(!host||!supported||!r||!requestId||!check()||pending||c.busy||r.snapshot.url)return;
  setNotice("");setPending(true);const attempt=++epoch.current;attemptId.current=requestId;
  // No asynchronous work before calling prepare: display capture requires
  // a genuine user gesture. The selected stream is not recorded yet.
  const prepared=await r.prepare();
  if(attempt!==epoch.current||!mounted.current)return;
  if(!prepared){attemptId.current=null;setPending(false);return;}
  if(!check()){invalidate("invalidated");show("Consent changed; no recording was started.");return;}
  requestedId.current=requestId;requestedRevision.current=latest.current.collaboration.revision;
  const ok=await c.mutate(signal=>api.recordingStart(id,requestId,signal));
  if(attempt!==epoch.current||!mounted.current||!latest.current.connected||!latest.current.host){
   r.cancel();
   // If a start was in flight during invalidation, issue a bound stop after
   // completion as well. An old stop can never cancel a newer request.
   await stopRequests.current.get(requestId);void stopServer(requestId);return;
  }
  if(!ok||!check()){
   invalidate("invalidated");show("Recording authorization could not be confirmed. No recording was started.");return;
  }
  approvedRevision.current=latest.current.collaboration.revision;captureId.current=requestId;
  if(!r.start()){
   invalidate("error");show("Capture could not start. Please request consent again.");return;
  }
  setPending(false);
 };

 const consent=async(value:boolean)=>{
  const c=latest.current.collaboration,requestId=c.current()?.recording.requestId;
  if(!latest.current.connected||!requestId||c.busy)return;
  setNotice("");
  if(!value&&latest.current.host&&["recording","preparing","prepared"].includes(recorder.current?.snapshot.state??"")){
   // Stop local capture before requesting withdrawal over the network.
   invalidate("invalidated",false);
  }
  const ok=await c.mutate(signal=>api.recordingConsent(id,value,requestId,signal));
  if(ok)show(value?"Your consent was sent. Wait for the room status to update.":"Your withdrawal was sent. This recording request is cancelled; the host must obtain fresh consent.");
 };

 const stop=()=>{const inCapture=["recording","stopping"].includes(recorder.current?.snapshot.state??"");
  const current=latest.current.collaboration.current()?.recording.requestId;
  const bound=attemptId.current??captureId.current??requestedId.current;
  setNotice(inCapture?"Capture stopped. The recording will be available to download when the browser finishes processing.":"Recording request cancelled. No new capture will begin.");invalidate("manual");
  if(latest.current.host&&current&&!bound)void stopServer(current);
 };
 const discard=()=>{if(recorder.current?.snapshot.state==="ready"||recorder.current?.snapshot.state==="error"){recorder.current.cancel();setNotice("The previous local recording was discarded.");}};
 const membershipChanged=useCallback(()=>{
  const {host:h,collaboration:c}=latest.current;
  if(h&&(requestedId.current||attemptId.current||captureId.current||["requested","recording"].includes(c.current()?.recording.state??""))){
   const bound=attemptId.current??captureId.current??requestedId.current;
   const current=c.current()?.recording.requestId;
   show("Recording approval reset because someone joined or left. Request consent again.");invalidate("invalidated");
   if(current&&!bound)void stopServer(current);
  }
 },[invalidate,show,stopServer]);
 return {local,notice,pending,supported,request,start,consent,stop,discard,invalidate,membershipChanged};
}
export type MeetingRecording=ReturnType<typeof useMeetingRecording>;
