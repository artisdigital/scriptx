import type { Metadata } from "next";
import { SeoLandingShell } from "@/components/SeoLandingShell";

export const metadata: Metadata = {
  title: "YouTube Shorts Transcript Generator & Retention X-Ray",
  description:
    "Extract word-level transcripts from YouTube Shorts URLs, analyze stayed-to-watch hooks and re-hooks, export SRT/VTT/Markdown, and remix scripts for your channel.",
};

export default function YouTubeShortsTranscriptPage() {
  return (
    <SeoLandingShell
      platformName="YouTube Shorts"
      headline="YouTube Shorts Transcript & Retention X-Ray"
      subheadline="Decode how breakout YouTube Shorts beat the 10K view ceiling. Extract word-timed transcripts, inspect opening hooks and mid-roll twists, and remix winning structures."
      placeholder="Paste a YouTube Shorts URL (youtube.com/shorts/... or youtu.be/...)"
      samples={[
        {
          demoId: "youtube-shorts-audit",
          label: "10K Retention Cliff Audit",
          url: "https://www.youtube.com/shorts/dQw9RetentionX",
        },
      ]}
      highlights={[
        {
          title: "Stayed-to-Watch Hook Scoring",
          detail:
            "Audits the opening 3 seconds for immediate narrative stakes so viewers don't swipe away before the payoff lands.",
        },
        {
          title: "Mid-Roll Re-Hook Mapping",
          detail:
            "Breaks down Hook, Setup, Payoff, and CTA time windows so you can pinpoint where high-performing Shorts reset viewer curiosity.",
        },
        {
          title: "Clean Markdown & Subtitle Exports",
          detail:
            "Download timestamped Markdown for your Notion script bank or SRT/VTT files for YouTube Studio closed captions.",
        },
      ]}
      faqs={[
        {
          q: "Do both youtube.com/shorts and youtu.be links work?",
          a: "Yes. Both formats are normalized to a canonical video ID so duplicate checks hit cache instantly and save credits.",
        },
        {
          q: "Why does word-level timing matter for YouTube Shorts?",
          a: "Shorts pacing is measured in tenths of a second. Word-level timecodes let you see exact dead-air gaps, hook duration, and WPM spikes across the full clip.",
        },
        {
          q: "How can I save great YouTube Shorts hooks for later?",
          a: "Click 'Save Hook' in the top bar of any analysis to store the 0–3s opener, hook type, and score inside your Hook Vault.",
        },
      ]}
      otherPlatforms={[
        { href: "/tiktok-transcript", label: "TikTok" },
        { href: "/instagram-reels-transcript", label: "Instagram Reels" },
        { href: "/batch", label: "Batch Mode (25 URLs)" },
      ]}
    />
  );
}
