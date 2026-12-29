/** Actual LiveKit SDK protocol requests against a loopback Twirp-shaped fixture.
 * This checks integration contracts, not SFU media transport. */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {TokenVerifier} from "livekit-server-sdk";
import {LiveKitProvider,roomName,participantIdentity} from "../dist/packages/media/src/provider.js";
test("LiveKit SDK adapter scopes and signs administrative requests and enforces room capacity",async()=>{
 const apiKey="os_fixture_admin",apiSecret=randomBytes(32).toString("hex"),verifier=new TokenVerifier(apiKey,apiSecret),rooms=new Map(),calls=[];
 const server=http.createServer(async(req,res)=>{
  try{
   const claims=await verifier.verify((req.headers.authorization??"").replace(/^Bearer /,""));let data="";for await(const chunk of req)data+=chunk;const body=JSON.parse(data||"{}");
   const action=req.url.split("/").at(-1);calls.push({action,body,claims});res.setHeader("Content-Type","application/json");
   switch(action){
    case "ListRooms":res.end(JSON.stringify({rooms:[...rooms.values()].filter(r=>!body.names?.length||body.names.includes(r.name))}));break;
    case "CreateRoom":{const r={name:body.name,maxParticipants:body.maxParticipants,sid:"RM_fixture"};rooms.set(r.name,r);res.end(JSON.stringify(r));break;}
    case "ListParticipants":res.end(JSON.stringify({participants:[{identity:"synthetic_identity"}]}));break;
    case "GetParticipant":res.end(JSON.stringify({identity:body.identity,tracks:[{sid:"TR_mic",source:"MICROPHONE",muted:false},{sid:"TR_cam",source:"CAMERA",muted:false},{sid:"TR_muted",source:"MICROPHONE",muted:true}]}));break;
    case "MutePublishedTrack":res.end(JSON.stringify({track:{sid:body.trackSid,source:"MICROPHONE",muted:true}}));break;
    case "RemoveParticipant":res.end("{}");break;
    case "DeleteRoom":rooms.delete(body.room);res.end("{}");break;
    default:res.writeHead(404).end(JSON.stringify({code:"not_found",msg:"unknown"}));
   }
  }catch{res.writeHead(500).end(JSON.stringify({code:"internal",msg:"fixture error"}));}
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");
 try{
  const p=new LiveKitProvider({internalUrl:"http://127.0.0.1:"+server.address().port,publicUrl:"wss://media.example.test",apiKey,apiSecret});
  const name=roomName("company_a","room_x");assert.notEqual(name,roomName("company_b","room_x"));assert.notEqual(participantIdentity("company_a","alice"),participantIdentity("company_b","alice"));
  assert.equal(await p.find(name),null);assert.deepEqual(await p.create(name),{name,maxParticipants:13});assert.deepEqual(await p.find(name),{name,maxParticipants:13});
  assert.deepEqual(await p.participants(name),["synthetic_identity"]);assert.equal(await p.muteMicrophone(name,"synthetic_identity"),"muted");await p.disconnect(name,"synthetic_identity");await p.remove(name);assert.equal(await p.find(name),null);
  const create=calls.find(c=>c.action==="CreateRoom");assert.equal(create.claims.video.roomCreate,true);assert.equal(create.body.maxParticipants,13);assert.equal(create.body.emptyTimeout,180);
  const mutes=calls.filter(c=>c.action==="MutePublishedTrack");assert.equal(mutes.length,1);assert.equal(mutes[0].body.trackSid,"TR_mic");assert.equal(mutes[0].body.muted,true);assert.equal(mutes[0].claims.video.roomAdmin,true);
  const remove=calls.find(c=>c.action==="RemoveParticipant");assert.equal(remove.claims.video.roomAdmin,true);assert.equal(remove.claims.video.room,name);assert.ok(Number(remove.body.revokeTokenTs)>0);
  const join=await verifier.verify(await p.token(name,"employee_opaque","Test user",30));assert.equal(join.video.roomJoin,true);assert.equal(join.video.room,name);assert.equal(join.video.roomAdmin,false);
  await assert.rejects(p.token(name,"employee_opaque","Test user",61),e=>e.code==="INVALID_REQUEST");
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
