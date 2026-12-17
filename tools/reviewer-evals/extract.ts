import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { readLabels } from "./labels.ts";
import { mergeRecords, parseJsonl, serializeJsonl } from "./merge.ts";
import { buildEvalDirRecord, buildDesignEvalRecord, buildPiRecord, makeContext } from "./record.ts";
import type { Context, GitPort, ReviewRecord } from "./record.ts";
import { readEvalDirReviews, readDesignEvalRuns } from "./sources/eval-dir.ts";
import type { EvalDirReview } from "./sources/eval-dir.ts";
import { scanSession, sessionEvents, TOP_LEVEL_CALL_ID } from "./sources/pi-sessions.ts";
import type { PiReview, SessionEvent, SessionScan } from "./sources/pi-sessions.ts";
import { parseRunLog, runLogKey } from "./sources/run-log.ts";
import type { RunLogEntry } from "./sources/run-log.ts";
import { commandRunner, fetchPrComments, gitCommits, readDesignSummary } from "./signal-io.ts";
import type { Runner } from "./signal-io.ts";
import { computeMissSignals } from "./signals.ts";
import type { Env } from "./signals.ts";

const REVIEWER_PROMPT = "home/.pi/agent/agents/reviewer.md";

const runGit = (args: string[]): string | null => {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
};

const runGitRaw = (args: string[]): Buffer | null => {
  try {
    return execFileSync("git", args, { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return null;
  }
};

export const realGit: GitPort = {
  remoteUrl: (cwd) => runGit(["-C", cwd, "remote", "get-url", "origin"]),
  reviewerCommitBefore: (piSetup, ts) =>
    runGit(["-C", piSetup, "log", "-1", `--before=${ts}`, "--format=%h", "--", REVIEWER_PROMPT]),
  reviewerPromptAt: (piSetup, commit) => runGitRaw(["-C", piSetup, "show", `${commit}:${REVIEWER_PROMPT}`]),
};

const realGh = commandRunner("gh");
const realGitLog = commandRunner("git");

type Options = {
  out: string;
  sessions: string;
  runlog: string;
  evalDir: string | null;
  piSetup: string;
  labels: string;
  withPr: boolean;
  evalRepo: string | null;
};

type Deps = { git?: GitPort; gitLog?: Runner; gh?: Runner };

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string", default: join(homedir(), ".pi/agent/evals/reviews.jsonl") },
      sessions: { type: "string", default: join(homedir(), ".pi/agent/sessions") },
      runlog: { type: "string", default: join(homedir(), ".pi/agent/evals/subagent-runs.jsonl") },
      "eval-dir": { type: "string" },
      "pi-setup": { type: "string", default: join(homedir(), "pi-setup") },
      labels: { type: "string", default: join(homedir(), ".pi/agent/evals/labels.jsonl") },
      "with-pr": { type: "boolean", default: false },
      "eval-repo": { type: "string" },
    },
  });
  return {
    out: values.out,
    sessions: values.sessions,
    runlog: values.runlog,
    evalDir: values["eval-dir"] ?? process.env.PI_EVAL_DIR ?? null,
    piSetup: values["pi-setup"],
    labels: values.labels,
    withPr: values["with-pr"],
    evalRepo: values["eval-repo"] ?? process.env.PI_EVAL_REPO ?? null,
  };
}

function sessionFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const sub of readdirSync(dir, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    for (const file of readdirSync(join(dir, sub.name))) {
      if (file.endsWith(".jsonl")) files.push(join(dir, sub.name, file));
    }
  }
  return files.sort();
}

function scanAll(dir: string) {
  const reviews: PiReview[] = [];
  const named = new Map<string, SessionScan>();
  const events = new Map<string, SessionEvent[]>();
  for (const file of sessionFiles(dir)) {
    const text = readFileSync(file, "utf8");
    const scan = scanSession(text);
    events.set(scan.id, sessionEvents(text));
    reviews.push(...scan.reviews);
    if (scan.name) named.set(scan.name, { ...scan, reviews: [] });
  }
  return { reviews, named, events };
}

function readRunLog(path: string): { logs: Map<string, RunLogEntry>; unparsable: number } {
  const { entries, unparsable } = existsSync(path)
    ? parseRunLog(readFileSync(path, "utf8"))
    : { entries: [], unparsable: 0 };
  return { logs: new Map(entries.map((e) => [runLogKey(e), e])), unparsable };
}

const reviewFromLog = (log: RunLogEntry): PiReview => ({
  sessionId: log.sessionId,
  cwd: log.cwd ?? "",
  toolCallId: log.toolCallId,
  index: log.index,
  ts: log.ts ?? "",
  task: log.task,
  output: log.output,
  model: log.model,
  costUsd: log.costUsd,
  loop: null,
  after: null,
});

type Collected = {
  records: ReviewRecord[];
  unparsable: number;
  cwds: Map<string, string>;
  events: Map<string, SessionEvent[]>;
};

type Collector = { records: ReviewRecord[]; cwds: Map<string, string> };

function addRecord(into: Collector, record: ReviewRecord, cwd: string | null | undefined): void {
  into.records.push(record);
  if (cwd) into.cwds.set(record.review_id, cwd);
}

function addPiRecords(into: Collector, reviews: PiReview[], logs: Map<string, RunLogEntry>, ctx: Context): void {
  const matched = new Set<string>();
  for (const review of reviews) {
    const key = runLogKey(review);
    if (logs.has(key)) matched.add(key);
    addRecord(into, buildPiRecord(review, logs.get(key) ?? null, ctx), review.cwd);
  }
  for (const [key, log] of logs) {
    if (!matched.has(key)) addRecord(into, buildPiRecord(reviewFromLog(log), log, ctx), log.cwd);
  }
}

type EvalDirMatch = EvalDirReview & { session: SessionScan | null };

// A chain names a review session "<phase>-rv<N>", optionally behind its own prefix ("app-E1-rv2").
export function sessionFor<T>(named: Map<string, T>, phase: string, n: number): T | null {
  const key = `${phase}-rv${n}`;
  const exact = named.get(key);
  if (exact) return exact;
  const prefixed = [...named.keys()].filter((name) => name.endsWith(`-${key}`)).sort();
  return prefixed.length > 0 ? (named.get(prefixed[0]) ?? null) : null;
}

function matchEvalDir(evalDir: string | null, named: Map<string, SessionScan>): EvalDirMatch[] {
  if (!evalDir) return [];
  return readEvalDirReviews(evalDir).map((review) => ({ ...review, session: sessionFor(named, review.phase, review.n) }));
}

function addEvalDirRecords(into: Collector, matches: EvalDirMatch[], ctx: Context, defaultRepo: string | null): void {
  for (const { session, ...review } of matches) {
    addRecord(into, buildEvalDirRecord({ ...review, session, defaultRepo }, ctx), session?.cwd);
  }
}

function addDesignEvalRecords(into: Collector, evalDir: string | null, defaultRepo: string | null): void {
  if (!evalDir) return;
  for (const run of readDesignEvalRuns(evalDir)) addRecord(into, buildDesignEvalRecord({ ...run, defaultRepo }), null);
}

function collect(options: Options, git: GitPort): Collected {
  const ctx = makeContext(git, options.piSetup);
  const { reviews: scanned, named, events } = scanAll(options.sessions);
  const matches = matchEvalDir(options.evalDir, named);
  const covered = new Set(matches.flatMap((m) => (m.session ? [m.session.id] : [])));
  const reviews = scanned.filter((r) => r.toolCallId !== TOP_LEVEL_CALL_ID || !covered.has(r.sessionId));
  const { logs, unparsable } = readRunLog(options.runlog);
  const into: Collector = { records: [], cwds: new Map() };
  addPiRecords(into, reviews, logs, ctx);
  addEvalDirRecords(into, matches, ctx, options.evalRepo);
  addDesignEvalRecords(into, options.evalDir, options.evalRepo);
  return { ...into, unparsable, events };
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

function tally(values: Array<string | null>): string[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => `  ${k}: ${n}`);
}

export function summarize(records: ReviewRecord[]): string {
  const edited = (v: boolean | null) => records.filter((r) => r.human_edited_after_pass === v).length;
  return [
    `total: ${records.length}`,
    "by source:", ...tally(records.map((r) => r.source)),
    "by verdict:", ...tally(records.map((r) => r.verdict)),
    "by repo:", ...tally(records.map((r) => r.repo)),
    `human_edited_after_pass: true=${edited(true)} false=${edited(false)} null=${edited(null)}`,
  ].join("\n");
}

export function applyLabels(records: ReviewRecord[], labels: ReturnType<typeof readLabels>): ReviewRecord[] {
  return records.map((record) => {
    const label = labels.get(record.review_id);
    return label ? { ...record, human_label: label.human_label, human_note: label.human_note } : record;
  });
}

function signalEnv(collected: Collected, options: Options, git: GitPort, deps: Deps): Env {
  const gitLog = deps.gitLog ?? realGitLog;
  const gh = deps.gh ?? realGh;
  return {
    cwdOf: (r) => collected.cwds.get(r.review_id) ?? null,
    eventsOf: (r) => collected.events.get(r.session_id ?? "") ?? [],
    commits: (cwd, since, until, head) => gitCommits(gitLog, cwd, since, until, head),
    prComments: options.withPr ? (cwd, repo, since) => fetchPrComments(gh, git.remoteUrl, cwd, repo, since) : null,
    designSummary: (phase) => (options.evalDir ? readDesignSummary(options.evalDir, phase) : null),
  };
}

export function main(argv: string[], deps: Deps = {}): string {
  const options = parseOptions(argv);
  const git = deps.git ?? realGit;
  const collected = collect(options, git);
  const existing = existsSync(options.out) ? parseJsonl<ReviewRecord>(readFileSync(options.out, "utf8")) : [];
  const labelled = applyLabels(mergeRecords(existing, collected.records), readLabels(options.labels));
  const signals = computeMissSignals(labelled, signalEnv(collected, options, git, deps));
  const merged = labelled.map((r) => ({ ...r, miss_signals: signals.get(r.review_id) ?? [] }));
  const unparsable = collected.unparsable;
  writeAtomic(options.out, serializeJsonl(merged));
  const summary = summarize(merged);
  return unparsable > 0 ? `${summary}\nrun-log: ${unparsable} unparsable lines skipped` : summary;
}

if (import.meta.main) console.log(main(process.argv.slice(2)));
