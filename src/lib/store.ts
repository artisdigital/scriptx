import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { cleanEnv } from "./env";
import { extractCanonicalIdentity } from "./url-utils";
import { isQualityStampedTranscript, TRANSCRIPT_QUALITY_VERSION } from "./transcript-quality";
import type {
  BatchJob,
  HookVaultItem,
  RateLimitInfo,
  ScriptXResult,
} from "./types";

const rawLimit = Number(cleanEnv("SCRIPTX_DAILY_FREE_LIMIT") ?? cleanEnv("FREE_DAILY_LIMIT") ?? "3");
const FREE_DAILY_LIMIT = Number.isInteger(rawLimit)&&rawLimit>=0 ? Math.min(1000,rawLimit) : 3;
export function unlimitedMode(){return FREE_DAILY_LIMIT===0;}

// Bump cache schema version whenever canonical hashing changes so stale entries are flushed
const CACHE_SCHEMA_VERSION = "v4_quality_verified_identity";
const MAX_TRANSCRIPT_CACHE_ENTRIES = 20;
const MAX_BATCH_JOBS = 10;
const MAX_VAULT_ITEMS = 50;

interface MemoryStore {
  version: string;
  transcriptsByHash: Map<string, ScriptXResult>;
  ipUsage: Map<string, number>;
  pendingRuns: Map<string, number>;
  hookVault: HookVaultItem[];
  batchJobs: Map<string, BatchJob>;
}

const globalForStore = globalThis as unknown as {
  __scriptxStore?: MemoryStore;
};

function createFreshStore(): MemoryStore {
  return {
    version: CACHE_SCHEMA_VERSION,
    transcriptsByHash: new Map(),
    ipUsage: new Map(),
    pendingRuns: new Map(),
    hookVault: [],
    batchJobs: new Map(),
  };
}

function getMemoryStore(): MemoryStore {
  if (
    !globalForStore.__scriptxStore ||
    globalForStore.__scriptxStore.version !== CACHE_SCHEMA_VERSION
  ) {
    globalForStore.__scriptxStore = createFreshStore();
  }
  return globalForStore.__scriptxStore;
}

export function flushTranscriptCache(): number {
  const store = getMemoryStore();
  const count = store.transcriptsByHash.size;
  store.transcriptsByHash.clear();
  return count;
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hashVerifiedIdentity(cacheKey:string):string { return sha256Hex(TRANSCRIPT_QUALITY_VERSION+":"+cacheKey); }
export function newId(): string {
  return randomUUID();
}

export function isSupabaseConfigured(): boolean {
  const url = cleanEnv("NEXT_PUBLIC_SUPABASE_URL");
  const key = cleanEnv("SUPABASE_SERVICE_ROLE_KEY");
  return Boolean(url && /^https?:\/\//i.test(url) && key);
}

async function supabaseFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const baseUrl = cleanEnv("NEXT_PUBLIC_SUPABASE_URL")!.replace(/\/+$/, "");
  const serviceKey = cleanEnv("SUPABASE_SERVICE_ROLE_KEY")!;
  return fetch(`${baseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
}

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip") || "127.0.0.1";
}

function unlimitedStatus(ip:string,consume=false,founder=false):RateLimitInfo {
  const today=new Date().toISOString().slice(0,10),key=sha256Hex(ip)+":"+today,m=getMemoryStore().ipUsage;
  for(const existing of m.keys())if(!existing.endsWith(":"+today))m.delete(existing);
  let used=m.get(key)||0;
  if(consume){used++;m.set(key,used);while(m.size>1024){const oldest=m.keys().next().value;if(!oldest)break;m.delete(oldest);}}
  return {limit:0,used,remaining:0,unlimited:true,founder};
}
export async function getIpRateLimitStatus(ip: string, founder=false): Promise<RateLimitInfo> {
  if(unlimitedMode()||founder)return unlimitedStatus(ip,false,founder);
  const today = new Date().toISOString().slice(0, 10);
  const ipHash = sha256Hex(ip);

  if (isSupabaseConfigured()) {
    try {
      const res = await supabaseFetch(
        `ip_rate_limits?ip_hash=eq.${encodeURIComponent(ipHash)}&usage_date=eq.${today}&limit=1`
      );
      if (res.ok) {
        const rows = (await res.json()) as Array<{ runs_count?: number }>;
        const used = Number(rows[0]?.runs_count ?? 0);
        return {
          limit: FREE_DAILY_LIMIT,
          used,
          remaining: Math.max(0, FREE_DAILY_LIMIT - used),
        };
      }
    } catch {
      // fallback to memory store
    }
  }

  const key = `${ipHash}:${today}`;
  const local = getMemoryStore();
  for (const existing of local.ipUsage.keys()) if (!existing.endsWith(":"+today)) local.ipUsage.delete(existing);
  const used = local.ipUsage.get(key) ?? 0;
  return {
    limit: FREE_DAILY_LIMIT,
    used,
    remaining: Math.max(0, FREE_DAILY_LIMIT - used),
  };
}

/**
 * Non-destructive check before extraction starts. Does NOT decrement quota so failed
 * extractions never burn the user's daily free runs.
 */
export async function reserveIpDailyRun(ip:string,founder=false):Promise<(() => void)|null> {
  if(unlimitedMode()||founder)return ()=>{};
  const info = await getIpRateLimitStatus(ip);
  const key = sha256Hex(ip)+":"+new Date().toISOString().slice(0,10);
  const pending = getMemoryStore().pendingRuns;
  const count = pending.get(key)||0;
  if (info.remaining <= count) return null;
  pending.set(key,count+1);
  let released=false;
  return ()=>{if(released)return;released=true;const n=(pending.get(key)||1)-1;if(n<=0)pending.delete(key);else pending.set(key,n);};
}

export async function checkIpDailyRunAvailable(ip: string, founder=false): Promise<{
  allowed: boolean;
  rateLimit: RateLimitInfo;
}> {
  const rateLimit = await getIpRateLimitStatus(ip,founder);
  return {
    allowed: Boolean(rateLimit.unlimited)||rateLimit.remaining > (getMemoryStore().pendingRuns.get(sha256Hex(ip)+":"+new Date().toISOString().slice(0,10))||0),
    rateLimit,
  };
}

/**
 * Decrement daily free run quota ONLY after a real extraction + transcription succeeds.
 */
export async function recordSuccessfulIpDailyRun(ip: string, founder=false): Promise<RateLimitInfo> {
  if(unlimitedMode()||founder)return unlimitedStatus(ip,true,founder);
  const ipHash = sha256Hex(ip);

  if (isSupabaseConfigured()) {
    try {
      const res = await supabaseFetch("rpc/consume_ip_daily_run", {
        method: "POST",
        body: JSON.stringify({
          p_ip_hash: ipHash,
          p_daily_limit: FREE_DAILY_LIMIT,
        }),
      });
      if (res.ok) {
        const rows = (await res.json()) as Array<{
          allowed: boolean;
          runs_used: number;
          runs_remaining: number;
        }>;
        const row = rows[0];
        if (row) {
          return {
            limit: FREE_DAILY_LIMIT,
            used: row.runs_used,
            remaining: row.runs_remaining,
          };
        }
      }
    } catch {
      // fall through to memory counter
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const key = `${ipHash}:${today}`;
  const store = getMemoryStore();
  const next = Math.min(FREE_DAILY_LIMIT, (store.ipUsage.get(key) ?? 0) + 1);
  store.ipUsage.set(key, next);
  return {
    limit: FREE_DAILY_LIMIT,
    used: next,
    remaining: Math.max(0, FREE_DAILY_LIMIT - next),
  };
}

function isDemoOrInvalidRecord(record: {
  mode?: string;
  author_handle?: string;
  full_text?: string;
}): boolean {
  if (record.mode === "demo") return true;
  if (!record.full_text || record.full_text.trim().length < 2) return true;
  // Guard against any legacy seeded mock records ever surfacing from Supabase
  const legacyMockAuthors = new Set([
    "@maya.growthlab",
    "@devon.edits",
    "@atelier.studio",
    "@lucas.shorts",
    "@roas.foundry",
    "@scriptx_demo",
  ]);
  if (record.author_handle && legacyMockAuthors.has(record.author_handle)) {
    return true;
  }
  return false;
}

function verifiedCacheIdentity(candidate: ScriptXResult, requestedHash: string): boolean {
  if (isDemoOrInvalidRecord(candidate) || (candidate.platform === "upload" || candidate.platform === "direct") || candidate.normalized_url_hash !== requestedHash || !candidate.canonical_url || !candidate.analysis?.hook || !Array.isArray(candidate.segments) || !isQualityStampedTranscript(candidate)) return false;
  try { const i=extractCanonicalIdentity(candidate.canonical_url); return i.platform===candidate.platform && !!i.cacheKey && hashVerifiedIdentity(i.cacheKey)===requestedHash; }
  catch { return false; }
}

export async function getCachedTranscriptByHash(
  normalizedUrlHash: string
): Promise<ScriptXResult | null> {
  if (!normalizedUrlHash) return null;

  if (isSupabaseConfigured()) {
    try {
      const res = await supabaseFetch(
        `transcripts?normalized_url_hash=eq.${encodeURIComponent(normalizedUrlHash)}&limit=1`
      );
      if (res.ok) {
        const rows = (await res.json()) as Array<Record<string, unknown>>;
        const row = rows[0];
        if (row) {
          const candidate: ScriptXResult = {
            id: String(row.id),
            normalized_url_hash: String(row.normalized_url_hash),
            source_url: (row.source_url as string | null) ?? null,
            canonical_url: (row.canonical_url as string | null) ?? null,
            platform: row.platform as ScriptXResult["platform"],
            title: String(row.title || "Untitled Video"),
            author_handle: String(row.author_handle || "@creator"),
            thumbnail_url: (row.thumbnail_url as string | null) ?? null,
            duration_seconds: Number(row.duration_seconds || 0),
            language: String(row.language || "en"),
            full_text: String(row.full_text || ""),
            words: (row.words as ScriptXResult["words"]) ?? [],
            segments: (row.segments as ScriptXResult["segments"]) ?? [],
            analysis: row.analysis as ScriptXResult["analysis"],
            remix_scripts: (row.remix_scripts as ScriptXResult["remix_scripts"]) ?? [],
            cached: true,
            cache_hit_count: Number(row.cache_hit_count || 0) + 1,
            mode: row.mode === "demo" ? "demo" : "live",
            created_at: String(row.created_at || new Date().toISOString()),
          };

          if (!verifiedCacheIdentity(candidate, normalizedUrlHash)) {
            // Ignore invalid or legacy cache rows; never delete remote user data on lookup.
            return null;
          }
          const identity = extractCanonicalIdentity(candidate.canonical_url!);
          candidate.video_id = identity.videoId;
          candidate.transcription_quality=candidate.segments[0]?.quality_summary;
          candidate.transcription_model=candidate.transcription_quality?.model;
          candidate.cache_key = identity.cacheKey ?? undefined;

          void supabaseFetch("rpc/record_transcript_cache_hit", {
            method: "POST",
            body: JSON.stringify({ p_transcript_id: row.id }),
          }).catch(() => {});
          return candidate;
        }
      }
    } catch {
      // Fall back to memory store
    }
  }

  const store = getMemoryStore();
  const cached = store.transcriptsByHash.get(normalizedUrlHash);
  if (!cached) return null;

  if (!verifiedCacheIdentity(cached, normalizedUrlHash)) {
    store.transcriptsByHash.delete(normalizedUrlHash);
    return null;
  }

  const updated: ScriptXResult = {
    ...cached,
    cached: true,
    cache_hit_count: cached.cache_hit_count + 1,
  };
  store.transcriptsByHash.set(normalizedUrlHash, updated);
  return updated;
}

export async function saveTranscriptToCache(result: ScriptXResult): Promise<void> {
  // NEVER cache demo data or empty transcripts
  if (result.mode !== "live" || !verifiedCacheIdentity(result, result.normalized_url_hash)) {
    return;
  }
  if (!result.normalized_url_hash) {
    return;
  }

  const store = getMemoryStore();
  store.transcriptsByHash.set(result.normalized_url_hash, {...result, source_url: result.canonical_url});
  while(store.transcriptsByHash.size > MAX_TRANSCRIPT_CACHE_ENTRIES){const first=store.transcriptsByHash.keys().next().value; if(first)store.transcriptsByHash.delete(first); else break;}

  if (isSupabaseConfigured()) {
    try {
      await supabaseFetch("transcripts?on_conflict=normalized_url_hash", {
        method: "POST",
        headers: {
          Prefer: "resolution=merge-duplicates",
        },
        body: JSON.stringify({
          id: result.id,
          normalized_url_hash: result.normalized_url_hash,
          source_url: result.canonical_url,
          canonical_url: result.canonical_url,
          platform: result.platform,
          title: result.title,
          author_handle: result.author_handle,
          thumbnail_url: result.thumbnail_url ?? null,
          duration_seconds: result.duration_seconds,
          language: result.language,
          full_text: result.full_text,
          words: result.words,
          segments: result.segments,
          analysis: result.analysis,
          remix_scripts: result.remix_scripts,
          cache_hit_count: result.cache_hit_count,
        }),
      });
    } catch {
      // In-memory cache already persisted
    }
  }
}

export function listHookVault(): HookVaultItem[] {
  return getMemoryStore().hookVault;
}

export function saveHookToVault(
  item: Omit<HookVaultItem, "id" | "created_at">
): HookVaultItem {
  const store = getMemoryStore();
  const existing = store.hookVault.find(
    (entry) => entry.hook_text.toLowerCase() === item.hook_text.toLowerCase()
  );
  if (existing) return existing;

  const created: HookVaultItem = {
    ...item,
    id: newId(),
    created_at: new Date().toISOString(),
  };
  store.hookVault.unshift(created);
  if(store.hookVault.length>MAX_VAULT_ITEMS)store.hookVault.length=MAX_VAULT_ITEMS;
  return created;
}

function pruneBatchJobs(){
  const jobs=getMemoryStore().batchJobs;const cutoff=Date.now()-30*60_000;
  for(const [id,job] of jobs)if(job.status!=="queued"&&job.status!=="processing"&&Date.parse(job.created_at)<cutoff)jobs.delete(id);
  return jobs;
}
export function getBatchJob(jobId:string,token:string):BatchJob|undefined {
  const job=pruneBatchJobs().get(jobId);const expected=job?.access_token;
  if(!job||!expected||!token||!/^[0-9a-f-]{72}$/i.test(token)||expected.length!==token.length||!timingSafeEqual(Buffer.from(expected),Buffer.from(token)))return undefined;
  return job;
}
export function publicBatchJob(job:BatchJob):BatchJob { const {access_token,...safe}=job;return safe; }
export function saveBatchJob(job:BatchJob):void {
  const jobs=pruneBatchJobs();jobs.set(job.id,job);
  if(jobs.size>MAX_BATCH_JOBS){for(const [id,value] of jobs){if(id!==job.id&&value.status!=="queued"&&value.status!=="processing"){jobs.delete(id);break;}}}
}
export function listBatchJobs():BatchJob[]{return Array.from(pruneBatchJobs().values()).sort((a,b)=>b.created_at.localeCompare(a.created_at));}