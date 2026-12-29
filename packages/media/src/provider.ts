import {createHash} from "node:crypto";
import {AccessToken,RoomServiceClient,TrackSource} from "livekit-server-sdk";
import {reject} from "../../persistence/src/database.ts";

/** Server-side only. No API keys or provider administration grants cross the web boundary. */
export const ROOM_CAPACITY=13;
export const TOKEN_TTL_SECONDS=60;
export const roomName=(org:string,id:string)=>"os_"+createHash("sha256").update(org+"\0"+id).digest("hex");
export const participantIdentity=(org:string,id:string)=>"employee_"+createHash("sha256").update(org+"\0"+id).digest("hex").slice(0,40);
export type ProviderRoom={name:string;maxParticipants:number};
export interface MediaProvider{
  readonly publicUrl:string;
  find(name:string):Promise<ProviderRoom|null>;
  create(name:string):Promise<ProviderRoom>;
  remove(name:string):Promise<void>;
  participants(name:string):Promise<string[]>;
  disconnect(name:string,identity:string):Promise<void>;
  muteMicrophone?(name:string,identity:string):Promise<"muted"|"no_microphone">;
  token(name:string,identity:string,displayName:string,ttlSeconds:number):Promise<string>;
}
export type ProviderConfig={internalUrl:string;publicUrl:string;apiKey:string;apiSecret:string};
function exactOrigin(value:string,protocols:string[]):URL{
  let url:URL;try{url=new URL(value);}catch{throw Error("Invalid media origin");}
  if(!protocols.includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=="/")throw Error("Media URLs must be exact origins without credentials, paths or queries");
  return url;
}
export function readMediaConfig(env:NodeJS.ProcessEnv,localOnly=true):ProviderConfig|undefined{
  const values=[env.LIVEKIT_INTERNAL_URL,env.LIVEKIT_PUBLIC_URL,env.LIVEKIT_API_KEY,env.LIVEKIT_API_SECRET];
  if(values.every(v=>!v))return undefined;
  const [internalUrl,publicUrl,apiKey,apiSecret]=values;
  if(!internalUrl||!publicUrl||!apiKey||!apiSecret||!/^[A-Za-z0-9_-]{12,128}$/.test(apiKey)||apiSecret.length<32||apiSecret.length>256||/\s/.test(apiSecret))throw Error("Incomplete or invalid SFU settings");
  const internal=exactOrigin(internalUrl,localOnly?["http:","https:"]:["https:"]);
  const pub=exactOrigin(publicUrl,["wss:"]);
  if(localOnly&&!["127.0.0.1","[::1]","localhost"].includes(internal.hostname))throw Error("Local runner requires a loopback SFU administration origin");
  return {internalUrl:internal.origin,publicUrl:pub.origin,apiKey,apiSecret};
}
export class LiveKitProvider implements MediaProvider{
  readonly publicUrl:string;
  private readonly service:RoomServiceClient;
  private readonly config:ProviderConfig;
  constructor(config:ProviderConfig){this.config=config;this.publicUrl=config.publicUrl;
    this.service=new RoomServiceClient(config.internalUrl,config.apiKey,config.apiSecret,{requestTimeout:4,failover:false});}
  private async call<T>(f:()=>Promise<T>):Promise<T>{try{return await f();}catch{reject("MEDIA_PROVIDER_UNAVAILABLE");}}
  async find(name:string){return this.call(async()=>{const rooms=await this.service.listRooms([name]);const room=rooms.find(r=>r.name===name);return room?{name:room.name,maxParticipants:room.maxParticipants}:null;});}
  async create(name:string){return this.call(async()=>{const r=await this.service.createRoom({name,maxParticipants:ROOM_CAPACITY,emptyTimeout:180,departureTimeout:120});return {name:r.name,maxParticipants:r.maxParticipants};});}
  async remove(name:string){await this.call(()=>this.service.deleteRoom(name));}
  async participants(name:string){return this.call(async()=>(await this.service.listParticipants(name)).map(p=>p.identity));}
  async disconnect(name:string,identity:string){await this.call(()=>this.service.removeParticipant(name,identity,{revokeTokenTs:BigInt(Math.floor(Date.now()/1000))}));}
  async muteMicrophone(name:string,identity:string){
    return this.call(async()=>{
      const participant=await this.service.getParticipant(name,identity);
      const microphones=participant.tracks.filter(t=>t.source===TrackSource.MICROPHONE);
      if(!microphones.length)return "no_microphone" as const;
      for(const t of microphones)if(!t.muted)await this.service.mutePublishedTrack(name,identity,t.sid,true);
      return "muted" as const;
    });
  }
  async token(name:string,identity:string,displayName:string,ttlSeconds:number){
    if(!Number.isInteger(ttlSeconds)||ttlSeconds<1||ttlSeconds>TOKEN_TTL_SECONDS)reject("INVALID_REQUEST");
    const at=new AccessToken(this.config.apiKey,this.config.apiSecret,{identity,name:displayName,ttl:ttlSeconds});
    at.addGrant({room:name,roomJoin:true,roomCreate:false,roomAdmin:false,roomRecord:false,roomList:false,canPublish:true,canSubscribe:true,canPublishData:false,canUpdateOwnMetadata:false,canPublishSources:[TrackSource.CAMERA,TrackSource.MICROPHONE,TrackSource.SCREEN_SHARE,TrackSource.SCREEN_SHARE_AUDIO]});
    return at.toJwt();
  }
}
