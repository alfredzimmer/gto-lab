import type { Metadata } from "next";
import PreflopExplorer from "./PreflopExplorer";

export const metadata: Metadata = {
  title: "6-max Preflop",
  description:
    "Solved 6-max 100bb preflop ranges for every position: opens, 3-bets, squeezes, 4-bets and jams for all 169 starting hands.",
};

export default function PreflopPage() {
  return <PreflopExplorer />;
}
