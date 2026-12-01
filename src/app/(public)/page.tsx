import Link from "next/link";

const FACTS = [
  { label: "Format", value: "6-max · 100bb" },
  { label: "Preflop", value: "every position & line" },
  { label: "Flop", value: "exact accuracy per board" },
  { label: "Solver", value: "own CFR, open source" },
];

export default function HomePage() {
  return (
    <main className="min-h-[calc(100vh-2.75rem)] flex flex-col">
      <section className="flex-1 px-10 pt-24 pb-16 max-w-5xl">
        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-accent">
          GTO Lab
        </span>
        <h1 className="mt-4 text-5xl font-semibold tracking-tight text-ink leading-[1.05]">
          Study solved 6-max poker,
          <br />
          <span className="text-ink-2">from the first open to the flop.</span>
        </h1>
        <p className="mt-6 max-w-xl text-[15px] leading-relaxed text-ink-2">
          Walk any line and see the strategy for every hand, combo by combo,
          with the accuracy of every solution shown next to it.
        </p>
        <div className="mt-10 flex gap-3">
          <Link
            href="/study"
            className="font-mono text-[12px] uppercase tracking-[0.14em] px-5 py-2.5 rounded-chip bg-accent text-surface-0 font-semibold hover:brightness-110 outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            [ Open study ]
          </Link>
          <Link
            href="/trainer"
            className="font-mono text-[12px] uppercase tracking-[0.14em] px-5 py-2.5 rounded-chip border border-line-strong text-ink-2 hover:text-ink hover:bg-surface-1 outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            [ Practice ]
          </Link>
        </div>
      </section>

      <section className="grid grid-cols-4 gap-px bg-line border-t border-line">
        {FACTS.map((f) => (
          <div key={f.label} className="bg-surface-1 px-10 py-6">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-3">
              {f.label}
            </div>
            <div className="mt-1 text-[15px] text-ink">{f.value}</div>
          </div>
        ))}
      </section>

      <footer className="px-10 py-4 flex gap-6 font-mono text-[11px] text-ink-3">
        <a
          href="https://github.com/alfredzimmer/gto-lab"
          className="hover:text-ink-2 underline underline-offset-2"
        >
          Source
        </a>
        <span>
          No cookies · no third-party tracking · sessions stay in your browser
        </span>
      </footer>
    </main>
  );
}
