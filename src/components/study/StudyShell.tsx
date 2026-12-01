"use client";

/**
 * Frame shared by the Study pages (docs/design/03-information-architecture.md):
 * Preflop · Flop tabs, a spot bar, Back/Reset, then the page content.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { name: "Preflop", href: "/preflop" },
  { name: "Flop", href: "/postflop" },
];

export function StudyShell({
  spotBar,
  onBack,
  onReset,
  canBack,
  children,
  footnote,
}: {
  spotBar: React.ReactNode;
  onBack: () => void;
  onReset: () => void;
  canBack: boolean;
  children: React.ReactNode;
  footnote: React.ReactNode;
}) {
  const pathname = usePathname();
  return (
    <div className="min-h-[calc(100dvh-3rem)] sm:min-h-[calc(100vh-3.5rem)]">
      <main className="container mx-auto px-3 sm:px-6 py-3 sm:py-5 max-w-[1500px] space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <nav
            aria-label="Study"
            className="flex rounded-card bg-surface-1 border border-line p-0.5"
          >
            {TABS.map((t) => {
              const active = pathname === t.href;
              return (
                <Link
                  key={t.href}
                  href={t.href}
                  aria-current={active ? "page" : undefined}
                  className={`px-3 py-1 rounded-chip text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    active
                      ? "bg-surface-2 text-ink"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {t.name}
                </Link>
              );
            })}
          </nav>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-ink-2">
            {spotBar}
          </div>
          <div className="ml-auto flex gap-1.5">
            <ShellButton onClick={onBack} disabled={!canBack}>
              Back
            </ShellButton>
            <ShellButton onClick={onReset} disabled={!canBack}>
              Reset
            </ShellButton>
          </div>
        </div>
        {children}
        <p className="pt-2 text-[11px] leading-relaxed text-ink-3 max-w-3xl">
          {footnote}
        </p>
      </main>
    </div>
  );
}

function ShellButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="px-2.5 py-1 rounded-chip text-xs font-medium bg-surface-1 border border-line text-ink-2 hover:text-ink hover:bg-surface-2 disabled:opacity-40 disabled:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {children}
    </button>
  );
}

export function Notice({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: "warn";
}) {
  return (
    <div
      role={tone === "warn" ? "alert" : "status"}
      className={`rounded-card border px-3 py-2 text-sm ${
        tone === "warn"
          ? "border-warn/40 bg-warn/10 text-warn"
          : "border-line bg-surface-1 text-ink-2"
      }`}
    >
      {children}
    </div>
  );
}

export function CenteredMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-[calc(100dvh-3rem)] sm:min-h-[calc(100vh-3.5rem)] items-center justify-center px-4 text-sm text-ink-2">
      <div className="max-w-lg text-center">{children}</div>
    </div>
  );
}

/** "Label value" pair for the spot bar. */
export function Stat({
  label,
  children,
  title,
}: {
  label: string;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <span title={title}>
      <span className="text-ink-3">{label}</span>{" "}
      <span className="font-mono text-ink">{children}</span>
    </span>
  );
}
