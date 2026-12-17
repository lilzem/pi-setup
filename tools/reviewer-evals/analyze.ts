import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { findCandidates } from "./candidates.ts";
import { parseJsonl } from "./merge.ts";
import type { ReviewRecord } from "./record.ts";
import { loadRegistries, registryPaths } from "./registry.ts";
import type { Registry } from "./registry.ts";

export type Rec = Omit<ReviewRecord, "miss_signals"> & { miss_signals?: unknown[] };
export type Category = { id: string; label: string; patterns: string[] };
export type CategoryFile = { status: string; rule?: string; categories: Category[] };
export type Interval = { low: number; high: number };

const KINDS = ["claim-check", "blind", "design-eval"] as const;
const MIN_LABELED = 20;
const SNIPPET = 100;
const Z = 1.96;

export function wilson(successes: number, total: number): Interval | null {
  if (total === 0) return null;
  const p = successes / total;
  const z2 = Z * Z;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const half = (Z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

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

const pct = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const ratio = (num: number, den: number) => (den === 0 ? null : num / den);
const num = (value: number | null, digits = 2) => (value === null ? "n/a" : value.toFixed(digits));
const mean = (values: number[]) => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);
const cell = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
const snippet = (text: string) => cell(text).slice(0, SNIPPET);
const withInterval = (successes: number, total: number) => {
  const interval = wilson(successes, total);
  if (!interval) return "n/a";
  return `${pct(successes / total)} [${pct(interval.low)}, ${pct(interval.high)}] (${successes}/${total})`;
};
const table = (header: string[], rows: string[][]) =>
  [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

const isLabeled = (r: Rec) => (r.human_label === "broken" || r.human_label === "fine") && (r.verdict === "pass" || r.verdict === "fail");
const ofKind = (records: Rec[], kind: string) => records.filter((r) => r.reviewer_kind === kind);
const perKind = (records: Rec[], render: (rs: Rec[], kind: string) => string): string =>
  KINDS.map((kind) => `### ${kind}\n\n${render(ofKind(records, kind), kind)}`).join("\n\n");
const countBy = (records: Rec[], key: (r: Rec) => string) => {
  const counts = new Map<string, number>();
  for (const r of records) counts.set(key(r), (counts.get(key(r)) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

export const definitions = (): string =>
  [
    "# Reviewer evaluation report",
    "",
    "## Definitions",
    "",
    "- Positive = the work is broken.",
    "- Reviewer verdict fail = predicted positive.",
    "- TPR = TP/(TP+FN) = share of broken work the reviewer failed.",
    "- TNR = TN/(TN+FP) = share of fine work the reviewer passed.",
    "- Only labeled records count for the matrix.",
    "- Intervals are Wilson 95% intervals.",
  ].join("\n");

export function coverage(records: Rec[]): string {
  const labeled = records.filter(isLabeled).length;
  const sourceRows = countBy(records, (r) => `${r.source} / ${r.reviewer_kind}`).map(([k, n]) => [k, String(n)]);
  const repoRows = countBy(records, (r) => r.repo ?? "(none)").map(([k, n]) => [k, String(n)]);
  return [
    "## 1. Coverage",
    "",
    `- Total records: ${records.length}`,
    `- Labeled records: ${labeled}`,
    "",
    table(["source / reviewer_kind", "records"], sourceRows),
    "",
    table(["repo", "records"], repoRows),
  ].join("\n");
}

type Matrix = { tp: number; fn: number; fp: number; tn: number };

const matrixOf = (records: Rec[]): Matrix => {
  const m = { tp: 0, fn: 0, fp: 0, tn: 0 };
  for (const r of records.filter(isLabeled)) {
    if (r.human_label === "broken") r.verdict === "fail" ? m.tp++ : m.fn++;
    else r.verdict === "fail" ? m.fp++ : m.tn++;
  }
  return m;
};

const caseList = (title: string, records: Rec[]) =>
  records.length === 0
    ? `${title}: none`
    : [
        `${title}:`,
        "",
        ...records.map(
          (r) =>
            `- ${r.review_id} | ${r.repo ?? "(none)"} | ${r.ts} | ${snippet(r.task)} | note: ${snippet(r.human_note ?? "")} | issues: ${
              r.issues.slice(0, 2).map(snippet).join(" ;; ") || "none"
            }`,
        ),
      ].join("\n");

function matrixFor(records: Rec[]): string {
  const m = matrixOf(records);
  const labeled = m.tp + m.fn + m.fp + m.tn;
  const lines = [
    table(["", "human: broken", "human: fine"], [["verdict fail", String(m.tp), String(m.fp)], ["verdict pass", String(m.fn), String(m.tn)]]),
    "",
    `- TPR: ${withInterval(m.tp, m.tp + m.fn)}`,
    `- TNR: ${withInterval(m.tn, m.tn + m.fp)}`,
    `- Precision: ${withInterval(m.tp, m.tp + m.fp)}`,
    "",
    caseList("Misses (pass + broken)", records.filter((r) => isLabeled(r) && r.verdict === "pass" && r.human_label === "broken")),
    "",
    caseList("False alarms (fail + fine)", records.filter((r) => isLabeled(r) && r.verdict === "fail" && r.human_label === "fine")),
  ];
  if (labeled < MIN_LABELED) lines.unshift(`WARNING: only ${labeled} labeled records (fewer than ${MIN_LABELED}). Treat the numbers as anecdotes.`, "");
  return lines.join("\n");
}

export const confusion = (records: Rec[]): string => `## 2. Confusion matrix\n\n${perKind(records, matrixFor)}`;

export function loadCategories(path: string): CategoryFile | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as CategoryFile) : null;
}

const allIssues = (records: Rec[]) => records.flatMap((r) => r.issues.map((text) => ({ text, repo: r.repo ?? "(none)", kind: r.reviewer_kind })));

export function categorize(text: string, categories: Category[]): string | null {
  for (const c of categories) if (c.patterns.some((p) => new RegExp(p, "i").test(text))) return c.id;
  return null;
}

function proposal(records: Rec[], file: CategoryFile | null): string {
  const categories = file?.categories ?? [];
  const buckets = new Map<string, string[]>(categories.map((c) => [c.id, []]));
  const uncategorized: string[] = [];
  for (const issue of allIssues(records)) {
    const id = categorize(issue.text, categories);
    if (id === null) uncategorized.push(issue.text);
    else buckets.get(id)?.push(issue.text);
  }
  const examples = (texts: string[], n: number) => texts.slice(0, n).map((t) => `  - ${snippet(t)}`);
  const lines = [file ? "Status: proposed. Counts are not results." : "Categories file is missing. Nothing is proposed.", ""];
  for (const c of categories) {
    const texts = buckets.get(c.id) ?? [];
    lines.push(`- ${c.id} (${c.label}): would match ${texts.length} issues`, ...examples(texts, 3));
  }
  lines.push(`- uncategorized: ${uncategorized.length} issues`, ...examples(uncategorized, 5));
  lines.push("", "Review the categories file and save it as categories.json with \"status\": \"approved\".");
  return lines.join("\n");
}

function approvedFor(records: Rec[], categories: Category[]): string {
  const issues = allIssues(records);
  const repos = [...new Set(issues.map((i) => i.repo))].sort();
  const ids = [...categories.map((c) => c.id), "uncategorized"];
  const rows = ids.map((id) => {
    const mine = issues.filter((i) => (categorize(i.text, categories) ?? "uncategorized") === id);
    return [id, String(mine.length), ...repos.map((repo) => String(mine.filter((i) => i.repo === repo).length))];
  });
  return table(["category", "overall", ...repos], rows);
}

export function issueCategories(records: Rec[], file: CategoryFile | null): string {
  const head = "## 3. Issue categories\n\n";
  if (!file || file.status !== "approved") return head + proposal(records, file);
  return head + perKind(records, (rs) => approvedFor(rs, file.categories));
}

export type Task = { repo: string; kind: string; rounds: Rec[] };

const phaseOf = (r: Rec) => r.task.replace(/ (blind visual review|design eval)$/, "");

const isBetterskills = (r: Rec) => r.source === "betterskills-chain" || r.source === "betterskills-design-eval";
const evalTask = (r: Rec) => (r.reviewer_kind === "design-eval" ? phaseOf(r).replace(/-r\d+$/, "") : phaseOf(r));
const taskKey = (r: Rec) => (isBetterskills(r) ? `bs|${r.reviewer_kind}|${evalTask(r)}` : `${r.reviewer_kind}|${r.session_id}`);
const byTime = (a: Rec, b: Rec) => a.ts.localeCompare(b.ts) || (a.loop ?? 0) - (b.loop ?? 0);

export function groupTasks(records: Rec[]): Task[] {
  const tasks: Task[] = [];
  const open = new Map<string, Task>();
  for (const r of [...records].sort(byTime)) {
    let task = open.get(taskKey(r));
    if (!task || (!isBetterskills(r) && r.loop === 1)) {
      task = { repo: r.repo ?? "(none)", kind: r.reviewer_kind, rounds: [] };
      open.set(taskKey(r), task);
      tasks.push(task);
    }
    task.rounds.push(r);
  }
  return tasks;
}

const firstTryPass = (tasks: Task[]) => ratio(tasks.filter((t) => t.rounds[0].verdict === "pass").length, tasks.length);
const taskCost = (t: Task) => {
  const costs = t.rounds.map((r) => r.cost_usd).filter((c): c is number => typeof c === "number");
  return costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0);
};
const meanCost = (tasks: Task[]) => mean(tasks.map(taskCost).filter((c): c is number => c !== null));

function effortFor(records: Rec[]): string {
  const tasks = groupTasks(records);
  const repos = [...new Set(tasks.map((t) => t.repo))].sort();
  const rows = repos.map((repo) => {
    const mine = tasks.filter((t) => t.repo === repo);
    const cost = meanCost(mine);
    return [repo, String(mine.length), num(mean(mine.map((t) => t.rounds.length))), pct(firstTryPass(mine)), cost === null ? "n/a" : `$${cost.toFixed(2)}`];
  });
  return table(["repo", "tasks", "mean rounds", "first-try pass rate", "mean reviewer cost per task"], rows);
}

export const effort = (records: Rec[]): string => `## 4. Effort per repo\n\n${perKind(records, effortFor)}`;

const refOf = (text: string) => text.match(/([\w./@-]+\.\w+:\d+)/)?.[1] ?? null;

export const isRepeat = (issue: string, earlier: string[]): boolean => {
  const ref = refOf(issue);
  return earlier.some((e) => (ref !== null && refOf(e) === ref) || jaccard(issue, e) >= 0.6);
};

type RepeatCount = { total: number; repeats: number };

function repeatsIn(task: Task): RepeatCount {
  const seen: string[] = [];
  const count = { total: 0, repeats: 0 };
  task.rounds.forEach((round, index) => {
    if (index > 0)
      for (const issue of round.issues) {
        count.total++;
        if (isRepeat(issue, seen)) count.repeats++;
      }
    seen.push(...round.issues);
  });
  return count;
}

function repeatTable(tasks: Task[], minRounds: number): string {
  const eligible = tasks.filter((t) => t.rounds.length >= minRounds);
  if (eligible.length === 0) return `No task has ${minRounds}+ rounds.`;
  const counts = eligible.map(repeatsIn);
  const rows = eligible.map((t, i) => [
    t.repo,
    cell(t.rounds[0].task).slice(0, 60),
    String(t.rounds.length),
    String(counts[i].total),
    String(counts[i].repeats),
    pct(ratio(counts[i].repeats, counts[i].total)),
  ]);
  const total = counts.reduce((a, c) => a + c.total, 0);
  const repeats = counts.reduce((a, c) => a + c.repeats, 0);
  return [
    table(["repo", "task", "rounds", "later-round issues", "repeats", "repeat share"], rows),
    "",
    `Overall repeat share: ${pct(ratio(repeats, total))} (${repeats}/${total})`,
  ].join("\n");
}

function repeatFor(records: Rec[]): string {
  const tasks = groupTasks(records);
  if (tasks.some((t) => t.rounds.length >= 3)) return repeatTable(tasks, 3);
  return [
    "No task has 3+ rounds.",
    "",
    "Fallback, tasks with 2+ rounds (not the 3+ analysis):",
    "",
    repeatTable(tasks, 2),
  ].join("\n");
}

export const repeats = (records: Rec[]): string =>
  `## 5. Repeat analysis\n\nRepeat = token Jaccard >= 0.6 with an earlier-round issue in the same task, or the same path:line reference.\n\n${perKind(records, repeatFor)}`;

const signalKind = (signal: unknown): string => {
  if (typeof signal === "string") return signal;
  const kind = (signal as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" ? kind : "unknown";
};

const hasSignals = (r: Rec) => (r.miss_signals ?? []).length > 0;

function missSignalsFor(records: Rec[]): string {
  const passes = records.filter((r) => r.verdict === "pass");
  const kinds = countBy(
    passes.flatMap((r) => (r.miss_signals ?? []).map((s) => ({ ...r, task: signalKind(s) }))),
    (r) => r.task,
  );
  const labeled = passes.filter(isLabeled);
  const rows = [true, false].map((present) => {
    const group = labeled.filter((r) => hasSignals(r) === present);
    return [
      present ? "miss_signals present" : "miss_signals absent",
      String(group.filter((r) => r.human_label === "broken").length),
      String(group.filter((r) => r.human_label === "fine").length),
    ];
  });
  return [
    `Passes with any miss_signal: ${passes.filter(hasSignals).length} of ${passes.length}`,
    "",
    kinds.length === 0 ? "No miss_signals by kind." : table(["miss_signal kind", "count"], kinds.map(([k, n]) => [k, String(n)])),
    "",
    "Labeled passes:",
    "",
    table(["", "human: broken", "human: fine"], rows),
  ].join("\n");
}

export const missSignals = (records: Rec[]): string => `## 6. Miss signals\n\n${perKind(records, missSignalsFor)}`;

type VersionStats = {
  version: string;
  first: string;
  n: number;
  labeled: number;
  metrics: Record<"fail rate" | "TPR" | "TNR", [number, number]>;
  tasks: Task[];
};

function versionStats(records: Rec[]): VersionStats[] {
  const versions = [...new Set(records.map((r) => r.reviewer_prompt_version ?? "(none)"))];
  return versions
    .map((version) => {
      const mine = records.filter((r) => (r.reviewer_prompt_version ?? "(none)") === version);
      const m = matrixOf(mine);
      return {
        version,
        first: mine.map((r) => r.ts).sort()[0],
        n: mine.length,
        labeled: m.tp + m.fn + m.fp + m.tn,
        metrics: {
          "fail rate": [mine.filter((r) => r.verdict === "fail").length, mine.length] as [number, number],
          TPR: [m.tp, m.tp + m.fn] as [number, number],
          TNR: [m.tn, m.tn + m.fp] as [number, number],
        },
        tasks: groupTasks(mine),
      };
    })
    .sort((a, b) => a.first.localeCompare(b.first));
}

const overlaps = (a: Interval | null, b: Interval | null) => a !== null && b !== null && a.low <= b.high && b.low <= a.high;

function versionsFor(records: Rec[]): string {
  const stats = versionStats(records);
  if (stats.length === 0) return "No records.";
  const rows = stats.map((s) => [
    s.version,
    String(s.n),
    String(s.labeled),
    withInterval(...s.metrics["fail rate"]),
    withInterval(...s.metrics.TPR),
    withInterval(...s.metrics.TNR),
    pct(firstTryPass(s.tasks)),
    num(mean(s.tasks.map((t) => t.rounds.length))),
  ]);
  const warnings: string[] = [];
  for (const s of stats) if (s.labeled < MIN_LABELED) warnings.push(`- ${s.version}: sample too small (${s.labeled} labeled)`);
  stats.slice(1).forEach((s, i) => {
    const previous = stats[i];
    for (const metric of ["fail rate", "TPR", "TNR"] as const)
      if (overlaps(wilson(...previous.metrics[metric]), wilson(...s.metrics[metric])))
        warnings.push(`- ${previous.version} vs ${s.version} (${metric}): difference not significant`);
  });
  return [
    table(["prompt version", "n", "labeled n", "fail rate", "TPR", "TNR", "first-try pass rate", "mean rounds"], rows),
    "",
    ...(warnings.length === 0 ? ["No warnings."] : warnings),
  ].join("\n");
}

export const versions = (records: Rec[]): string => `## 7. By reviewer_prompt_version\n\n${perKind(records, versionsFor)}`;

const TOP_CANDIDATES = 5;

export function targetCandidates(records: Rec[], registries: Registry[]): string {
  const { candidates } = findCandidates(records, registries, {});
  const lines = candidates
    .slice(0, TOP_CANDIDATES)
    .map((c) => `- ${c.id} | ${c.repos.join(", ")} | ${c.area ?? "-"} | ${c.reviews} reviews | ${c.repeats} repeats | score ${c.score} | ${c.checkType}`);
  return [
    "## 8. Target candidates",
    "",
    ...(lines.length === 0 ? ["No candidates."] : lines),
    "",
    "Run candidates.ts for the full list, build briefs, registry coverage, and rule effect.",
  ].join("\n");
}

export function report(records: Rec[], categories: CategoryFile | null, registries: Registry[] = []): string {
  return [
    definitions(),
    coverage(records),
    confusion(records),
    issueCategories(records, categories),
    effort(records),
    repeats(records),
    missSignals(records),
    versions(records),
    targetCandidates(records, registries),
  ].join("\n\n") + "\n";
}

export function main(argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      reviews: { type: "string", default: join(homedir(), ".pi/agent/evals/reviews.jsonl") },
      categories: { type: "string", default: "tools/reviewer-evals/categories.json" },
      registry: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
    },
  });
  const records = parseJsonl<Rec>(readFileSync(values.reviews, "utf8"));
  const text = report(records, loadCategories(values.categories), loadRegistries(registryPaths(values.registry)));
  if (values.out) writeFileSync(values.out, text);
  else process.stdout.write(text);
}

if (import.meta.main) main(process.argv.slice(2));
