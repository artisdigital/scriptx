import type {
  Platform,
  RemixScript,
  ScriptXResult,
  SectionLabel,
  TranscriptSegment,
  ViralAnalysis,
  WordTimestamp,
} from "./types";

export interface DemoPresetMeta {
  demoId: string;
  label: string;
  platform: Exclude<Platform, "upload">;
  displayUrl: string;
}

interface DemoTemplate {
  demoId: string;
  label: string;
  platform: Exclude<Platform, "upload">;
  displayUrl: string;
  title: string;
  author: string;
  hookType: string;
  hookScore: number;
  viralScore: number;
  hookReason: string;
  retentionTriggers: string[];
  segments: Array<{
    start: number;
    end: number;
    section: SectionLabel;
    text: string;
    summary: string;
    retentionNote: string;
  }>;
}

export const DEMO_TEMPLATES: Record<string, DemoTemplate> = {
  "tiktok-viral-hook": {
    demoId: "tiktok-viral-hook",
    label: "TikTok Viral Hook",
    platform: "tiktok",
    displayUrl: "https://www.tiktok.com/@maya.growthlab/video/741902837192014",
    title: "Why 90% of Viral Hooks Fail at Second Two",
    author: "@maya.growthlab",
    hookType: "Contrarian Pattern Interrupt",
    hookScore: 95,
    viralScore: 92,
    hookReason:
      "Opens with a sharp negative command ('Stop posting') paired with a visual stakes contrast inside 2.9 seconds.",
    retentionTriggers: [
      "Immediate negative constraint inside 0:00–0:03",
      "Quantified audit proof ('400 videos', '82%') at 0:05",
      "Concrete mechanical edit rule ('0.4s breath trim') at 0:14",
      "Outcome proof jump (2K -> 1.4M) right before CTA",
    ],
    segments: [
      {
        start: 0.0,
        end: 2.9,
        section: "Hook",
        text: "Stop posting five times a day if your first three seconds look like a slideshow.",
        summary: "Attacks volume myths with a direct visual indictment.",
        retentionNote: "High curiosity gap + zero preamble.",
      },
      {
        start: 2.9,
        end: 9.6,
        section: "Setup",
        text: "We broke down four hundred breakout clips last month and eighty-two percent won before a single transition happened.",
        summary: "Establishes dataset authority and frames the core mechanism.",
        retentionNote: "Specific numbers anchor credibility before viewers swipe.",
      },
      {
        start: 9.6,
        end: 18.2,
        section: "Payoff",
        text: "Every winning clip opens with motion, drops a concrete stake by second four, and trims every breath longer than four tenths of a second.",
        summary: "Delivers the repeatable 3-part retention formula.",
        retentionNote: "Triad rhythm keeps cognitive momentum high.",
      },
      {
        start: 18.2,
        end: 24.8,
        section: "Payoff",
        text: "That single pacing adjustment took a brand-new account from two thousand views to one point four million in eleven days.",
        summary: "Validates the mechanism with a tight before-and-after proof point.",
        retentionNote: "Concrete timeframe prevents skepticism.",
      },
      {
        start: 24.8,
        end: 30.4,
        section: "CTA",
        text: "Save this breakdown for your next edit and comment your niche if you want three custom hooks written for you.",
        summary: "Pairs a high-signal bookmark action with a comment loop.",
        retentionNote: "Comment-bait CTA extends algorithmic distribution.",
      },
    ],
  },
  "tiktok-3-word-opener": {
    demoId: "tiktok-3-word-opener",
    label: "TikTok 3-Word Opener",
    platform: "tiktok",
    displayUrl: "https://www.tiktok.com/@devon.edits/video/742019283746100",
    title: "The 3-Word Opener That Doubled Watch Time",
    author: "@devon.edits",
    hookType: "Curiosity Gap + Authority",
    hookScore: 91,
    viralScore: 89,
    hookReason:
      "Teases a tiny, low-effort lever ('three words') tied to a dramatic metric lift.",
    retentionTriggers: [
      "Micro-lever framing ('three words') lowers perceived effort",
      "Fast contrast between weak vs. strong openers at 0:06",
      "Loopable ending bridges smoothly back to frame one",
    ],
    segments: [
      {
        start: 0.0,
        end: 2.8,
        section: "Hook",
        text: "Change the first three words of your script and watch average view duration double.",
        summary: "Promises a 2x retention gain from a 3-word edit.",
        retentionNote: "Immediate utility promise keeps creators locked in.",
      },
      {
        start: 2.8,
        end: 10.1,
        section: "Setup",
        text: "Most creators start with 'Hey guys today I want to show you' which tells the viewer nothing happened yet.",
        summary: "Calls out the #1 retention killer word-for-word.",
        retentionNote: "Self-recognition moment triggers emotional buy-in.",
      },
      {
        start: 10.1,
        end: 20.5,
        section: "Payoff",
        text: "Instead, open mid-conflict with 'Nobody noticed why' or 'Here is what broke' so the brain has to close the loop.",
        summary: "Provides exact drop-in phrase templates.",
        retentionNote: "Copy-pasteable examples spike saves.",
      },
      {
        start: 20.5,
        end: 26.2,
        section: "CTA",
        text: "Try it on your next upload and bookmark this so you never write a dead intro again.",
        summary: "Low-friction action tied to next publishing cycle.",
        retentionNote: "Compact 5.7s close avoids drop-off.",
      },
    ],
  },
  "instagram-reels-teardown": {
    demoId: "instagram-reels-teardown",
    label: "Instagram Reels Teardown",
    platform: "instagram",
    displayUrl: "https://www.instagram.com/reel/C8xK2p9vLmQ/",
    title: "How Quiet Luxury Brands Edit Reels Without Sound",
    author: "@atelier.studio",
    hookType: "Insider Secret Reveal",
    hookScore: 93,
    viralScore: 90,
    hookReason:
      "Combines aspirational status ('quiet luxury brands') with a surprising behavioral insight (silent viewing).",
    retentionTriggers: [
      "Aspirational category anchor in first 2.5 seconds",
      "Silent-scroll statistic creates immediate urgency",
      "Tactile visual rules (caption cadence, 2s shot lengths)",
    ],
    segments: [
      {
        start: 0.0,
        end: 3.0,
        section: "Hook",
        text: "Sixty-five percent of people watch your Reel muted, yet almost nobody edits for silent eyes.",
        summary: "Exposes an overlooked Reels consumption reality.",
        retentionNote: "Hard stat in second one forces immediate audit of own content.",
      },
      {
        start: 3.0,
        end: 11.4,
        section: "Setup",
        text: "Watch any top founder or luxury brand reel with the volume at zero and you will notice two deliberate rules.",
        summary: "Frames the teardown as a repeatable visual system.",
        retentionNote: "Numbered promise ('two rules') locks completion.",
      },
      {
        start: 11.4,
        end: 22.8,
        section: "Payoff",
        text: "First, every caption line stays under five words centered above the thumb zone. Second, the camera angle shifts every two seconds so the eye never stalls.",
        summary: "Gives exact framing and rhythm specs for Reels.",
        retentionNote: "Specific measurements ('5 words', '2 seconds') drive shares.",
      },
      {
        start: 22.8,
        end: 28.6,
        section: "CTA",
        text: "Send this to your editor before Friday's batch shoot and follow for daily script tear-downs.",
        summary: "Team-share CTA boosts Instagram send-rate signal.",
        retentionNote: "Sends per reach is Instagram's #1 ranking factor.",
      },
    ],
  },
  "youtube-shorts-audit": {
    demoId: "youtube-shorts-audit",
    label: "YouTube Shorts Audit",
    platform: "youtube",
    displayUrl: "https://www.youtube.com/shorts/dQw9RetentionX",
    title: "The Retention Cliff Killing Your YouTube Shorts",
    author: "@lucas.shorts",
    hookType: "Diagnostic Warning",
    hookScore: 94,
    viralScore: 93,
    hookReason:
      "Pinpoints an exact analytics pain point ('stayed-to-watch') that every Shorts creator recognizes immediately.",
    retentionTriggers: [
      "Analytics-specific terminology hooks serious Shorts creators",
      "Re-hook pivot at 0:11 prevents mid-video flatline",
      "Delayed final proof pushes completion past 95%",
    ],
    segments: [
      {
        start: 0.0,
        end: 2.9,
        section: "Hook",
        text: "If your YouTube Shorts stall at ten thousand views, check your stayed-to-watch graph right now.",
        summary: "Diagnoses the classic 10K Shorts ceiling in under 3 seconds.",
        retentionNote: "Exact pain-point mirror maximizes swipe-away defense.",
      },
      {
        start: 2.9,
        end: 11.2,
        section: "Setup",
        text: "Shorts that cross a million views rarely have better cameras. They simply keep stayed-to-watch above seventy-eight percent and stack a second hook at second ten.",
        summary: "Contrasts gear myth against dual-hook retention structure.",
        retentionNote: "Introduces the 'second hook' concept to sustain curiosity.",
      },
      {
        start: 11.2,
        end: 23.4,
        section: "Payoff",
        text: "Right when the viewer thinks they got the answer, introduce a twist with 'but here is the mistake that ruins it' and reveal the final proof in the last five seconds.",
        summary: "Shows how to bridge mid-roll drop-off with a tension reset.",
        retentionNote: "Delayed final proof pushes completion past 95%.",
      },
      {
        start: 23.4,
        end: 28.9,
        section: "CTA",
        text: "Subscribe if you want the exact Shorts script template I use on every channel audit.",
        summary: "Clean value-aligned subscribe prompt without goodbye cues.",
        retentionNote: "Avoids 'thanks for watching' drop-off signal.",
      },
    ],
  },
};

export function calculatePacingWpm(fullText: string, durationSeconds: number): number {
  const wordCount = fullText.trim().split(/\s+/).filter(Boolean).length;
  const safeDuration = Math.max(durationSeconds, 1);
  return Math.round((wordCount / safeDuration) * 60);
}

export function getPacingVerdict(wpm: number): string {
  if (wpm < 130) return "Slow / Deliberate — risk of early swipe-away";
  if (wpm <= 165) return "Balanced Storytelling Tempo";
  if (wpm <= 205) return "High-Retention Sweet Spot";
  return "Hyper-Rapid — trim density for clarity";
}

function buildDemoWords(segments: TranscriptSegment[]): WordTimestamp[] {
  const words: WordTimestamp[] = [];
  for (const seg of segments) {
    const tokens = seg.text.split(/\s+/).filter(Boolean);
    const span = Math.max(0.2, seg.end - seg.start);
    const step = span / Math.max(tokens.length, 1);
    tokens.forEach((word, idx) => {
      const start = Number((seg.start + idx * step).toFixed(2));
      const end = Number(Math.min(seg.end, start + step * 0.92).toFixed(2));
      words.push({ word, start, end });
    });
  }
  return words;
}

export function generateDemoRemixes(
  sourceTitle: string,
  sourceHookType: string,
  topicInput: string,
  tone = "High-Energy Direct"
): RemixScript[] {
  const topic = topicInput.trim() || "short-form growth";
  const cleanTone = tone.trim() || "High-Energy Direct";

  const scripts: Array<Omit<RemixScript, "full_script">> = [
    {
      id: "demo-remix-1",
      angle: `Contrarian Interrupt (${cleanTone})`,
      hook_type: sourceHookType || "Contrarian Pattern Interrupt",
      hook: `Stop overcomplicating ${topic}—90% of the advice you saved last week is actually slowing you down.`,
      body: `We looked at what actually moves the needle in ${topic} right now, and it comes down to one shift: cut the preamble, show real proof in the first five seconds, and repeat the one mechanic that already works.`,
      cta: `Save this before your next ${topic} session and drop "TEMPLATE" below for the full checklist.`,
      estimated_seconds: 28,
      target_wpm: 178,
    },
    {
      id: "demo-remix-2",
      angle: "Case Study + Tension Reset",
      hook_type: "Curiosity Gap + Proof",
      hook: `I rebuilt my entire ${topic} workflow in forty-eight hours—and one tiny tweak tripled our results.`,
      body: `At first I thought ${topic} required twice the hours. Then I looked at where attention drops: zero tension in seconds one to three. Moving the payoff to line one changed everything overnight.`,
      cta: `Send this to someone building in ${topic} and follow for part two.`,
      estimated_seconds: 31,
      target_wpm: 172,
    },
    {
      id: "demo-remix-3",
      angle: "3-Beat Rapid Framework",
      hook_type: "Numbered Utility Hook",
      hook: `Steal this 3-step ${topic} blueprint inspired by "${sourceTitle}".`,
      body: `Step one: call out the exact mistake everyone in ${topic} makes quietly. Step two: show the live fix in under ten seconds. Step three: end with one specific outcome instead of a generic summary.`,
      cta: `Bookmark this script so you can film your next ${topic} clip in one take.`,
      estimated_seconds: 26,
      target_wpm: 184,
    },
  ];

  return scripts.map((s) => ({
    ...s,
    full_script: `[HOOK 0:00–0:03]\n${s.hook}\n\n[BODY 0:03–0:22]\n${s.body}\n\n[CTA 0:22–0:${s.estimated_seconds}]\n${s.cta}`,
  }));
}

/**
 * Returns an explicit demo result ONLY when invoked via a known `demoId` from
 * the "Try instant demo" buttons. Never called for real user URLs or uploads.
 */
export function getExplicitDemoResult(demoId: string): ScriptXResult | null {
  const tpl = DEMO_TEMPLATES[demoId];
  if (!tpl) return null;

  const segments: TranscriptSegment[] = tpl.segments.map((seg, idx) => ({
    id: idx,
    start: seg.start,
    end: seg.end,
    text: seg.text,
    section: seg.section,
  }));

  const words = buildDemoWords(segments);
  const fullText = segments.map((s) => s.text).join(" ");
  const durationSeconds = segments[segments.length - 1]?.end ?? 30;
  const pacingWpm = calculatePacingWpm(fullText, durationSeconds);

  const sections: ViralAnalysis["sections"] = [];
  for (const seg of tpl.segments) {
    const prev = sections[sections.length - 1];
    if (prev && prev.label === seg.section) {
      prev.end = seg.end;
      prev.text = `${prev.text} ${seg.text}`;
      prev.summary = `${prev.summary} ${seg.summary}`;
    } else {
      sections.push({
        label: seg.section,
        start: seg.start,
        end: seg.end,
        summary: seg.summary,
        text: seg.text,
        retentionNote: seg.retentionNote,
      });
    }
  }

  const hookSegment = tpl.segments[0];
  const analysis: ViralAnalysis = {
    hook: {
      text: hookSegment.text,
      type: tpl.hookType,
      score: tpl.hookScore,
      durationSeconds: Number((hookSegment.end - hookSegment.start).toFixed(1)),
      reason: tpl.hookReason,
    },
    pacing_wpm: pacingWpm,
    pacing_verdict: getPacingVerdict(pacingWpm),
    viral_score: tpl.viralScore,
    sections,
    retention_triggers: tpl.retentionTriggers,
  };

  return {
    id: `demo-${tpl.demoId}`,
    normalized_url_hash: `demo:${tpl.demoId}`,
    source_url: tpl.displayUrl,
    canonical_url: tpl.displayUrl,
    platform: tpl.platform,
    title: tpl.title,
    author_handle: tpl.author,
    duration_seconds: durationSeconds,
    language: "en",
    full_text: fullText,
    words,
    segments,
    analysis,
    remix_scripts: generateDemoRemixes(tpl.title, tpl.hookType, "short-form content growth"),
    cached: false,
    cache_hit_count: 0,
    mode: "demo",
    demo_id: tpl.demoId,
    created_at: new Date().toISOString(),
  };
}
