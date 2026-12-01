"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Task-first navigation (docs/design/03-information-architecture.md). */
const NAV = [
  { name: "Study", href: "/study" },
  { name: "Practice", href: "/trainer" },
  { name: "Play", href: "/play" },
] as const;

export default function Header() {
  const pathname = usePathname();
  const hu = pathname === "/ranges";

  return (
    <header className="sticky top-0 z-50 h-11 border-b border-line bg-surface-1">
      <div className="h-full px-4 flex items-center gap-6">
        <Link
          href="/"
          className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-ink rounded-chip outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span
            aria-hidden
            className="inline-block w-2 h-2 rounded-full bg-accent"
          />
          GTO Lab
        </Link>

        <nav aria-label="Main" className="h-full flex items-stretch gap-5">
          {NAV.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.name}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center border-b-2 text-[13px] font-medium transition-colors outline-none focus-visible:text-accent ${
                  active
                    ? "border-accent text-ink"
                    : "border-transparent text-ink-2 hover:text-ink"
                }`}
              >
                {item.name}
              </Link>
            );
          })}
        </nav>

        <Link
          href="/ranges"
          aria-current={hu ? "page" : undefined}
          title="Explorer for the older heads-up Deep CFR model"
          className={`ml-auto font-mono text-[11px] uppercase tracking-[0.12em] rounded-chip px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            hu ? "text-ink bg-surface-2" : "text-ink-3 hover:text-ink-2"
          }`}
        >
          [ HU model ]
        </Link>
      </div>
    </header>
  );
}
