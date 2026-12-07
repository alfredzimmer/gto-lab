import type { Metadata } from "next";
import TrainerApp from "./TrainerApp";

export const metadata: Metadata = {
  title: "Train",
  description:
    "Preflop trainer for 6-max 100bb cash: a spot and a hand from the solved strategy, graded against the solution.",
};

export default function TrainPage() {
  return <TrainerApp />;
}
