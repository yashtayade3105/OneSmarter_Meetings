// Test-only fixture. No claims of a connected SFU: API responses are intercepted in the browser test.
import {StrictMode,useState} from "react";
import {createRoot} from "react-dom/client";
import {api} from "../../apps/web/src/api";
import {useCollaboration} from "../../apps/web/src/use-collaboration";
import {useMeetingRecording} from "../../apps/web/src/use-meeting-recording";
import {CollaborationPanel,ReactionPicker,ReactionStrip,RecordingStatusBanner} from "../../apps/web/src/collaboration-panel";
import type {SidePanel} from "../../apps/web/src/collaboration-panel";
import "../../apps/web/src/styles.css";
import "../../apps/web/src/live-room.css";

function Fixture(){
 const host=location.search!=="?guest",employeeId=host?"demo_host":"demo_employee";
 const [connected,setConnected]=useState(true),[panel,setPanel]=useState<SidePanel>("people");
 const c=useCollaboration("fixture",connected),r=useMeetingRecording("fixture",host,connected,c);
 const raised=c.snapshot?.hands.includes(employeeId)??false;
 return <main style={{maxWidth:620,margin:"12px auto",padding:12,display:"grid",gap:10}}>
 <h1>Test-only collaboration fixture</h1>
 <div className="row wrap"><button className="button secondary" onClick={()=>{r.invalidate("disconnect");setConnected(false);}}>Disconnect fixture</button>
 <button className="button secondary" disabled={!c.fresh||c.busy} onClick={()=>void c.mutate(s=>api.raiseHand("fixture",!raised,s))}>{raised?"Lower hand":"Raise hand"}</button>
 <ReactionPicker id="fixture" collaboration={c}/></div>
 <ReactionStrip collaboration={c}/>
 <RecordingStatusBanner collaboration={c} recording={r} onOpen={()=>setPanel("recording")}/>
 <CollaborationPanel panel={panel} onSelect={setPanel} onClose={()=>setPanel("people")} id="fixture" employeeId={employeeId} host={host} collaboration={c} recording={r} people={<h3>Fixture people</h3>}/>
 </main>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><Fixture/></StrictMode>);
