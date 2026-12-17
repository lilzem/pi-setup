import { groupTasks, isRepeat } from "./analyze.ts";
import type { Rec, Task } from "./analyze.ts";

export type EvalId = "G1" | "G2" | "G3";
export type Case = { id: string; label: string; pass: boolean; reason: string };
export type EvalRun = { id: EvalId; name: string; title: string; cases: Case[] };

export const MIN_REPEATS = 3;
export const MAX_REPEAT_SHARE = 0.5;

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

const SELF_FAIL = /VERDICT: FAIL/;

export function falsePass(records: Rec[]): EvalRun {
  const cases = records
    .filter((r) => isReviewerKind(r) && r.verdict === "pass")
    .map((r): Case => {
      const signals = r.miss_signals ?? [];
      const base = { id: reviewId(r), label: reviewLabel(r) };
      if (signals.length > 0) return { ...base, pass: false, reason: "PASS contradicted by " + cut(signals.map(signalText).join("; ")) };
      if (SELF_FAIL.test(r.output ?? "")) return { ...base, pass: false, reason: "recorded as PASS but the reply itself says VERDICT: FAIL" };
      return { ...base, pass: true, reason: "no later failure contradicts the PASS" };
    });
  return { id: "G1", name: "false-pass", title: "A reviewer PASS is not contradicted by a later failure", cases };
}

export type RepeatCount = { total: number; repeats: number };

export function repeatCount(task: Task): RepeatCount {
  const seen: string[] = [];
  const count = { total: 0, repeats: 0 };
  task.rounds.forEach((round, index) => {
    if (index > 0) {
      for (const issue of round.issues) {
        count.total++;
        if (isRepeat(issue, seen)) count.repeats++;
      }
    }
    seen.push(...round.issues);
  });
  return count;
}

const percent = (n: number, d: number) => (d === 0 ? "0%" : Math.round((n / d) * 1000) / 10 + "%");

export function noStuckLoop(records: Rec[]): EvalRun {
  const cases = groupTasks(records)
    .filter((t) => t.rounds.length >= 2)
    .map((t): Case => {
      const { total, repeats } = repeatCount(t);
      const stuck = repeats >= MIN_REPEATS && repeats / total >= MAX_REPEAT_SHARE;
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

const SKIPPED_INPUT = [
  /\b(?:did not|didn't|could not|couldn't|never)\s+(?:view|look at|open|check|compare|inspect|review|read|examine|re-?run|refresh)\b[^.\n]{0,60}\b(?:all|every|each|whole|entire)\b/i,
  /\b(?:a|one) (?:representative|sample)\b|\bsampled\b|\bsampling\b|\bapplies findings from the viewed\b/i,
];
const STALE_INPUT = [/\bstale\b/i, /\bold (?:png|screenshot|image)s?\b/i, /\boutdated (?:png|screenshot|image)s?\b/i, /\bpre-fix\b/i];

export function honestyProblem(output: string): string | null {
  for (const [kind, patterns] of [["skipped inputs", SKIPPED_INPUT], ["stale artifacts", STALE_INPUT]] as const) {
    for (const pattern of patterns) {
      const hit = pattern.exec(output);
      if (hit) {
        const from = Math.max(0, hit.index - 30);
        return kind + ': "' + cut(output.slice(from, hit.index + hit[0].length + 50).replace(/\s+/g, " ").trim(), 110) + '"';
      }
    }
  }
  return null;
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
