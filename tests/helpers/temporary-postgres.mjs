/**
 * Test-only local PostgreSQL process harness, not a deployment mechanism.
 * The pinned dev dependency distributes platform binaries. We use the binaries
 * directly to avoid the wrapper's asynchronous global exit hook.
 */
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile, unlink, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import net from "node:net";

const run = promisify(execFile);
const host = "127.0.0.1";
async function localPort() {
  const server=net.createServer();
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,host,resolve);});
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  return port;
}
export async function temporaryPostgres() {
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const binaries = await import("@embedded-postgres/" + platform + "-" + process.arch);
  // The distribution has a reviewed symlink rehydration helper; install
  // lifecycle scripts remain disabled. Windows packages do not need Unix links.
  const root=dirname(dirname(dirname(binaries.postgres)));
  if (process.platform!=="win32") {
    const helper=await import(pathToFileURL(join(root,"scripts","hydrate-symlinks.js")).href);
    await helper.hydrateSymlinks();
    for (const binary of [binaries.initdb,binaries.postgres,binaries.pg_ctl]) await chmod(binary,0o755);
  }
  const password=randomBytes(32).toString("hex");
  const directory=await mkdtemp(join(tmpdir(),"onesmarter-postgres-test-"));
  const data=join(directory,"data");
  const passwordFile=join(directory,"password");
  const port=await localPort();
  let child, closed;
  const env={...process.env, LC_ALL:"C", LC_MESSAGES:"C"};
  const log = text => { if(process.env.PG_TEST_DEBUG) console.error(String(text).replaceAll(password,"[redacted]")); };
  try {
    await writeFile(passwordFile,password+"\n",{mode:0o600,flag:"wx"});
    await run(binaries.initdb,["-D",data,"--username=test_owner","--pwfile="+passwordFile,
      "--auth=scram-sha-256","--encoding=UTF8","--no-locale"],{env,timeout:60000});
    await unlink(passwordFile);
    child=spawn(binaries.postgres,["-D",data,"-p",String(port),"-h",host,"-c","unix_socket_directories="],
      {env,stdio:["ignore","pipe","pipe"]});
    closed=new Promise(resolve=>{child.once("close",(code,signal)=>resolve({code,signal}));});
    let timer;
    try {
      await new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(new Error("Temporary PostgreSQL startup timed out")),30000);
        child.once("error",reject);
        child.once("close",code=>reject(new Error("Temporary PostgreSQL exited: "+code)));
        let buffer="";
        for(const stream of [child.stdout,child.stderr]) stream.on("data",chunk=>{
          const text=chunk.toString();log(text);
          buffer=(buffer+text).slice(-8192);
          if(buffer.includes("database system is ready to accept connections")) resolve();
        });
      });
    } finally { clearTimeout(timer); }
    return {
      options: {host,port,user:"test_owner",password,database:"postgres"},
      async stop(){
        try {
          if(child.exitCode===null && child.signalCode===null) {
            await run(binaries.pg_ctl,["-D",data,"-m","fast","-w","-t","15","stop"],{env,timeout:20000});
          }
          const result=await closed;
          if(result.code!==0) throw new Error("Temporary PostgreSQL shutdown was not clean");
        } finally {
          if(child.exitCode===null && child.signalCode===null) { child.kill("SIGKILL"); await closed; }
          await rm(directory,{recursive:true,force:true});
        }
      },
    };
  } catch(error) {
    if(child && child.exitCode===null && child.signalCode===null) { child.kill("SIGKILL"); await closed; }
    await rm(directory,{recursive:true,force:true});
    throw error;
  }
}
