import { cleanEnv } from "./env";
import { isProviderUsable, MAX_TRANSCRIPTION_BYTES } from "./runtime-policy";
import type { TranscriptSegment, WordTimestamp, TranscriptQualitySummary } from "./types";
import { PipelineError } from "./url-resolver";
import { consumeSpeechBudget } from "./speech-budget";
import { requireAudibleAudio, verifyProviderTranscript, newWordTimingDiagnostics, type AudioEvidence, type ProviderWord, type ProviderSegment } from "./transcript-quality";

const GROQ_TRANSCRIPTIONS_URL =
  "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_WHISPER_MODEL = "whisper-large-v3-turbo";

const OPENAI_TRANSCRIPTIONS_URL =
  "https://api.openai.com/v1/audio/transcriptions";
const OPENAI_WHISPER_MODEL = "whisper-1";

export interface WhisperTranscriptionResult {
  provider: "groq" | "openai";
  model: string;
  quality: TranscriptQualitySummary;
  language: string;
  fullText: string;
  durationSeconds: number;
  words: WordTimestamp[];
  segments: TranscriptSegment[];
}

function getTranscriptionProvider(): {
  provider: "groq" | "openai";
  url: string;
  model: string;
  apiKey: string;
} | null {
  const groqKey = cleanEnv("GROQ_API_KEY");
  if (groqKey && isProviderUsable("groq")) {
    return {
      provider: "groq",
      url: GROQ_TRANSCRIPTIONS_URL,
      model: GROQ_WHISPER_MODEL,
      apiKey: groqKey,
    };
  }
  const openaiKey = cleanEnv("OPENAI_API_KEY");
  if (openaiKey && isProviderUsable("openai")) {
    return {
      provider: "openai",
      url: OPENAI_TRANSCRIPTIONS_URL,
      model: OPENAI_WHISPER_MODEL,
      apiKey: openaiKey,
    };
  }
  return null;
}

export function providerRetryAfter(response:Response):string {
  const raw=response.headers.get("retry-after")?.trim();
  let wait="";
  if(raw&&raw.length<=32&&/^\d+(?:\.\d+)?$/.test(raw)&&Number.isFinite(Number(raw)))wait="Retry-After "+Math.ceil(Number(raw))+" seconds";
  else if(raw){const time=Date.parse(raw);if(Number.isFinite(time))wait="Retry-After "+new Date(time).toISOString();}
  const reset=response.headers.get("x-ratelimit-reset-requests")?.trim();
  const tokenReset=response.headers.get("x-ratelimit-reset-tokens")?.trim();
  const safeReset=(x:string|undefined)=>x&&x.length<=64&&/^\d+(?:\.\d+)?(?:ms|s|m|h|d)(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))*$/i.test(x)?x:null;
  const notes=[wait,safeReset(reset)?"request reset "+reset:"",safeReset(tokenReset)?"token reset "+tokenReset:""].filter(Boolean);
  return notes.length?notes.join("; "):"provider supplied no retry-after/reset value; retry later";
}

/** Groq verbose_json with calibrated fallback. No provider fallback on HTTP errors. */
export async function transcribeAudioWithGroq(params: {
  audioBuffer: Buffer;
  filename: string;
  mimeType?: string;
  language?: string;
  audioEvidence: AudioEvidence;
  speechBudgetReservation?:string;
}): Promise<WhisperTranscriptionResult> {
  if (params.audioBuffer.length === 0 || params.audioBuffer.length > MAX_TRANSCRIPTION_BYTES)
    throw new PipelineError("transcription", "Normalized audio is empty or exceeds 24 MB.", 413);
  requireAudibleAudio(params.audioEvidence);
  const target = getTranscriptionProvider();
  if (!target) throw new PipelineError("transcription","Live transcription is disabled or its provider key is missing.",503);
  const models = target.provider === "groq" ? [GROQ_WHISPER_MODEL,"whisper-large-v3"] : [target.model];
  const rateNotes:string[]=[];
  for (const model of models) {
    if(target.provider==="groq"){try{consumeSpeechBudget(model,params.audioEvidence.durationSeconds,params.speechBudgetReservation);}catch(e){if(!(e instanceof PipelineError)||e.statusCode!==429)throw e;rateNotes.push(model+": local conservative free-model budget reached; provider was not contacted");if(model===GROQ_WHISPER_MODEL)continue;throw new PipelineError("rate_limit","Groq free audio budget reached. Retry later.",429,rateNotes.join(" | "));}}
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(params.audioBuffer)], {type:params.mimeType||"audio/mpeg"}),params.filename || "audio.mp3");
    form.append("model",model);
    form.append("response_format","verbose_json");
    form.append("temperature","0");
    form.append("timestamp_granularities[]","word");
    form.append("timestamp_granularities[]","segment");
    if(params.language)form.append("language",params.language);
    const signal=AbortSignal.timeout(90_000);
    let response:Response;
    try { response=await fetch(target.url,{method:"POST",headers:{Authorization:`Bearer ${target.apiKey}`},body:form,signal,cache:"no-store"}); }
    catch {throw new PipelineError("transcription",signal.aborted?"Transcription timed out.":"Could not reach the configured transcription provider.",signal.aborted?504:502);}
    if(!response.ok){
      const retryNote=response.status===429?providerRetryAfter(response):"";
      await response.body?.cancel().catch(()=>{});
      console.error("[scriptx:transcription] provider HTTP",response.status,"model",model,retryNote);
      if(response.status===429&&target.provider==="groq"){rateNotes.push(model+": "+retryNote);if(model===GROQ_WHISPER_MODEL)continue;throw new PipelineError("rate_limit","Groq free transcription rate limited. Retry later.",429,rateNotes.join(" | "));}
      throw new PipelineError("transcription",`${target.provider} Whisper API returned HTTP ${response.status}.`,response.status===401?401:response.status===429?429:502);
    }
    const payload=await response.json() as {language?:string;duration?:number;text?:string;words?:ProviderWord[];segments?:ProviderSegment[]};
    const diagnostics=(Array.isArray(payload.segments)?payload.segments:[]).map(s=>({
      start:s.start,end:s.end,no_speech_prob:s.no_speech_prob,avg_logprob:s.avg_logprob,compression_ratio:s.compression_ratio
    }));
    const confidence:TranscriptQualitySummary["confidence"]={};
    for(const field of ["no_speech_prob","avg_logprob","compression_ratio"] as const){
      const valid=diagnostics.map(x=>x[field]).filter((x):x is number=>typeof x==="number"&&Number.isFinite(x));
      confidence[field]=valid.length?{min:Math.min(...valid),mean:valid.reduce((a,b)=>a+b,0)/valid.length,max:Math.max(...valid)}:null;
    }
    const quality:TranscriptQualitySummary={version:"quality-v1",model,duration_seconds:params.audioEvidence.durationSeconds,active_seconds:params.audioEvidence.activeSeconds,peak_db:params.audioEvidence.peakDb,silence_intervals:params.audioEvidence.silence.length,segment_count:diagnostics.length,word_count:Array.isArray(payload.words)?payload.words.length:0,confidence};
    const wordTiming=newWordTimingDiagnostics(); quality.word_timing=wordTiming;
    function logQuality(status:string,reason?:string){
      console.info("[scriptx:transcript-quality]",JSON.stringify({...quality,status,reason}));
      const bounded=diagnostics.slice(0,120);
      for(let i=0;i<bounded.length;i+=20)console.info("[scriptx:transcript-quality-segments]",JSON.stringify({model,status,offset:i,segments:bounded.slice(i,i+20),omitted:Math.max(0,diagnostics.length-bounded.length)}));
    }
    try{
      const verified=verifyProviderTranscript(payload,params.audioEvidence,wordTiming);
      logQuality("pass"); verified.segments[0].quality_summary=quality;
      return {provider:target.provider,model,quality,language:String(payload.language||params.language||"unknown"),fullText:verified.fullText,durationSeconds:params.audioEvidence.durationSeconds,words:verified.words,segments:verified.segments};
    }catch(err){
      logQuality("rejected",err instanceof PipelineError?err.details:"invalid response");
      // One alternate Groq model only when an actual nonempty output fails quality.
      // No retry on silence, empty response, missing diagnostics or auth. HTTP429 may switch models once above.
      const retryable=err instanceof PipelineError && !!payload.text?.trim() && !!payload.words?.length && !!payload.segments?.length &&
        !/omitted|required|No timestamped|No reliably audible/i.test(err.details||"");
      if(model===GROQ_WHISPER_MODEL&&retryable)continue;
      throw err;
    }
  }
  throw new PipelineError("transcription","No verified transcript could be produced.",422);
}
