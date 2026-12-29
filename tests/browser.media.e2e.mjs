import {chromium} from "playwright";
import {spawn} from "node:child_process";
import net from "node:net";
import {once} from "node:events";
import {stat} from "node:fs/promises";
import assert from "node:assert/strict";
if(!process.env.LIVEKIT_TEST_BINARY)throw Error("Set LIVEKIT_TEST_BINARY to the verified official LiveKit 1.14.1 server");
const listener=net.createServer();listener.listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;await new Promise(r=>listener.close(r));
const env={...process.env,DEMO_PORT:String(port)};delete env.DATABASE_URL;
const demo=spawn(process.execPath,["scripts/demo-local.mjs"],{env,stdio:["ignore","pipe","pipe"]});const stopped=once(demo,"close");let logs="",browser;
demo.stdout.on("data",b=>logs+=b);demo.stderr.on("data",b=>logs+=b);
const base="https://127.0.0.1:"+port;
async function waitCode(k){for(let i=0;i<150;i++){if(demo.exitCode!==null)throw Error("Real SFU demo failed to start: "+logs.replace(/(HOST_CODE|EMPLOYEE_CODE|ADMIN_CODE)=[a-f0-9]+/g,"$1=[redacted]"));const v=new RegExp(k+"=([a-f0-9]{32})").exec(logs)?.[1];if(v)return v;await new Promise(r=>setTimeout(r,200));}throw Error("Real SFU demo startup timed out");}
try{
 const hostCode=await waitCode("HOST_CODE"),employeeCode=await waitCode("EMPLOYEE_CODE");
 const args=["--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--allow-loopback-in-peer-connection","--disable-background-timer-throttling","--disable-renderer-backgrounding"];
 if(process.env.BROWSER_NO_SANDBOX==="1")args.push("--no-sandbox","--disable-dev-shm-usage");
 browser=await chromium.launch({headless:true,args,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 async function login(code){const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:900},permissions:["camera","microphone"]});const p=await ctx.newPage();await p.goto(base+"/__demo");await p.getByLabel("Demo access code").fill(code);await p.getByRole("button",{name:"Open demo workspace"}).click();await p.getByRole("heading",{name:/Hello,/}).waitFor();return p;}
 const host=await login(hostCode),guest=await login(employeeCode);
 const meeting=/Product & engineering sync/;await guest.getByRole("button",{name:meeting}).click();await guest.getByRole("button",{name:"Request to join waiting room"}).click();
 await host.getByRole("button",{name:meeting}).click();await host.getByRole("button",{name:"Start meeting",exact:true}).click();
 await host.getByText("Connected",{exact:true}).waitFor({timeout:45000});await host.getByRole("button",{name:"Admit",exact:true}).click();
 await guest.getByRole("button",{name:"Refresh waiting status"}).click();await guest.getByRole("button",{name:"Enter meeting"}).click();await guest.getByText("Connected",{exact:true}).waitFor({timeout:45000});
 const pages=[host,guest];for(const p of pages){await p.getByRole("button",{name:"Start camera"}).click();await p.getByRole("button",{name:"Stop camera"}).waitFor();await p.getByRole("button",{name:"Unmute",exact:true}).click();await p.getByRole("button",{name:"Mute",exact:true}).waitFor();}
 for(const p of pages){await p.waitForFunction(()=>[...document.querySelectorAll(".remote-camera")].some(v=>v.videoWidth>0&&v.readyState>=2),{}, {timeout:30000});await p.waitForFunction(()=>[...document.querySelectorAll("audio")].some(v=>v.srcObject?.getAudioTracks().some(t=>t.readyState==="live")),{}, {timeout:30000});}
 console.log("PASS: two browsers exchange actual audio/video tracks via self-hosted SFU");
 await host.getByRole("button",{name:"Stop camera"}).click();await guest.waitForFunction(()=>!document.querySelector(".remote-camera"),{}, {timeout:10000});console.log("PASS: remote camera-off clears frame");
 await host.evaluate(()=>{navigator.mediaDevices.getDisplayMedia=async()=>{
  const c=document.createElement("canvas");c.width=1280;c.height=720;const ctx=c.getContext("2d");
  let frame=0;const draw=()=>{ctx.fillStyle=frame++%2?"#b91c2c":"#202c3b";ctx.fillRect(0,0,1280,720);ctx.fillStyle="#fff";ctx.font="44px Arial";ctx.fillText("Synthetic screen share "+frame,60,100);};
  draw();const stream=c.captureStream(10),track=stream.getVideoTracks()[0];
  const timer=setInterval(()=>{if(track.readyState!=="live"){clearInterval(timer);return;}draw();},100);
  return stream;
 };});
 await host.getByRole("button",{name:"Share screen"}).click();await host.getByRole("button",{name:"Stop sharing"}).waitFor({timeout:20000});await guest.waitForFunction(()=>document.querySelector(".presentation-video")?.videoWidth>0,{}, {timeout:20000});
 await guest.getByRole("button",{name:"Fullscreen presentation",exact:true}).click();await guest.waitForFunction(()=>!!document.fullscreenElement);
 await guest.getByRole("button",{name:"Exit fullscreen presentation",exact:true}).click();await host.getByRole("button",{name:"Stop sharing"}).click();
 await guest.waitForFunction(()=>!document.querySelector(".presentation-video"),{}, {timeout:15000});console.log("PASS: actual SFU screen track, fit-to-view, fullscreen and cleanup");

 // Real connected room; collaboration uses the backend and does not read private display content.
 await host.getByRole("button",{name:"Active speaker view",exact:true}).click();
 await host.locator(".speaker-stage .live-tile").waitFor();
 await host.getByRole("button",{name:"Gallery view",exact:true}).click();
 await host.locator(".live-gallery .live-tile").first().waitFor();
 for(const p of pages)await p.getByRole("button",{name:"Chat",exact:true}).click();
 await host.getByLabel("Message",{exact:true}).fill("Synthetic test message — hello!");
 await host.getByRole("button",{name:"Send",exact:true}).click();
 for(const p of pages)await p.getByRole("log",{name:"Meeting chat"}).getByText("Synthetic test message — hello!",{exact:true}).waitFor({timeout:20000});
 await guest.getByRole("button",{name:"Raise hand",exact:true}).click();
 await guest.getByRole("button",{name:"Lower hand",exact:true}).waitFor({timeout:20000});
 await host.getByRole("button",{name:"People",exact:true}).click();
 await host.getByRole("heading",{name:/Raised hands/}).waitFor({timeout:20000});
 await guest.getByRole("button",{name:"Lower hand",exact:true}).click();
 await host.getByRole("heading",{name:/Raised hands/}).waitFor({state:"hidden",timeout:20000});
 await guest.getByRole("button",{name:"React",exact:true}).click();
 await guest.getByRole("button",{name:"Applause",exact:true}).click();
 await host.locator(".live-reaction").filter({hasText:"👏"}).waitFor({timeout:20000});
 console.log("PASS: connected-browser collaboration, raise/lower hand, reaction and active speaker layout");

 await host.getByRole("button",{name:"Mute Demo Employee",exact:true}).click();
 await host.getByRole("button",{name:"Confirm mute",exact:true}).click();
 await guest.getByRole("button",{name:"Unmute",exact:true}).waitFor({timeout:15000});
 console.log("PASS: host moderation mutes a remote microphone without unmuting permission");

 // Only a generated canvas is selected by the explicit recording action. This test
 // provides no audio track and does not capture any real screen or microphone.
 await host.evaluate(()=>{navigator.mediaDevices.getDisplayMedia=async()=>{
  const canvas=document.createElement("canvas");canvas.width=640;canvas.height=360;
  const ctx=canvas.getContext("2d");let frame=0;
  const draw=()=>{ctx.fillStyle=frame++%2?"#b91c2c":"#202c3b";ctx.fillRect(0,0,640,360);ctx.fillStyle="#fff";ctx.font="24px Arial";ctx.fillText("Synthetic local recording",25,55);ctx.fillText(String(frame),25,100);};draw();
  const stream=canvas.captureStream(15),track=stream.getVideoTracks()[0];window.__testRecordingTrack=track;
  const timer=setInterval(()=>{if(track.readyState!=="live"){clearInterval(timer);return;}draw();},100);
  return stream;
 };});
 for(const p of pages)await p.getByRole("button",{name:"Recording",exact:true}).click();
 await host.getByRole("button",{name:"Request recording consent",exact:true}).click();
 const startRecording=host.getByRole("button",{name:"Choose source & start recording",exact:true});
 await startRecording.waitFor({timeout:20000});
 assert.equal(await startRecording.isDisabled(),true,"Recording must wait for every consent");
 for(const p of pages)await p.getByRole("button",{name:"I agree to this recording",exact:true}).click({timeout:20000});
 await startRecording.click({timeout:20000});
 await host.getByText("Recording locally",{exact:true}).waitFor({timeout:20000});
 await guest.getByText("Host recording reported",{exact:true}).waitFor({timeout:20000});
 await guest.getByRole("button",{name:"Withdraw consent",exact:true}).click();
 const download=host.getByRole("link",{name:"Download recording",exact:true});
 await download.waitFor({timeout:40000});
 // Exercise the actual download link, rather than fetching a blob URL via CSP-restricted connect-src.
 const fileEvent=host.waitForEvent("download",{timeout:20000});
 await download.click();const file=await fileEvent;
 assert.equal(await file.failure(),null,"Browser download succeeds");
 const recordingBytes=(await stat(await file.path())).size;
 assert.ok(recordingBytes>0,"A real browser-generated local media file was downloaded");
 assert.equal(await host.evaluate(()=>window.__testRecordingTrack.readyState),"ended");
 await host.getByText(/No audio track supplied/).first().waitFor();
 await host.getByRole("button",{name:"Discard local recording",exact:true}).click();
 await download.waitFor({state:"hidden"});
 console.log("PASS: explicit consent, local synthetic display recording, withdrawal cleanup and ready-to-download file (without audio)");
 await host.getByRole("button",{name:"People",exact:true}).click();
 await host.getByRole("button",{name:"End for all",exact:true}).click();await host.getByRole("button",{name:"Confirm end for all"}).click();await host.getByRole("heading",{name:/Hello,/}).waitFor();await guest.getByText("Not connected",{exact:true}).waitFor({timeout:30000});console.log("PASS: end for all disconnects the other browser");
 assert.equal(await guest.locator(".remote-camera").count(),0);
}finally{await browser?.close();demo.kill("SIGTERM");await stopped;}
