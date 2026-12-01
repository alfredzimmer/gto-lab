import Link from "next/link";

const ENTRY_POINTS = [
  {
    href: "/preflop",
    title: "Preflop",
    body: "Ranges for every 6-max position and line: opens, 3-bets, squeezes, 4-bets, jams.",
  },
  {
    href: "/postflop",
    title: "Flop",
    body: "Solved flops from those ranges. Every hand, combo by combo, with the solution's accuracy.",
  },
];

export default function HomePage() {
  return (
    <main className="container mx-auto max-w-3xl px-4 sm:px-6 pt-14 sm:pt-24 pb-16">
      <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-ink text-balance">
        Study solved 6-max No-Limit Hold&apos;em
      </h1>
      <p className="mt-4 text-base sm:text-lg leading-relaxed text-ink-2 max-w-2xl">
        100bb cash solutions from our own CFR solver. Walk any line from the
        first open to the flop and see the strategy for every hand.
      </p>

      <div className="mt-10 grid gap-3 sm:grid-cols-2">
        {ENTRY_POINTS.map((e) => (
          <Link
            key={e.href}
            href={e.href}
            className="group rounded-card border border-line bg-surface-1 p-5 hover:border-line-strong hover:bg-surface-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <div className="text-sm font-semibold text-ink">
              {e.title}{" "}
              <span className="text-accent group-hover:translate-x-0.5 inline-block transition-transform">
                →
              </span>
            </div>
            <p className="mt-1.5 text-sm text-ink-2">{e.body}</p>
          </Link>
        ))}
      </div>

      <p className="mt-6 text-sm text-ink-2">
        Prefer to drill?{" "}
        <Link
          href="/trainer"
          className="text-accent underline underline-offset-2"
        >
          Practice
        </Link>{" "}
        and{" "}
        <Link href="/play" className="text-accent underline underline-offset-2">
          Play
        </Link>{" "}
        use the heads-up model.
      </p>

      <p className="mt-12 text-xs text-ink-3">
        <a
          href="https://github.com/alfredzimmer/gto-lab"
          className="underline underline-offset-2 hover:text-ink-2"
        >
          Source on GitHub
        </a>
        . No cookies, no third-party tracking; sessions stay in your browser.
      </p>
    </main>
  );
}
