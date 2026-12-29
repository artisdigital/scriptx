import { hashVerifiedIdentity } from "./store";
import { safeFollow } from "./safe-http";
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

async function followRedirectsSafe(startUrl:string):Promise<string>{
  const initialPlatform=detectPlatform(startUrl);
  try{
    const {response,url}=await safeFollow(startUrl,{maxRedirects:5,deadlineMs:20000,acceptRedirect:u=>isSupportedHost(u.hostname)&&detectPlatform(u.href)===initialPlatform});
    response.destroy();return url.href;
  }catch{throw new PipelineError("url_resolution","Public platform redirect failed or was blocked by network safety checks.",422);}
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
  let identity;
  try{identity=extractCanonicalIdentity(trimmed);}catch{throw new PipelineError("validation","Unsupported video post or media URL.",400);}
  let resolvedUrl = trimmed;

  if (identity.needsRedirectResolution) {
    resolvedUrl = await followRedirectsSafe(trimmed);
    // Normalize TikTok /photo/ID -> /video/ID right after redirect
    if (resolvedUrl.includes("tiktok.com") && /\/photo\/\d+/i.test(resolvedUrl)) {
      resolvedUrl = resolvedUrl.replace(/\/photo\/(\d+)/i, "/video/$1");
    }
    try{identity=extractCanonicalIdentity(resolvedUrl);}catch{throw new PipelineError("url_resolution","Redirect did not lead to a supported video post.",422);}
  }

  // If the short URL redirected to a login wall or generic homepage without a video ID,
  // still pass `resolvedUrl` to yt-dlp (which can often follow JS/meta redirects with
  // --impersonate chrome) and let yt-dlp return the canonical video ID before caching!
  if(!identity.videoId && ["x","reddit","vimeo","rumble","twitch"].includes(identity.platform))throw new PipelineError("url_resolution","No stable supported video identity was found.",422);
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
