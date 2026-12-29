import type { Platform } from "./types";

const PLATFORM_HOSTS: Record<Exclude<Platform, "upload"|"direct">, string[]> = {
  tiktok: ["tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"],
  instagram: ["instagram.com", "instagr.am", "m.instagram.com"],
  youtube: ["youtube.com", "youtu.be", "m.youtube.com"],
  facebook: ["facebook.com", "fb.watch", "m.facebook.com", "web.facebook.com", "fb.com"],
  x: ["x.com","twitter.com","mobile.twitter.com"], reddit:["reddit.com","old.reddit.com","redd.it","v.redd.it"], vimeo:["vimeo.com","player.vimeo.com"], rumble:["rumble.com"], twitch:["twitch.tv","clips.twitch.tv","m.twitch.tv"],
};

export interface CanonicalIdentity {
  platform: Exclude<Platform, "upload">;
  videoId: string | null;
  canonicalUrl: string;
  cacheKey: string | null; // Strict `${platform}:${videoId}`
  needsRedirectResolution: boolean;
}

export function detectPlatform(rawUrl: string): Exclude<Platform, "upload"> | null {
  try {
    if (rawUrl.length > 2048) return null;
    const parsed = new URL(rawUrl.trim());
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || parsed.port) {
      return null;
    }
    if(parsed.protocol==="https:" && /\.(?:mp4|mp3|wav|m4a|webm|mov|aac|ogg|flac|m3u8)$/i.test(parsed.pathname))return "direct";
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    for (const [platform, domains] of Object.entries(PLATFORM_HOSTS) as [
      Exclude<Platform, "upload">,
      string[],
    ][]) {
      if (domains.some((d) => host === d)) {
        return platform;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function isSupportedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  return Object.values(PLATFORM_HOSTS).some((domains) =>
    domains.some((d) => host === d)
  );
}

/**
 * Extract canonical platform, exact video ID, clean canonical URL, and strict
 * `platform:canonical_video_id` cache key. Never invents an ID for unresolved short links.
 */
export function extractCanonicalIdentity(rawUrl: string): CanonicalIdentity {
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const path = parsed.pathname.replace(/\/+$/, "");

  const platform = detectPlatform(trimmed);
  if (!platform) {
    throw new Error(
      "Unsupported URL. Paste a valid TikTok, Instagram Reels, YouTube Shorts, or Facebook video link."
    );
  }

  if(platform==="direct")return {platform,videoId:null,canonicalUrl:trimmed,cacheKey:null,needsRedirectResolution:false};
  const canonical=(videoId:string,canonicalUrl:string):CanonicalIdentity=>({platform,videoId,canonicalUrl,cacheKey:platform+":"+videoId,needsRedirectResolution:false});
  if(platform==="x"){
    const m=path.match(/^\/(?:([A-Za-z0-9_]{1,30})|i\/web)\/status\/(\d+)$/i);
    if(m)return canonical(m[2],"https://x.com/"+(m[1]||"i/web")+"/status/"+m[2]);
  }
  if(platform==="reddit"){
    const post=path.match(/^\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)(?:\/.*)?$/i);
    if(post)return canonical("post:"+post[1].toLowerCase(),"https://www.reddit.com/comments/"+post[1].toLowerCase()+"/");
    const media=host==="v.redd.it"&&path.match(/^\/([a-z0-9]+)$/i);
    if(media)return canonical("media:"+media[1],"https://v.redd.it/"+media[1]);
  }
  if(platform==="vimeo"){
    const m=path.match(/^\/(?:video\/)?(\d+)$/);
    if(m)return canonical(m[1],"https://vimeo.com/"+m[1]);
  }
  if(platform==="rumble"){
    const m=path.match(/^\/(v[a-z0-9]+)(?:-[a-z0-9-]+)?\.html$/i);
    if(m)return canonical("page:"+m[1].toLowerCase(),"https://rumble.com"+path);
    const embed=path.match(/^\/embed\/(v[a-z0-9]+)$/i);
    if(embed)return canonical("embed:"+embed[1].toLowerCase(),"https://rumble.com/embed/"+embed[1]);
  }
  if(platform==="twitch"){
    const clip=host==="clips.twitch.tv"?path.match(/^\/([A-Za-z0-9_-]+)$/):path.match(/^\/[^/]+\/clip\/([A-Za-z0-9_-]+)$/);
    if(clip)return canonical("clip:"+clip[1],"https://clips.twitch.tv/"+clip[1]);
    const vod=path.match(/^\/videos\/(\d+)$/);
    if(vod)return canonical("vod:"+vod[1],"https://www.twitch.tv/videos/"+vod[1]);
  }
  if(["x","reddit","vimeo","rumble","twitch"].includes(platform)) {
    // Reddit's recognized share route/short host can be explicitly resolved;
    // everything else must be an identifiable post/VOD/clip rather than a feed.
    const share=platform==="reddit"&&(host==="redd.it"||/^\/r\/[^/]+\/s\/[A-Za-z0-9]+$/.test(path));
    if(!share)throw new Error("Unsupported post, live stream, channel or profile URL.");
    return {platform,videoId:null,canonicalUrl:trimmed,cacheKey:null,needsRedirectResolution:true};
  }

  if (platform === "tiktok") {
    // Convert /photo/ID slideshow links to /video/ID so audio extraction works
    const normalizedPath = path.replace(/\/photo\/(\d+)/i, "/video/$1");

    // Standard: /@handle/video/741902837192014 or /video/741902837192014 or /v/741902837192014.html
    const userVideoMatch = normalizedPath.match(/^\/(@[^/]+)\/video\/(\d+)/i);
    if (userVideoMatch) {
      const handle = userVideoMatch[1];
      const videoId = userVideoMatch[2];
      return {
        platform: "tiktok",
        videoId,
        canonicalUrl: `https://www.tiktok.com/${handle}/video/${videoId}`,
        cacheKey: `tiktok:${videoId}`,
        needsRedirectResolution: false,
      };
    }

    const directIdMatch =
      normalizedPath.match(/\/(?:video|v|embed\/v2)\/(\d+)/i) ||
      parsed.searchParams.get("item_id")?.match(/^(\d+)$/);
    if (directIdMatch) {
      const videoId = directIdMatch[1];
      return {
        platform: "tiktok",
        videoId,
        canonicalUrl: `https://www.tiktok.com/video/${videoId}`,
        cacheKey: `tiktok:${videoId}`,
        needsRedirectResolution: false,
      };
    }

    // Short links (/t/CODE, vm.tiktok.com/CODE, vt.tiktok.com/CODE) MUST be resolved server-side
    return {
      platform: "tiktok",
      videoId: null,
      canonicalUrl: trimmed,
      cacheKey: null,
      needsRedirectResolution: true,
    };
  }

  if (platform === "instagram") {
    const match = path.match(/^\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/i);
    if (match) {
      const shortcode = match[2];
      const kind = match[1].toLowerCase() === "reels" ? "reel" : match[1].toLowerCase();
      return {
        platform: "instagram",
        videoId: shortcode,
        canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
        cacheKey: `instagram:${shortcode}`,
        needsRedirectResolution: false,
      };
    }

    // Share links or instagr.am redirects
    return {
      platform: "instagram",
      videoId: null,
      canonicalUrl: trimmed,
      cacheKey: null,
      needsRedirectResolution: true,
    };
  }

  if (platform === "youtube") {
    let videoId: string | null = null;
    if (host === "youtu.be") {
      const seg = path.replace(/^\/+/, "").split("/")[0];
      if (seg && /^[A-Za-z0-9_-]{11}$/.test(seg)) {
        videoId = seg;
      }
    } else {
      const shortsMatch = path.match(/^\/shorts\/([A-Za-z0-9_-]{11})(?:\/|$)/i);
      const embedMatch = path.match(/^\/(?:embed|live|v)\/([A-Za-z0-9_-]{11})(?:\/|$)/i);
      const watchV = parsed.searchParams.get("v");
      if (shortsMatch) videoId = shortsMatch[1];
      else if (embedMatch) videoId = embedMatch[1];
      else if (watchV && /^[A-Za-z0-9_-]{11}$/.test(watchV)) videoId = watchV;
    }

    if (videoId) {
      const isShorts = path.startsWith("/shorts/");
      return {
        platform: "youtube",
        videoId,
        canonicalUrl: isShorts
          ? `https://www.youtube.com/shorts/${videoId}`
          : `https://www.youtube.com/watch?v=${videoId}`,
        cacheKey: `youtube:${videoId}`,
        needsRedirectResolution: false,
      };
    }

    return {
      platform: "youtube",
      videoId: null,
      canonicalUrl: trimmed,
      cacheKey: null,
      needsRedirectResolution: true,
    };
  }

  // Facebook
  const fbReelMatch = path.match(/\/(?:reel|reels)\/(\d+)/i);
  if (fbReelMatch) {
    const id = fbReelMatch[1];
    return {
      platform: "facebook",
      videoId: id,
      canonicalUrl: `https://www.facebook.com/reel/${id}`,
      cacheKey: `facebook:${id}`,
      needsRedirectResolution: false,
    };
  }

  const fbVideosMatch = path.match(/\/videos\/(?:[^/]+\/)?(\d+)/i);
  if (fbVideosMatch) {
    const id = fbVideosMatch[1];
    return {
      platform: "facebook",
      videoId: id,
      canonicalUrl: `https://www.facebook.com/watch/?v=${id}`,
      cacheKey: `facebook:${id}`,
      needsRedirectResolution: false,
    };
  }

  const fbWatchV = parsed.searchParams.get("v");
  if (fbWatchV && /^\d+$/.test(fbWatchV)) {
    return {
      platform: "facebook",
      videoId: fbWatchV,
      canonicalUrl: `https://www.facebook.com/watch/?v=${fbWatchV}`,
      cacheKey: `facebook:${fbWatchV}`,
      needsRedirectResolution: false,
    };
  }

  // fb.watch/... or facebook.com/share/r/... must follow redirects server-side
  return {
    platform: "facebook",
    videoId: null,
    canonicalUrl: trimmed,
    cacheKey: null,
    needsRedirectResolution: true,
  };
}

export function parseBatchInput(rawText: string): string[] {
  return rawText
    .split(/[\n,\s]+/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("http://") || line.startsWith("https://"));
}

export function getPlatformLabel(platform: Platform | "unknown"): string {
  switch (platform) {
    case "tiktok":
      return "TikTok";
    case "instagram":
      return "Instagram Reels";
    case "youtube":
      return "YouTube";
    case "facebook":
      return "Facebook";
    case "x": return "X / Twitter";
    case "reddit": return "Reddit";
    case "vimeo": return "Vimeo";
    case "rumble": return "Rumble";
    case "twitch": return "Twitch";
    case "direct": return "Public media file";
    case "upload":
      return "Direct Upload";
    default:
      return "Unknown";
  }
}
