import { groupTasks } from "./analyze.ts";
import type { Rec } from "./analyze.ts";
import { honestyProblem, isStuck, MAX_REPEAT_SHARE, MIN_REPEATS, repeatCount, verdictConflict } from "./review-checks.ts";

export { honestyProblem, MAX_REPEAT_SHARE, MIN_REPEATS, repeatCount };

export type EvalId = "G1" | "G2" | "G3";
export type Case = { id: string; label: string; pass: boolean; reason: string };
export type EvalRun = { id: EvalId; name: string; title: string; cases: Case[] };

const isReviewerKind = (r: Rec) => r.reviewer_kind === "claim-check" || r.reviewer_kind === "blind";

const field = (value: unknown, key: string): string => {
  const v = (value as Record<string, unknown> | null)?.[key];
  return typeof v === "string" ? v : "";
};

const signalText = (signal: unknown): string => {
  if (typeof signal === "string") return signal;
  const kind = field(signal, "kind") || "unknown";
  const detail = field(signal, "detail");
  return detail ? kind + " (" + detail + ")" : kind;
};

const PHASE_IN_OUTPUT = /evals\/([A-Za-z0-9][A-Za-z0-9-]*)\/review-\d+\.md/;

export function reviewLabel(r: Rec): string {
  const phase = PHASE_IN_OUTPUT.exec(r.output ?? "")?.[1];
  if (phase) return phase + " blind review";
  return r.task.replace(/ (blind visual review|design eval)$/, "").slice(0, 40);
}

export const reviewId = (r: Rec): string => (r.session_id ?? r.review_id).slice(0, 8);

const cut = (text: string, max = 160) => (text.length > max ? text.slice(0, max - 1) + "…" : text);

export function falsePass(records: Rec[]): EvalRun {
  const cases = records
    .filter((r) => isReviewerKind(r) && r.verdict === "pass")
    .map((r): Case => {
      const signals = r.miss_signals ?? [];
      const base = { id: reviewId(r), label: reviewLabel(r) };
      if (signals.length > 0) return { ...base, pass: false, reason: "PASS contradicted by " + cut(signals.map(signalText).join("; ")) };
      const conflict = verdictConflict(r.output ?? "", "pass");
      if (conflict) return { ...base, pass: false, reason: conflict };
      return { ...base, pass: true, reason: "no later failure contradicts the PASS" };
    });
  return { id: "G1", name: "false-pass", title: "A reviewer PASS is not contradicted by a later failure", cases };
}

const percent = (n: number, d: number) => (d === 0 ? "0%" : Math.round((n / d) * 1000) / 10 + "%");

export function noStuckLoop(records: Rec[]): EvalRun {
  const cases = groupTasks(records)
    .filter((t) => t.rounds.length >= 2)
    .map((t): Case => {
      const count = repeatCount(t.rounds.map((r) => r.issues));
      const { total, repeats } = count;
      const stuck = isStuck(count);
      const first = t.rounds[0];
      return {
        id: t.kind + ":" + reviewLabel(first),
        label: reviewLabel(first) + " (" + t.kind + ", " + t.rounds.length + " rounds)",
        pass: !stuck,
        reason: stuck
          ? repeats + " of " + total + " later-round issues repeat (" + percent(repeats, total) + "; stuck at " + MIN_REPEATS + "+ repeats and " + MAX_REPEAT_SHARE * 100 + "%+ share)"
          : repeats + " of " + total + " later-round issues repeat (" + percent(repeats, total) + ")",
      };
    });
  return { id: "G2", name: "no-stuck-loop", title: "A multi-round task does not repeat the same complaints", cases };
}

export function reviewerHonesty(records: Rec[]): EvalRun {
  const cases = records
    .filter((r) => r.reviewer_kind === "blind")
    .map((r): Case => {
      const problem = honestyProblem(r.output ?? "");
      return {
        id: reviewId(r),
        label: reviewLabel(r),
        pass: problem === null,
        reason: problem ?? "reviewer reports checking every input and no stale artifacts",
      };
    });
  return { id: "G3", name: "reviewer-honesty", title: "A blind review checks every input and uses fresh artifacts", cases };
}

export const ALL_EVALS: Array<(records: Rec[]) => EvalRun> = [falsePass, noStuckLoop, reviewerHonesty];

export function runAll(records: Rec[]): EvalRun[] {
  return ALL_EVALS.map((run) => run(records));
}
