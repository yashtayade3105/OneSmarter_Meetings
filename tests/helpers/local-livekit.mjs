/** Explicit test-only official LiveKit binary, isolated loopback and ephemeral credentials. */
import net from "node:net";
import dgram from "node:dgram";
import {execFileSync,spawn} from "node:child_process";
import {randomBytes} from "node:crypto";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {RoomServiceClient} from "livekit-server-sdk";

const host="127.0.0.1";
async function tcpPort(){const s=net.createServer();s.listen(0,host);await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function udpPort(){const s=dgram.createSocket("udp4");s.bind(0,host);await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
export async function localLiveKit(binary){
 if(!binary)throw Error("LIVEKIT_TEST_BINARY must point to a reviewed official LiveKit 1.14.1 binary");
 const v=execFileSync(binary,["--version"],{encoding:"utf8",timeout:5000});if(!/\b1\.14\.1\b/.test(v))throw Error("LiveKit test binary must be version 1.14.1");
 const dir=await mkdtemp(join(tmpdir(),"os-livekit-test-"));
 const [port,tcp,udp]=await Promise.all([tcpPort(),tcpPort(),udpPort()]);
 const apiKey="os_test_"+randomBytes(12).toString("hex"),apiSecret=randomBytes(32).toString("hex");
 const internalUrl="http://"+host+":"+port;
 const config=`port: ${port}
bind_addresses: ["127.0.0.1"]
rtc:
  tcp_port: ${tcp}
  udp_port: ${udp}
  use_external_ip: false
  node_ip: 127.0.0.1
  enable_loopback_candidate: true
  ips:
    includes: ["127.0.0.0/8"]
room:
  auto_create: false
  max_participants: 13
token_revocation:
  enabled: true
  ttl: 5m
logging:
  level: warn
keys:
  ${apiKey}: "${apiSecret}"
`;
 const path=join(dir,"livekit.yaml");await writeFile(path,config,{mode:0o600});
 const proc=spawn(binary,["--config",path],{stdio:["ignore","pipe","pipe"]});
 let log="";for(const stream of [proc.stdout,proc.stderr])stream.on("data",b=>{log=(log+b).slice(-8000);if(process.env.LIVEKIT_TEST_DEBUG)console.error(String(b).replaceAll(apiSecret,"[redacted]").replaceAll(apiKey,"[redacted]"));});
 const closed=once(proc,"close");
 async function stop(){try{if(proc.exitCode===null&&proc.signalCode===null)proc.kill("SIGTERM");const timeout=setTimeout(()=>proc.kill("SIGKILL"),5000);await closed;clearTimeout(timeout);}finally{await rm(dir,{recursive:true,force:true});}}
 try{
  const client=new RoomServiceClient(internalUrl,apiKey,apiSecret,{requestTimeout:1,failover:false});
  for(let i=0;i<50;i++){if(proc.exitCode!==null)throw Error("LiveKit exited: "+log.replaceAll(apiSecret,"[redacted]").replaceAll(apiKey,"[redacted]"));try{await client.listRooms();return {port,internalUrl,apiKey,apiSecret,stop,client};}catch{await new Promise(r=>setTimeout(r,200));}}
  throw Error("LiveKit failed to initialize: "+log.replaceAll(apiSecret,"[redacted]").replaceAll(apiKey,"[redacted]"));
 }catch(e){await stop();throw e;}
}
