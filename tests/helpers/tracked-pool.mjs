import pg from "pg";
const connections=new WeakMap();
/** pg-pool.end() can resolve before socket 'remove' callbacks in the pinned SDK.
 * Wait for each actual close BEFORE stopping a temporary database server. */
export function trackedPool(options){
 const pool=new pg.Pool(options),clients=new Set();connections.set(pool,clients);
 pool.on("connect",client=>clients.add(client));pool.on("remove",client=>clients.delete(client));
 return pool;
}
export async function closeTrackedPool(pool){
 if(!pool)return;
 const clients=connections.get(pool);if(!clients)throw Error("Expected a tracked pool");
 // Register before end() to avoid missing a synchronous or early remove event.
 let listener,timer;
 const drained=new Promise((resolve,reject)=>{
   listener=()=>{if(!clients.size)resolve();};pool.on("remove",listener);
   timer=setTimeout(()=>reject(Error("Timed out waiting for PostgreSQL socket closure")),10000);
   listener();
 });
 try{await Promise.all([pool.end(),drained]);}finally{clearTimeout(timer);pool.off("remove",listener);}
}
