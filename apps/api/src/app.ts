import "reflect-metadata";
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
import { ServiceError,reject } from "../../../packages/persistence/src/database.ts";

const SERVICE=Symbol("SERVICE");
const COOKIE="__Host-onesmarter_session";
interface Services {identity:IdentityService; scheduler:Scheduler;pool:Pool}
export interface ApiOptions {pool:Pool; origin:string; delivery?:LoginDelivery;webRoot?:string;}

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
      MEDIA_NOT_CONFIGURED:503,AUTH_DELIVERY_NOT_CONFIGURED:503,SERVICE_UNAVAILABLE:503,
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
  async health(){try{await this.services.pool.query("SELECT 1");}catch{reject("SERVICE_UNAVAILABLE");}return {status:"ok",stage:"control-plane",media:"not_configured"};}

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
  @Get("occurrences/:id/calendar.ics")
  async calendar(@Req() req:Request,@Param("id") occurrenceId:string,@Res() res:Response){
    const data=await this.services.scheduler.calendar(readSession(req),parse(id,occurrenceId));
    res.set("Content-Type","text/calendar; charset=utf-8").set("Content-Disposition",'attachment; filename="meeting.ics"').send(data);
  }
}

/** Single-node bounded rate limiter; do not use as a multi-instance production protection. */
function limits(){
  const entries=new Map<string,{count:number;until:number}>();
  return (req:Request,res:Response,next:NextFunction)=>{
    const now=Date.now(),ip=req.socket.remoteAddress??"unknown";
    const auth=req.path.toLowerCase().startsWith("/v1/auth/email/");
    const key=ip+(auth?":auth":":general"),limit=auth?10:180;
    let row=entries.get(key);
    if(!row||row.until<=now){
      if(entries.size>=10000){for(const [k,v] of entries) if(v.until<=now) entries.delete(k);}
      if(entries.size>=10000&&!entries.has(key)){res.status(429).json({error:{code:"RATE_LIMITED"}});return;}
      row={count:0,until:now+60000};entries.set(key,row);
    }
    if(++row.count>limit){res.setHeader("Retry-After",String(Math.ceil((row.until-now)/1000)));res.status(429).json({error:{code:"RATE_LIMITED"}});return;}
    next();
  };
}

export async function createApi(options:ApiOptions):Promise<INestApplication>{
  const origin=new URL(options.origin);
  if(origin.origin!==options.origin || origin.protocol!=="https:" || origin.username || origin.password) throw new Error("Exact HTTPS origin required");
  const services:Services={identity:new IdentityService(options.pool,options.delivery),scheduler:new Scheduler(options.pool),pool:options.pool};
  @Module({controllers:[ApiController],providers:[{provide:SERVICE,useValue:services}]})
  class ApiModule {}
  const app=await NestFactory.create(ApiModule,{logger:false,bodyParser:false,abortOnError:false});
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.use(helmet({contentSecurityPolicy:{directives:{"connect-src":["'self'"],"media-src":["'self'","blob:"],"frame-ancestors":["'none'"]}}}));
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
  return app;
}
