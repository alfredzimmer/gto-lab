import type { Metadata } from "next";
import { Suspense } from "react";
import PostflopExplorer from "./PostflopExplorer";

export const metadata: Metadata = {
  title: "Postflop",
  description:
    "Solved 6-max flop strategies: walk the flop action and see every hand's strategy, combo by combo.",
};

export default function PostflopPage() {
  return (
    <Suspense>
      <PostflopExplorer />
    </Suspense>
  );
}
