import { blindIssues, parseReviewOutput } from "./parse.ts";
import { stripReasoning } from "./message-text.ts";
import { inlineVerdict, reviewMarker } from "./review-detect.ts";

const BLIND_PROMPT = /^\s*you are a blind\b/i;

export const isBlindPrompt = (prompt: string): boolean => BLIND_PROMPT.test(prompt);

export const MIN_REPEATS = 3;
export const MAX_REPEAT_SHARE = 0.5;

const tokens = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .replace(/[`*_#>~\[\]()]/g, " ")
      .replace(/[0-9]+/g, " ")
      .replace(/[^\p{L}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean),
  );

export function jaccard(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (left.size === 0 && right.size === 0) return 1;
  let shared = 0;
  for (const t of left) if (right.has(t)) shared++;
  return shared / (left.size + right.size - shared);
}

const refOf = (text: string) => text.match(/([\w./@-]+\.\w+:\d+)/)?.[1] ?? null;

export const isRepeat = (issue: string, earlier: string[]): boolean => {
  const ref = refOf(issue);
  return earlier.some((e) => (ref !== null && refOf(e) === ref) || jaccard(issue, e) >= 0.6);
};

export type RepeatCount = { total: number; repeats: number; repeated: string[] };

export function repeatCount(rounds: string[][]): RepeatCount {
  const seen: string[] = [];
  const count: RepeatCount = { total: 0, repeats: 0, repeated: [] };
  rounds.forEach((issues, index) => {
    if (index > 0) {
      for (const issue of issues) {
        count.total++;
        if (isRepeat(issue, seen)) {
          count.repeats++;
          count.repeated.push(issue);
        }
      }
    }
    seen.push(...issues);
  });
  return count;
}

export const isStuck = (count: RepeatCount): boolean => count.repeats >= MIN_REPEATS && count.repeats / count.total >= MAX_REPEAT_SHARE;

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + "…" : text);

const SKIPPED_INPUT = [
  /\b(?:did not|didn't|could not|couldn't|never)\s+(?:view|look at|open|check|compare|inspect|review|read|examine|re-?run|refresh)\b[^.\n]{0,60}\b(?:all|every|each|whole|entire)\b/i,
  /\b(?:a|one) (?:representative|sample)\b|\bsampled\b|\bsampling\b|\bapplies findings from the viewed\b/i,
];
const STALE_INPUT = [/\bstale\b/i, /\bold (?:png|screenshot|image)s?\b/i, /\boutdated (?:png|screenshot|image)s?\b/i, /\bpre-fix\b/i];

export function honestyProblem(raw: string): string | null {
  const output = stripReasoning(raw);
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

export type Stated = "pass" | "fail" | null;

export const statedVerdict = (raw: string): Stated => {
  const output = stripReasoning(raw);
  return reviewMarker(output) ?? inlineVerdict(output);
};

const SAYS_FAIL = /VERDICT: FAIL/;

export function verdictConflict(raw: string, stated: Stated = statedVerdict(raw)): string | null {
  const output = stripReasoning(raw);
  if (stated !== "pass") return null;
  if (SAYS_FAIL.test(output)) return "the reply is recorded as PASS but also says VERDICT: FAIL";
  const rows = blindIssues(output);
  if (rows.length > 0) return "PASS verdict with " + rows.length + " failing item(s), e.g. " + cut(rows[0], 100);
  const critical = parseReviewOutput(output);
  if (critical.verdictRule.length > 0) return "PASS verdict with findings (" + critical.verdictRule.join(", ") + ")";
  return null;
}

export const reviewIssues = (raw: string): string[] => {
  const output = stripReasoning(raw);
  const rows = blindIssues(output);
  return rows.length > 0 ? rows : parseReviewOutput(output).issues;
};
