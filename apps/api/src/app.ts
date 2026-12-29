import "reflect-metadata";
import {createHash} from "node:crypto";
import {
  Body, Catch, Controller, Get, HttpCode, HttpException,
  Inject, Module, Param, Post, Query, Req, Res,
} from "@nestjs/common";
import type { ArgumentsHost, ExceptionFilter, INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { Pool } from "pg";
import express from "express";
import type { Request,Response,NextFunction } from "express";
import helmet from "helmet";
import { z } from "zod";
import { IdentityService } from "../../../packages/auth/src/identity.ts";
import type { LoginDelivery } from "../../../packages/auth/src/identity.ts";
import { Scheduler } from "../../../packages/scheduling/src/scheduler.ts";
import { CollaborationService } from "../../../packages/collaboration/src/service.ts";
import { ReportService } from "../../../packages/reports/src/reports.ts";
import { MediaCoordinator } from "../../../packages/media/src/coordinator.ts";
import type { MediaProvider } from "../../../packages/media/src/provider.ts";
import { ServiceError,reject } from "../../../packages/persistence/src/database.ts";

const SERVICE=Symbol("SERVICE");
const COOKIE="__Host-onesmarter_session";
interface Services {identity:IdentityService; scheduler:Scheduler;collaboration:CollaborationService;reports:ReportService;pool:Pool;media:MediaCoordinator|undefined;onModuleDestroy?:()=>Promise<void>}
export interface ApiOptions {pool:Pool; origin:string; delivery?:LoginDelivery;webRoot?:string;mediaProvider?:MediaProvider;reconcileIntervalMs?:number;}

function readSession(req:Request):string {
  const values=(req.headers.cookie??"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+"="));
  if(values.length!==1) reject("UNAUTHORIZED");
  const value=values[0]!.slice(COOKIE.length+1);
  if(!/^[a-f0-9]{64}$/.test(value)) reject("UNAUTHORIZED");
  return value;
}
function parse<T>(schema:z.ZodType<T>,raw:unknown):T {
  const result=schema.safeParse(raw);if(!result.success) reject("INVALID_REQUEST");return result.data;
}
const id=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const inviteDto=z.strictObject({employeeId:id});
const decisionDto=z.strictObject({decision:z.enum(["admit","reject"])});
const requestLoginDto=z.strictObject({organizationId:id,email:z.string().max(254)});
const redeemDto=z.strictObject({token:z.string().regex(/^[a-f0-9]{64}$/)});
const emptyDto=z.strictObject({});
const chatDto=z.strictObject({text:z.string().max(1000)});
const handDto=z.strictObject({raised:z.boolean()});
const reactionDto=z.strictObject({emoji:z.enum(["👍","👏","❤️","🎉","😂","😮"])});
const recordingId=z.uuid();
const consentDto=z.strictObject({consent:z.boolean(),requestId:recordingId});
const recordingDto=z.strictObject({requestId:recordingId});
const muteDto=z.strictObject({identity:z.string().regex(/^employee_[a-f0-9]{40}$/)});
const cursorDto=z.strictObject({after:z.string().regex(/^(0|[1-9][0-9]{0,15})$/).transform(Number).refine(Number.isSafeInteger).optional()});
const dateRangeDto=z.strictObject({from:z.iso.datetime({offset:true}),to:z.iso.datetime({offset:true})});

@Catch()
class SafeErrorFilter implements ExceptionFilter {
  catch(exception:unknown,host:ArgumentsHost) {
    const r=host.switchToHttp().getResponse<Response>();
    if(r.headersSent) return;
    const code=exception instanceof ServiceError?exception.code:null;
    const statuses:Record<string,number>={
      UNAUTHORIZED:401,FORBIDDEN:403,ROOM_NOT_FOUND:404,INVALID_ID:400,INVALID_REQUEST:400,
      INVALID_LOCAL_TIME:400,AMBIGUOUS_OR_NONEXISTENT_LOCAL_TIME:400,SCHEDULE_OUT_OF_RANGE:400,QUERY_RANGE_TOO_LARGE:400,
      INVALID_ROOM_STATE:409,ROOM_ID_CONFLICT:409,ROOM_CAPACITY_REACHED:409,PARTICIPANT_CAPACITY_REACHED:409,
      HOST_SCHEDULE_CONFLICT:409,SCHEDULE_CAPACITY_REACHED:409,WAITING_ROOM_NOT_OPEN:409,
      COLLABORATION_RATE_LIMITED:429,COLLABORATION_LIMIT_REACHED:409,RECORDING_CONSENT_REQUIRED:409,STALE_RECORDING_REQUEST:409,RECORDING_POLICY_ACTIVE:409,MEDIA_NOT_CONFIGURED:503,MEDIA_PROVIDER_UNAVAILABLE:503,MEDIA_ROOM_UNAVAILABLE:409,AUTH_DELIVERY_NOT_CONFIGURED:503,SERVICE_UNAVAILABLE:503,
    };
    if(code && Object.hasOwn(statuses,code)){r.status(statuses[code]!).json({error:{code}});return;}
    if(exception instanceof HttpException){const status=exception.getStatus();r.status(status>=400&&status<500?status:500).json({error:{code:status===404?"NOT_FOUND":status>=500?"INTERNAL_ERROR":"INVALID_REQUEST"}});return;}
    r.status(500).json({error:{code:"INTERNAL_ERROR"}});
  }
}

@Controller("v1")
class ApiController {
  private readonly services:Services;
  constructor(@Inject(SERVICE) services:Services){this.services=services;}

  @Get("health")
  async health(){try{await this.services.pool.query("SELECT 1");}catch{reject("SERVICE_UNAVAILABLE");}let media="not_configured";if(this.services.media){try{await this.services.media.provider.find("os_health_probe");media="configured";}catch{media="unavailable";}}return {status:"ok",stage:"control-plane",media};}

  @Get("me")
  me(@Req() req:Request){return this.services.identity.authenticate(readSession(req));}

  @Post("auth/email/request") @HttpCode(202)
  request(@Body() raw:unknown){
    const b=parse(requestLoginDto,raw);
    return this.services.identity.requestEmailLogin(b.organizationId,b.email);
  }
  @Post("auth/email/redeem") @HttpCode(200)
  async redeem(@Body() raw:unknown,@Res({passthrough:true}) res:Response){
    const b=parse(redeemDto,raw);
    const result=await this.services.identity.redeemEmailLogin(b.token);
    res.cookie(COOKIE,result.sessionToken,{httpOnly:true,secure:true,sameSite:"strict",path:"/",maxAge:8*3600000});
    return {authenticated:true};
  }
  @Post("auth/logout") @HttpCode(200)
  async logout(@Req() req:Request,@Body() raw:unknown,@Res({passthrough:true}) res:Response){
    parse(emptyDto,raw);
    await this.services.identity.revokeSession(readSession(req));
    res.clearCookie(COOKIE,{httpOnly:true,secure:true,sameSite:"strict",path:"/"});
    return {authenticated:false};
  }
  @Post("meetings")
  create(@Req() req:Request,@Body() raw:unknown){return this.services.scheduler.create(readSession(req),raw);}

  @Get("meetings")
  list(@Req() req:Request,@Query() raw:unknown){const b=parse(dateRangeDto,raw);return this.services.scheduler.list(readSession(req),new Date(b.from),new Date(b.to));}

  @Get("directory")
  directory(@Req() req:Request){return this.services.scheduler.directory(readSession(req));}

  @Get("occurrences/:id")
  get(@Req() req:Request,@Param("id") occurrenceId:string){return this.services.scheduler.get(readSession(req),parse(id,occurrenceId));}

  @Get("occurrences/:id/series")
  series(@Req() req:Request,@Param("id") occurrenceId:string){return this.services.scheduler.series(readSession(req),parse(id,occurrenceId));}
  @Post("occurrences/:id/series/cancel-remaining") @HttpCode(200)
  cancelRemaining(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){parse(emptyDto,raw);return this.services.scheduler.cancelRemaining(readSession(req),parse(id,occurrenceId));}
  @Post("occurrences/:id/cancel") @HttpCode(200)
  cancel(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){parse(emptyDto,raw);return this.services.scheduler.cancel(readSession(req),parse(id,occurrenceId));}

  @Post("occurrences/:id/invitations")
  invite(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){
    const b=parse(inviteDto,raw);return this.services.scheduler.invite(readSession(req),parse(id,occurrenceId),b.employeeId);
  }
  @Post("occurrences/:id/waiting-room") @HttpCode(200)
  join(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){
    parse(emptyDto,raw);return this.services.scheduler.requestJoin(readSession(req),parse(id,occurrenceId));
  }
  @Get("occurrences/:id/waiting-room")
  waiting(@Req() req:Request,@Param("id") occurrenceId:string){return this.services.scheduler.waitingList(readSession(req),parse(id,occurrenceId));}

  @Post("occurrences/:id/waiting-room/:employeeId/decision") @HttpCode(200)
  decide(@Req() req:Request,@Param("id") occurrenceId:string,@Param("employeeId") employeeId:string,@Body() raw:unknown){
    const b=parse(decisionDto,raw);return this.services.scheduler.decideJoin(readSession(req),parse(id,occurrenceId),parse(id,employeeId),b.decision);
  }
  private media(){return this.services.media??reject("MEDIA_NOT_CONFIGURED");}
  @Get("occurrences/:id/media/status")
  mediaStatus(@Req() req:Request,@Param("id") occurrenceId:string){return this.media().status(readSession(req),parse(id,occurrenceId));}
  @Post("occurrences/:id/media/start") @HttpCode(200)
  mediaStart(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){parse(emptyDto,raw);return this.media().start(readSession(req),parse(id,occurrenceId));}
  @Post("occurrences/:id/media/token") @HttpCode(200)
  mediaToken(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){parse(emptyDto,raw);return this.media().joinToken(readSession(req),parse(id,occurrenceId));}
  @Post("occurrences/:id/media/end") @HttpCode(200)
  mediaEnd(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){parse(emptyDto,raw);return this.media().end(readSession(req),parse(id,occurrenceId));}

  @Post("occurrences/:id/media/mute") @HttpCode(200)
  mute(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){const b=parse(muteDto,raw);return this.media().mute(readSession(req),parse(id,occurrenceId),b.identity);}
  @Get("occurrences/:id/collaboration")
  collaboration(@Req() req:Request,@Param("id") occurrenceId:string,@Query() raw:unknown){
    const b=parse(cursorDto,raw);return this.services.collaboration.snapshot(readSession(req),parse(id,occurrenceId),b.after);
  }
  @Post("occurrences/:id/collaboration/chat") @HttpCode(200)
  chat(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){const b=parse(chatDto,raw);return this.services.collaboration.sendMessage(readSession(req),parse(id,occurrenceId),b.text);}
  @Post("occurrences/:id/collaboration/hand") @HttpCode(200)
  hand(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){const b=parse(handDto,raw);return this.services.collaboration.setHand(readSession(req),parse(id,occurrenceId),b.raised);}
  @Post("occurrences/:id/collaboration/reaction") @HttpCode(200)
  reaction(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){const b=parse(reactionDto,raw);return this.services.collaboration.react(readSession(req),parse(id,occurrenceId),b.emoji);}
  @Post("occurrences/:id/collaboration/recording/request") @HttpCode(200)
  recordRequest(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){parse(emptyDto,raw);return this.services.collaboration.recordingRequest(readSession(req),parse(id,occurrenceId));}
  @Post("occurrences/:id/collaboration/recording/consent") @HttpCode(200)
  recordConsent(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){const b=parse(consentDto,raw);return this.services.collaboration.recordingConsent(readSession(req),parse(id,occurrenceId),b.consent,b.requestId);}
  @Post("occurrences/:id/collaboration/recording/start") @HttpCode(200)
  recordStart(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){const b=parse(recordingDto,raw);return this.services.collaboration.recordingStart(readSession(req),parse(id,occurrenceId),b.requestId);}
  @Post("occurrences/:id/collaboration/recording/stop") @HttpCode(200)
  recordStop(@Req() req:Request,@Param("id") occurrenceId:string,@Body() raw:unknown){const b=parse(recordingDto,raw);return this.services.collaboration.recordingStop(readSession(req),parse(id,occurrenceId),b.requestId);}
  @Get("occurrences/:id/attendance")
  attendance(@Req() req:Request,@Param("id") occurrenceId:string){return this.services.reports.attendance(readSession(req),parse(id,occurrenceId));}
  @Get("admin/analytics")
  analytics(@Req() req:Request,@Query() raw:unknown){const b=parse(dateRangeDto,raw);return this.services.reports.analytics(readSession(req),new Date(b.from),new Date(b.to));}

  @Get("occurrences/:id/calendar.ics")
  async calendar(@Req() req:Request,@Param("id") occurrenceId:string,@Res() res:Response){
    const data=await this.services.scheduler.calendar(readSession(req),parse(id,occurrenceId));
    res.set("Content-Type","text/calendar; charset=utf-8").set("Content-Disposition",'attachment; filename="meeting.ics"').send(data);
  }
}

/** Bounded single-node limiter. Never trust arbitrary forwarded-IP headers.
 * A proxy's shared socket must support 26 employees polling room status simultaneously.
 * A syntactically valid session cookie receives a separate hashed budget, still subject
 * to the IP aggregate; the database remains the authority for identity/authentication.
 */
function limits(){
  const entries=new Map<string,{count:number;until:number}>();
  function consume(key:string,limit:number,now:number){
    let row=entries.get(key);
    if(!row||row.until<=now){
      if(entries.size>=10000){for(const [k,v] of entries)if(v.until<=now)entries.delete(k);}
      if(entries.size>=10000&&!entries.has(key))return 60;
      row={count:0,until:now+60000};entries.set(key,row);
    }
    return ++row.count>limit?Math.max(1,Math.ceil((row.until-now)/1000)):0;
  }
  return (req:Request,res:Response,next:NextFunction)=>{
    const now=Date.now(),ip=req.socket.remoteAddress??"unknown";
    const auth=req.path.toLowerCase().startsWith("/v1/auth/email/");
    let wait=consume("aggregate:"+ip,1800,now);
    if(!wait){
      if(auth)wait=consume("auth:"+ip,10,now);
      else{
        let digest:string|undefined;
        try{digest=createHash("sha256").update(readSession(req)).digest("hex");}catch{/* anonymous budget */}
        wait=digest?consume("session:"+digest,180,now):consume("anonymous:"+ip,180,now);
      }
    }
    if(wait){res.setHeader("Retry-After",String(wait));res.status(429).json({error:{code:"RATE_LIMITED"}});return;}
    next();
  };
}

export async function createApi(options:ApiOptions):Promise<INestApplication>{
  const origin=new URL(options.origin);
  if(origin.origin!==options.origin || origin.protocol!=="https:" || origin.username || origin.password) throw new Error("Exact HTTPS origin required");
  const services:Services={identity:new IdentityService(options.pool,options.delivery),scheduler:new Scheduler(options.pool),collaboration:new CollaborationService(options.pool),reports:new ReportService(options.pool),pool:options.pool,media:options.mediaProvider?new MediaCoordinator(options.pool,options.mediaProvider):undefined};
  let timer:NodeJS.Timeout|undefined;let running:Promise<unknown>|undefined;
  services.onModuleDestroy=async()=>{if(timer)clearInterval(timer);await running;};
  @Module({controllers:[ApiController],providers:[{provide:SERVICE,useValue:services}]})
  class ApiModule {}
  const app=await NestFactory.create(ApiModule,{logger:false,bodyParser:false,abortOnError:false});
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  const connectSrc=["'self'"];if(options.mediaProvider){const mediaOrigin=new URL(options.mediaProvider.publicUrl);if(mediaOrigin.protocol!=="wss:"||mediaOrigin.origin!==options.mediaProvider.publicUrl)throw Error("Exact WSS media origin required");connectSrc.push(mediaOrigin.origin,mediaOrigin.origin.replace(/^wss:/,"https:"));}
  app.use(helmet({contentSecurityPolicy:{directives:{"connect-src":connectSrc,"media-src":["'self'","blob:"],"frame-ancestors":["'none'"]}}}));
  app.use((req:Request,res:Response,next:NextFunction)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Permissions-Policy","camera=(self), microphone=(self), display-capture=(self), geolocation=()");
    if(!["GET","HEAD","OPTIONS"].includes(req.method)){
      if(req.headers.origin!==options.origin || req.headers["x-onesmarter-csrf"]!=="1"){
        res.status(403).json({error:{code:"ORIGIN_REJECTED"}});return;
      }
      if(!req.is("application/json")) {res.status(415).json({error:{code:"UNSUPPORTED_MEDIA_TYPE"}});return;}
    }
    next();
  });
  // Serve the compiled first-party workspace on the API's exact origin.
  if(options.webRoot){
    const assets=express.static(options.webRoot,{index:"index.html",redirect:false,dotfiles:"deny",fallthrough:true,cacheControl:false});
    app.use((req:Request,res:Response,next:NextFunction)=>{
      if((req.method==="GET"||req.method==="HEAD")&&(req.path==="/"||req.path.startsWith("/assets/"))) assets(req,res,next);
      else next();
    });
  }
  app.use(limits());
  app.use(express.json({limit:"16kb",strict:true}));
  app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{
    const candidate=error as {status?:number};
    const status=candidate.status===413?413:400;
    res.status(status).json({error:{code:status===413?"PAYLOAD_TOO_LARGE":"INVALID_REQUEST"}});
  });
  app.useGlobalFilters(new SafeErrorFilter());
  await app.init();
  const interval=options.reconcileIntervalMs??15000;
  if(services.media&&interval>0){
    const media=services.media;
    timer=setInterval(()=>{if(running)return;running=media.reconcile().catch(()=>undefined).finally(()=>{running=undefined;});},Math.max(1000,interval));
    timer.unref();
  }
  return app;
}
