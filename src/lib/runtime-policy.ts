import { cleanEnv } from "./env";

/** Provider presence is not proof of a free entitlement. Default off until an owner approves. */
export function isProviderEnabled(provider: "groq" | "openai"): boolean {
  return cleanEnv(provider === "groq" ? "SCRIPTX_ENABLE_GROQ" : "SCRIPTX_ENABLE_OPENAI") === "true";
}
export function isProviderUsable(provider: "groq" | "openai"): boolean {
  return isProviderEnabled(provider) && Boolean(cleanEnv(provider === "groq" ? "GROQ_API_KEY" : "OPENAI_API_KEY"));
}
export const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
export const MAX_TRANSCRIPTION_BYTES = 24 * 1024 * 1024;
export const MAX_DURATION_SECONDS = 15 * 60;
export const MAX_JOB_DISK_BYTES = 90 * 1024 * 1024;

/** Only one active extraction per small instance. No queue retaining heavyweight uploads. */
const state = globalThis as typeof globalThis & { __scriptxActiveMedia?: number };
export async function tryMediaSlot<T>(fn: () => Promise<T>): Promise<T | null> {
  if ((state.__scriptxActiveMedia || 0) >= 1) return null;
  state.__scriptxActiveMedia = (state.__scriptxActiveMedia || 0) + 1;
  try { return await fn(); }
  finally { state.__scriptxActiveMedia = Math.max(0, (state.__scriptxActiveMedia || 1) - 1); }
}

/** Separate admission gate spans media download, speech recognition and analysis. */
const pipelineState=globalThis as typeof globalThis & {__scriptxActivePipeline?:boolean};
export function takePipelineSlot(): (()=>void)|null {
  if(pipelineState.__scriptxActivePipeline)return null;
  pipelineState.__scriptxActivePipeline=true;let released=false;
  return ()=>{if(!released){released=true;pipelineState.__scriptxActivePipeline=false;}};
}