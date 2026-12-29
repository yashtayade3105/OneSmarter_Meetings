import {useEffect,useRef,useState} from "react";
import type {FormEvent,ReactNode} from "react";
import {CheckCircle2,Circle,Download,Hand,MessageCircle,Radio,Send,UsersRound,X,ShieldAlert} from "lucide-react";
import {api,nameOf,REACTIONS} from "./api";
import type {ReactionEmoji} from "./api";
import type {Collaboration} from "./use-collaboration";
import {allConsented} from "./use-meeting-recording";
import type {MeetingRecording} from "./use-meeting-recording";
import {Notice} from "./components";
import "./collaboration-panel.css";

export type SidePanel="people"|"chat"|"recording";
export const reactionNames:Record<ReactionEmoji,string>={"👍":"Thumbs up","👏":"Applause","❤️":"Heart","🎉":"Celebrate","😂":"Laugh","😮":"Surprised"};

export function ReactionPicker({id,collaboration}:{id:string;collaboration:Collaboration}){
 const [open,setOpen]=useState(false);
 const box=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(!open)return;const close=(e:PointerEvent)=>{if(e.target instanceof Node&&!box.current?.contains(e.target))setOpen(false);};const keyboard=(e:KeyboardEvent)=>{if(e.key==="Escape")setOpen(false);};document.addEventListener("pointerdown",close);document.addEventListener("keydown",keyboard);return()=>{document.removeEventListener("pointerdown",close);document.removeEventListener("keydown",keyboard);};},[open]);
 return <div ref={box} className="reaction-picker">
  <button className={"live-control "+(open?"selected":"")} disabled={!collaboration.fresh||collaboration.busy} aria-expanded={open} aria-controls="reaction-menu" onClick={()=>setOpen(v=>!v)}><span className="reaction-icon" aria-hidden="true">☺</span><span>React</span></button>
  {open&&<div className="reaction-menu" id="reaction-menu" role="group" aria-label="Send a reaction">{REACTIONS.map(emoji=><button type="button" key={emoji} disabled={!collaboration.fresh||collaboration.busy} title={reactionNames[emoji]} aria-label={reactionNames[emoji]} onClick={()=>{setOpen(false);void collaboration.mutate(signal=>api.react(id,emoji,signal));}}>{emoji}</button>)}</div>}
 </div>;
}
export function ReactionStrip({collaboration}:{collaboration:Collaboration}){
 if(!collaboration.fresh||!collaboration.snapshot?.reactions.length)return null;
 return <div className="live-reactions" aria-label="Recent reactions">{collaboration.snapshot.reactions.slice(-6).map(r=><span className="live-reaction" key={r.id}><span>{r.emoji}</span>{nameOf(r.employeeId)}</span>)}</div>;
}
function Chat({id,collaboration,employeeId}:{id:string;collaboration:Collaboration;employeeId:string}){
 const [draft,setDraft]=useState(""),[validation,setValidation]=useState("");
 const scroller=useRef<HTMLDivElement>(null),stick=useRef(true);
 const messages=collaboration.snapshot?.messages??[];
 const lastId=messages.at(-1)?.id;
 useEffect(()=>{if(stick.current&&scroller.current)scroller.current.scrollTop=scroller.current.scrollHeight;},[lastId]);
 const send=async(e:FormEvent)=>{e.preventDefault();const text=draft.trim();
  if(!text)return;
  if(text.length>500||new TextEncoder().encode(text).length>1000){setValidation("Use at most 500 characters and 1,000 UTF-8 bytes.");return;}
  setValidation("");
  const ok=await collaboration.mutate(signal=>api.sendChat(id,text,signal));if(ok){setDraft(v=>v.trim()===text?"":v);stick.current=true;}
 };
 return <div className="room-chat">
  <p className="collab-hint">Messages are visible to admitted meeting participants. The latest 100 loaded messages appear here.</p>
  <div className="chat-log" ref={scroller} onScroll={e=>{const el=e.currentTarget;stick.current=el.scrollHeight-el.scrollTop-el.clientHeight<45;}} role="log" aria-label="Meeting chat" aria-live="polite" aria-relevant="additions text">
   {messages.length===0?<div className="collab-empty"><MessageCircle size={28}/><strong>Start the conversation</strong><p>Share an idea or a quick update.</p></div>:messages.map(m=><article key={m.id} className={"chat-message "+(m.employeeId===employeeId?"own":"")}><div><strong>{m.employeeId===employeeId?"You":nameOf(m.employeeId)}</strong><time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</time></div><p>{m.text}</p></article>)}
  </div>
  <form className="chat-compose" onSubmit={send}>
   <label htmlFor="room-chat-draft">Message</label>
   <textarea id="room-chat-draft" rows={3} maxLength={500} placeholder="Type a message…" value={draft} onChange={e=>{setDraft(e.target.value);setValidation("");}}/>
   {validation&&<p className="collab-error" role="alert">{validation}</p>}
   <div className="chat-compose-foot"><small>{draft.length}/500</small><button type="submit" disabled={!draft.trim()||!collaboration.fresh||collaboration.busy} className="button primary small"><Send size={15}/>Send</button></div>
  </form>
 </div>;
}
export function RecordingDownload({recording}:{recording:MeetingRecording}){
 const r=recording.local;if(!r.url||!r.expiresAt)return null;
 const ext=r.mimeType?.includes("mp4")?"mp4":"webm";
 return <div className="recording-download">
  <div className="recording-download-icon"><Download size={21}/></div>
  <div><strong>Local file ready</strong><p>{(r.bytes/1024/1024).toFixed(1)} MB · {r.hasAudio?"Audio track supplied":"No audio track supplied"}</p><small>Download before {new Date(r.expiresAt).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})} and before leaving or closing this page.</small></div>
  <a className="button primary wide" href={r.url} download={"onesmarter-meeting-"+new Date().toISOString().slice(0,10)+"."+ext}><Download size={17}/>Download recording</a>
  <button className="link" onClick={recording.discard}>Discard local recording</button>
 </div>;
}

export function RecordingStatusBanner({collaboration,recording,onOpen}:{collaboration:Collaboration;recording:MeetingRecording;onOpen:()=>void}){
 const local=recording.local.state,server=collaboration.fresh?collaboration.snapshot?.recording.state:undefined;
 if(local==="recording"||server==="recording")return <div className="recording-banner recording-active" role="status"><span className="recording-dot"/><div><strong>{local==="recording"?"Recording locally":"Host recording reported"}</strong><p>{local==="recording"?(recording.local.hasAudio?"Selected display and supplied audio track. Audio may be incomplete.":"Selected display only. No audio track supplied."):"The room has reported recording approval. Manage your consent."}</p></div><button className="button secondary small" onClick={onOpen}>Recording controls</button></div>;
 if(server==="requested")return <div className="recording-banner" role="status"><Radio size={21}/><div><strong>Recording consent requested</strong><p>Review what will be captured and give or withhold consent.</p></div><button className="button secondary small" onClick={onOpen}>Review consent</button></div>;
 if(local==="ready")return <div className="recording-banner" role="status"><Download size={21}/><div><strong>Local recording ready</strong><p>Download it before leaving this page.</p></div><button className="button secondary small" onClick={onOpen}>View recording</button></div>;
 return null;
}

function RecordingControls({employeeId,host,collaboration,recording}:{employeeId:string;host:boolean;collaboration:Collaboration;recording:MeetingRecording}){
 const state=collaboration.fresh?collaboration.snapshot?.recording:undefined;
 const local=recording.local;
 const isRequired=state?.required.includes(employeeId)??false,consented=state?.consented.includes(employeeId)??false;
 const captureBusy=["preparing","prepared","recording","stopping"].includes(local.state);
 return <div className="recording-controls">
  <div className="recording-explanation"><ShieldAlert size={21}/><div><strong>Consent-based local recording</strong><p>Only the host can capture their browser-selected tab, window or screen. Choose the meeting tab and share its audio if the browser offers it. The app does not separately capture microphones, and audio may be missing or incomplete. Consent status is advisory; withdrawals are checked periodically, not instantaneously.</p></div></div>
  {host&&<p className="collab-hint">Local only · up to 15 minutes or 128 MiB · retained for up to one hour while this page remains open. No recording file is uploaded.</p>}
  {!collaboration.fresh&&<p className="collab-hint" role="status">Recording status unavailable. Capture cannot start without verified consent.</p>}
  {state?.state==="idle"&&!captureBusy&&(!host?<p className="muted">There is no active recording request.</p>:<button className="button primary wide" disabled={!recording.supported||collaboration.busy||recording.pending||!!local.url} onClick={()=>void recording.request()}><Radio size={17}/>Request recording consent</button>)}
  {host&&!recording.supported&&<Notice>Local recording is not supported in this browser or context. Use a secure desktop browser with display capture support.</Notice>}
  {state&&state.state!=="idle"&&<>
   <div className="consent-summary"><strong>{state.consented.filter(id=>state.required.includes(id)).length} of {state.required.length} admitted seats consented</strong><p className="collab-hint">Every admitted participant must consent, even if they are not currently connected.</p>
    <ul>{state.required.map(id=><li key={id}>{state.consented.includes(id)?<CheckCircle2 size={17}/>:<Circle size={16}/>}<span>{id===employeeId?"You":nameOf(id)}</span><small>{state.consented.includes(id)?"Consented":"Not consented"}</small></li>)}</ul>
   </div>
   {isRequired&&<div className="consent-actions">
    {consented?<><p>You have consented. You may withdraw at any time; this cancels the request.</p><button className="button secondary wide" disabled={collaboration.busy} onClick={()=>void recording.consent(false)}>Withdraw consent</button></>:<><p>Only agree if you understand and accept the local capture described above. Declining cancels this request.</p><button className="button primary wide" disabled={collaboration.busy||state.state!=="requested"} onClick={()=>void recording.consent(true)}>I agree to this recording</button><button className="button secondary wide" disabled={collaboration.busy} onClick={()=>void recording.consent(false)}>I do not consent</button></>}
   </div>}
   {host&&state.state==="requested"&&!captureBusy&&<button className="button primary wide" disabled={!recording.supported||!allConsented(state)||recording.pending||collaboration.busy||!!local.url} onClick={()=>void recording.start()}><Radio size={17}/>Choose source & start recording</button>}
  </>}
  {host&&(captureBusy||state?.state==="requested"||state?.state==="recording")&&<button className="button secondary wide recording-stop" onClick={recording.stop}>{local.state==="recording"?"Stop recording":local.state==="stopping"?"Stop requested":state?.state==="requested"?"Cancel recording request":"Stop capture / recording status"}</button>}
  {captureBusy&&<div className="recording-local-state" role="status">{local.state==="preparing"?"Select a capture source in the browser. Nothing is recorded yet.":local.state==="prepared"?"Awaiting server authorization. Nothing is recorded yet.":local.state==="stopping"?"Finishing the local recording…":(local.hasAudio?"Local capture running. Audio track supplied; it may be incomplete.":"Local capture running without an audio track.")}</div>}
  {local.error&&<Notice kind="error">{local.error}</Notice>}
  {recording.notice&&<Notice>{recording.notice}</Notice>}
  <RecordingDownload recording={recording}/>
 </div>;
}
export function CollaborationPanel({panel,onSelect,onClose,id,employeeId,host,collaboration,recording,people}:{panel:SidePanel;onSelect:(p:SidePanel)=>void;onClose:()=>void;id:string;employeeId:string;host:boolean;collaboration:Collaboration;recording:MeetingRecording;people:ReactNode}){
 const handIds=collaboration.fresh?collaboration.snapshot?.hands??[]:[];
 return <aside className="live-people collaboration-panel">
  <div className="collaboration-heading"><div><h2>Meeting space</h2><p>People and collaboration</p></div><button className="icon-button" type="button" aria-label="Close collaboration panel" onClick={onClose}><X size={18}/></button></div>
  <div className="collab-tabs" role="group" aria-label="Collaboration panel">{([{id:"people",label:"People",icon:UsersRound},{id:"chat",label:"Chat",icon:MessageCircle},{id:"recording",label:"Recording",icon:Radio}] as const).map(t=><button key={t.id} onClick={()=>onSelect(t.id)} aria-label={t.label+" tab"} aria-pressed={panel===t.id} className={panel===t.id?"selected":""}><t.icon size={16}/>{t.label}</button>)}</div>
  {collaboration.loading&&<p className="collab-hint" role="status">Loading room collaboration…</p>}
  {collaboration.error&&<Notice kind="error">{collaboration.error}</Notice>}
  {panel==="people"&&<>{handIds.length>0&&<div className="raised-hands"><h3><Hand size={16}/>Raised hands · {handIds.length}</h3><ul>{handIds.map(p=><li key={p}>{p===employeeId?"You":nameOf(p)}</li>)}</ul></div>}{people}</>}
  {panel==="chat"&&<Chat id={id} collaboration={collaboration} employeeId={employeeId}/>}
  {panel==="recording"&&<RecordingControls employeeId={employeeId} host={host} collaboration={collaboration} recording={recording}/>}
 </aside>;
}
