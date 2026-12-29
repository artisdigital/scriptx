import { NextResponse } from "next/server";
import { isFounderRequest } from "@/lib/founder-auth";
import { startLongJob,longJobCapabilities } from "@/lib/long-jobs";
import { extractClientIp } from "@/lib/store";
import { PipelineError } from "@/lib/url-resolver";
export const dynamic="force-dynamic";
export function GET(){return NextResponse.json(longJobCapabilities(),{headers:{"Cache-Control":"no-store"}});}
export async function POST(request:Request){
  try {return NextResponse.json(await startLongJob(request,extractClientIp(request),isFounderRequest(request)),{status:202,headers:{"Cache-Control":"no-store"}});}
  catch(e){return NextResponse.json({error:e instanceof PipelineError?e.message:"Long job could not be accepted.",stage:e instanceof PipelineError?e.stage:"validation"},{status:e instanceof PipelineError?e.statusCode:500,headers:{"Cache-Control":"no-store"}});}
}
