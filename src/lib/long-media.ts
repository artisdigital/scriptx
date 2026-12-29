import fs from "node:fs/promises";
import path from "node:path";
import { getRuntimeDiagnostics, runBoundedCommand, safeLocalInput, normalizeMeasured, readAudio } from "./media-extractor";
import { PipelineError } from "./url-resolver";
import type { AudioEvidence } from "./transcript-quality";

export const MAX_LONG_SECONDS=20*60;
export const LONG_CHUNK_SECONDS=5*60;
export const MAX_LONG_CHUNK_BYTES=20*1024*1024;
export interface AudioWindow {index:number;start:number;end:number;duration:number}
export function planAudioWindows(duration:number,maxChunkSeconds=LONG_CHUNK_SECONDS):AudioWindow[]{
  if(!Number.isFinite(duration)||duration<=0||duration>MAX_LONG_SECONDS)
    throw new PipelineError("validation","Free long-file jobs support up to 20 minutes of audio.",413);
  // A further hard byte ceiling constrains time even if a future caller changes chunk length.
  const byteBoundSeconds=Math.floor((MAX_LONG_CHUNK_BYTES-64*1024)*8/48000);
  const step=Math.min(maxChunkSeconds,LONG_CHUNK_SECONDS,byteBoundSeconds);
  if(!Number.isFinite(step)||step<=0)throw new Error("Invalid audio chunk length.");
  const out:AudioWindow[]=[];
  for(let start=0;start<duration-.001;start+=step){const end=Math.min(duration,start+step);out.push({index:out.length,start,end,duration:end-start});}
  return out;
}
export async function probeLongSource(source:string,dir:string){
  const diag=await getRuntimeDiagnostics();
  if(!diag.ffmpeg_path||!diag.ffprobe_path)throw new PipelineError("audio_extraction","Required local media tools unavailable.",503);
  const {stdout}=await runBoundedCommand(diag.ffprobe_path,["-v","error",...await safeLocalInput(source),"-select_streams","a:0","-show_entries","stream=duration,channels,codec_type:format=duration","-of","json",source],10000,dir);
  const data=JSON.parse(stdout),stream=data.streams?.[0];
  const streamDuration=Number(stream?.duration),formatDuration=Number(data.format?.duration);
  const duration=Number.isFinite(streamDuration)&&streamDuration>0?streamDuration:formatDuration;
  const channels=Number(stream?.channels);
  if(!stream||stream.codec_type!=="audio"||!Number.isFinite(duration)||duration<=0||channels<1||channels>2)
    throw new PipelineError("audio_extraction","Long jobs require an identifiable mono or stereo audio track.",422);
  if(duration>MAX_LONG_SECONDS)throw new PipelineError("audio_extraction","Free long-file jobs are limited to 20 minutes.",413);
  return {duration,channels,ffmpeg:diag.ffmpeg_path,ffprobe:diag.ffprobe_path};
}
/** Nonoverlapping accurate input seeks. Preserve stereo until measured normalization,
 * so anticorrelated speech can still be recovered by existing channel checks.
 */
export async function readLongWindow(source:string,dir:string,window:AudioWindow,tools:{ffmpeg:string;ffprobe:string}):Promise<{audioBuffer:Buffer;audioEvidence:AudioEvidence;offset:number}>{
  const chunkDir=path.join(dir,"chunk-"+String(window.index).padStart(3,"0"));
  await fs.mkdir(chunkDir,{recursive:false,mode:0o700});
  try{
    const pcm=path.join(chunkDir,"chunk.wav");
    await runBoundedCommand(tools.ffmpeg,["-nostdin","-v","error","-n",...await safeLocalInput(source),"-ss",window.start.toFixed(6),"-i",source,"-t",window.duration.toFixed(6),"-map","0:a:0","-vn","-ar","16000","-c:a","pcm_s16le",pcm],90000,chunkDir,30*1024*1024);
    const normalized=await normalizeMeasured(tools.ffmpeg,tools.ffprobe,pcm,chunkDir,true);
    const actual=normalized.evidence.durationSeconds;
    if(Math.abs(actual-window.duration)>Math.max(.4,window.duration*.005))
      throw new PipelineError("audio_extraction","A decoded chunk did not match its intended audio window.",422);
    const buffer=await readAudio(normalized.audioPath);
    if(buffer.length>MAX_LONG_CHUNK_BYTES)throw new PipelineError("audio_extraction","Normalized chunk exceeded its bounded 20MB size.",413);
    return {audioBuffer:buffer,audioEvidence:normalized.evidence,offset:window.start};
  }finally{
    if(path.dirname(path.resolve(chunkDir))===path.resolve(dir)&&path.basename(chunkDir).startsWith("chunk-"))await fs.rm(chunkDir,{recursive:true,force:true,maxRetries:2});
  }
}
