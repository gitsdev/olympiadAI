import type { Metadata } from "next";
import "./creator.css";

export const metadata: Metadata = {
  title: "Question Creator | OlympiadIQ",
  description: "Upload any study material and let AI create customised practice questions for you.",
  robots: { index: false, follow: false },
};

export default function QuestionCreatorLayout({ children }: { children: React.ReactNode }) {
  return children;
}
