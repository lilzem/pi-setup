import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Rec } from "./analyze.ts";
import { parseJsonl } from "./merge.ts";
import { runAll } from "./suite-evals.ts";
import type { EvalRun } from "./suite-evals.ts";

export const TARGETS = [85, 90];

export type Tally = { passed: number; total: number; rate: number | null };

export const tally = (cases: Array<{ pass: boolean }>): Tally => {
  const passed = cases.filter((c) => c.pass).length;
  return { passed, total: cases.length, rate: cases.length === 0 ? null : passed / cases.length };
};

const pct = (rate: number | null) => (rate === null ? "n/a" : (Math.round(rate * 1000) / 10).toFixed(1) + "%");

export const flipsNeeded = (t: Tally, target: number): number =>
  t.rate === null ? 0 : Math.max(0, Math.ceil((target / 100) * t.total - 1e-9) - t.passed);

const row = (cells: string[]) => "| " + cells.join(" | ") + " |";

export function summarize(runs: EvalRun[]) {
  const per = runs.map((run) => ({ run, tally: tally(run.cases) }));
  const overall = tally(runs.flatMap((r) => r.cases));
  return { per, overall };
}

export function renderSuite(runs: EvalRun[]): string {
  const { per, overall } = summarize(runs);
  const gapHeader = TARGETS.map((t) => "to " + t + "%");
  const gaps = (t: Tally) => TARGETS.map((target) => (t.rate === null ? "n/a" : flipsNeeded(t, target) + " more"));
  const lines = [
    "# Eval suite pass rate",
    "",
    row(["eval", "name", "passed", "total", "pass rate", ...gapHeader]),
    row(["---", "---", "---", "---", "---", ...TARGETS.map(() => "---")]),
    ...per.map(({ run, tally: t }) => row([run.id, run.name, String(t.passed), String(t.total), pct(t.rate), ...gaps(t)])),
    row(["all", "overall", String(overall.passed), String(overall.total), pct(overall.rate), ...gaps(overall)]),
    "",
    "A case passes when the check finds no problem. The gap columns count failing cases that must flip to pass, at the same total.",
  ];
  for (const { run } of per) {
    const failing = run.cases.filter((c) => !c.pass);
    lines.push("", "## " + run.id + " " + run.name + ": " + run.title, "", failing.length === 0 ? "No failing cases." : failing.map((c) => "- " + c.id + " | " + c.label + " | " + c.reason).join("\n"));
  }
  return lines.join("\n") + "\n";
}

export function renderJson(runs: EvalRun[]): string {
  const { per, overall } = summarize(runs);
  const shape = (t: Tally) => ({ passed: t.passed, total: t.total, pass_rate: t.rate, flips_to_85: flipsNeeded(t, 85), flips_to_90: flipsNeeded(t, 90) });
  return JSON.stringify({ overall: shape(overall), evals: per.map(({ run, tally: t }) => ({ id: run.id, name: run.name, ...shape(t), failing: run.cases.filter((c) => !c.pass) })) }, null, 2) + "\n";
}

export function main(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      reviews: { type: "string", default: join(homedir(), ".pi/agent/evals/reviews.jsonl") },
      json: { type: "boolean", default: false },
      out: { type: "string" },
      "min-pass": { type: "string" },
    },
  });
  const records = parseJsonl<Rec>(readFileSync(values.reviews, "utf8"));
  const runs = runAll(records);
  const text = values.json ? renderJson(runs) : renderSuite(runs);
  if (values.out) writeFileSync(values.out, text);
  else process.stdout.write(text);
  const min = values["min-pass"] === undefined ? null : Number(values["min-pass"]);
  const rate = summarize(runs).overall.rate;
  return min !== null && (rate === null || rate * 100 < min) ? 1 : 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
