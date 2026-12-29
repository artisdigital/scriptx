import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export const FOUNDER_COOKIE_NAME="__Host-scriptx-founder";
export const FOUNDER_SESSION_SECONDS=30*24*60*60;
const WINDOW_MS=15*60*1000, MAX_PER_IP=5, MAX_GLOBAL=30, MAX_IPS=128;
let cached:{digest:Buffer;key:Buffer}|null=null;
function configuredPasscode():string|null{
  const secret=process.env.SCRIPTX_FOUNDER_PASSCODE;
  return typeof secret==="string"&&Buffer.byteLength(secret,"utf8")<=256&&Array.from(secret).length>=16&&secret.trim().length>=16?secret:null;
}
export function founderAuthEnabled():boolean{return configuredPasscode()!==null;}
function digest(secret:string){return createHash("sha256").update("ScriptX founder authentication v1\0").update(secret,"utf8").digest();}
function signingKey(secret:string):Buffer{
  const d=digest(secret);
  if(!cached||!timingSafeEqual(cached.digest,d)){
    // Separate, password-stretched cookie signing key; no raw secret cached.
    cached={digest:d,key:scryptSync(secret,"ScriptX independent founder cookie key v1",32,{N:16384,r:8,p:1,maxmem:64*1024*1024})};
  }
  return cached.key;
}
function signature(secret:string,body:string){return createHmac("sha256",signingKey(secret)).update(body).digest();}
export function authenticateFounder(passcode:unknown,now=Math.floor(Date.now()/1000)):string|null{
  const secret=configuredPasscode();
  if(!secret||typeof passcode!=="string"||Buffer.byteLength(passcode,"utf8")>256)return null;
  if(!timingSafeEqual(digest(secret),digest(passcode)))return null;
  const body="v1."+randomBytes(32).toString("base64url")+"."+(now+FOUNDER_SESSION_SECONDS);
  return body+"."+signature(secret,body).toString("base64url");
}
export function verifyFounderSession(token:unknown,now=Math.floor(Date.now()/1000)):boolean{
  const secret=configuredPasscode();
  if(!secret||typeof token!=="string"||token.length>160)return false;
  const match=/^(v1\.[A-Za-z0-9_-]{43}\.(\d{1,12}))\.([A-Za-z0-9_-]{43})$/.exec(token);
  if(!match)return false;
  const expiry=Number(match[2]);
  if(!Number.isSafeInteger(expiry)||expiry<=now||expiry>now+FOUNDER_SESSION_SECONDS)return false;
  const supplied=Buffer.from(match[3],"base64url");
  // Require canonical base64url (noncanonical trailing bits must not be accepted).
  if(supplied.length!==32||supplied.toString("base64url")!==match[3])return false;
  return timingSafeEqual(supplied,signature(secret,match[1]));
}
export function isFounderRequest(request:Request):boolean{
  const raw=request.headers.get("cookie");
  if(!raw||raw.length>8192)return false;
  const matches=raw.split(";").map(s=>s.trim()).filter(s=>s.startsWith(FOUNDER_COOKIE_NAME+"="));
  return matches.length===1&&verifyFounderSession(matches[0].slice(FOUNDER_COOKIE_NAME.length+1));
}
export function founderCookie(token:string):string{
  return FOUNDER_COOKIE_NAME+"="+token+"; Max-Age="+FOUNDER_SESSION_SECONDS+"; Path=/; HttpOnly; Secure; SameSite=Strict";
}
export function clearFounderCookie():string{
  return FOUNDER_COOKIE_NAME+"=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict";
}
/** Reject browser cross-origin writes, including login CSRF. Allow first-party
 * reverse-proxy Host when Request.url has a framework-internal origin. */
export function sameFounderOrigin(request:Request):boolean{
  if(request.headers.get("sec-fetch-site")&&request.headers.get("sec-fetch-site")!=="same-origin")return false;
  const raw=request.headers.get("origin");
  if(!raw)return false;
  try{
    const origin=new URL(raw),target=new URL(request.url),host=request.headers.get("host");
    if(origin.origin!==raw||!(origin.protocol==="https:"||origin.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(origin.hostname)))return false;
    return origin.origin===target.origin||Boolean(host&&origin.host===host.toLowerCase());
  }catch{return false;}
}

type Bucket={expires:number;count:number};
let globalBucket:Bucket={expires:0,count:0};
const perIp=new Map<string,Bucket>();
function clientKey(request:Request):string{
  // The final proxy entry reduces spoofed left-side X-Forwarded-For values.
  // Untrusted proxy headers can still be spoofed: the global cap is mandatory.
  const forwarded=request.headers.get("x-forwarded-for");
  const ip=forwarded?.split(",").at(-1)?.trim();
  return ip&&isIP(ip)?ip:"unknown";
}
export function takeFounderLoginAttempt(request:Request,now=Date.now()):boolean{
  if(globalBucket.expires<=now){globalBucket={expires:now+WINDOW_MS,count:0};perIp.clear();}
  if(globalBucket.count>=MAX_GLOBAL)return false;
  const k=clientKey(request);
  let bucket=perIp.get(k);
  if(!bucket||bucket.expires<=now){
    if(perIp.size>=MAX_IPS)return false;
    bucket={expires:now+WINDOW_MS,count:0};perIp.set(k,bucket);
  }
  if(bucket.count>=MAX_PER_IP)return false;
  globalBucket.count++;bucket.count++;return true;
}
