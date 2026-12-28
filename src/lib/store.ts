import { createHash, randomUUID } from "node:crypto";
import { cleanEnv } from "./env";
import type {
  BatchJob,
  HookVaultItem,
  RateLimitInfo,
  ScriptXResult,
} from "./types";

const FREE_DAILY_LIMIT = Number(cleanEnv("FREE_DAILY_LIMIT") || "3");

// Bump cache schema version whenever canonical hashing changes so stale entries are flushed
const CACHE_SCHEMA_VERSION = "v2_strict_video_id";

interface MemoryStore {
  version: string;
  transcriptsByHash: Map<string, ScriptXResult>;
  ipUsage: Map<string, number>;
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
  });
}

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip") || "127.0.0.1";
}

export async function getIpRateLimitStatus(ip: string): Promise<RateLimitInfo> {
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
  const used = getMemoryStore().ipUsage.get(key) ?? 0;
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
export async function checkIpDailyRunAvailable(ip: string): Promise<{
  allowed: boolean;
  rateLimit: RateLimitInfo;
}> {
  const rateLimit = await getIpRateLimitStatus(ip);
  return {
    allowed: rateLimit.remaining > 0,
    rateLimit,
  };
}

/**
 * Decrement daily free run quota ONLY after a real extraction + transcription succeeds.
 */
export async function recordSuccessfulIpDailyRun(ip: string): Promise<RateLimitInfo> {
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
  const next = (store.ipUsage.get(key) ?? 0) + 1;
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
            mode: "live",
            created_at: String(row.created_at || new Date().toISOString()),
          };

          if (isDemoOrInvalidRecord(candidate)) {
            // Purge legacy demo/bad entry from Supabase so it never replays
            void supabaseFetch(
              `transcripts?id=eq.${encodeURIComponent(candidate.id)}`,
              { method: "DELETE" }
            );
            return null;
          }

          void supabaseFetch("rpc/record_transcript_cache_hit", {
            method: "POST",
            body: JSON.stringify({ p_transcript_id: row.id }),
          });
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

  if (isDemoOrInvalidRecord(cached)) {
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
  if (result.mode !== "live" || isDemoOrInvalidRecord(result)) {
    return;
  }
  if (!result.normalized_url_hash) {
    return;
  }

  const store = getMemoryStore();
  store.transcriptsByHash.set(result.normalized_url_hash, result);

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
          source_url: result.source_url,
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
  return created;
}

export function getBatchJob(jobId: string): BatchJob | undefined {
  return getMemoryStore().batchJobs.get(jobId);
}

export function saveBatchJob(job: BatchJob): void {
  getMemoryStore().batchJobs.set(job.id, job);
}

export function listBatchJobs(): BatchJob[] {
  return Array.from(getMemoryStore().batchJobs.values()).sort((a, b) =>
    b.created_at.localeCompare(a.created_at)
  );
}
