import type { Metadata } from "next";
import ReviewApp from "./ReviewApp";

export const metadata: Metadata = {
  title: "Review",
  description:
    "Import your PokerStars cash hand histories and see your results, stored only in your browser.",
};

export default function ReviewPage() {
  return <ReviewApp />;
}
