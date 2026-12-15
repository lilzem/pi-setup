import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { appendLabel, readLabels } from "./labels.ts";
import type { HumanLabel, LabelEntry } from "./labels.ts";
import { parseJsonl } from "./merge.ts";
import type { ReviewRecord } from "./record.ts";

export type LabelReview = ReviewRecord & { miss_signals?: { kind: string; detail: string }[] };
export type Io = { ask(prompt: string): Promise<string | null>; print(text: string): void };
export type GitRunner = (args: string[]) => string | null;
export type Summary = { labeled: number; remaining: number };

const MAX_ISSUES = 15;
const MAX_ISSUE_CHARS = 200;
const KEY_LABELS: Record<string, HumanLabel> = { b: "broken", f: "fine" };

const byTs = (a: LabelReview, b: LabelReview) => a.ts.localeCompare(b.ts) || a.review_id.localeCompare(b.review_id);

const hasSignal = (r: LabelReview) => r.human_edited_after_pass === true || (r.miss_signals ?? []).length > 0;

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function alternate(fails: LabelReview[], passes: LabelReview[]): LabelReview[] {
  const out: LabelReview[] = [];
  const length = Math.max(fails.length, passes.length);
  for (let i = 0; i < length; i++) {
    if (i < fails.length) out.push(fails[i]);
    if (i < passes.length) out.push(passes[i]);
  }
  return out;
}

export function buildQueue(reviews: LabelReview[], labels: Map<string, LabelEntry>, seed: number): LabelReview[] {
  const open = reviews.filter((r) => !labels.has(r.review_id)).sort(byTs);
  const random = seededRandom(seed);
  const rest = open.filter((r) => !hasSignal(r));
  const fails = shuffle(rest.filter((r) => r.verdict === "fail"), random);
  const passes = shuffle(rest.filter((r) => r.verdict === "pass"), random);
  return [...open.filter(hasSignal), ...alternate(fails, passes)];
}

const clip = (text: string) => text.slice(0, MAX_ISSUE_CHARS);

function renderIssues(issues: string[]): string[] {
  const lines = issues.slice(0, MAX_ISSUES).map((issue, i) => `  ${i + 1}. ${clip(issue)}`);
  if (issues.length > MAX_ISSUES) lines.push(`  +${issues.length - MAX_ISSUES} more`);
  return lines;
}

export function renderReview(
  review: LabelReview,
  diffStat: string | null,
  progress: { index: number; total: number },
): string {
  const lines = [
    `[${progress.index}/${progress.total}] ${review.repo ?? "unknown repo"}  ${review.ts}`,
    `loop ${review.loop ?? "?"} | ${review.reviewer_kind} | prompt ${review.reviewer_prompt_version ?? "?"}`,
    `task: ${review.task}`,
    `verdict: ${review.verdict.toUpperCase()} (${review.verdict_rule.join(", ")})`,
    `human_edited_after_pass: ${review.human_edited_after_pass} | signal: ${review.signal}`,
  ];
  const misses = review.miss_signals ?? [];
  if (misses.length > 0) lines.push("miss_signals:", ...misses.map((m) => `  - ${m.kind}: ${m.detail}`));
  lines.push("issues:", ...renderIssues(review.issues));
  if (review.head_sha) lines.push(`${review.base_sha ? `${review.base_sha}..` : ""}${review.head_sha}`);
  if (diffStat) lines.push(diffStat);
  return lines.join("\n");
}

export function findSessionCwd(sessionsDir: string, sessionId: string): string | null {
  if (!existsSync(sessionsDir)) return null;
  for (const sub of readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    const file = readdirSync(join(sessionsDir, sub.name)).find((f) => f.endsWith(`_${sessionId}.jsonl`));
    if (!file) continue;
    const header = readFileSync(join(sessionsDir, sub.name, file), "utf8").split("\n", 1)[0];
    const parsed = JSON.parse(header) as { type?: string; cwd?: string };
    return parsed.type === "session" && parsed.cwd ? parsed.cwd : null;
  }
  return null;
}

function diffArgs(cwd: string, review: LabelReview, stat: boolean): string[] | null {
  if (!review.head_sha) return null;
  const flag = stat ? ["--stat"] : [];
  if (review.base_sha) return ["-C", cwd, "diff", ...flag, `${review.base_sha}..${review.head_sha}`];
  return ["-C", cwd, "show", ...flag, review.head_sha];
}

export const realGit: GitRunner = (args) => {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
};

export type LoopDeps = {
  io: Io;
  labelsPath: string;
  cwdOf: (review: LabelReview) => string | null;
  git: GitRunner;
  now: () => Date;
};

async function askNote(io: Io): Promise<string | null> {
  const note = ((await io.ask("note (one line, enter for none): ")) ?? "").trim();
  return note === "" ? null : note;
}

type Action = "label" | "skip" | "quit";

async function promptAction(review: LabelReview, deps: LoopDeps, showDiff: () => string | null): Promise<Action> {
  const { io } = deps;
  for (;;) {
    const key = ((await io.ask("[b]roken [f]ine [s]kip [o]utput [d]iff [q]uit: ")) ?? "q").trim().toLowerCase();
    if (key in KEY_LABELS) {
      appendLabel(deps.labelsPath, review.review_id, KEY_LABELS[key], await askNote(io), deps.now());
      return "label";
    }
    if (key === "s") return "skip";
    if (key === "q") return "quit";
    if (key === "o") io.print(review.output);
    if (key === "d") io.print(showDiff() ?? "no diff available");
  }
}

export async function runLoop(queue: LabelReview[], deps: LoopDeps): Promise<Summary> {
  let labeled = 0;
  for (const [position, review] of queue.entries()) {
    const cwd = deps.cwdOf(review);
    const run = (stat: boolean) => {
      const args = cwd ? diffArgs(cwd, review, stat) : null;
      return args ? deps.git(args) : null;
    };
    deps.io.print(renderReview(review, run(true), { index: position + 1, total: queue.length }));
    const action = await promptAction(review, deps, () => run(false));
    if (action === "label") labeled++;
    if (action === "quit") break;
  }
  const summary = { labeled, remaining: queue.length - labeled };
  deps.io.print(`labeled this session: ${summary.labeled}, remaining: ${summary.remaining}`);
  return summary;
}

const AGENT_DIR = join(homedir(), ".pi", "agent");

export async function main(argv: string[], deps: { io: Io; git: GitRunner }): Promise<Summary> {
  const { values } = parseArgs({
    args: argv,
    options: {
      reviews: { type: "string", default: join(AGENT_DIR, "evals", "reviews.jsonl") },
      labels: { type: "string", default: join(AGENT_DIR, "evals", "labels.jsonl") },
      sessions: { type: "string", default: join(AGENT_DIR, "sessions") },
      seed: { type: "string", default: "1" },
      repo: { type: "string" },
      "only-pass": { type: "boolean", default: false },
      "only-fail": { type: "boolean", default: false },
    },
  });
  const reviews = existsSync(values.reviews) ? parseJsonl<LabelReview>(readFileSync(values.reviews, "utf8")) : [];
  const wanted = reviews
    .filter((r) => !values["only-pass"] || r.verdict === "pass")
    .filter((r) => !values["only-fail"] || r.verdict === "fail")
    .filter((r) => values.repo === undefined || r.repo === values.repo);
  const queue = buildQueue(wanted, readLabels(values.labels), Number(values.seed));
  const cwdOf = (r: LabelReview) => (r.session_id ? findSessionCwd(values.sessions, r.session_id) : null);
  return runLoop(queue, { io: deps.io, labelsPath: values.labels, cwdOf, git: deps.git, now: () => new Date() });
}

if (import.meta.main) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const io: Io = {
    ask: (prompt) => rl.question(prompt).catch(() => null),
    print: (text) => console.log(text),
  };
  await main(process.argv.slice(2), { io, git: realGit });
  rl.close();
}
