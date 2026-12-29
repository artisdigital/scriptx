import { NextResponse } from "next/server";
import { getLongJob } from "@/lib/long-jobs";
export const dynamic="force-dynamic";
export async function GET(request:Request,context:{params:Promise<{jobId:string}>}){
  const {jobId}=await context.params;
  const job=getLongJob(jobId,request.headers.get("x-job-token")||"");
  return NextResponse.json(job?{job}:{error:"Job unavailable, expired, or lost after a server restart."},{status:job?200:404,headers:{"Cache-Control":"no-store"}});
}
