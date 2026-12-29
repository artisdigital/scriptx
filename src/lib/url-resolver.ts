import { hashVerifiedIdentity } from "./store";
import type { PipelineStage, Platform } from "./types";
import {
  detectPlatform,
  extractCanonicalIdentity,
  isSupportedHost,
} from "./url-utils";

export class PipelineError extends Error {
  stage: PipelineStage;
  statusCode: number;
  details?: string;

  constructor(
    stage: PipelineStage,
    message: string,
    statusCode = 400,
    details?: string
  ) {
    super(message);
    this.name = "PipelineError";
    this.stage = stage;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface ResolvedVideoUrl {
  originalUrl: string;
  resolvedUrl: string;
  canonicalUrl: string;
  platform: Exclude<Platform, "upload">;
  videoId: string | null;
  cacheKey: string | null;
  normalizedUrlHash: string | null;
}

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

const MAX_REDIRECT_HOPS = 10;

async function followRedirectsSafe(startUrl: string): Promise<string> {
  let currentUrl = startUrl;
  const initialPlatform = detectPlatform(startUrl);
  const visited = new Set<string>();
  const deadline = Date.now() + 20_000;

  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      throw new PipelineError(
        "url_resolution",
        "Encountered an invalid redirect URL while resolving this link.",
        400,
        currentUrl
      );
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new PipelineError(
        "url_resolution",
        "Unsupported URL protocol during redirect resolution.",
        400
      );
    }

    if (!isSupportedHost(parsed.hostname) || detectPlatform(currentUrl) !== initialPlatform || parsed.username || parsed.password || parsed.port) {
      throw new PipelineError(
        "url_resolution",
        `Redirect target host (${parsed.hostname}) is not a supported video platform.`,
        400
      );
    }

    if (visited.has(currentUrl)) throw new PipelineError("url_resolution", "Redirect loop detected.", 422);
    visited.add(currentUrl);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new PipelineError("url_resolution", "Link resolution timed out.", 504);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(12_000, remaining));

    try {
      const response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        cache: "no-store",
      });

      // Cancel body immediately so we never buffer full HTML pages
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel errors
      }

      const status = response.status;
      if (status >= 300 && status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new PipelineError("url_resolution", "Platform redirect had no destination.", 422);
        }
        const nextUrl = new URL(location, currentUrl).toString();
        if (nextUrl === currentUrl || visited.has(nextUrl)) {
          throw new PipelineError("url_resolution", "Redirect loop detected.", 422);
        }
        currentUrl = nextUrl;
        continue;
      }

      // Some TikTok/IG shortlinks resolve via meta-refresh or already landed on final URL
      return currentUrl;
    } catch (err) {
      if (err instanceof PipelineError) throw err;
      throw new PipelineError(
        "url_resolution",
        controller.signal.aborted ? "Link resolution timed out." : "Could not resolve short link redirects from the platform.",
        controller.signal.aborted ? 504 : 502
      );
    } finally {
      clearTimeout(timer);
    }
  }

  throw new PipelineError("url_resolution", "Too many redirects.", 422);
}

/**
 * Server-side URL resolver that follows HTTP 301/302/307/308 redirects,
 * rewrites TikTok /photo/ID -> /video/ID, strips tracking params, and computes
 * a strict SHA-256 cache hash keyed ONLY on `platform:canonical_video_id`.
 */
export async function resolveVideoUrl(rawUrl: string): Promise<ResolvedVideoUrl> {
  const trimmed = rawUrl.trim();
  const initialPlatform = detectPlatform(trimmed);
  if (!initialPlatform) {
    throw new PipelineError(
      "validation",
      "Paste a valid TikTok, Instagram Reels, YouTube Shorts, or Facebook video URL.",
      400
    );
  }

  // Always check initial parse first; follow redirects for short/share links
  let identity = extractCanonicalIdentity(trimmed);
  let resolvedUrl = trimmed;

  if (identity.needsRedirectResolution) {
    resolvedUrl = await followRedirectsSafe(trimmed);
    // Normalize TikTok /photo/ID -> /video/ID right after redirect
    if (resolvedUrl.includes("tiktok.com") && /\/photo\/\d+/i.test(resolvedUrl)) {
      resolvedUrl = resolvedUrl.replace(/\/photo\/(\d+)/i, "/video/$1");
    }
    identity = extractCanonicalIdentity(resolvedUrl);
  }

  // If the short URL redirected to a login wall or generic homepage without a video ID,
  // still pass `resolvedUrl` to yt-dlp (which can often follow JS/meta redirects with
  // --impersonate chrome) and let yt-dlp return the canonical video ID before caching!
  const normalizedUrlHash = identity.cacheKey ? hashVerifiedIdentity(identity.cacheKey) : null;

  return {
    originalUrl: trimmed,
    resolvedUrl,
    canonicalUrl: identity.canonicalUrl,
    platform: identity.platform,
    videoId: identity.videoId,
    cacheKey: identity.cacheKey,
    normalizedUrlHash,
  };
}

export function buildStrictCacheHash(
  platform: Exclude<Platform, "upload">,
  videoId: string
): { cacheKey: string; normalizedUrlHash: string } {
  const cleanId = videoId.trim();
  const cacheKey = `${platform}:${cleanId}`;
  return {
    cacheKey,
    normalizedUrlHash: hashVerifiedIdentity(cacheKey),
  };
}
