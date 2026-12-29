import { lookup } from "node:dns/promises";
import { isIP, connect, type Socket } from "node:net";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export class NetworkPolicyError extends Error {}
type Answer={address:string;family:number};
type Lookup=(host:string)=>Promise<Answer[]>;
const MAX_DNS_MS=5000;
const DEFAULT_LOOKUP:Lookup=host=>lookup(host,{all:true,verbatim:true});
export function publicIPv4(ip:string):boolean{
  if(isIP(ip)!==4)return false;
  const [a,b,c,d]=ip.split(".").map(Number);
  if(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||
    a===192&&(b===168||b===0&&c===0||b===0&&c===2||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113||
    ip==="168.63.129.16")return false;
  return true;
}
function ipv6BigInt(input:string):bigint|null{
  if(isIP(input)!==6||input.includes("%"))return null;
  let s=input.toLowerCase();
  if(s.includes(".")){const i=s.lastIndexOf(":"); const v=s.slice(i+1).split(".").map(Number);s=s.slice(0,i+1)+((v[0]<<8)|v[1]).toString(16)+":"+((v[2]<<8)|v[3]).toString(16);}
  const pair=s.split("::");if(pair.length>2)return null;
  const a=pair[0]?pair[0].split(":"):[],b=pair.length===2&&pair[1]?pair[1].split(":"):[];
  const parts=pair.length===2?[...a,...Array(8-a.length-b.length).fill("0"),...b]:a;
  if(parts.length!==8)return null;
  return parts.reduce((acc,x)=>(acc<<16n)|BigInt("0x"+x),0n);
}
function prefix(v:bigint,base:string,bits:number){const b=ipv6BigInt(base);return b!==null&&(v>>BigInt(128-bits))===(b>>BigInt(128-bits));}
export function publicIPv6(ip:string):boolean{
  const v=ipv6BigInt(ip);
  if(v===null)return false;
  return prefix(v,"2000::",3)&&!prefix(v,"2001::",23)&&!prefix(v,"2001:db8::",32)&&!prefix(v,"2002::",16)&&!prefix(v,"3fff::",20);
}
export function validatePublicUrl(raw:string,httpsOnly=false):URL{
  let u:URL;
  try{u=new URL(raw);}catch{throw new NetworkPolicyError("Invalid network URL.");}
  if(raw.length>4096||!["http:","https:"].includes(u.protocol)||(httpsOnly&&u.protocol!=="https:")||u.username||u.password||u.port||
    !u.hostname||u.hostname.endsWith(".")||u.hostname.includes("%")||u.hostname==="localhost"||!u.hostname.includes(".")||u.hostname.endsWith(".local")||u.hostname.endsWith(".internal"))
    throw new NetworkPolicyError("Unsupported network destination.");
  const h=u.hostname.replace(/^\[|\]$/g,"");
  if(isIP(h)!==0&&!publicIPv4(h))throw new NetworkPolicyError("Nonpublic or unsupported address.");
  return u;
}
export async function resolvePublicIPv4(host:string,resolver:Lookup=DEFAULT_LOOKUP,timeoutMs=MAX_DNS_MS):Promise<string>{
  if(isIP(host)){if(!publicIPv4(host))throw new NetworkPolicyError("Nonpublic or unsupported address.");return host;}
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const answers=await Promise.race([resolver(host),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new NetworkPolicyError("DNS lookup timed out.")),Math.max(1,Math.min(MAX_DNS_MS,timeoutMs)));})]);
    if(!answers.length||answers.some(a=>a.family===4?!publicIPv4(a.address):a.family===6?!publicIPv6(a.address):true))throw new NetworkPolicyError("DNS resolved to a nonpublic or reserved address.");
    const chosen=answers.find(a=>a.family===4);
    if(!chosen)throw new NetworkPolicyError("IPv6-only destinations are not supported.");
    return chosen.address;
  }finally{if(timer)clearTimeout(timer);}
}
function matchesRemote(actual:string|undefined,pinned:string){return actual===pinned||actual==="::ffff:"+pinned;}
function cleanHeaders(h:http.IncomingHttpHeaders){const out={...h};for(const name of ["connection","proxy-connection","proxy-authorization","upgrade","keep-alive","te","trailer"])delete out[name];return out;}
async function pinnedRequest(u:URL,method:"GET"|"HEAD",resolver:Lookup=DEFAULT_LOOKUP,timeout=12000):Promise<IncomingMessage>{
  const deadline=Date.now()+timeout;
  const address=await resolvePublicIPv4(u.hostname,resolver,timeout);
  if(Date.now()>=deadline)throw new NetworkPolicyError("Network request timed out.");
  return new Promise((resolve,reject)=>{
    const transport=u.protocol==="https:"?https:http;
    const req=transport.request({protocol:u.protocol,hostname:u.hostname,port:u.protocol==="https:"?443:80,path:u.pathname+u.search,method,
      agent:false,family:4,lookup:(_h,_opts,cb)=>cb(null,address,4),headers:{"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36","Accept":"*/*","Connection":"close"}},res=>{clearTimeout(hardTimer);resolve(res);});
    req.on("socket",s=>s.once("connect",()=>{if(!matchesRemote(s.remoteAddress,address))req.destroy(new NetworkPolicyError("Pinned connection mismatch."));}));
    const hardTimer=setTimeout(()=>req.destroy(new NetworkPolicyError("Network request timed out.")),Math.max(1,deadline-Date.now()));
    req.setTimeout(timeout,()=>req.destroy(new NetworkPolicyError("Network request timed out.")));req.on("error",err=>{clearTimeout(hardTimer);reject(err);});req.end();
  });
}
export async function safeFollow(raw:string,options:{httpsOnly?:boolean;maxRedirects?:number;deadlineMs?:number;resolver?:Lookup;acceptRedirect?:(u:URL)=>boolean; requestForTest?:typeof pinnedRequest}={}):Promise<{response:IncomingMessage;url:URL}>{
  const deadline=Date.now()+(options.deadlineMs||20000),visited=new Set<string>();
  let url=validatePublicUrl(raw,options.httpsOnly);
  for(let i=0;i<=(options.maxRedirects??5);i++){
    if(visited.has(url.href)||Date.now()>=deadline)throw new NetworkPolicyError("Redirect loop or timeout.");
    if(options.acceptRedirect&&!options.acceptRedirect(url))throw new NetworkPolicyError("Unexpected redirect destination.");
    visited.add(url.href);
    const response=await (options.requestForTest||pinnedRequest)(url,"GET",options.resolver,Math.min(12000,Math.max(1,deadline-Date.now())));
    if(Date.now()>=deadline){response.destroy();throw new NetworkPolicyError("Network request timed out.");}
    if(response.statusCode&&response.statusCode>=300&&response.statusCode<400){
      const loc=response.headers.location;response.destroy();if(!loc)throw new NetworkPolicyError("Redirect without a destination.");
      url=validatePublicUrl(new URL(loc,url).href,options.httpsOnly);continue;
    }
    return {response,url};
  }
  throw new NetworkPolicyError("Too many redirects.");
}
export function byteLimiter(max:number){let n=0;return new Transform({transform(buf,_,cb){n+=buf.length;if(n>max)cb(new NetworkPolicyError("Network body exceeds allowed size."));else cb(null,buf);}});}
export async function downloadPublicMedia(raw:string,target:string,maxBytes:number):Promise<{contentType:string;bytes:number}>{
  const {response}=await safeFollow(raw,{httpsOnly:true,maxRedirects:5,deadlineMs:20000});
  const type=String(response.headers["content-type"]||"").split(";")[0].toLowerCase();
  const length=Number(response.headers["content-length"]);
  if(response.statusCode!==200||!(/^(audio|video)\//.test(type)||["application/octet-stream","application/ogg","application/mp4"].includes(type))||Number.isFinite(length)&&length>maxBytes){response.destroy();throw new NetworkPolicyError("Remote file is not an accessible bounded audio/video file.");}
  let bytes=0;const count=new Transform({transform(buf,_,cb){bytes+=buf.length;cb(null,buf);}});
  const timer=setTimeout(()=>response.destroy(new NetworkPolicyError("Media download timed out.")),60000);
  try{await pipeline(response,byteLimiter(maxBytes),count,createWriteStream(target,{flags:"wx",mode:0o600}));if(bytes===0)throw new NetworkPolicyError("Empty media response.");return {contentType:type,bytes};}
  finally{clearTimeout(timer);}
}
/** Isolated proxy for local yt-dlp. Every CONNECT/HTTP destination is resolved and pinned.
 * No user-supplied proxy; no non-standard ports; bounded sockets, requests, and bytes.
 * TLS stays end-to-end between downloader and the public destination.
 */
export async function withRestrictedProxy<T>(fn:(proxy:string)=>Promise<T>,resolver:Lookup=DEFAULT_LOOKUP):Promise<T>{
  const sockets=new Set<Socket>();let total=0,count=0,ended=false;
  const MAX_NETWORK=90*1024*1024, MAX_REQUESTS=400;
  const destroyAll=()=>{for(const s of sockets)s.destroy();};
  const consume=(n:number)=>{total+=n;if(total>MAX_NETWORK){destroyAll();return false;}return true;};
  const track=(s:Socket)=>{sockets.add(s);s.setTimeout(20000,()=>s.destroy());s.once("close",()=>sockets.delete(s));};
  const check=()=>{if(ended||++count>MAX_REQUESTS||sockets.size>16)throw new NetworkPolicyError("Network job limit reached.");};
  const server=http.createServer(async(req,res)=>{
    try{
      check(); const u=validatePublicUrl(req.url||"");
      if(u.protocol!=="http:"||!["GET","HEAD","POST"].includes(req.method||""))throw new NetworkPolicyError("Proxy method denied.");
      const ip=await resolvePublicIPv4(u.hostname,resolver);
      if(ended)throw new NetworkPolicyError("Proxy closed.");
      const upstream=http.request({host:ip,port:80,path:u.pathname+u.search,method:req.method,agent:false,headers:{...cleanHeaders(req.headers),host:u.host,connection:"close"}},incoming=>{
        res.writeHead(incoming.statusCode||502,cleanHeaders(incoming.headers));
        incoming.on("data",x=>{if(!consume(x.length))incoming.destroy();});incoming.pipe(res);
      });
      upstream.on("socket",s=>{track(s);s.once("connect",()=>{if(!matchesRemote(s.remoteAddress,ip))upstream.destroy();});});
      upstream.on("error",()=>{if(!res.headersSent)res.writeHead(502);res.end();});
      let sent=0;req.on("data",x=>{sent+=x.length;if(sent>1024*1024||!consume(x.length)){req.destroy();upstream.destroy();}});req.pipe(upstream);
    }catch{if(!res.headersSent)res.writeHead(403);res.end("Network destination blocked.");}
  });
  server.maxConnections=16;server.headersTimeout=10000;server.requestTimeout=20000;
  server.on("connection",track);
  server.on("connect",async(req,client,head)=>{
    try{
      check(); const match=(req.url||"").match(/^([A-Za-z0-9.-]+):443$/);
      if(!match)throw new NetworkPolicyError("Invalid CONNECT destination.");
      const url=validatePublicUrl("https://"+match[1]);
      const ip=await resolvePublicIPv4(url.hostname,resolver);
      if(ended||client.destroyed)throw new NetworkPolicyError("Proxy closed.");
      const upstream=connect({host:ip,port:443,family:4});track(upstream);
      upstream.once("error",()=>client.destroy());client.once("error",()=>upstream.destroy());client.once("close",()=>upstream.destroy());upstream.once("close",()=>client.destroy());
      upstream.once("connect",()=>{
        if(!matchesRemote(upstream.remoteAddress,ip)){upstream.destroy();client.destroy();return;}
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if(head.length){if(!consume(head.length)){upstream.destroy();return;}upstream.write(head);}
        client.on("data",x=>{if(!consume(x.length))client.destroy();});upstream.on("data",x=>{if(!consume(x.length))upstream.destroy();});client.pipe(upstream);upstream.pipe(client);
      });
    }catch{client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");}
  });
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const address=server.address();if(!address||typeof address==="string")throw new NetworkPolicyError("Proxy startup failed.");
  const timer=setTimeout(()=>{ended=true;destroyAll();},120000);
  try{return await fn("http://127.0.0.1:"+address.port);}
  finally{ended=true;clearTimeout(timer);destroyAll();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
