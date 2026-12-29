/** Local engineering runner only. Production network and secret config requires separate review. */
export function readLocalConfig(env: NodeJS.ProcessEnv) {
  const raw=env.DATABASE_URL;
  const origin=env.APP_ORIGIN;
  if(!raw||!origin) throw new Error("DATABASE_URL and APP_ORIGIN required");
  let db:URL;
  try{db=new URL(raw);}catch{throw new Error("Invalid local database URL");}
  if(!["postgres:","postgresql:"].includes(db.protocol)||!["localhost","127.0.0.1","[::1]"].includes(db.hostname)||db.search||db.hash){
    throw new Error("This engineering runner only accepts a local PostgreSQL URL");
  }
  const port=Number(env.API_PORT??8080);
  if(!Number.isInteger(port)||port<1024||port>65535) throw new Error("Invalid local API_PORT");
  return {connectionString:raw, origin,port};
}
