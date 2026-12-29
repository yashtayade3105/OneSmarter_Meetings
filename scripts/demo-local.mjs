/** Explicit local-only synthetic-data showcase. NOT a production identity provider or deployment server.
 * Creates and destroys its own temporary PostgreSQL. Never accepts DATABASE_URL.
 */
import { createServer } from "node:https";
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {trackedPool,closeTrackedPool} from "../tests/helpers/tracked-pool.mjs";
import { temporaryPostgres } from "../tests/helpers/temporary-postgres.mjs";
import { migrate } from "../dist/packages/persistence/src/database.js";
import { tokenDigest } from "../dist/packages/auth/src/identity.js";
import { Scheduler } from "../dist/packages/scheduling/src/scheduler.js";
import { createApi } from "../dist/apps/api/src/app.js";
import { LiveKitProvider } from "../dist/packages/media/src/provider.js";
import { localLiveKit } from "../tests/helpers/local-livekit.mjs";
import {isRtcPath,proxyMediaHttp,installMediaUpgrade} from "./demo-media-proxy.mjs";
const port=Number(process.env.DEMO_PORT??8443);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error("Invalid local demo port");
if(process.env.DATABASE_URL)throw Error("Unset DATABASE_URL before running the synthetic demo");
const origin="https://127.0.0.1:"+port,org="onesmarter_demo";
const webRoot=fileURLToPath(new URL("../dist/web",import.meta.url));
const certDir=await mkdtemp(join(tmpdir(),"onesmarter-demo-tls-"));
let db,pool,app,server,sfu,closeMediaSockets,stopping=false;
async function stop(){
 if(stopping)return;stopping=true;
 if(server){closeMediaSockets?.();server.closeAllConnections();await new Promise(r=>server.close(r));}
 try{if(app)await app.close();}finally{try{if(pool)await closeTrackedPool(pool);}finally{try{if(db)await db.stop();}finally{try{if(sfu)await sfu.stop();}finally{await rm(certDir,{recursive:true,force:true});}}}}
}
try{
 execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",join(certDir,"key.pem"),"-out",join(certDir,"cert.pem"),"-days","1","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
 if(process.env.LIVEKIT_TEST_BINARY)sfu=await localLiveKit(process.env.LIVEKIT_TEST_BINARY);
 db=await temporaryPostgres();pool=trackedPool({...db.options,max:12});await migrate(pool);
 await pool.query("INSERT INTO organizations(id,email_login_enabled) VALUES($1,true)",[org]);
 for(const [id,role] of [["demo_host","host"],["priya_sharma","employee"],["arjun_patil","employee"],["maya_deshmukh","employee"],["rohan_mehta","employee"],["demo_employee","employee"],["demo_admin","admin"]]){
  await pool.query("INSERT INTO employees(organization_id,employee_id,email,role) VALUES($1,$2,$3,$4)",[org,id,id+"@example.test",role]);
 }
 const sessions=new Map();
 for(const id of ["demo_host","demo_employee","demo_admin"]){const token=randomBytes(32).toString("hex");await pool.query("INSERT INTO sessions(token_digest,organization_id,employee_id,assurance,expires_at) VALUES($1,$2,$3,'mfa',clock_timestamp()+interval '2 hours')",[tokenDigest(token),org,id]);sessions.set(id,{token,code:randomBytes(16).toString("hex")});}
 const scheduler=new Scheduler(pool),token=sessions.get("demo_host").token;
 const ref=Date.now();
 for(const [title,minutes,duration] of [["Product & engineering sync",10,30],["Client delivery review",120,45],["Weekly team planning",1440,60],["Platform security review",2880,45]]){
  const d=new Date(ref+minutes*60000);const result=await scheduler.create(token,{title,localStart:d.toISOString().slice(0,16),timezone:"UTC",durationMinutes:duration,recurrence:{frequency:"once",interval:1,count:1}});
  await scheduler.invite(token,result.occurrences[0].id,"demo_employee");
 }
 app=await createApi({pool,origin,webRoot,...(sfu?{mediaProvider:new LiveKitProvider({internalUrl:sfu.internalUrl,publicUrl:origin.replace(/^https:/,"wss:"),apiKey:sfu.apiKey,apiSecret:sfu.apiSecret})}:{}),delivery:{send:async({email,token})=>console.log("Synthetic email for "+email+": "+token)}});
 await app.listen(0,"127.0.0.1");const upstream=new URL(await app.getUrl());
 const entry='<!doctype html><html lang="en"><meta charset="utf-8"><title>OneSmarter synthetic demo</title><h1>OneSmarter Connect · Local demo</h1><p>Temporary synthetic identities only. Enter a one-time demo code displayed in your terminal. Do not enter a real password or employee credential.</p><form method="post" action="/__demo"><label>Demo access code <input name="code" type="password" required minlength="32" maxlength="32" autocomplete="off"></label><button>Open demo workspace</button></form><p>Use a separate browser profile for the second identity. This page never exists in the normal API runner.</p></html>';
 server=createServer({key:await readFile(join(certDir,"key.pem")),cert:await readFile(join(certDir,"cert.pem"))},async(req,res)=>{
  if(req.headers.host!=="127.0.0.1:"+port){res.writeHead(400).end("Invalid host");return;}
  if(req.url==="/__demo"){
   res.setHeader("Cache-Control","no-store");res.setHeader("Content-Security-Policy","default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");res.setHeader("X-Content-Type-Options","nosniff");
   if(req.method==="GET"){res.setHeader("Content-Type","text/html; charset=utf-8");res.end(entry);return;}
   if(req.method!=="POST"||req.headers.origin!==origin||!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){res.writeHead(403).end("Forbidden");return;}
   let body="";for await(const chunk of req){body+=chunk;if(body.length>1024){res.writeHead(413).end();return;}}
   const code=new URLSearchParams(body).get("code")??"";const match=[...sessions.entries()].find(([,s])=>/^[a-f0-9]{32}$/.test(code)&&timingSafeEqual(Buffer.from(code),Buffer.from(s.code)));
   if(!match){res.writeHead(403).end("Invalid or already used demo code");return;}
   sessions.delete(match[0]);res.setHeader("Set-Cookie","__Host-onesmarter_session="+match[1].token+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=7200");res.writeHead(303,{Location:"/"}).end();return;
  }
  if(sfu&&isRtcPath(req.url)){proxyMediaHttp(req,res,sfu.port);return;}
  const proxy=http.request({hostname:"127.0.0.1",port:upstream.port,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode??502,r.headers);r.pipe(res);});
  proxy.on("error",()=>{if(!res.headersSent)res.writeHead(502);res.end("Local service unavailable");});req.pipe(proxy);
 });
 if(sfu)closeMediaSockets=installMediaUpgrade(server,sfu.port,origin);
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",resolve);});
 console.log("LOCAL SYNTHETIC DEMO — "+origin+"/__demo");
 console.log(sfu?"Real self-hosted LiveKit SFU enabled (local test).":"Media disabled — scheduling demo only.");
 console.log("Self-signed local TLS certificate. Confirm this exact loopback address; never bypass certificate warnings on public sites.");
 console.log("HOST_CODE="+sessions.get("demo_host").code);
 console.log("EMPLOYEE_CODE="+sessions.get("demo_employee").code);
 console.log("ADMIN_CODE="+sessions.get("demo_admin").code);
 console.log("Press Ctrl+C to delete the temporary database and certificate.");
 process.once("SIGINT",()=>void stop());process.once("SIGTERM",()=>void stop());
}catch(e){console.error("Local demo startup failed:",e instanceof Error?e.message:"unknown error");await stop();process.exitCode=1;}
