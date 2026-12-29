import {useEffect,useRef,useState} from "react";
import {Room,RoomEvent,Track,ConnectionState,ConnectionQuality,VideoPresets} from "livekit-client";
import type {Participant,TrackPublication,Track as MediaTrack} from "livekit-client";
import {ArrowLeft,Camera,CameraOff,Mic,MicOff,MonitorUp,MonitorOff,PhoneOff,UsersRound,Maximize2,Minimize2,ShieldCheck,Volume2,Wifi,LoaderCircle,AlertCircle} from "lucide-react";
import {api,ApiError,errorMessage,nameOf} from "./api";
import type {Meeting,Principal,Waiting} from "./api";
import {Brand,Notice} from "./components";
import "./live-room.css";

function VideoSurface({track,screen,local}:{track:MediaTrack;screen:boolean;local:boolean}){
 const ref=useRef<HTMLVideoElement>(null);
 useEffect(()=>{const el=ref.current;if(!el)return;track.attach(el);el.muted=true;return()=>{track.detach(el);el.srcObject=null;};},[track]);
 return <video ref={ref} autoPlay playsInline muted className={screen?"presentation-video":local?"local-camera":"remote-camera"} aria-label={screen?"Shared screen":"Camera video"}/>;
}
function AudioSurface({track}:{track:MediaTrack}){
 const ref=useRef<HTMLAudioElement>(null);
 useEffect(()=>{const el=ref.current;if(!el)return;track.attach(el);return()=>{track.detach(el);el.srcObject=null;};},[track]);
 return <audio ref={ref} autoPlay/>;
}
function trackOf(p:Participant,source:Track.Source):TrackPublication|undefined{
 const pub=p.getTrackPublication(source);return pub?.track&&!pub.isMuted?pub:undefined;
}
function PersonTile({participant:p,local,active}:{participant:Participant;local:boolean;active:boolean}){
 const camera=trackOf(p,Track.Source.Camera),mic=p.getTrackPublication(Track.Source.Microphone),name=nameOf(p.name||p.identity),quality=p.connectionQuality;
 return <div className={"live-tile "+(active?"speaking":"")} data-participant={p.identity}>
  {camera?.track?<VideoSurface track={camera.track} screen={false} local={local}/>:<div className="live-avatar-stage"><div className="live-avatar">{name.split(" ").filter(Boolean).slice(0,2).map(x=>x[0]).join("").toUpperCase()}</div><strong>{name}</strong><small>Camera off</small></div>}
  <div className="live-tile-name"><span>{name}{local?" (you)":""}</span>{(!mic||mic.isMuted)?<MicOff size={16}/>:<Mic size={16}/>}</div>
  <div className="quality-pill" title={"Connection quality: "+quality}><Wifi size={14}/>{quality===ConnectionQuality.Unknown?"Connecting":quality}</div>
 </div>;
}
export default function LiveRoom({meeting,principal,onExit,onEnded}:{meeting:Meeting;principal:Principal;onExit:()=>void;onEnded:()=>void}){
 const holder=useRef<Room|null>(null),stage=useRef<HTMLDivElement>(null),mounted=useRef(false),generation=useRef(0),busyRef=useRef(false);
 const [room,setRoom]=useState<Room|null>(null),[state,setState]=useState<ConnectionState>(ConnectionState.Disconnected),[attempt,setAttempt]=useState(0),[connecting,setConnecting]=useState(true),[error,setError]=useState(""),[rev,setRev]=useState(0),[busy,setBusy]=useState(false),[audioBlocked,setAudioBlocked]=useState(false),[confirm,setConfirm]=useState(false),[people,setPeople]=useState(true),[waiting,setWaiting]=useState<Waiting[]>([]),[full,setFull]=useState(false),[focusShare,setFocusShare]=useState(true),[endBusy,setEndBusy]=useState(false);
 const host=principal.role==="host"&&meeting.hostId===principal.employeeId;
 useEffect(()=>{
  mounted.current=true;const ticket=++generation.current,abort=new AbortController();
  const r=new Room({adaptiveStream:true,dynacast:true,videoCaptureDefaults:{resolution:VideoPresets.h540.resolution},publishDefaults:{simulcast:true,videoCodec:"vp8"}});
  holder.current=r;setRoom(r);setConnecting(true);setState(ConnectionState.Connecting);setError("");
  const valid=()=>mounted.current&&generation.current===ticket;
  const update=()=>{if(valid()){setRev(v=>v+1);setState(r.state);setAudioBlocked(!r.canPlaybackAudio);}};
  for(const event of [RoomEvent.ParticipantConnected,RoomEvent.ParticipantDisconnected,RoomEvent.TrackPublished,RoomEvent.TrackUnpublished,RoomEvent.TrackSubscribed,RoomEvent.TrackUnsubscribed,RoomEvent.TrackMuted,RoomEvent.TrackUnmuted,RoomEvent.LocalTrackPublished,RoomEvent.LocalTrackUnpublished,RoomEvent.ActiveSpeakersChanged,RoomEvent.ConnectionQualityChanged,RoomEvent.ConnectionStateChanged,RoomEvent.Reconnecting,RoomEvent.Reconnected,RoomEvent.AudioPlaybackStatusChanged])r.on(event,update);
  r.on(RoomEvent.Disconnected,()=>{if(valid()){setConnecting(false);setState(ConnectionState.Disconnected);setRev(v=>v+1);}});
  (async()=>{try{
    const credential=await api.mediaToken(meeting.id,abort.signal);
    if(!valid())return;
    // Credential is held only in this closure and LiveKit SDK memory. Never persisted or logged.
    await r.connect(credential.url,credential.token,{autoSubscribe:true,maxRetries:2,peerConnectionTimeout:15000,websocketTimeout:12000});
    if(!valid()){await r.disconnect();return;}
    setConnecting(false);update();
   }catch(e){if(valid()){setConnecting(false);setState(ConnectionState.Disconnected);setError(e instanceof ApiError?errorMessage(e):"Unable to establish a media connection. Check network connectivity or ask the host to verify the server.");}await r.disconnect().catch(()=>{});}
  })();
  return()=>{mounted.current=false;generation.current++;abort.abort();r.removeAllListeners();void r.disconnect(true).catch(()=>{});if(holder.current===r)holder.current=null;};
 },[meeting.id,attempt]);
 useEffect(()=>{if(!host)return;const controller=new AbortController();let running=false;const refresh=async()=>{if(running||controller.signal.aborted)return;running=true;try{const list=await api.waiting(meeting.id,controller.signal);if(!controller.signal.aborted)setWaiting(list);}catch{/* Retry on the next bounded refresh. */}finally{running=false;}};void refresh();const t=setInterval(()=>{if(!document.hidden)void refresh();},5000);return()=>{controller.abort();clearInterval(t);};},[host,meeting.id]);
 useEffect(()=>{const change=()=>setFull(!!document.fullscreenElement);document.addEventListener("fullscreenchange",change);return()=>{document.removeEventListener("fullscreenchange",change);if(document.fullscreenElement===stage.current)void document.exitFullscreen().catch(()=>{});};},[]);
 async function action(fn:(r:Room)=>Promise<unknown>){const r=holder.current;if(!r||busyRef.current||r.state!==ConnectionState.Connected)return;busyRef.current=true;setBusy(true);setError("");try{await fn(r);if(mounted.current)setRev(v=>v+1);}catch(e){if(mounted.current)setError(e instanceof DOMException?errorMessage(e):"The media device action failed. Check permissions and try again.");}finally{busyRef.current=false;if(mounted.current)setBusy(false);}}
 async function exit(){const r=holder.current;if(r)await r.disconnect(true).catch(()=>{});onExit();}
 async function end(){if(endBusy)return;setEndBusy(true);setError("");try{await api.mediaEnd(meeting.id);await holder.current?.disconnect(true);onEnded();}catch(e){setError(errorMessage(e));}finally{setEndBusy(false);}}
 async function decide(employeeId:string,decision:"admit"|"reject"){setError("");try{await api.decide(meeting.id,employeeId,decision);setWaiting(await api.waiting(meeting.id));}catch(e){setError(errorMessage(e));}}
 async function fullscreen(){try{if(document.fullscreenElement)await document.exitFullscreen();else await stage.current?.requestFullscreen();}catch(e){setError(errorMessage(e));}}
 void rev;const connected=state===ConnectionState.Connected,local=room?.localParticipant;
 const participants=room&&connected?[room.localParticipant,...room.remoteParticipants.values()]:[];
 const screenOwners=participants.filter(p=>trackOf(p,Track.Source.ScreenShare));const presentation=screenOwners[0],screenTrack=presentation&&trackOf(presentation,Track.Source.ScreenShare)?.track;
 const micOn=!!local?.isMicrophoneEnabled,cameraOn=!!local?.isCameraEnabled,shareOn=!!local?.isScreenShareEnabled;
 const activeSpeakers=new Set(room?.activeSpeakers.map(p=>p.identity)??[]);
 const audioTracks=participants.filter(p=>p!==local).flatMap(p=>[trackOf(p,Track.Source.Microphone),trackOf(p,Track.Source.ScreenShareAudio)]).filter((p):p is TrackPublication=>!!p?.track);
 return <div className="live-workspace"><header className="live-header"><Brand/><span className="live-header-divider"/><div><h1>{meeting.title}</h1><p>Private company meeting</p></div><div className="live-head-actions"><span className={"live-connection "+(connected?"connected":"")}>{connected?<Wifi size={15}/>:<LoaderCircle size={15}/>} {connected?"Connected":connecting?"Connecting…":state===ConnectionState.Reconnecting?"Reconnecting…":"Disconnected"}</span><button className="button secondary" onClick={()=>void exit()}><ArrowLeft size={17}/>Workspace</button></div></header>
 <main className="live-main">{error&&<Notice kind="error">{error}</Notice>}{state===ConnectionState.Reconnecting&&<Notice>Connection interrupted. The media SDK is trying to reconnect.</Notice>}{audioBlocked&&connected&&<button className="button primary audio-unlock" onClick={()=>void action(r=>r.startAudio())}><Volume2 size={19}/>Enable incoming audio</button>}
 <div className={"live-content "+(!people?"no-people":"")}><section className="live-stage-panel"><div className="live-stage-top"><div><h2>{screenTrack&&focusShare?"Presentation":"Meeting room"}</h2><span>{participants.length} of 13 participants</span></div><div className="row">{screenTrack&&<button className="button secondary small" onClick={()=>setFocusShare(v=>!v)}>{focusShare?"Gallery":"Focus presentation"}</button>}<button className="icon-button" aria-label={full?"Exit fullscreen":"Enter fullscreen"} onClick={()=>void fullscreen()}><span>{full?<Minimize2 size={18}/>:<Maximize2 size={18}/>}</span></button></div></div>
 <div ref={stage} className={"live-stage "+(screenTrack&&focusShare?"presenting":"")} >{full&&!(screenTrack&&focusShare)&&<button className="button secondary stage-exit" onClick={()=>void fullscreen()}><Minimize2 size={16}/>Exit fullscreen</button>}
 {!connected?<div className="live-empty"><div className="live-empty-icon">{connecting||state===ConnectionState.Reconnecting?<LoaderCircle className="spin" size={38}/>:<AlertCircle size={38}/>}</div><h3>{connecting?"Connecting securely…":state===ConnectionState.Reconnecting?"Reconnecting…":"Not connected"}</h3><p>{connecting?"Requesting room-scoped access to the self-hosted server.":state===ConnectionState.Reconnecting?"Your connection is being restored.":"Check your network or ask the host whether the room is still active."}</p>{!connecting&&state!==ConnectionState.Reconnecting&&<button className="button primary" onClick={()=>setAttempt(v=>v+1)}>Retry connection</button>}</div>:<>
 {screenTrack&&focusShare&&<div className="presentation-tile"><VideoSurface track={screenTrack} local={presentation===local} screen/><div className="presentation-name"><MonitorUp size={16}/> {nameOf(presentation?.name??"Participant")} is presenting</div><button className="presentation-full icon-button" aria-label={full?"Exit fullscreen presentation":"Fullscreen presentation"} onClick={()=>void fullscreen()}>{full?<Minimize2 size={18}/>:<Maximize2 size={18}/>}</button></div>}
 <div className="live-gallery" data-size={Math.min(participants.length,13)}>{participants.map(p=><PersonTile key={p.identity} participant={p} local={p===local} active={activeSpeakers.has(p.identity)}/>)}</div>
 {!focusShare&&screenOwners.map(p=>{const t=trackOf(p,Track.Source.ScreenShare)?.track;return t?<div className="presentation-tile" key={p.identity}><VideoSurface track={t} local={p===local} screen/><div className="presentation-name">{nameOf(p.name||p.identity)} · Screen share</div></div>:null;})}
 </>}
 </div>
 <div className="live-dock"><div className="live-controls">
 <button className={"live-control "+(!micOn?"off":"")} disabled={!connected||busy} aria-pressed={micOn} onClick={()=>void action(r=>r.localParticipant.setMicrophoneEnabled(!micOn))}>{micOn?<Mic size={22}/>:<MicOff size={22}/>}<span>{micOn?"Mute":"Unmute"}</span></button>
 <button className={"live-control "+(!cameraOn?"off":"")} disabled={!connected||busy} aria-pressed={cameraOn} onClick={()=>void action(r=>r.localParticipant.setCameraEnabled(!cameraOn))}>{cameraOn?<Camera size={22}/>:<CameraOff size={22}/>}<span>{cameraOn?"Stop camera":"Start camera"}</span></button>
 <button className={"live-control "+(shareOn?"selected":"")} disabled={!connected||busy} aria-pressed={shareOn} onClick={()=>void action(r=>r.localParticipant.setScreenShareEnabled(!shareOn))}>{shareOn?<MonitorOff size={22}/>:<MonitorUp size={22}/>}<span>{shareOn?"Stop sharing":"Share screen"}</span></button>
 <button className={"live-control "+(people?"selected":"")} aria-pressed={people} onClick={()=>setPeople(v=>!v)}><UsersRound size={22}/><span>People</span></button>
 <button className="live-control leave" onClick={()=>void exit()}><PhoneOff size={22}/><span>Leave</span></button>
 </div><div className="live-security"><ShieldCheck size={15}/> Encrypted transport · Not recorded</div></div>
 </section>{people&&<aside className="live-people"><div className="section-title"><h2>People</h2><span className="status neutral">{participants.length} / 13</span></div>{participants.map(p=><div className="live-person" key={p.identity}><div className="person-avatar">{nameOf(p.name||p.identity)[0]?.toUpperCase()}</div><div><strong>{nameOf(p.name||p.identity)}{p===local?" (you)":""}</strong><small>{p.connectionQuality}</small></div>{p.getTrackPublication(Track.Source.Microphone)?.isMuted!==false?<MicOff size={17}/>:<Mic size={17}/>}</div>)}
 {host&&<div className="live-waiting"><h3>Waiting room</h3>{waiting.filter(w=>w.status==="pending").length===0?<p className="muted">No pending requests.</p>:waiting.filter(w=>w.status==="pending").map(w=><div className="waiting-person" key={w.employeeId}><strong>{nameOf(w.employeeId)}</strong><div className="row"><button className="button primary small" onClick={()=>void decide(w.employeeId,"admit")}>Admit</button><button className="button secondary small" onClick={()=>void decide(w.employeeId,"reject")}>Reject</button></div></div>)}
 {confirm?<div className="confirm-end"><p>Disconnect everyone and permanently end this room?</p><button className="button primary wide" disabled={endBusy} onClick={()=>void end()}>{endBusy?"Ending…":"Confirm end for all"}</button><button className="link" onClick={()=>setConfirm(false)}>Cancel</button></div>:<button className="button secondary wide end-for-all" onClick={()=>setConfirm(true)}>End for all</button>}</div>}</aside>}</div>
 {audioTracks.map(p=>p.track?<AudioSurface key={p.trackSid} track={p.track}/>:null)}
 </main></div>
}
