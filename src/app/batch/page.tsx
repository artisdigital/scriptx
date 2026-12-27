import type { Metadata } from "next";
import { BatchWorkspace } from "@/components/BatchWorkspace";

export const metadata: Metadata = {
  title: "Batch Mode — Extract Up to 25 Viral Scripts to CSV",
  description:
    "Process up to 25 TikTok, Instagram Reels, YouTube Shorts, and Facebook links at once. Extract hooks, pacing WPM, full transcripts, and export directly to CSV.",
};

export default function BatchPage() {
  return <BatchWorkspace />;
}
