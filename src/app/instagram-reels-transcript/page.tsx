import type { Metadata } from "next";
import { SeoLandingShell } from "@/components/SeoLandingShell";

export const metadata: Metadata = {
  title: "Instagram Reels Transcript Generator & Viral Script Analyzer",
  description:
    "Extract accurate word-level transcripts from Instagram Reels URLs. Analyze opening hooks, measure WPM pacing, export SRT/VTT/TXT, and remix high-performing Reels.",
};

export default function InstagramReelsTranscriptPage() {
  return (
    <SeoLandingShell
      platformName="Instagram Reels"
      headline="Instagram Reels Transcript & Script Intelligence"
      subheadline="Paste any public Instagram Reel link to pull timestamped spoken copy, uncover send-worthy hook mechanics, export captions, and generate fresh script variations."
      placeholder="Paste an Instagram Reel URL (instagram.com/reel/...)"
      samples={[
        {
          demoId: "instagram-reels-teardown",
          label: "Silent-Edit Reels Teardown",
          url: "https://www.instagram.com/reel/C8xK2p9vLmQ/",
        },
      ]}
      highlights={[
        {
          title: "Built for Silent-Scroll Captions",
          detail:
            "Export tightly segmented SRT and VTT caption tracks ready for high-contrast on-screen typography above the Reels thumb zone.",
        },
        {
          title: "Send-Rate CTA Breakdown",
          detail:
            "See exactly how top Reels structure their final 5 seconds to trigger DM shares and bookmarks—Instagram's strongest distribution signals.",
        },
        {
          title: "Tracking-Param Deduplication",
          detail:
            "Reels share links with different `igsh` tracking strings resolve to the same canonical URL hash so repeat lookups return instantly.",
        },
      ]}
      faqs={[
        {
          q: "What Instagram URL formats work in ScriptX?",
          a: "Public `/reel/` and `/p/` video links from desktop or mobile share sheets work directly. Simply paste the link without stripping query parameters.",
        },
        {
          q: "Can I batch transcribe an entire competitor's top Instagram Reels?",
          a: "Yes. Open Batch Mode to paste up to 25 Reels URLs at once and download a single CSV with every 0–3s hook, hook score, WPM rating, and full transcript.",
        },
        {
          q: "Can I upload raw Reels MP4 exports before posting?",
          a: "Yes. Drop your draft MP4 or MP3 straight into the upload zone to audit your opening 3 seconds and speaking WPM before publishing.",
        },
      ]}
      otherPlatforms={[
        { href: "/tiktok-transcript", label: "TikTok" },
        { href: "/youtube-shorts-transcript", label: "YouTube Shorts" },
        { href: "/batch", label: "Batch Mode (25 URLs)" },
      ]}
    />
  );
}
