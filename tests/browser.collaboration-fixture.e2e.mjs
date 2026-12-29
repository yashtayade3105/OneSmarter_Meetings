/** UI-only integration against controlled API fixtures. No SFU or production endpoints. */
import {createServer} from "vite";
import react from "@vitejs/plugin-react";
import {chromium} from "playwright";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("..",import.meta.url));
const server=await createServer({root,configFile:false,plugins:[react()],server:{host:"127.0.0.1",port:0},logLevel:"error"});
await server.listen();
const addr=server.httpServer.address();
assert.equal(typeof addr,"object");
const base="http://127.0.0.1:"+addr.port+"/tests/fixtures/collaboration.html";
const people=["demo_host","demo_employee"],msg=[],hands=new Set(),reactions=[];
let recording={state:"idle",requestId:null,required:[],consented:[]},sequence=0,recordingSeq=0;
const calls={demo_host:[],demo_employee:[]},errors=[];
let browser;
try{
 const args=process.env.BROWSER_NO_SANDBOX==="1"?["--no-sandbox","--disable-dev-shm-usage"]:[];
 browser=await chromium.launch({headless:true,args,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 async function make(employeeId){
  const page=await browser.newPage({viewport:{width:540,height:900}});
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/v1/occurrences/fixture/collaboration**",async route=>{
   const rq=route.request(),url=new URL(rq.url()),op=url.pathname.split("/collaboration")[1],body=rq.postDataJSON()??{};
   let result={ok:true},status=200;
   if(rq.method()==="GET"){
    calls[employeeId].push(Date.now());
    const after=Number(url.searchParams.get("after")??0),messages=msg.filter(m=>m.id>after);
    result={messages,cursor:messages.at(-1)?.id??after,hands:[...hands],reactions:[...reactions],recording:{...recording},people};
   }else if(op==="/chat"){msg.push({id:++sequence,employeeId,text:body.text,createdAt:new Date().toISOString()});}
   else if(op==="/hand"){if(body.raised)hands.add(employeeId);else hands.delete(employeeId);}
   else if(op==="/reaction"){reactions.push({id:++sequence,employeeId,emoji:body.emoji,createdAt:new Date().toISOString()});}
   else if(op==="/recording/request"){recording={state:"requested",requestId:"request-"+(++recordingSeq),required:people,consented:[]};result={ok:true,requestId:recording.requestId};}
   else if(op?.startsWith("/recording/")){
    if(recording.requestId!==body.requestId){status=409;result={error:{code:"STALE_RECORDING_REQUEST"}};}
    else if(op==="/recording/consent"){recording=body.consent?{...recording,consented:[...new Set([...recording.consented,employeeId])]}:{state:"idle",requestId:null,required:[],consented:[]};}
    else if(op==="/recording/start"){assert.equal(employeeId,"demo_host");assert.ok(people.every(p=>recording.consented.includes(p)));recording={...recording,state:"recording"};}
    else if(op==="/recording/stop"){recording={state:"idle",requestId:null,required:[],consented:[]};}
   }
   await route.fulfill({status,json:result});
  });
  await page.goto(base+(employeeId==="demo_employee"?"?guest":""));
  await page.getByRole("heading",{name:"Test-only collaboration fixture"}).waitFor();
  return page;
 }
 const host=await make("demo_host"),guest=await make("demo_employee");
 for(const p of [host,guest])await p.getByRole("button",{name:"Chat tab"}).click();
 await host.getByLabel("Message",{exact:true}).fill("Fixture message");
 await host.getByRole("button",{name:"Send",exact:true}).click();
 await guest.getByRole("log").getByText("Fixture message",{exact:true}).waitFor({timeout:20000});
 await guest.getByRole("button",{name:"Raise hand"}).click();
 await host.getByRole("button",{name:"People tab"}).click();
 await host.getByRole("heading",{name:/Raised hands/}).waitFor({timeout:20000});
 await guest.getByRole("button",{name:"Lower hand"}).click();
 await host.getByRole("heading",{name:/Raised hands/}).waitFor({state:"hidden",timeout:20000});
 await guest.getByRole("button",{name:"React",exact:true}).click();
 await guest.getByRole("button",{name:"Applause",exact:true}).click();
 await host.locator(".live-reaction").filter({hasText:"👏"}).waitFor({timeout:20000});
 console.log("PASS: UI-only chat, hand and reaction controls");
 await host.evaluate(()=>{navigator.mediaDevices.getDisplayMedia=async()=>{
  const canvas=document.createElement("canvas");canvas.width=320;canvas.height=180;const ctx=canvas.getContext("2d");
  let frame=0;const draw=()=>{ctx.fillStyle=frame++%2?"#b91c2c":"#202c3b";ctx.fillRect(0,0,320,180);};draw();
  const stream=canvas.captureStream(15),track=stream.getVideoTracks()[0];window.__fixtureCapture=track;
  const timer=setInterval(()=>{if(track.readyState!=="live"){clearInterval(timer);return;}draw();},80);return stream;
 };});
 for(const p of [host,guest])await p.getByRole("button",{name:"Recording tab",exact:true}).click();
 await host.getByRole("button",{name:"Request recording consent",exact:true}).click();
 const start=host.getByRole("button",{name:"Choose source & start recording",exact:true});
 await start.waitFor({timeout:15000});assert.equal(await start.isDisabled(),true);
 for(const p of [host,guest])await p.getByRole("button",{name:"I agree to this recording",exact:true}).click({timeout:15000});
 await start.click({timeout:20000});
 await host.getByText("Recording locally",{exact:true}).waitFor();
 await guest.getByText("Host recording reported",{exact:true}).waitFor({timeout:15000});
 await guest.getByRole("button",{name:"Withdraw consent",exact:true}).click();
 const download=host.getByRole("link",{name:"Download recording",exact:true});
 await download.waitFor({timeout:20000});
 assert.equal(await host.evaluate(()=>window.__fixtureCapture.readyState),"ended");
 const bytes=await download.evaluate(async link=>(await(await fetch(link.href)).blob()).size);
 assert.ok(bytes>0);
 await host.getByText(/No audio track supplied/).first().waitFor();
 await host.getByRole("button",{name:"Discard local recording",exact:true}).click();
 await download.waitFor({state:"hidden"});
 console.log("PASS: UI-only generation-bound consent, real synthetic local MediaRecorder output, withdrawal cleanup, local discard");
 await host.getByRole("button",{name:"Disconnect fixture",exact:true}).click();
 const n=calls.demo_host.length;await host.waitForTimeout(4500);assert.equal(calls.demo_host.length,n);
 // StrictMode may create one aborted initial request. All subsequent polls are sequential and bounded.
 const timestamps=calls.demo_host.slice(2);assert.ok(timestamps.every((v,i)=>i===0||v-timestamps[i-1]>=3500));
 assert.deepEqual(errors,[]);
 console.log("PASS: UI-only polling cadence, disconnect cleanup and no uncaught browser errors");
}finally{await browser?.close();await server.close();}
