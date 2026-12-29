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
import { requireAudibleAudio, type AudioEvidence } from "./transcript-quality";
import { downloadPublicMedia, withRestrictedProxy, NetworkPolicyError } from "./safe-http";
import { downloadHlsVod, looksLikeTransportStream } from "./hls-vod";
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
  audioEvidence: AudioEvidence;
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

export function childMediaEnvironment():NodeJS.ProcessEnv {
  const names=["PATH","HOME","USERPROFILE","TMP","TEMP","TMPDIR","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","APPDATA","LOCALAPPDATA","PYTHONPATH","PYTHONIOENCODING","LANG","LC_ALL","SSL_CERT_FILE","SSL_CERT_DIR","REQUESTS_CA_BUNDLE","CURL_CA_BUNDLE","NODE_EXTRA_CA_CERTS"];
  const env:NodeJS.ProcessEnv={NODE_ENV:process.env.NODE_ENV||"production"};
  for(const k of names)if(process.env[k]!==undefined)env[k]=process.env[k];
  env.PATH=["/opt/ytdlp-venv/bin","/usr/local/bin",process.env.PATH||""].filter((_,i)=>process.platform!=="win32"||i===2).join(path.delimiter);
  for(const k of ["NO_PROXY","no_proxy","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","http_proxy","https_proxy","all_proxy"])env[k]="";
  return env;
}
export function extractorFailureCategory(stderr:string):"access_wall"|"rights_restricted"|"format_unavailable"|"source_limit"|"transport_refused"|"unknown" {
  const s=stderr.toLowerCase();
  if(/sign[ -]?in|log[ -]?in|authentication|not a bot|captcha|anti.bot|challenge page|cookie.*required|cookies.*login|rate.limit|429/.test(s))return "access_wall";
  if(/private|drm|copyright|geo.?restrict|not available in your country|region|age.restrict|members.only|subscriber.only|password.protected/.test(s))return "rights_restricted";
  if(/requested format is not available|no video formats|no suitable extractor|unsupported url|no formats found/.test(s))return "format_unavailable";
  if(/duration|max-filesize|larger than|file is too large|does not pass filter/.test(s))return "source_limit";
  if(/http(?: error)?[ :]*403|403 forbidden|connection reset|tls handshake|transport error|connection refused/.test(s))return "transport_refused";
  return "unknown";
}
export function mayRetryPublicTransport(stderr:string,curlCffi:boolean){return curlCffi&&extractorFailureCategory(stderr)==="transport_refused";}

/** No shell. Bound logs and wall time; stop only the child process tree we launched. */
export async function runBoundedCommand(bin: string, args: string[], timeoutMs: number, jobDir?: string, maxDiskBytes=MAX_JOB_DISK_BYTES): Promise<{stdout: string; stderr: string}> {
  const child = spawn(bin, args, {
    cwd: jobDir, windowsHide: true, detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: childMediaEnvironment(),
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
      if (total > maxDiskBytes) stop("disk_limit");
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
    const category=extractorFailureCategory(err.privateStderr);
    if(category==="source_limit")return new PipelineError("audio_extraction","Only short public clips up to 20 minutes and 50 MB source media are supported.",413);
    if(category==="access_wall")return new PipelineError("audio_extraction","The platform requires sign-in or blocks automated access. Use an authorized local upload.",422);
    if(category==="rights_restricted")return new PipelineError("audio_extraction","The media is unavailable due to access, rights or region restrictions.",422);
    if(category==="format_unavailable")return new PipelineError("audio_extraction","No supported public progressive audio/video format was available.",422);
    if(category==="transport_refused")return new PipelineError("audio_extraction","The public platform transport request was refused. Use an authorized direct file or upload.",422);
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
export function localDemuxer(header:Buffer):string{
  // Do not allow manifest/concat/remote-reference demuxers disguised as uploads.
  if(header.length<12)throw new PipelineError("validation","Unsupported or corrupt local media file.",422);
  const s=header.toString("ascii",0,12);
  if(looksLikeTransportStream(header))return "mpegts";
  if(s.slice(4,8)==="ftyp"||s.slice(4,8)==="moov"||s.slice(4,8)==="mdat")return "mov";
  if(s.slice(0,4)==="RIFF"&&s.slice(8,12)==="WAVE")return "wav";
  if(s.slice(0,4)==="OggS")return "ogg";
  if(s.slice(0,4)==="fLaC")return "flac";
  if(header[0]===0x1a&&header[1]===0x45&&header[2]===0xdf&&header[3]===0xa3)return "matroska";
  if(s.slice(0,3)==="ID3")return "mp3";
  if(header[0]===0xff&&(header[1]&0xe0)===0xe0)return (header[1]&0x06)===0?"aac":"mp3";
  throw new PipelineError("validation","Unsupported media signature; playlists, manifests and indirect inputs are not accepted.",422);
}
export async function safeLocalInput(filename:string):Promise<string[]>{
  const file=await fs.open(filename,"r");let h=Buffer.alloc(564);try{const {bytesRead}=await file.read(h,0,h.length,0);h=h.subarray(0,bytesRead);}finally{await file.close();}
  const demuxer=localDemuxer(h);
  return ["-protocol_whitelist","file,pipe","-f",demuxer,...(demuxer==="mov"?["-enable_drefs","0"]:[])];
}

async function probeAudio(ffprobe:string,filename:string,dir:string):Promise<number>{
  const {stdout}=await runBoundedCommand(ffprobe,["-v","error",...await safeLocalInput(filename),"-show_entries","format=duration:stream=codec_type","-of","json",filename],10000,dir);
  const data=JSON.parse(stdout) as {format?:{duration?:string};streams?:{codec_type?:string}[]};
  const duration=Number(data.format?.duration);
  if(!data.streams?.some(s=>s.codec_type==="audio")||!Number.isFinite(duration)||duration<=0)throw new PipelineError("audio_extraction","No valid audio track found.",422);
  if(duration>MAX_DURATION_SECONDS+.1)throw new PipelineError("audio_extraction","Audio exceeds the 20 minute limit.",413);
  return duration;
}
async function measureAudio(ffmpeg:string,ffprobe:string,filename:string,dir:string):Promise<AudioEvidence>{
  const durationSeconds=await probeAudio(ffprobe,filename,dir);
  const {stderr}=await runBoundedCommand(ffmpeg,["-nostdin","-hide_banner","-nostats",...await safeLocalInput(filename),"-i",filename,"-map","0:a:0","-af","silencedetect=noise=-45dB:d=0.35,volumedetect","-f","null","-"],30000,dir);
  const peak=stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
  if(!peak)throw new PipelineError("transcription","Could not measure the normalized audio signal.",422);
  const silence:Array<{start:number;end:number}>=[];let start:number|null=null;
  for(const m of stderr.matchAll(/silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g)){
    const t=Math.max(0,Math.min(durationSeconds,Number(m[2])));
    if(m[1]==="start")start=t;
    else if(start!==null){silence.push({start,end:t});start=null;}
  }
  if(start!==null)silence.push({start,end:durationSeconds});
  const activeSeconds=Math.max(0,durationSeconds-silence.reduce((n,x)=>n+Math.max(0,x.end-x.start),0));
  return {durationSeconds,peakDb:Number(peak[1]),silence,activeSeconds};
}
export async function normalizeMeasured(ffmpeg:string,ffprobe:string,source:string,dir:string,allowMeasuredSilence=false):Promise<{audioPath:string;evidence:AudioEvidence;channelMode:string}>{
  async function encode(target:string,filter?:string){
    await runBoundedCommand(ffmpeg,["-nostdin","-v","error","-n",...await safeLocalInput(source),"-i",source,"-map","0:a:0","-vn","-af",filter?filter+",volume=-2dB":"volume=-2dB","-ac","1","-ar","16000","-b:a","48k",target],60000,dir);
    return measureAudio(ffmpeg,ffprobe,target,dir);
  }
  let audioPath=path.join(dir,"normalized.mp3");
  let evidence=await encode(audioPath), channelMode="mono-mix";
  // Check individual channels if a normal downmix is mostly quiet: an antiphase
  // stereo recording may cancel speech on mono conversion.
  if(evidence.activeSeconds<evidence.durationSeconds*.5||evidence.peakDb<-35){
    const {stdout}=await runBoundedCommand(ffprobe,["-v","error",...await safeLocalInput(source),"-select_streams","a:0","-show_entries","stream=channels","-of","json",source],10000,dir);
    const channels=Number(JSON.parse(stdout).streams?.[0]?.channels||1);
    const mixed=evidence;
    for(let c=0;c<Math.min(8,channels)&&channels>1;c++){
      const candidate=path.join(dir,"channel-"+c+".mp3");
      const scored=await encode(candidate,"pan=mono|c0=c"+c);
      if(scored.activeSeconds>evidence.activeSeconds&&
         scored.activeSeconds>=mixed.activeSeconds*1.8+.25&&
         scored.peakDb>mixed.peakDb+6){
        audioPath=candidate;evidence=scored;channelMode="channel-"+c;
      }
    }
  }
  if(!(allowMeasuredSilence&&evidence.peakDb<-75&&evidence.activeSeconds<.1))requireAudibleAudio(evidence);
  console.info("[scriptx:audio-quality]",JSON.stringify({duration_seconds:Math.round(evidence.durationSeconds*100)/100,active_seconds:Math.round(evidence.activeSeconds*100)/100,peak_db:evidence.peakDb,channel_mode:channelMode,silence_intervals:evidence.silence.length}));
  return {audioPath,evidence,channelMode};
}

export async function readAudio(file:string):Promise<Buffer>{
  const stat=await fs.stat(file);
  if(!stat.isFile()||stat.size<=0||stat.size>MAX_TRANSCRIPTION_BYTES)throw new PipelineError("audio_extraction","Audio is empty or exceeds the 24 MB transcription limit.",413);
  return fs.readFile(file);
}
/** Normalizes an authorized user upload locally before any transcription call. */
export async function normalizeUploadToAudio(file:File):Promise<{audioBuffer:Buffer;audioFilename:string;audioMimeType:string;durationSeconds:number;audioEvidence:AudioEvidence}>{
  if(file.size===0||file.size>MAX_SOURCE_BYTES)throw new PipelineError("validation","File must be between 1 byte and 50 MB.",413);
  const diag=await getRuntimeDiagnostics();
  if(!diag.ffmpeg_path||!diag.ffprobe_path)throw new PipelineError("audio_extraction","ffmpeg and ffprobe are required.",503);
  return withMediaJob(async dir=>{
    const ext=path.extname(file.name).toLowerCase();
    if(![".mp3",".mp4",".wav",".m4a",".webm",".mov",".aac",".ogg",".flac"].includes(ext))throw new PipelineError("validation","Unsupported upload type.",400);
    const src=path.join(dir,"source"+ext);
    try{
      await pipeline(Readable.fromWeb(file.stream() as never),createWriteStream(src,{flags:"wx",mode:0o600}));
      await probeAudio(diag.ffprobe_path!,src,dir);
      const normalized=await normalizeMeasured(diag.ffmpeg_path!,diag.ffprobe_path!,src,dir);
      return {audioBuffer:await readAudio(normalized.audioPath),audioFilename:"audio.mp3",audioMimeType:"audio/mpeg",durationSeconds:normalized.evidence.durationSeconds,audioEvidence:normalized.evidence};
    } catch(e){throw extractionError(e);}
  });
}
export async function normalizeDirectUrlToAudio(rawUrl:string):Promise<{audioBuffer:Buffer;audioFilename:string;audioMimeType:string;durationSeconds:number;audioEvidence:AudioEvidence}>{
  const u=new URL(rawUrl);
  const isHls=/\.m3u8$/i.test(u.pathname);
  const diag=await getRuntimeDiagnostics();
  if(!diag.ffmpeg_path||!diag.ffprobe_path)throw new PipelineError("audio_extraction","ffmpeg and ffprobe are required.",503);
  return withMediaJob(async dir=>{
    const src=path.join(dir,"input.media");
    try{
      const hls=isHls?await downloadHlsVod(rawUrl,src,MAX_SOURCE_BYTES):null;
      if(!hls)await downloadPublicMedia(rawUrl,src,MAX_SOURCE_BYTES);
      const sourceDuration=await probeAudio(diag.ffprobe_path!,src,dir);
      if(hls)verifyMediaDuration(hls.durationSeconds,sourceDuration);
      const normalized=await normalizeMeasured(diag.ffmpeg_path!,diag.ffprobe_path!,src,dir);
      if(hls)verifyMediaDuration(hls.durationSeconds,normalized.evidence.durationSeconds);
      return {audioBuffer:await readAudio(normalized.audioPath),audioFilename:"audio.mp3",audioMimeType:"audio/mpeg",durationSeconds:normalized.evidence.durationSeconds,audioEvidence:normalized.evidence};
    }catch(err){
      if(err instanceof NetworkPolicyError)throw new PipelineError("audio_extraction",isHls?"HLS is unsupported or exceeded safe limits. Only short public unencrypted MPEG-TS VOD playlists are accepted.":"Public media download was blocked or exceeded its safe limits.",422);
      throw extractionError(err);
    }
  });
}

export function mediaExtractorSelector(platform:Exclude<Platform,"upload">):string {
  // Restrict yt-dlp to named extractors. Never enable GenericIE or arbitrary sites.
  const named:Partial<Record<Exclude<Platform,"upload">,string>>={tiktok:"TikTok,vm.tiktok",youtube:"youtube",instagram:"Instagram,InstagramIOS",facebook:"facebook,facebook:reel,FacebookRedirectURL",x:"twitter",reddit:"Reddit",vimeo:"vimeo",rumble:"Rumble,RumbleEmbed",twitch:"twitch:clips,twitch:vod"};
  const selected=named[platform];if(!selected)throw new PipelineError("validation","Unsupported named extractor.",400);return selected;
}
export function mediaFormatSelector(platform:Exclude<Platform,"upload">):string {
  // TikTok can publish a separate soundtrack whose duration exceeds the video.
  // Only select audio attached to the actual muxed clip, never separate music.
  return platform==="tiktok" ? "best[width<=720][vcodec!=none][acodec!=none][protocol=https]/best[height<=720][vcodec!=none][acodec!=none][protocol=https]/best[vcodec!=none][acodec!=none][protocol=https]" : "bestaudio[protocol=https]/best[protocol=https]/bestaudio[protocol=http]/best[protocol=http]";
}
export function verifyMediaDuration(metadataDuration:unknown, measuredSeconds:number):void {
  const expected=Number(metadataDuration);
  if(!Number.isFinite(expected)||expected<=0||!Number.isFinite(measuredSeconds)||measuredSeconds<=0||Math.abs(expected-measuredSeconds)>Math.max(2,expected*.05))
    throw new PipelineError("audio_extraction","Audio duration does not match the selected video. No transcription was attempted.",422,"Selected media metadata and decoded audio duration must agree; a separate soundtrack may have been returned.");
}
export async function extractAudioAndMetadataWithYtDlp(params:{targetUrl:string;platform:Exclude<Platform,"upload">;expectedVideoId?:string|null}):Promise<ExtractedMedia>{
  if(params.platform==="direct"||detectPlatform(params.targetUrl)!==params.platform)throw new PipelineError("validation","Unsupported media source.",400);
  const diag=await getRuntimeDiagnostics();
  if(!diag.yt_dlp_path||!diag.ffmpeg_path||!diag.ffprobe_path)throw new PipelineError("audio_extraction","yt-dlp, ffmpeg, and ffprobe are required in the media runtime.",503);
  return withMediaJob(async dir=>{
    const infoFile=path.join(dir,"source.info.json");
    try{
      // No configured browser cookies or third-party proxy are passed to public extraction.
      const args=["--ignore-config","--no-cache-dir","--no-playlist","--no-progress","--no-warnings","--no-continue",
        "--use-extractors",mediaExtractorSelector(params.platform),"--js-runtimes","node","--socket-timeout","15","--retries","1","--fragment-retries","1","--concurrent-fragments","1",
        "--max-filesize","50M","--match-filters","!is_live & duration <=? 1200","--write-info-json","-f",mediaFormatSelector(params.platform),
        "-o",path.join(dir,"source.%(ext)s"),"--downloader","native"];
      if(params.platform==="youtube")args.push("-S","lang"); // Prefer original language metadata over automatic dubs.
      await withRestrictedProxy(async proxy=>{
        const started=Date.now();
        const attempt=(extra:string[],timeout:number)=>runBoundedCommand(diag.yt_dlp_path!,[...args,...extra,"--proxy",proxy,"--",params.targetUrl],timeout,dir,MAX_SOURCE_BYTES+1024*1024);
        try{await attempt([],85000);}
        catch(err){
          const category=err instanceof CommandFailure?extractorFailureCategory(err.privateStderr):"unknown";
          console.warn("[scriptx:extractor]",JSON.stringify({platform:params.platform,category,retry:false}));
          if(!(err instanceof CommandFailure)||err.reason!=="failed"||!mayRetryPublicTransport(err.privateStderr,diag.curl_cffi_available)||Date.now()-started>65000)throw err;
          // Retry one supported public transport profile within the same egress budget;
          // no retry for sign-in, CAPTCHA, private, DRM, geo, rate-limit or rights walls.
          const files=await fs.readdir(dir);for(const f of files)if(/^source\.[A-Za-z0-9.]+$/.test(f)){const target=path.join(dir,f);if(path.dirname(path.resolve(target))===path.resolve(dir))await fs.rm(target,{force:true});}
          console.info("[scriptx:extractor]",JSON.stringify({platform:params.platform,category:"transport_refused",retry:true}));
          try{await attempt(["--impersonate","chrome"],Math.max(1000,100000-(Date.now()-started)));}
          catch(retryErr){console.warn("[scriptx:extractor]",JSON.stringify({platform:params.platform,category:retryErr instanceof CommandFailure?extractorFailureCategory(retryErr.privateStderr):"unknown",retry:true}));throw retryErr;}
        }
      });
      const candidates=(await fs.readdir(dir)).filter(name=>/^source\.(mp4|m4a|mp3|webm|wav|mov|aac|ogg|flac)$/i.test(name));
      if(candidates.length!==1)throw new PipelineError("audio_extraction","No single supported video/audio file was downloaded.",422);
      const media=path.join(dir,candidates[0]);
      if((await fs.stat(media)).size>MAX_SOURCE_BYTES)throw new PipelineError("audio_extraction","Media exceeds the 50 MB source limit.",413);
      const extractedDuration=await probeAudio(diag.ffprobe_path!,media,dir);
      const stat=await fs.stat(infoFile);
      if(stat.size>1024*1024)throw new PipelineError("audio_extraction","Media metadata exceeds its safe limit.",422);
      const info=JSON.parse(await fs.readFile(infoFile,"utf8")) as Record<string,unknown>;
      verifyMediaDuration(info.duration,extractedDuration);
      const normalized=await normalizeMeasured(diag.ffmpeg_path!,diag.ffprobe_path!,media,dir);
      const duration=normalized.evidence.durationSeconds;
      verifyMediaDuration(info.duration,duration);
      const audioBuffer=await readAudio(normalized.audioPath);
      console.info("[scriptx:media-duration]",JSON.stringify({platform:params.platform,metadata_seconds:info.duration,extracted_seconds:extractedDuration,normalized_seconds:duration}));
      const id=String(info.id||"").trim()||null;

      const reportedUrl=typeof info.webpage_url==="string"?info.webpage_url:"";
      if(!reportedUrl)throw new PipelineError("audio_extraction","Extractor omitted verifiable public page identity.",422);
      if(detectPlatform(reportedUrl)!==params.platform)throw new PipelineError("audio_extraction","Extractor returned an unsupported media origin.",422);
      const identity=extractCanonicalIdentity(reportedUrl);
      if(params.expectedVideoId&&identity.videoId!==params.expectedVideoId)throw new PipelineError("audio_extraction","Extractor metadata identifies a different public post.",422);
      if(["tiktok","youtube","instagram","facebook","x","vimeo"].includes(params.platform)&&identity.videoId&&id&&identity.videoId!==id)throw new PipelineError("audio_extraction","Extractor metadata identities do not match.",422);
      const raw=String(info.uploader_id||info.channel_id||info.uploader||info.creator||info.channel||"creator");
      return {audioBuffer,audioFilename:"audio.mp3",audioMimeType:"audio/mpeg",audioEvidence:normalized.evidence,videoId:identity.videoId || id,title:String(info.title||info.fulltitle||"Video").slice(0,180),
        authorHandle:("@"+raw.replace(/^@+/,"")).slice(0,64),durationSeconds:duration,thumbnailUrl:typeof info.thumbnail==="string"?info.thumbnail:null,
        webpageUrl:identity.canonicalUrl,platform:params.platform};
    }catch(e){throw extractionError(e);}
  });
}

