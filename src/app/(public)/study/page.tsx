import type { Metadata } from "next";
import StudyApp from "./StudyApp";

export const metadata: Metadata = {
  title: "Study",
  description:
    "Solved 6-max 100bb cash: walk any line from the first open through the flop and see every hand's strategy, combo by combo.",
};

export default function StudyPage() {
  return <StudyApp />;
}
