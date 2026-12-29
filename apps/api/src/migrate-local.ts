import pg from "pg";
import { migrate } from "../../../packages/persistence/src/database.ts";
import { readLocalConfig } from "./local-config.ts";
const config=readLocalConfig(process.env);
const pool=new pg.Pool({connectionString:config.connectionString,max:1,connectionTimeoutMillis:5000});
try{await migrate(pool);console.log("Local database migrations verified.");}
catch{console.error("Local migration failed; check database and migration checksums.");process.exitCode=1;}
finally{await pool.end();}
