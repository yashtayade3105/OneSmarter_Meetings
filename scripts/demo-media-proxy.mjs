/** Loopback-only TLS demo proxy for SFU signaling. Production needs a reviewed reverse proxy. */
import http from "node:http";
export const isRtcPath=url=>typeof url==="string"&&/^\/rtc(?:\/|\?|$)/.test(url);
function mediaHeaders(req){const h={...req.headers};delete h.cookie;return h;}
export function proxyMediaHttp(req,res,port){
 const proxy=http.request({hostname:"127.0.0.1",port,path:req.url,method:req.method,headers:mediaHeaders(req)},r=>{res.writeHead(r.statusCode??502,r.headers);r.pipe(res);});
 proxy.on("error",()=>{if(!res.headersSent)res.writeHead(502);res.end("Local SFU unavailable");});req.pipe(proxy);
}
export function installMediaUpgrade(server,port,origin){
 const sockets=new Set();
 server.on("upgrade",(req,socket,head)=>{
  if(!isRtcPath(req.url)||req.headers.origin!==origin||req.headers.host!==new URL(origin).host){socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");return;}
  sockets.add(socket);socket.on("close",()=>sockets.delete(socket));socket.on("error",()=>socket.destroy());
  const proxy=http.request({hostname:"127.0.0.1",port,path:req.url,headers:mediaHeaders(req),method:req.method});
  proxy.on("upgrade",(response,upstream,upstreamHead)=>{
   sockets.add(upstream);upstream.on("close",()=>{sockets.delete(upstream);socket.destroy();});socket.on("close",()=>upstream.destroy());upstream.on("error",()=>socket.destroy());
   let reply="HTTP/1.1 "+response.statusCode+" "+response.statusMessage+"\r\n";
   for(let i=0;i<response.rawHeaders.length;i+=2)reply+=response.rawHeaders[i]+": "+response.rawHeaders[i+1]+"\r\n";
   socket.write(reply+"\r\n");if(upstreamHead.length)socket.write(upstreamHead);if(head.length)upstream.write(head);socket.pipe(upstream).pipe(socket);
  });
  proxy.on("response",r=>{r.resume();socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");});
  proxy.on("error",()=>socket.destroy());proxy.end();
 });
 return ()=>{for(const s of sockets)s.destroy();};
}
