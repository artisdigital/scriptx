import type { Metadata } from "next";
import { SeoLandingShell } from "@/components/SeoLandingShell";

export const metadata: Metadata = {
  title: "TikTok Transcript Generator & Viral Hook X-Ray",
  description:
    "Convert any TikTok video URL into a word-level timestamped transcript, dissect the 0–3s hook, measure speaking WPM, export SRT/VTT/TXT, and remix viral scripts.",
};

export default function TikTokTranscriptPage() {
  return (
    <SeoLandingShell
      platformName="TikTok"
      headline="TikTok Transcript Generator & Hook X-Ray"
      subheadline="Turn any TikTok URL into clean word-level captions, dissect the exact 0–3 second scroll-stopper, inspect speaking WPM, and rewrite winning scripts for your niche."
      placeholder="Paste a TikTok link (tiktok.com/@user/video/... or vm.tiktok.com/...)"
      samples={[
        {
          demoId: "tiktok-viral-hook",
          label: "TikTok Growth Hook",
          url: "https://www.tiktok.com/@maya.growthlab/video/741902837192014",
        },
        {
          demoId: "tiktok-3-word-opener",
          label: "TikTok 3-Word Opener",
          url: "https://www.tiktok.com/@devon.edits/video/742019283746100",
        },
      ]}
      highlights={[
        {
          title: "0–3s Scroll-Stop Detection",
          detail:
            "Automatically isolates the opening hook window, classifies the psychological hook type, and scores retention strength out of 100.",
        },
        {
          title: "Exact WPM Pacing Telemetry",
          detail:
            "Top TikTok creators typically speak between 165 and 200 words per minute. Measure any reference clip's exact cadence before you film.",
        },
        {
          title: "One-Click CapCut & Premiere SRT",
          detail:
            "Export clean SRT, VTT, TXT, or Markdown transcripts synced to word-level timestamps with zero manual cleanup.",
        },
      ]}
      faqs={[
        {
          q: "Can I transcribe a TikTok link without creating an account?",
          a: "Yes. ScriptX gives you 3 free runs per day right from the page with zero sign-up required, and previously cached TikTok URLs load instantly without counting against your daily runs.",
        },
        {
          q: "Does ScriptX support shortened vm.tiktok.com and vt.tiktok.com links?",
          a: "Yes. Standard video links, mobile share URLs, and links with extra tracking parameters are automatically canonicalized before audio extraction.",
        },
        {
          q: "How do I turn a viral TikTok transcript into my own original script?",
          a: "Switch to the Remix tab in the right-hand workspace, enter your topic or niche, pick a delivery tone, and generate 3 original Hook → Body → CTA scripts modeled on the winning pacing.",
        },
      ]}
      otherPlatforms={[
        { href: "/instagram-reels-transcript", label: "Instagram Reels" },
        { href: "/youtube-shorts-transcript", label: "YouTube Shorts" },
        { href: "/batch", label: "Batch Mode (25 URLs)" },
      ]}
    />
  );
}
