import pg from "pg";
import {fileURLToPath} from "node:url";
import {LiveKitProvider,readMediaConfig} from "../../../packages/media/src/provider.ts";
import { createApi } from "./app.ts";
import { readLocalConfig } from "./local-config.ts";
// Local engineering only: no live email adapter, no media engine, no public binding.
const config=readLocalConfig(process.env);
const media=readMediaConfig(process.env);
const pool=new pg.Pool({connectionString:config.connectionString,max:10,connectionTimeoutMillis:5000});
pool.on("error",()=>console.error("Database idle connection lost; requests will retry via a new connection."));
try {
  await pool.query("SELECT 1");
  const app=await createApi({pool,origin:config.origin,webRoot:fileURLToPath(new URL("../../../web",import.meta.url)),...(media?{mediaProvider:new LiveKitProvider(media)}:{})});
  let terminating=false;
  const stop=async()=>{
    if(terminating)return;terminating=true;
    try{await app.close();}finally{await pool.end();}
  };
  process.once("SIGTERM",()=>{void stop().catch(()=>{process.exitCode=1;});});
  process.once("SIGINT",()=>{void stop().catch(()=>{process.exitCode=1;});});
  await app.listen(config.port,"127.0.0.1");
  console.log("OneSmarter Connect local control-plane listening; email delivery disabled; media requires reviewed SFU configuration.");
} catch {
  await pool.end();
  console.error("Local API failed to initialize; check reviewed local configuration and migration state.");
  process.exitCode=1;
}
