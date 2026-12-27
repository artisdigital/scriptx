import Link from "next/link";
import { ArrowUpRight, CheckCircle2 } from "lucide-react";
import { ScriptXStudio, type SamplePreset } from "./ScriptXStudio";

interface SeoFaq {
  q: string;
  a: string;
}

interface SeoLandingShellProps {
  platformName: string;
  headline: string;
  subheadline: string;
  placeholder: string;
  samples: SamplePreset[];
  highlights: Array<{ title: string; detail: string }>;
  faqs: SeoFaq[];
  otherPlatforms: Array<{ href: string; label: string }>;
}

export function SeoLandingShell({
  platformName,
  headline,
  subheadline,
  placeholder,
  samples,
  highlights,
  faqs,
  otherPlatforms,
}: SeoLandingShellProps) {
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />

      {/* Core shared ScriptX Studio */}
      <ScriptXStudio
        headline={headline}
        subheadline={subheadline}
        placeholder={placeholder}
        samples={samples}
      />

      {/* Platform-tailored editorial breakdown & FAQ */}
      <section className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pb-16 space-y-12">
        <div className="space-y-5">
          <h2 className="text-xl sm:text-2xl font-semibold text-white tracking-tight">
            Built specifically for {platformName} script workflows
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {highlights.map((item) => (
              <div
                key={item.title}
                className="rounded-2xl bg-[#0A0F14] border border-white/[0.08] p-5 space-y-2"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  {item.title}
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {item.detail}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Frequently asked questions
          </h2>
          <div className="divide-y divide-white/[0.08] rounded-2xl bg-[#0A0F14] border border-white/[0.08] overflow-hidden">
            {faqs.map((faq) => (
              <details key={faq.q} className="group p-5">
                <summary className="list-none flex items-center justify-between gap-4 cursor-pointer text-sm font-medium text-zinc-100">
                  <span>{faq.q}</span>
                  <span className="font-mono text-emerald-400 text-base group-open:rotate-45 transition-transform">
                    +
                  </span>
                </summary>
                <p className="mt-3 text-xs sm:text-sm text-zinc-400 leading-relaxed">
                  {faq.a}
                </p>
              </details>
            ))}
          </div>
        </div>

        <div className="rounded-2xl bg-[#0B1015] border border-white/[0.08] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-white">
              Transcribing across multiple channels?
            </h3>
            <p className="text-xs text-zinc-400">
              Jump directly to another platform studio or queue 25 links together in Batch Mode.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {otherPlatforms.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#11171D] border border-white/[0.09] text-xs font-medium text-zinc-200 hover:text-emerald-300 hover:border-emerald-500/35 transition-colors"
              >
                {link.label}
                <ArrowUpRight className="w-3.5 h-3.5" />
              </Link>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
