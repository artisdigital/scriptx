import { authenticateFounder, founderAuthEnabled, founderCookie, clearFounderCookie, isFounderRequest, sameFounderOrigin, takeFounderLoginAttempt } from "../../../lib/founder-auth";

export const dynamic="force-dynamic";
export const runtime="nodejs";
const noStore={"Cache-Control":"no-store","Content-Type":"application/json"};
function json(value:unknown,status=200,cookie?:string){
  return new Response(JSON.stringify(value),{status,headers:{...noStore,...(cookie?{"Set-Cookie":cookie}:{})}});
}
function invalid(status=401){return json({error:"Founder sign-in unavailable or credentials invalid."},status);}
export function GET(request:Request){
  return json({enabled:founderAuthEnabled(),authenticated:isFounderRequest(request)});
}
async function boundedJson(request:Request):Promise<unknown>{
  if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")throw new Error("Invalid request");
  const n=request.headers.get("content-length");
  if(n!==null&&(!/^\d+$/.test(n)||Number(n)>2048))throw new Error("Invalid request");
  const reader=request.body?.getReader();
  if(!reader)throw new Error("Invalid request");
  let total=0;const chunks:Uint8Array[]=[];
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;void reader.cancel().catch(()=>{});},3000);
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;if(total>2048)throw new Error("Invalid request");
      chunks.push(value);
    }
    if(timedOut)throw new Error("Invalid request");
    const body=Buffer.concat(chunks,total);
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));
  }finally{clearTimeout(timer);void reader.cancel().catch(()=>{});}
}
export async function POST(request:Request){
  if(!sameFounderOrigin(request))return invalid(403);
  if(!founderAuthEnabled())return invalid();
  if(!takeFounderLoginAttempt(request))return invalid(429);
  try{
    const body=await boundedJson(request);
    if(!body||typeof body!=="object"||Array.isArray(body))return invalid();
    const passcode=(body as Record<string,unknown>).passcode;
    const token=authenticateFounder(passcode);
    if(!token)return invalid();
    return json({enabled:true,authenticated:true},200,founderCookie(token));
  }catch{return invalid();}
}
export function DELETE(request:Request){
  if(!sameFounderOrigin(request))return invalid(403);
  return json({enabled:founderAuthEnabled(),authenticated:false},200,clearFounderCookie());
}
