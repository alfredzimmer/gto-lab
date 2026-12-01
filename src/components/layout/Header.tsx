"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Task-first navigation (docs/design/03-information-architecture.md). */
const NAV = [
  { name: "Study", href: "/preflop", match: ["/preflop", "/postflop"] },
  { name: "Practice", href: "/trainer", match: ["/trainer"] },
  { name: "Play", href: "/play", match: ["/play"] },
] as const;

export default function Header() {
  const pathname = usePathname();
  const hu = pathname === "/ranges";

  return (
    <header className="sticky top-0 z-50 border-b border-line bg-surface-0/95 backdrop-blur">
      <div className="container mx-auto px-3 sm:px-6 h-12 sm:h-14 flex items-center gap-4 sm:gap-8">
        <Link
          href="/"
          className="text-base font-semibold text-ink rounded-chip outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          GTO Lab
        </Link>

        <nav aria-label="Main" className="flex items-center gap-1">
          {NAV.map((item) => {
            const active = (item.match as readonly string[]).includes(pathname);
            return (
              <Link
                key={item.name}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`px-2.5 sm:px-3 py-1.5 rounded-chip text-xs sm:text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  active
                    ? "bg-surface-2 text-ink"
                    : "text-ink-2 hover:text-ink hover:bg-surface-1"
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
          className={`ml-auto text-[11px] sm:text-xs rounded-chip px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            hu ? "text-ink bg-surface-2" : "text-ink-3 hover:text-ink-2"
          }`}
        >
          HU model
        </Link>
      </div>
    </header>
  );
}
