/**
 * Bounded real SFU capacity smoke: 2 concurrent rooms, 13 authorized SDK clients each.
 * Publishes synthetic low-resolution video and audio for every seat. Measures received
 * RTP byte growth, not production QoE or 26 independent physical devices.
 * No external hosts, production credentials, or captured human content.
 */
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {execFileSync} from "node:child_process";
import {createServer} from "node:https";
import {once} from "node:events";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
import {chromium} from "playwright";
import {localLiveKit} from "./helpers/local-livekit.mjs";
import {temporaryPostgres} from "./helpers/temporary-postgres.mjs";
import {trackedPool,closeTrackedPool} from "./helpers/tracked-pool.mjs";
import {migrate} from "../dist/packages/persistence/src/database.js";
import {tokenDigest} from "../dist/packages/auth/src/identity.js";
import {createApi} from "../dist/apps/api/src/app.js";
import {LiveKitProvider,participantIdentity,roomName} from "../dist/packages/media/src/provider.js";
import {MediaCoordinator} from "../dist/packages/media/src/coordinator.js";
import {isRtcPath,proxyMediaHttp,installMediaUpgrade} from "../scripts/demo-media-proxy.mjs";

if(!process.env.LIVEKIT_TEST_BINARY)throw Error("Set LIVEKIT_TEST_BINARY to the pinned official SFU");
const org="capacity_smoke",seatCount=13,teams=Array.from({length:2},(_,i)=>Array.from({length:seatCount},(_,j)=>"team"+i+"_seat"+j));
const keys=new Map(),states=[];
const dir=await mkdtemp(join(tmpdir(),"os-capacity-"));
let sfu,db,pool,api,https,browser,closeSockets,origin,base,provider;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function boot(){
  sfu=await localLiveKit(process.env.LIVEKIT_TEST_BINARY);
  db=await temporaryPostgres();pool=trackedPool({...db.options,max:12});await migrate(pool);
  await pool.query("INSERT INTO organizations(id) VALUES($1)",[org]);
  for(const team of teams)for(const [i,id] of team.entries()){
    const token=randomBytes(32).toString("hex");keys.set(id,token);
    await pool.query("INSERT INTO employees(organization_id,employee_id,email,role) VALUES($1,$2,$3,$4)",[org,id,id+"@example.test",i===0?"host":"employee"]);
    await pool.query("INSERT INTO sessions(token_digest,organization_id,employee_id,assurance,expires_at) VALUES($1,$2,$3,'mfa',clock_timestamp()+interval '1 hour')",[tokenDigest(token),org,id]);
  }
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",join(dir,"key.pem"),"-out",join(dir,"cert.pem"),"-days","1","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
  const sdk=await readFile(createRequire(import.meta.url).resolve("livekit-client"));
  https=createServer({key:await readFile(join(dir,"key.pem")),cert:await readFile(join(dir,"cert.pem"))},(req,res)=>{
    if(req.headers.host!==new URL(origin).host){res.writeHead(400).end();return;}
    if(isRtcPath(req.url)){proxyMediaHttp(req,res,sfu.port);return;}
    if(req.url==="/sdk.js"){res.writeHead(200,{"Content-Type":"text/javascript"}).end(sdk);return;}
    if(req.url==="/"){res.writeHead(200,{"Content-Type":"text/html"}).end('<!doctype html><title>Synthetic capacity smoke</title><script src="/sdk.js"></script>');return;}
    res.writeHead(404).end();
  });
  https.listen(0,"127.0.0.1");await once(https,"listening");
  origin="https://127.0.0.1:"+https.address().port;
  closeSockets=installMediaUpgrade(https,sfu.port,origin);
  provider=new LiveKitProvider({internalUrl:sfu.internalUrl,publicUrl:origin.replace("https:","wss:"),apiKey:sfu.apiKey,apiSecret:sfu.apiSecret});
  api=await createApi({pool,origin,mediaProvider:provider,reconcileIntervalMs:0});await api.listen(0,"127.0.0.1");base=await api.getUrl();
}
async function request(path,id,body){
  const headers={cookie:"__Host-onesmarter_session="+keys.get(id),origin,"x-onesmarter-csrf":"1","content-type":"application/json"};
  const r=await fetch(base+"/v1"+path,{headers,...(body!==undefined?{method:"POST",body:JSON.stringify(body)}:{})});
  return {status:r.status,data:await r.json()};
}
async function post(path,id,body={}){
  const r=await request(path,id,body);
  assert.ok(r.status>=200&&r.status<300,path+": "+r.status+" "+(r.data.error?.code??""));return r.data;
}
async function setupRoom(team,index){
  const d=new Date(Date.now()+5*60000);
  const result=await post("/meetings",team[0],{title:"Capacity smoke "+index,localStart:d.toISOString().slice(0,16),timezone:"UTC",durationMinutes:30,recurrence:{frequency:"once",interval:1,count:1}});
  const path="/occurrences/"+result.occurrences[0].id;
  await post(path+"/media/start",team[0]);
  for(const id of team.slice(1)){
    await post(path+"/invitations",team[0],{employeeId:id});await post(path+"/waiting-room",id);await post(path+"/waiting-room/"+id+"/decision",team[0],{decision:"admit"});
  }
  const detail=await request(path,team[0]);assert.equal(detail.status,200);
  return {team,path,name:roomName(org,detail.data.roomId),identities:team.map(id=>participantIdentity(org,id))};
}
async function createClientPage(){
  const ctx=await browser.newContext({ignoreHTTPSErrors:true});
  const page=await ctx.newPage();await page.goto(origin);await page.waitForFunction(()=>Boolean(window.LivekitClient?.Room));
  await page.evaluate(()=>{
    const clients=new Map(),canvas=document.createElement("canvas");canvas.width=160;canvas.height=90;
    const c=canvas.getContext("2d");let tick=0;
    function draw(){c.fillStyle=tick++%2?"#1259b8":"#3b8b76";c.fillRect(0,0,160,90);c.fillStyle="white";c.font="16px Arial";c.fillText(String(tick),20,40);}
    draw();const timer=setInterval(draw,200),video=canvas.captureStream(5).getVideoTracks()[0];
    const audioContext=new AudioContext(),osc=audioContext.createOscillator(),gain=audioContext.createGain(),dest=audioContext.createMediaStreamDestination();
    osc.frequency.value=440;gain.gain.value=0.025;osc.connect(gain).connect(dest);osc.start();
    window.capacity={
      async join({id,grant}){
        await audioContext.resume();
        const {Room,Track}=window.LivekitClient;
        const room=new Room({adaptiveStream:false,dynacast:false});clients.set(id,room);
        await room.connect(grant.url,grant.token,{autoSubscribe:true});
        await room.localParticipant.publishTrack(video.clone(),{source:Track.Source.Camera,simulcast:false,videoCodec:"vp8",videoEncoding:{maxBitrate:100000,maxFramerate:5}});
        await room.localParticipant.publishTrack(dest.stream.getAudioTracks()[0].clone(),{source:Track.Source.Microphone,dtx:false,red:false});
      },
      async sample(){
        const result=[];
        for(const [id,room] of clients){
          const peers=[...room.remoteParticipants.keys()].sort(),tracks=[];
          for(const p of room.remoteParticipants.values())for(const pub of p.trackPublications.values()){
            const track=pub.track;if(!track||!pub.isSubscribed)continue;
            const report=await track.getRTCStatsReport();
            // A concrete receiver's inbound RTP stats, not a subscribed event alone.
            let bytes=0;for(const item of report?.values()??[])if(item.type==="inbound-rtp")bytes+=item.bytesReceived??0;
            tracks.push({peer:p.identity,kind:track.kind,sid:pub.trackSid,bytes});
          }
          result.push({id,state:room.state,peers,tracks});
        }
        return result;
      },
      async cleanup(){await Promise.allSettled([...clients.values()].map(room=>room.disconnect()));clearInterval(timer);video.stop();dest.stream.getTracks().forEach(t=>t.stop());osc.stop();await audioContext.close();}
    };
  });
  return page;
}
async function readSamples(pages){return (await Promise.all(pages.map(p=>p.evaluate(()=>window.capacity.sample())))).flat();}
function verify(samples,prior){
  if(samples.length!==26)return false;
  for(const sample of samples){
    const team=states.find(s=>s.identities.includes(sample.id));if(!team||sample.state!=="connected")return false;
    const expected=team.identities.filter(x=>x!==sample.id).sort();
    if(JSON.stringify(sample.peers)!==JSON.stringify(expected)||sample.tracks.length!==24)return false;
    for(const peer of expected)for(const kind of ["audio","video"]){
      const t=sample.tracks.find(x=>x.peer===peer&&x.kind===kind);
      if(!t||t.bytes<=0)return false;
      if(prior){const old=prior.find(x=>x.id===sample.id)?.tracks.find(x=>x.sid===t.sid);if(!old||t.bytes<=old.bytes)return false;}
    }
  }
  return true;
}
try{
  await boot();
  for(const [i,team] of teams.entries())states.push(await setupRoom(team,i));
  assert.equal((await request(states[1].path+"/media/token",teams[0][0],{})).status,404);
  const args=["--autoplay-policy=no-user-gesture-required","--allow-loopback-in-peer-connection","--disable-background-timer-throttling","--disable-renderer-backgrounding"];
  if(process.env.BROWSER_NO_SANDBOX==="1")args.push("--no-sandbox","--disable-dev-shm-usage");
  browser=await chromium.launch({headless:true,args,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const pages=await Promise.all(teams.map(()=>createClientPage()));
  for(let i=0;i<seatCount;i++){
    // Each seat gets a freshly minted short-lived grant. Join both rooms in parallel.
    await Promise.all(states.map(async(s,j)=>{const grant=await post(s.path+"/media/token",s.team[i]);await pages[j].evaluate(x=>window.capacity.join(x),{id:s.identities[i],grant});}));
  }
  for(const s of states){const actual=(await provider.participants(s.name)).sort();assert.deepEqual(actual,[...s.identities].sort());}
  let first;
  for(let i=0;i<30;i++){const sample=await readSamples(pages);if(verify(sample)){first=sample;break;}await wait(2000);}
  assert.ok(first,"26 connected clients must receive nonzero RTP for all same-room audio/video tracks");
  await wait(10000);
  const second=await readSamples(pages);assert.ok(verify(second,first),"Each of 624 inbound audio/video tracks must show RTP byte growth over 10 seconds");
  const coordinator=new MediaCoordinator(pool,provider);assert.equal((await coordinator.reconcile()).failures,0);
  for(const s of states){
    const report=await request(s.path+"/attendance",s.team[0]);assert.equal(report.status,200);assert.equal(report.data.observed,13);
  }
  console.log("PASS: 26 authorized SFU clients (2x13), 624 inbound audio/video tracks with increasing RTP bytes; room isolation and attendance verified. Synthetic low-resolution 10-second smoke only.");
  await Promise.all(states.map(s=>post(s.path+"/media/end",s.team[0])));
  for(const s of states)assert.equal(await provider.find(s.name),null);
  await Promise.all(pages.map(p=>p.evaluate(()=>window.capacity.cleanup())));
  console.log("PASS: both rooms ended and removed");
}finally{
  try{await browser?.close();}finally{try{closeSockets?.();if(https?.listening){https.closeAllConnections();await new Promise(r=>https.close(r));}}finally{try{await api?.close();}finally{try{if(pool)await closeTrackedPool(pool);}finally{try{await db?.stop();}finally{try{await sfu?.stop();}finally{await rm(dir,{recursive:true,force:true});}}}}}}
}
