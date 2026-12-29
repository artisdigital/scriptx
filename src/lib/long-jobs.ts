import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { cleanEnv } from "./env";
import { MAX_SOURCE_BYTES, takePipelineSlot, isProviderUsable } from "./runtime-policy";
import { reserveIpDailyRun, recordSuccessfulIpDailyRun, getIpRateLimitStatus } from "./store";
import { detectPlatform } from "./url-utils";
import { byteLimiter, downloadPublicMedia, NetworkPolicyError } from "./safe-http";
import { PipelineError } from "./url-resolver";
import { planAudioWindows, probeLongSource, readLongWindow, MAX_LONG_SECONDS, MAX_LONG_CHUNK_BYTES, type AudioWindow } from "./long-media";
import { reserveLongSpeechBudget } from "./speech-budget";
import { transcribeAudioWithGroq,type WhisperTranscriptionResult } from "./groq-transcribe";
import { isQualityStampedTranscript } from "./transcript-quality";
import { buildTranscriptBasedAnalysis } from "./llm-client";
import type { ScriptXResult, TranscriptQualitySummary, TranscriptSegment, WordTimestamp } from "./types";

type JobStatus="queued"|"processing"|"completed"|"failed";
export interface LongJobView {id:string;status:JobStatus;title:string;stage:string;chunks_completed:number;chunks_total:number;expires_at:string;error?:string;result?:ScriptXResult;}
type LongJob=LongJobView&{token:string};
const TTL_MS=30*60_000;
const MAX_RETAINED=2;
const state=globalThis as typeof globalThis & {__scriptxLongJobs?:Map<string,LongJob>};
const jobs=()=>state.__scriptxLongJobs??=new Map();
export function longJobsEnabled(){return cleanEnv("SCRIPTX_ENABLE_LONG_JOBS")==="true"&&isProviderUsable("groq")&&!isProviderUsable("openai");}
export function longJobCapabilities(){return {enabled:longJobsEnabled(),max_source_bytes:MAX_SOURCE_BYTES,max_duration_seconds:MAX_LONG_SECONDS,max_chunk_bytes:MAX_LONG_CHUNK_BYTES,persistence:"ephemeral"};}
function prune(){
  const m=jobs(),now=Date.now();for(const [id,j] of m)if((j.status==="completed"||j.status==="failed")&&Date.parse(j.expires_at)<=now)m.delete(id);
  const finished=[...m.values()].filter(j=>j.status==="completed"||j.status==="failed");
  while(finished.length>MAX_RETAINED){const oldest=finished.shift();if(oldest)m.delete(oldest.id);}
}
function publicJob(j:LongJob):LongJobView {const {token,...v}=j;return v;}
export function getLongJob(id:string,token:string):LongJobView|null{
  prune();const j=jobs().get(id);
  if(!j||!/^[a-f0-9-]{72}$/i.test(token)||token.length!==j.token.length||!timingSafeEqual(Buffer.from(token),Buffer.from(j.token)))return null;
  return publicJob(j);
}
function cleanTitle(input:string){return input.replace(/[\\/\p{C}]/gu," ").trim().slice(0,120)||"Long uploaded media";}
function safeReason(e:unknown){
  if(e instanceof PipelineError)return e.statusCode===429&&e.details?e.message+" "+e.details:e.message;
  if(e instanceof NetworkPolicyError)return "Public file download was blocked by network safety or size limits.";
  return "Long-file processing failed. No partial transcript was saved.";
}
type ChunkResult={window:AudioWindow;transcription:WhisperTranscriptionResult|null;evidence?:TranscriptQualitySummary};
function comparable(s:string){return s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");}
function round(n:number){return Math.round(n*1000)/1000;}
export function mergeVerifiedChunks(chunks:ChunkResult[],duration:number,title:string,kind:"upload"|"direct"):ScriptXResult{
  if(!chunks.length||Math.abs(chunks[0].window.start)>0.001||Math.abs(chunks.at(-1)!.window.end-duration)>.01)
    throw new PipelineError("transcription","Chunk coverage is incomplete; no partial result returned.",422);
  const segments:TranscriptSegment[]=[],words:WordTimestamp[]=[],qualities:TranscriptQualitySummary[]=[];
  let previousEnd=0,allWords=true,lang="unknown";
  const quiet:Array<{start:number;end:number}>=[];
  for(const chunk of chunks){
    const w=chunk.window,t=chunk.transcription;
    if(Math.abs(w.start-previousEnd)>.01||w.end<=w.start)throw new PipelineError("transcription","Chunk timeline has a gap or overlap.",422);
    previousEnd=w.end;
    if(!t){quiet.push({start:w.start,end:w.end});continue;}
    if(!isQualityStampedTranscript({full_text:t.fullText,segments:t.segments,words:t.words,duration_seconds:t.durationSeconds}))
      throw new PipelineError("transcription","A chunk failed transcript quality verification.",422);
    if(Math.abs(t.durationSeconds-w.duration)>Math.max(.4,w.duration*.005))
      throw new PipelineError("transcription","Chunk duration does not match its planned source window.",422);
    qualities.push(t.quality);if(lang==="unknown")lang=t.language;
    if(!t.words.length)allWords=false;
    const absolute=(n:number)=>round(Math.min(w.end,Math.max(w.start,w.start+n)));
    const previousSegments=segments.length,previousWords=words.length;
    for(const s of t.segments){
      const item:TranscriptSegment={...s,id:segments.length,start:absolute(s.start),end:absolute(s.end)};
      const last=segments.at(-1);
      // Nonoverlapping windows avoid intentional duplicate speech. If a provider
      // still produces an exact adjacent overlapping boundary duplicate, omit it.
      if(segments.length===previousSegments&&last&&item.start<last.end-.01&&comparable(last.text)===comparable(item.text))continue;
      segments.push(item);
    }
    for(const word of t.words){
      const item={word:word.word,start:absolute(word.start),end:absolute(word.end)};
      const last=words.at(-1);if(words.length===previousWords&&last&&item.start<last.end-.01&&comparable(item.word)===comparable(last.word))continue;
      words.push(item);
    }
  }
  if(!segments.length||!qualities.length)throw new PipelineError("transcription","No verified spoken words were found across the file.",422);
  const models=[...new Set(qualities.map(q=>q.model))];
  const confidence:TranscriptQualitySummary["confidence"]={};
  for(const field of ["no_speech_prob","avg_logprob","compression_ratio"]){
    const vals=qualities.filter(q=>q.confidence[field]).map(q=>({v:q.confidence[field]!,n:q.segment_count}));
    confidence[field]=vals.length?{min:Math.min(...vals.map(x=>x.v.min)),max:Math.max(...vals.map(x=>x.v.max)),mean:vals.reduce((n,x)=>n+x.v.mean*x.n,0)/Math.max(1,vals.reduce((n,x)=>n+x.n,0))}:null;
  }
  const timing=qualities.map(q=>q.word_timing).filter(Boolean);
  const summed=(field:"raw_count"|"supplied_text_count"|"repaired_count"|"dropped_count")=>timing.reduce((n,t)=>n+(t?.[field]||0),0);
  const quality:TranscriptQualitySummary={version:"quality-v1",model:models.join(", "),duration_seconds:duration,active_seconds:qualities.reduce((n,q)=>n+q.active_seconds,0),peak_db:Math.max(...qualities.map(q=>q.peak_db)),silence_intervals:qualities.reduce((n,q)=>n+q.silence_intervals,0)+quiet.length,segment_count:segments.length,word_count:allWords?words.length:0,confidence,
    word_timing:{raw_count:summed("raw_count"),supplied_text_count:summed("supplied_text_count"),repaired_count:summed("repaired_count"),dropped_count:summed("dropped_count"),returned_count:allWords?words.length:0,mode:allWords?(summed("repaired_count")?"adjusted":"provider"):"segments_only",examples:[]}};
  segments[0].quality_summary=quality;
  const fullText=segments.map(s=>s.text).join(" ");
  const finalWords=allWords?words:[];
  if(!isQualityStampedTranscript({full_text:fullText,segments,words:finalWords,duration_seconds:duration}))
    throw new PipelineError("transcription","Merged long-file transcript cannot be verified. No partial result returned.",422);
  const analysis=buildTranscriptBasedAnalysis(fullText,segments,duration);
  return {id:randomUUID(),normalized_url_hash:"",source_url:null,canonical_url:null,video_id:null,platform:kind,title,author_handle:kind==="upload"?"@local_upload":"@public_media",duration_seconds:duration,language:lang,full_text:fullText,words:finalWords,segments,analysis,remix_scripts:[],cached:false,cache_hit_count:0,mode:"live",created_at:new Date().toISOString(),transcription_model:quality.model,transcription_quality:quality,long_chunks:chunks.map(c=>({start:c.window.start,end:c.window.end,status:c.transcription?"verified":"inaudible",quality:c.transcription?.quality}))};
}
async function cleanup(root:string){const base=path.resolve(os.tmpdir()),target=path.resolve(root);if(path.dirname(target)===base&&path.basename(target).startsWith("scriptx-long-"))await fs.rm(target,{recursive:true,force:true,maxRetries:2}).catch(()=>{});}
export async function startLongJob(request:Request,ip:string,founder=false):Promise<{job:LongJobView;access_token:string}>{
  if(!longJobsEnabled())throw new PipelineError("validation","Long jobs are disabled until a verified free Groq audio budget is approved.",503);
  const releasePipeline=takePipelineSlot();if(!releasePipeline)throw new PipelineError("audio_extraction","Another media job is running.",503);
  let releaseRun:(()=>void)|null=null,root:string|undefined,accepted=false;
  try{
    releaseRun=await reserveIpDailyRun(ip,founder);if(!releaseRun)throw new PipelineError("rate_limit","Daily free run limit reached.",429);
    const type=request.headers.get("content-type")||"",length=Number(request.headers.get("content-length"));
    if(!Number.isFinite(length)||length<=0||length>MAX_SOURCE_BYTES)throw new PipelineError("validation","Upload requires a known size no larger than 50MB.",413);
    root=await fs.mkdtemp(path.join(os.tmpdir(),"scriptx-long-"));
    const source=path.join(root,"source.media");
    let kind:"upload"|"direct",title:string,directUrl:string|undefined;
    if(type.includes("application/json")){
      if(length>16384)throw new PipelineError("validation","Direct file request too large.",413);
      const body=await request.json();
      if(typeof body?.url!=="string"||detectPlatform(body.url)!=="direct"||/\.m3u8$/i.test(new URL(body.url).pathname))throw new PipelineError("validation","Long jobs accept only explicit HTTPS audio/video file URLs, not platform pages or HLS.",400);
      kind="direct";title="Long public media file";directUrl=body.url;
    }else if(type==="application/octet-stream"||/^(audio|video)\//.test(type)){
      kind="upload";let name="Long uploaded media";try{name=decodeURIComponent(request.headers.get("x-file-name")||name);}catch{}title=cleanTitle(name);
      if(!request.body)throw new PipelineError("validation","Empty upload.",400);
      // Spool before returning 202; never allocate the entire source in JavaScript.
      const uploadTimeout=AbortSignal.timeout(60000);
      try{await pipeline(Readable.fromWeb(request.body as never),byteLimiter(MAX_SOURCE_BYTES),createWriteStream(source,{flags:"wx",mode:0o600}),{signal:uploadTimeout});}catch{throw new PipelineError("validation","Upload exceeded the 50MB or 60-second transfer limit.",413);}
      if((await fs.stat(source)).size!==length)throw new PipelineError("validation","Upload size did not match its declared length.",422);
    }else throw new PipelineError("validation","Use a raw audio/video file upload or JSON direct media URL.",400);
    prune();
    const job:LongJob={id:randomUUID(),token:randomUUID()+randomUUID(),status:"queued",title,stage:"Waiting to process media",chunks_completed:0,chunks_total:0,expires_at:new Date(Date.now()+TTL_MS).toISOString()};
    jobs().set(job.id,job);accepted=true;
    void processLongJob(job,root,source,directUrl,kind,ip,releaseRun,releasePipeline,founder);
    return {job:publicJob(job),access_token:job.token};
  }finally{if(!accepted){releaseRun?.();releasePipeline();if(root)await cleanup(root);}}
}
async function processLongJob(job:LongJob,root:string,source:string,directUrl:string|undefined,kind:"upload"|"direct",ip:string,releaseRun:()=>void,releasePipeline:()=>void,founder=false){
  let releaseBudget:(()=>void)|null=null;
  try{
    job.status="processing";job.stage="Preparing local media";
    if(directUrl)await downloadPublicMedia(directUrl,source,MAX_SOURCE_BYTES);
    const info=await probeLongSource(source,root),windows=planAudioWindows(info.duration);
    // Add one second padding per model/chunk for exact MP3 encoder duration.
    releaseBudget=reserveLongSpeechBudget(job.id,windows.map(w=>w.duration+1));
    job.chunks_total=windows.length;
    const chunks:ChunkResult[]=[];
    for(const window of windows){
      job.stage="Verifying audio chunk "+(window.index+1)+" of "+windows.length;
      const chunk=await readLongWindow(source,root,window,info);
      if(chunk.audioEvidence.peakDb<-75&&chunk.audioEvidence.activeSeconds<.1){
        chunks.push({window,transcription:null});job.chunks_completed++;continue;
      }
      const t=await transcribeAudioWithGroq({audioBuffer:chunk.audioBuffer,filename:"chunk.mp3",mimeType:"audio/mpeg",audioEvidence:chunk.audioEvidence,speechBudgetReservation:job.id});
      if(t.provider!=="groq")throw new PipelineError("transcription","Unapproved provider selected for long-file job.",503);
      chunks.push({window,transcription:t});job.chunks_completed++;
    }
    job.stage="Verifying complete transcript";
    const result=mergeVerifiedChunks(chunks,info.duration,job.title,kind);
    result.rate_limit=await recordSuccessfulIpDailyRun(ip,founder);
    job.result=result;job.status="completed";job.stage="Complete";
  }catch(e){job.status="failed";job.error=safeReason(e);job.stage="Failed; no partial transcript saved";delete job.result;}
  finally{job.expires_at=new Date(Date.now()+TTL_MS).toISOString();releaseBudget?.();releaseRun();releasePipeline();await cleanup(root);prune();}
}
