"use client";

/** Pieces both trainer modes use. */

import type { Grade } from "@/lib/gto/trainer";

export const VERDICT: Record<Grade["verdict"], { text: string; cls: string }> =
  {
    best: { text: "Best", cls: "text-accent" },
    ok: { text: "In the mix", cls: "text-ink" },
    mistake: { text: "Mistake", cls: "text-[#ff7a8a]" },
  };

export function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-7 px-2.5 rounded-chip border text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        on
          ? "border-accent text-ink bg-surface-2"
          : "border-line-strong text-ink-2 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}
