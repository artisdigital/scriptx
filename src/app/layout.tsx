import type { Metadata } from "next";
import { Navbar } from "@/components/Navbar";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "ScriptX — Viral Short-Form Transcript & Script Intelligence",
    template: "%s | ScriptX",
  },
  description:
    "Extract word-level transcripts, dissect 0–3s viral hooks, measure pacing WPM, and remix winning short-form scripts from TikTok, Instagram Reels, YouTube Shorts, and Facebook.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-[#06080A] text-[#F3F5F7] font-sans selection:bg-emerald-500/30 selection:text-emerald-200 obsidian-backdrop">
        <div className="min-h-screen flex flex-col">
          <Navbar />
          <main className="flex-1">{children}</main>
          <footer className="border-t border-white/[0.07] bg-[#080B0E]/90 mt-20">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-zinc-500">
              <div className="flex items-center gap-2.5">
                <span className="font-semibold text-zinc-200 tracking-tight">ScriptX</span>
                <span>•</span>
                <span>Short-Form Transcript &amp; Viral Script Intelligence</span>
              </div>
              <nav className="flex flex-wrap items-center gap-5" aria-label="Footer navigation">
                <a href="/" className="hover:text-emerald-400 transition-colors">
                  Studio
                </a>
                <a href="/batch" className="hover:text-emerald-400 transition-colors">
                  Batch Mode
                </a>
                <a href="/tiktok-transcript" className="hover:text-emerald-400 transition-colors">
                  TikTok Transcript
                </a>
                <a
                  href="/instagram-reels-transcript"
                  className="hover:text-emerald-400 transition-colors"
                >
                  Reels Transcript
                </a>
                <a
                  href="/youtube-shorts-transcript"
                  className="hover:text-emerald-400 transition-colors"
                >
                  Shorts Transcript
                </a>
              </nav>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
