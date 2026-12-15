import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { parseJsonl } from "./merge.ts";

export type HumanLabel = "broken" | "fine";
export type LabelEntry = { human_label: HumanLabel; human_note: string | null; labeled_at: string };
type LabelLine = LabelEntry & { review_id: string };

export function readLabels(path: string): Map<string, { human_label: "broken" | "fine"; human_note: string | null; labeled_at: string }> {
  const labels = new Map<string, LabelEntry>();
  if (!existsSync(path)) return labels;
  for (const { review_id, human_label, human_note, labeled_at } of parseJsonl<LabelLine>(readFileSync(path, "utf8"))) {
    labels.set(review_id, { human_label, human_note, labeled_at });
  }
  return labels;
}

export function appendLabel(path: string, reviewId: string, label: HumanLabel, note: string | null, now: Date): void {
  const line: LabelLine = { review_id: reviewId, human_label: label, human_note: note, labeled_at: now.toISOString() };
  appendFileSync(path, `${JSON.stringify(line)}\n`);
}
