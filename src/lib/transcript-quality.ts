import { PipelineError } from "./url-resolver";
import type { TranscriptSegment, WordTimestamp } from "./types";

export const TRANSCRIPT_QUALITY_VERSION = "quality-v1";
export interface AudioEvidence { durationSeconds:number; peakDb:number; silence:Array<{start:number;end:number}>; activeSeconds:number }
export interface ProviderSegment { id?:number; start?:number; end?:number; text?:string; no_speech_prob?:number; avg_logprob?:number; compression_ratio?:number }
export interface ProviderWord { word?:string; start?:number|string; end?:number|string }
export interface WordTimingDiagnostics {
  raw_count:number; supplied_text_count:number; repaired_count:number; dropped_count:number; returned_count:number;
  mode:"provider"|"adjusted"|"segments_only"|"rejected";
  examples:Array<{index:number;reason:string;start:number|null;end:number|null;previous_start:number|null}>;
}
type QualitySegment = TranscriptSegment & { quality_version: typeof TRANSCRIPT_QUALITY_VERSION };

function invalid(reason:string):never {
  throw new PipelineError("transcription", "Transcript could not be verified against the audio. No unreliable result was saved.", 422, reason);
}
function norm(text:string){return text.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu,"");}
function meaningfulCount(text:string){return Array.from(norm(text)).length;}
function finite(n:unknown):n is number{return typeof n==="number"&&Number.isFinite(n);}
function interval(start:unknown,end:unknown,max:number):start is number{return finite(start)&&finite(end)&&start>=-.05&&end>=start&&end<=max+1.0;}
function timingNumber(n:unknown):number|null{
  if(finite(n))return n;
  if(typeof n==="string"&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(n.trim())){
    const value=Number(n);if(finite(value))return value;
  }
  return null;
}
export function newWordTimingDiagnostics():WordTimingDiagnostics{return {raw_count:0,supplied_text_count:0,repaired_count:0,dropped_count:0,returned_count:0,mode:"rejected",examples:[]};}
function sanitizeWords(raw:ProviderWord[],max:number,diagnostics:WordTimingDiagnostics){
  const words:WordTimestamp[]=[];
  let previous=-.1, consecutiveDrops=0,maxConsecutiveDrops=0;
  diagnostics.raw_count=raw.length;
  for(let i=0;i<raw.length;i++){
    const item=raw[i],word=typeof item?.word==="string"?item.word.trim():"";
    let start=timingNumber(item?.start),end=timingNumber(item?.end);
    const report=(reason:string)=>{if(diagnostics.examples.length<12)diagnostics.examples.push({index:i,reason,start:timingNumber(item?.start),end:timingNumber(item?.end),previous_start:previous>=0?previous:null});};
    if(word)diagnostics.supplied_text_count++;
    let reason="";
    if(!word||start===null||end===null)reason="missing_or_nonnumeric";
    else if(start<-.25||end>max+.75||start>max+.75||end<-.25)reason="outside_duration";
    else if(end<start-.15)reason="negative_interval";
    else if(start<previous-.4)reason="backwards_start";
    if(reason){diagnostics.dropped_count++;report(reason);maxConsecutiveDrops=Math.max(maxConsecutiveDrops,++consecutiveDrops);continue;}
    consecutiveDrops=0;
    // Preserve lexical ordering and do not generate missing words or interpolate.
    const fixedStart=Math.min(max,Math.max(0,previous,start!));
    const fixedEnd=Math.min(max,Math.max(fixedStart,end!));
    if(fixedStart!==item.start||fixedEnd!==item.end){diagnostics.repaired_count++;report("numeric_coercion_or_bounded_jitter");}
    words.push({word,start:fixedStart,end:fixedEnd});previous=fixedStart;
  }
  diagnostics.returned_count=words.length;
  if(!words.length)invalid("Word timing is missing, out of order, or outside the audio duration.");
  if(diagnostics.dropped_count&&(raw.length<40||diagnostics.dropped_count>Math.min(24,Math.floor(raw.length*.05))||maxConsecutiveDrops>2))
    invalid("Word timing is missing, out of order, or outside the audio duration.");
  const zero=words.filter(w=>w.end-w.start<=.001).length;
  if(words.length>=20&&zero>words.length*.35)invalid("Too many timestamped words have no measured duration.");
  return words;
}
function overlap(a:number,b:number,c:number,d:number){return Math.max(0,Math.min(b,d)-Math.max(a,c));}
function silenceOverlap(e:AudioEvidence,start:number,end:number){return e.silence.reduce((n,s)=>n+overlap(start,end,s.start,s.end),0);}
export function requireAudibleAudio(e:AudioEvidence){
  if (!finite(e.durationSeconds)||e.durationSeconds<=0||!finite(e.peakDb)||!finite(e.activeSeconds)||e.peakDb<-50||e.activeSeconds<Math.min(.25,e.durationSeconds*.15)) invalid("No reliably audible audio was found; the clip may be silent, very quiet, or have phase cancellation. Try a clearer speech track.");
}
function checkStructure(segments:TranscriptSegment[], words:WordTimestamp[], max:number, segmentsOnly=false) {
  if(!segments.length || (!words.length&&!segmentsOnly)) invalid("The transcription provider did not return both timestamped speech segments and words.");
  let prev=-.1;
  for(const s of segments){
    if(!interval(s.start,s.end,max)||s.start<prev-.15||!norm(s.text)) invalid("Segment timing is missing, out of order, or outside the media duration.");
    prev=s.start;
  }
  prev=-.1;
  for(const w of words){
    if(!interval(w.start,w.end,max)||w.start<prev-.15||typeof w.word!=="string"||!w.word.trim())invalid("Word timing is missing, out of order, or outside the audio duration.");
    prev=w.start;
  }
  // Broad character normalization accommodates multilingual text and no-space scripts.
  // Word-level data must map to the segment timeline; provider timestamps must agree.
  const unmatched=words.filter(w=>!segments.some(s=>w.start>=s.start-.8&&w.end<=s.end+.8)).length;
  if(unmatched>Math.max(2,Math.floor(words.length*.2))) invalid("Word timestamps do not align with segment timestamps.");
}
function checkLongLoops(segments:TranscriptSegment[],words:WordTimestamp[]){
  const groups=new Map<string,TranscriptSegment[]>();
  for(const s of segments) {
    const key=norm(s.text);
    if(key.length>0&&key.length<=48){const g=groups.get(key)||[];g.push(s);groups.set(key,g);}
    const span=s.end-s.start;
    const spoken=words.filter(w=>w.start>=s.start-.2&&w.end<=s.end+.2);
    const coverage=spoken.reduce((n,w)=>n+Math.max(0,w.end-w.start),0);
    // A genuine short utterance should not occupy an entire Whisper chunk.
    if(span>=12&&meaningfulCount(s.text)<=12&&coverage<span*.35) invalid("Very sparse text claimed a long audio segment; speech timing is unreliable.");
  }
  for(const group of groups.values()){
    if(group.length<3)continue;
    const spans=group.map(s=>s.end-s.start);
    const sum=spans.reduce((a,b)=>a+b,0);
    if(norm(group[0].text).length<=20&&sum>=45&&spans.filter(x=>x>=12).length>=3) invalid("The same short utterance repeats across long timestamp windows; likely transcription loop.");
  }
}
export function verifyProviderTranscript(payload:{text?:string;duration?:number;words?:ProviderWord[];segments?:ProviderSegment[]},audio:AudioEvidence,timing=newWordTimingDiagnostics()):{fullText:string;words:WordTimestamp[];segments:QualitySegment[];wordTiming:WordTimingDiagnostics}{
  requireAudibleAudio(audio);
  if(!Array.isArray(payload.words)||!Array.isArray(payload.segments)) invalid("Provider omitted required word or segment timestamps.");
  if(finite(payload.duration)&&Math.abs(payload.duration-audio.durationSeconds)>Math.max(2,audio.durationSeconds*.08)) invalid("Provider duration does not match the measured audio.");
  const raw=payload.segments.filter(s=>typeof s.text==="string"&&s.text.trim());
  const rw=payload.words;
  if(!raw.length||!rw.length)invalid("No timestamped spoken words were detected.");
  const segments=raw.map<QualitySegment>((s,i)=>({
    id:finite(s.id)?s.id:i,start:s.start as number,end:s.end as number,text:s.text!.trim(),
    quality_version:TRANSCRIPT_QUALITY_VERSION,
  }));
  const words=sanitizeWords(rw,audio.durationSeconds,timing);
  checkStructure(segments,words,audio.durationSeconds);
  for(let i=0;i<raw.length;i++){
    const s=raw[i], t=segments[i];
    if(!finite(s.no_speech_prob)||!finite(s.avg_logprob)||!finite(s.compression_ratio)||s.no_speech_prob<0||s.no_speech_prob>1||s.compression_ratio<0) invalid("Provider omitted or returned invalid confidence diagnostics.");
    const span=t.end-t.start, silence=span>0?silenceOverlap(audio,t.start,t.end)/span:0;
    if(s.no_speech_prob>=.85 || (s.no_speech_prob>=.6&&s.avg_logprob<=-1.0) || s.avg_logprob<=-2.0) invalid("Provider marked a spoken segment as low-confidence or likely no-speech.");
    if(s.compression_ratio>=3.5 || (s.compression_ratio>2.4&&s.avg_logprob<-1.0)) invalid("Provider detected highly repetitive/low-confidence output.");
    if(span>=1&&silence>=.90) invalid("Claimed spoken segment overlaps measured silence almost entirely.");
  }
  const silenceWords=words.filter(w=>w.end-w.start>=.12&&silenceOverlap(audio,w.start,w.end)>=.95*(w.end-w.start)).length;
  if(silenceWords>=Math.max(2,Math.ceil(words.length*.35))) invalid("Too many timestamped words overlap measured silence.");
  checkLongLoops(segments,words);
  const fullText=String(payload.text||"").trim();
  const combined=segments.map(s=>s.text).join(" ");
  if(!norm(fullText)||norm(fullText)!==norm(combined)) invalid("Full transcript does not match the timestamped segment text.");
  if(timing.dropped_count){
    // For a few isolated defects, preserve only verified segment timing; no
    // fabricated/partial word timeline. Require lexical agreement and tighter
    // cross-segment alignment before permitting this explicit fallback.
    const rawText=rw.map(w=>typeof w?.word==="string"?w.word:"").join(" ");
    const unmatched=words.filter(w=>!segments.some(s=>w.start>=s.start-.8&&w.end<=s.end+.8)).length;
    if(norm(rawText)!==norm(fullText)||unmatched>Math.max(1,Math.floor(words.length*.05)))
      invalid("Incomplete word timing does not have sufficient corroboration from segment text and timeline.");
    checkLongLoops(segments,[]);
    timing.mode="segments_only";timing.returned_count=0;
    return {fullText,words:[],segments,wordTiming:timing};
  }
  timing.mode=timing.repaired_count?"adjusted":"provider";
  return {fullText,words,segments,wordTiming:timing};
}
export function isQualityStampedTranscript(result:{full_text:string;segments:TranscriptSegment[];words:WordTimestamp[];duration_seconds:number}):boolean{
  try {
    if(!Array.isArray(result.segments)||!Array.isArray(result.words)||!result.segments.every(s=>s.quality_version===TRANSCRIPT_QUALITY_VERSION))return false;
    const timing=result.segments[0]?.quality_summary?.word_timing;
    const segmentsOnly=result.words.length===0&&timing?.mode==="segments_only"&&timing.returned_count===0&&timing.raw_count>=40&&timing.dropped_count>0&&timing.dropped_count<=Math.min(24,Math.floor(timing.raw_count*.05));
    checkStructure(result.segments,result.words,result.duration_seconds,segmentsOnly);
    checkLongLoops(result.segments,result.words);
    return !!norm(result.full_text)&&norm(result.full_text)===norm(result.segments.map(s=>s.text).join(" "));
  }catch{return false;}
}
