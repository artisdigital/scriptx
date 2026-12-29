import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { cleanEnv } from "./env";
import type { Platform } from "./types";
import { PipelineError } from "./url-resolver";
import { detectPlatform, extractCanonicalIdentity } from "./url-utils";
import { isProviderUsable, MAX_DURATION_SECONDS, MAX_JOB_DISK_BYTES, MAX_SOURCE_BYTES, MAX_TRANSCRIPTION_BYTES, tryMediaSlot } from "./runtime-policy";

export interface RuntimeDiagnostics {
  yt_dlp_path: string | null;
  yt_dlp_version: string | null;
  ffmpeg_path: string | null;
  ffmpeg_available: boolean;
  ffprobe_path: string | null;
  curl_cffi_available: boolean;
  groq_key_configured: boolean;
  openai_key_configured: boolean;
  llm_key_configured: boolean;
  transcription_provider: "groq" | "openai" | null;
  worker_url_configured: boolean;
  proxy_configured: boolean;
  cookies_configured: boolean;
  supabase_configured: boolean;
}
export interface ExtractedMedia {
  audioBuffer: Buffer;
  audioFilename: string;
  audioMimeType: string;
  videoId: string | null;
  title: string;
  authorHandle: string;
  durationSeconds: number;
  thumbnailUrl: string | null;
  webpageUrl: string;
  platform: Exclude<Platform, "upload">;
}
class CommandFailure extends Error {
  constructor(readonly reason: "missing" | "timeout" | "output_limit" | "disk_limit" | "failed", readonly privateStderr = "") {
    super(reason);
  }
}

/** No shell. Bound logs and wall time; stop only the child process tree we launched. */
export async function runBoundedCommand(bin: string, args: string[], timeoutMs: number, jobDir?: string): Promise<{stdout: string; stderr: string}> {
  const child = spawn(bin, args, {
    cwd: jobDir, windowsHide: true, detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PATH: ["/opt/ytdlp-venv/bin", "/usr/local/bin", process.env.PATH || ""].filter((v, i) => process.platform !== "win32" || i === 2).join(path.delimiter) },
  });
  let stdout = "", stderr = "", bytes = 0, checking = false;
  let failure: CommandFailure["reason"] | null = null;
  const stop = (reason: CommandFailure["reason"]) => {
    if (failure) return;
    failure = reason;
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32") {
      // Exact spawned PID only, include child ffmpeg process if present.
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => child.kill());
    } else {
      // Detached POSIX child is its own process group.
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }
  };
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  const monitor = jobDir ? setInterval(async () => {
    if (checking || failure) return;
    checking = true;
    try {
      const entries = await fs.readdir(jobDir, { withFileTypes: true });
      let total = 0;
      for (const e of entries) if (e.isFile()) total += (await fs.stat(path.join(jobDir, e.name))).size;
      if (total > MAX_JOB_DISK_BYTES) stop("disk_limit");
    } catch { /* directory is owned and being finalized */ }
    finally { checking = false; }
  }, 300) : undefined;
  const append = (what: "stdout" | "stderr", chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) { stop("output_limit"); return; }
    if (what === "stdout") stdout += chunk.toString("utf8"); else stderr += chunk.toString("utf8");
  };
  child.stdout.on("data", (c: Buffer) => append("stdout", c));
  child.stderr.on("data", (c: Buffer) => append("stderr", c));
  try {
    return await new Promise((resolve, reject) => {
      child.once("error", () => reject(new CommandFailure("missing")));
      child.once("close", (code) => {
        if (failure || code !== 0) reject(new CommandFailure(failure || "failed", stderr));
        else resolve({ stdout, stderr });
      });
    });
  } finally { clearTimeout(timer); if (monitor) clearInterval(monitor); }
}
async function resolveBinary(candidates: Array<string | undefined>, versionArgs: string[]): Promise<{binPath: string|null;version: string|null}> {
  for (const candidate of new Set(candidates.map(x=>x?.trim()).filter(Boolean))) {
    try {
      const {stdout} = await runBoundedCommand(candidate!,versionArgs,5000);
      return {binPath:candidate!,version:stdout.trim().split(/\r?\n/)[0] || "ok"};
    } catch { /* next candidate */ }
  }
  return {binPath:null,version:null};
}
export const resolveYtDlpBinary=()=>resolveBinary([cleanEnv("YT_DLP_PATH"),"/usr/local/bin/yt-dlp","/opt/ytdlp-venv/bin/yt-dlp","yt-dlp"],["--version"]);
export const resolveFfmpegBinary=()=>resolveBinary([cleanEnv("FFMPEG_PATH"),"/usr/bin/ffmpeg","/usr/local/bin/ffmpeg","ffmpeg"],["-version"]);
const resolveFfprobeBinary=()=>resolveBinary([cleanEnv("FFPROBE_PATH"),"/usr/bin/ffprobe","/usr/local/bin/ffprobe","ffprobe"],["-version"]);
type ProbeResult = [Awaited<ReturnType<typeof resolveBinary>>,Awaited<ReturnType<typeof resolveBinary>>,Awaited<ReturnType<typeof resolveBinary>>,boolean];
const missingBinary={binPath:null,version:null};
let lastProbes:ProbeResult|null=null;
let probeExpires=0;
let probeInFlight:Promise<ProbeResult>|null=null;
async function checkCurlCffiAvailable():Promise<boolean>{
  for(const bin of ["/opt/ytdlp-venv/bin/python","python3","python"]){
    try{await runBoundedCommand(bin,["-c","import curl_cffi"],4000);return true;}catch{}
  }
  return false;
}
function refreshProbes():Promise<ProbeResult>{
  if(lastProbes&&probeExpires>Date.now())return Promise.resolve(lastProbes);
  if(probeInFlight)return probeInFlight;
  probeInFlight=Promise.all([resolveYtDlpBinary(),resolveFfmpegBinary(),resolveFfprobeBinary(),checkCurlCffiAvailable()])
    .catch(()=>[missingBinary,missingBinary,missingBinary,false] as ProbeResult)
    .then(result=>{lastProbes=result;probeExpires=Date.now()+300_000;probeInFlight=null;return result;});
  return probeInFlight;
}
function diagnostics([yt,ff,probe,curl]:ProbeResult):RuntimeDiagnostics{
  const groq=Boolean(cleanEnv("GROQ_API_KEY")),openai=Boolean(cleanEnv("OPENAI_API_KEY"));
  const provider=isProviderUsable("groq")?"groq":isProviderUsable("openai")?"openai":null;
  return {
    yt_dlp_path:yt.binPath,yt_dlp_version:yt.version,ffmpeg_path:ff.binPath,ffmpeg_available:Boolean(ff.binPath),
    ffprobe_path:probe.binPath,curl_cffi_available:curl,groq_key_configured:groq,openai_key_configured:openai,
    llm_key_configured:provider!==null,transcription_provider:provider,
    worker_url_configured:Boolean(cleanEnv("WORKER_URL")),proxy_configured:Boolean(cleanEnv("PROXY_URL")),cookies_configured:Boolean(cleanEnv("COOKIES_B64")),
    supabase_configured:Boolean(cleanEnv("NEXT_PUBLIC_SUPABASE_URL")&&cleanEnv("SUPABASE_SERVICE_ROLE_KEY")),
  };
}
/** Extraction awaits the shared bounded probe. HTTP health never blocks on subprocesses. */
export async function getRuntimeDiagnostics():Promise<RuntimeDiagnostics>{
  return diagnostics(await refreshProbes());
}
export function getHealthDiagnostics():{checked:boolean;refreshing:boolean;diag:RuntimeDiagnostics}{
  if(!lastProbes||probeExpires<=Date.now())void refreshProbes();
  return {checked:lastProbes!==null,refreshing:probeInFlight!==null,diag:diagnostics(lastProbes||[missingBinary,missingBinary,missingBinary,false])};
}
function extractionError(err:unknown):PipelineError{
  if(err instanceof PipelineError)return err;
  if(err instanceof CommandFailure){
    if(err.reason==="timeout")return new PipelineError("audio_extraction","Media extraction timed out.",504);
    if(err.reason==="disk_limit")return new PipelineError("audio_extraction","Media exceeds the local extraction size limit.",413);
    if(err.reason==="missing")return new PipelineError("audio_extraction","Required media runtime tool is unavailable.",503);
    if(err.reason==="output_limit")return new PipelineError("audio_extraction","Extractor output exceeded its safe limit.",502);
    const s=err.privateStderr.toLowerCase();
    if(/duration|max-filesize|larger than|file is too large|does not pass filter/.test(s))return new PipelineError("audio_extraction","Only short public clips up to 15 minutes and 50 MB source media are supported.",413);
    if(/sign in|not a bot|login required|private|unavailable|403|blocked|copyright|region/.test(s))return new PipelineError("audio_extraction","The platform refused this public-media extraction. Use an authorized direct upload or another accessible public clip.",422);
  }
  return new PipelineError("audio_extraction","Could not extract a valid audio track from this media.",502);
}
export async function withMediaJob<T>(fn:(dir:string)=>Promise<T>):Promise<T>{
  const slot=await tryMediaSlot(async()=>{
    const root=path.resolve(os.tmpdir());
    const dir=await fs.mkdtemp(path.join(root,"scriptx-job-"));
    try{return await fn(dir);}
    finally{
      const resolved=path.resolve(dir);
      if(path.dirname(resolved)===root&&path.basename(resolved).startsWith("scriptx-job-")){
        await fs.rm(resolved,{recursive:true,force:true,maxRetries:2}).catch(()=>console.warn("[scriptx] owned job cleanup failed"));
      }
    }
  });
  if(slot===null)throw new PipelineError("audio_extraction","Extractor busy. Retry after the current job finishes.",503);
  return slot;
}
async function probeAudio(ffprobe:string,filename:string,dir:string):Promise<number>{
  const {stdout}=await runBoundedCommand(ffprobe,["-v","error","-show_entries","format=duration:stream=codec_type","-of","json",filename],10000,dir);
  const data=JSON.parse(stdout) as {format?:{duration?:string};streams?:{codec_type?:string}[]};
  const duration=Number(data.format?.duration);
  if(!data.streams?.some(s=>s.codec_type==="audio")||!Number.isFinite(duration)||duration<=0)throw new PipelineError("audio_extraction","No valid audio track found.",422);
  if(duration>MAX_DURATION_SECONDS+.1)throw new PipelineError("audio_extraction","Audio exceeds the 15 minute limit.",413);
  return duration;
}
async function readAudio(file:string):Promise<Buffer>{
  const stat=await fs.stat(file);
  if(!stat.isFile()||stat.size<=0||stat.size>MAX_TRANSCRIPTION_BYTES)throw new PipelineError("audio_extraction","Audio is empty or exceeds the 24 MB transcription limit.",413);
  return fs.readFile(file);
}
async function writeCookies(dir:string):Promise<string|null>{
  const value=cleanEnv("COOKIES_B64");
  if(!value)return null;
  if(value.length>2*1024*1024)throw new PipelineError("audio_extraction","Configured cookie data exceeds its safe limit.",503);
  const target=path.join(dir,"cookies.txt");
  await fs.writeFile(target,Buffer.from(value,"base64"),{mode:0o600,flag:"wx"});
  return target;
}
/** Normalizes an authorized user upload locally before any transcription call. */
export async function normalizeUploadToAudio(file:File):Promise<{audioBuffer:Buffer;audioFilename:string;audioMimeType:string;durationSeconds:number}>{
  if(file.size===0||file.size>MAX_SOURCE_BYTES)throw new PipelineError("validation","File must be between 1 byte and 50 MB.",413);
  const diag=await getRuntimeDiagnostics();
  if(!diag.ffmpeg_path||!diag.ffprobe_path)throw new PipelineError("audio_extraction","ffmpeg and ffprobe are required.",503);
  return withMediaJob(async dir=>{
    const ext=path.extname(file.name).toLowerCase();
    if(![".mp3",".mp4",".wav",".m4a",".webm",".mov"].includes(ext))throw new PipelineError("validation","Unsupported upload type.",400);
    const src=path.join(dir,"source"+ext),out=path.join(dir,"audio.mp3");
    try{
      await pipeline(Readable.fromWeb(file.stream() as never),createWriteStream(src,{flags:"wx",mode:0o600}));
      const duration=await probeAudio(diag.ffprobe_path!,src,dir);
      await runBoundedCommand(diag.ffmpeg_path!,["-nostdin","-v","error","-n","-i",src,"-map","0:a:0","-vn","-ac","1","-ar","16000","-b:a","48k",out],60000,dir);
      return {audioBuffer:await readAudio(out),audioFilename:"audio.mp3",audioMimeType:"audio/mpeg",durationSeconds:duration};
    } catch(e){throw extractionError(e);}
  });
}
export async function extractAudioAndMetadataWithYtDlp(params:{targetUrl:string;platform:Exclude<Platform,"upload">;expectedVideoId?:string|null}):Promise<ExtractedMedia>{
  if(detectPlatform(params.targetUrl)!==params.platform)throw new PipelineError("validation","Unsupported media source.",400);
  const diag=await getRuntimeDiagnostics();
  if(!diag.yt_dlp_path||!diag.ffmpeg_path||!diag.ffprobe_path)throw new PipelineError("audio_extraction","yt-dlp, ffmpeg, and ffprobe are required in the media runtime.",503);
  return withMediaJob(async dir=>{
    const media=path.join(dir,"audio.mp3"),infoFile=path.join(dir,"audio.info.json");
    try{
      const cookies=await writeCookies(dir);
      const args=["--ignore-config","--no-cache-dir","--no-playlist","--no-progress","--no-warnings","--no-continue",
        "--js-runtimes","node","--socket-timeout","15","--retries","1","--fragment-retries","1","--concurrent-fragments","1",
        "--max-filesize","50M","--match-filters","!is_live & duration <=? 900","--write-info-json","-f","bestaudio/best",
        "-o",path.join(dir,"audio.%(ext)s"),"--ffmpeg-location",diag.ffmpeg_path!,"-x","--audio-format","mp3","--audio-quality","48K","--postprocessor-args","ExtractAudio+ffmpeg_o:-ac 1 -ar 16000 -b:a 48k"];
      const proxy=cleanEnv("PROXY_URL");if(proxy)args.push("--proxy",proxy);
      if(cookies)args.push("--cookies",cookies);
      args.push("--",params.targetUrl);
      await runBoundedCommand(diag.yt_dlp_path!,args,100000,dir);
      const duration=await probeAudio(diag.ffprobe_path!,media,dir);
      const audioBuffer=await readAudio(media);
      const stat=await fs.stat(infoFile);
      if(stat.size>1024*1024)throw new PipelineError("audio_extraction","Media metadata exceeds its safe limit.",422);
      const info=JSON.parse(await fs.readFile(infoFile,"utf8")) as Record<string,unknown>;
      const id=String(info.id||"").trim()||null;
      if(params.expectedVideoId&&id!==params.expectedVideoId)throw new PipelineError("audio_extraction","Extractor returned a different video identity.",422);
      const reportedUrl=String(info.webpage_url||params.targetUrl);
      if(detectPlatform(reportedUrl)!==params.platform)throw new PipelineError("audio_extraction","Extractor returned an unsupported media origin.",422);
      const identity=extractCanonicalIdentity(reportedUrl);
      if(identity.videoId&&id&&identity.videoId!==id)throw new PipelineError("audio_extraction","Extractor metadata identities do not match.",422);
      const raw=String(info.uploader_id||info.channel_id||info.uploader||info.creator||info.channel||"creator");
      return {audioBuffer,audioFilename:"audio.mp3",audioMimeType:"audio/mpeg",videoId:id,title:String(info.title||info.fulltitle||"Video").slice(0,180),
        authorHandle:("@"+raw.replace(/^@+/,"")).slice(0,64),durationSeconds:duration,thumbnailUrl:typeof info.thumbnail==="string"?info.thumbnail:null,
        webpageUrl:identity.canonicalUrl,platform:params.platform};
    }catch(e){throw extractionError(e);}
  });
}

