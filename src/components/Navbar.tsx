"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Bookmark, Check, Copy, Layers, Sparkles, X } from "lucide-react";
import type { HookVaultItem } from "@/lib/types";
import { getPlatformLabel } from "@/lib/url-utils";

const NAV_LINKS = [
  { href: "/", label: "Studio" },
  { href: "/batch", label: "Batch Mode", badge: "25x" },
  { href: "/tiktok-transcript", label: "TikTok" },
  { href: "/instagram-reels-transcript", label: "Reels" },
  { href: "/youtube-shorts-transcript", label: "Shorts" },
];

export function Navbar() {
  const pathname = usePathname();
  const [vaultOpen, setVaultOpen] = useState(false);
  const [vaultItems, setVaultItems] = useState<HookVaultItem[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadVault = async () => {
    try {
      const res = await fetch("/api/vault");
      if (res.ok) {
        const data = (await res.json()) as { items?: HookVaultItem[] };
        setVaultItems(data.items ?? []);
      }
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    void loadVault();
    const handler = () => void loadVault();
    window.addEventListener("scriptx:vault-updated", handler);
    return () => window.removeEventListener("scriptx:vault-updated", handler);
  }, []);

  const copyHook = async (item: HookVaultItem) => {
    await navigator.clipboard.writeText(item.hook_text);
    setCopiedId(item.id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#06080A]/85 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-7">
            <Link
              href="/"
              id="nav-brand-logo"
              className="flex items-center gap-2.5 group"
            >
              <span className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 group-hover:bg-emerald-500/20 transition-colors">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M4 6L12 12L4 18M12 6L20 12L12 18"
                    stroke="currentColor"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className="text-base font-semibold tracking-tight text-white">
                Script<span className="text-emerald-400">X</span>
              </span>
            </Link>

            <nav className="hidden md:flex items-center gap-1" aria-label="Primary navigation">
              {NAV_LINKS.map((item) => {
                const active = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-1.5 ${
                      active
                        ? "bg-white/[0.07] text-white"
                        : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]"
                    }`}
                  >
                    <span>{item.label}</span>
                    {item.badge && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                        {item.badge}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            <Link
              href="/batch"
              className="md:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-300 border border-white/[0.08] bg-[#0D1217]"
            >
              <Layers className="w-3.5 h-3.5 text-emerald-400" />
              Batch
            </Link>

            <button
              type="button"
              id="open-hook-vault-btn"
              onClick={() => {
                setVaultOpen(true);
                void loadVault();
              }}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium text-zinc-200 bg-[#0D1217] border border-white/[0.1] hover:border-emerald-500/40 hover:text-white transition-colors cursor-pointer"
            >
              <Bookmark className="w-4 h-4 text-emerald-400" />
              <span>Hook Vault</span>
              <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-white/[0.06] text-emerald-300">
                {vaultItems.length}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Slide-over Hook Vault Drawer */}
      {vaultOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
            onClick={() => setVaultOpen(false)}
          />
          <aside
            aria-label="Hook Vault"
            className="relative z-10 w-full max-w-md bg-[#0A0E12] border-l border-white/[0.1] h-full flex flex-col shadow-2xl"
          >
            <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-white tracking-tight">
                  Hook Vault
                </h2>
                <span className="font-mono text-xs text-zinc-500">
                  {vaultItems.length} saved
                </span>
              </div>
              <button
                type="button"
                onClick={() => setVaultOpen(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                aria-label="Close Hook Vault"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {vaultItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.1] p-6 text-center text-sm text-zinc-500">
                  Save standout 0–3s hooks from any Viral X-Ray breakdown to build your personal swipe file.
                </div>
              ) : (
                vaultItems.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl bg-[#10161C] border border-white/[0.08] p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-emerald-400 font-medium">
                        {item.hook_score}/100 • {item.hook_type}
                      </span>
                      <span className="text-zinc-500">
                        {getPlatformLabel(item.platform)}
                      </span>
                    </div>
                    <p className="text-sm text-zinc-100 leading-relaxed">
                      &ldquo;{item.hook_text}&rdquo;
                    </p>
                    <div className="flex items-center justify-between pt-1">
                      <span className="font-mono text-[11px] text-zinc-500">
                        {item.pacing_wpm} WPM
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyHook(item)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-300 hover:text-emerald-400 transition-colors cursor-pointer"
                      >
                        {copiedId === item.id ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy hook
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
