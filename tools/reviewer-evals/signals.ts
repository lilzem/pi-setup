import { basename } from "node:path";
import type { ReviewRecord } from "./record.ts";
import type { SessionEvent } from "./sources/pi-sessions.ts";

export type MissKind = "later-review" | "fix-commit" | "gate-fail" | "pr-thread" | "design-eval-fail";
export type MissSignal = { kind: MissKind; ts: string; ref: string; detail: string };

export type SignalRecord = Pick<ReviewRecord, "review_id" | "session_id" | "ts" | "repo" | "verdict" | "files" | "issues" | "head_sha" | "source" | "task">;
export type Commit = { sha: string; ts: string; subject: string; files: string[] };
export type PrComment = { id: number; path: string; created_at: string; html_url: string };
export type DesignSummary = { generatedAt: string; results: Array<{ name: string; pass: boolean }> };

export type Env = {
  cwdOf(record: SignalRecord): string | null;
  eventsOf(record: SignalRecord): SessionEvent[];
  commits(cwd: string, since: string, until: string, head: string | null): Commit[];
  prComments: ((cwd: string, repo: string, since: string) => PrComment[]) | null;
  designSummary(phase: string): DesignSummary | null;
};

const DAY_MS = 86_400_000;
const LATER_REVIEW_DAYS = 14;
const FIX_COMMIT_DAYS = 7;
const PR_THREAD_DAYS = 14;
const FIX_SUBJECT = /^(fix|hotfix|revert)(\(|:|!|\s)|^(fix|fixes|fixed)\b/i;
const PHASE_TASK = /^(\S+) blind visual review$/;

type GateMarker = { ref: string; label: string; pattern: RegExp; fileGroup: boolean };

export const GATE_MARKERS: GateMarker[] = [
  {
    ref: "ub-mode-complexity",
    label: "[ub-mode] failed the complexity gate",
    pattern: /\[ub-mode\] (\S+) failed the complexity gate/,
    fileGroup: true,
  },
  {
    ref: "ub-mode-commit-blocked",
    label: "ub-mode commit gate BLOCKED",
    pattern: /ub-mode commit gate BLOCKED/,
    fileGroup: false,
  },
];

const millis = (ts: string) => (ts ? Date.parse(ts) : Number.NaN);

const inWindow = (ts: string, from: string, days: number) => {
  const t = millis(ts);
  const start = millis(from);
  return t > start && t <= start + days * DAY_MS;
};

const normalise = (p: string) => (p.startsWith("./") ? p.slice(2) : p);

export function samePath(a: string, b: string): boolean {
  const x = normalise(a);
  const y = normalise(b);
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

const touches = (paths: string[], files: string[]) => paths.filter((p) => files.some((f) => samePath(p, f)));

const mentions = (text: string, name: string) => text.split(/[^\w.-]+/).includes(name);

export function detectLaterReview(pass: SignalRecord, all: SignalRecord[]): MissSignal[] {
  if (!pass.repo) return [];
  const names = [...new Set(pass.files.map((f) => basename(f)))];
  const signals: MissSignal[] = [];
  for (const later of all) {
    if (later.review_id === pass.review_id || later.verdict !== "fail" || later.repo !== pass.repo) continue;
    if (!inWindow(later.ts, pass.ts, LATER_REVIEW_DAYS)) continue;
    const overlap = touches(later.files, pass.files);
    const issueText = later.issues.join("\n");
    const named = overlap.length > 0 ? [] : names.filter((n) => mentions(issueText, n));
    const detail = [...overlap, ...named];
    if (detail.length > 0) signals.push({ kind: "later-review", ts: later.ts, ref: later.review_id, detail: detail.join(", ") });
  }
  return signals;
}

const byCommitTime = (a: Commit, b: Commit) => a.ts.localeCompare(b.ts);

function afterLanding(pass: SignalRecord, touching: Commit[]): Commit[] {
  return pass.head_sha ? touching : [...touching].sort(byCommitTime).slice(1);
}

export function detectFixCommit(pass: SignalRecord, commits: Commit[]): MissSignal[] {
  const touching = commits.filter((c) => inWindow(c.ts, pass.ts, FIX_COMMIT_DAYS) && touches(c.files, pass.files).length > 0);
  return afterLanding(pass, touching)
    .filter((c) => FIX_SUBJECT.test(c.subject))
    .map((c) => ({ kind: "fix-commit", ts: c.ts, ref: c.sha.slice(0, 7), detail: c.subject }));
}

function gateHits(text: string, files: string[]): Array<{ ref: string; detail: string }> {
  const names = new Set(files.map((f) => basename(f)));
  const hits: Array<{ ref: string; detail: string }> = [];
  for (const marker of GATE_MARKERS) {
    const match = marker.pattern.exec(text);
    if (!match) continue;
    if (!marker.fileGroup) {
      hits.push({ ref: marker.ref, detail: marker.label });
    } else if (names.size === 0 || names.has(match[1])) {
      hits.push({ ref: marker.ref, detail: `${marker.label} ${match[1]}` });
    }
  }
  return hits;
}

export function detectGateFail(pass: SignalRecord, events: SessionEvent[]): MissSignal[] {
  const passAt = millis(pass.ts);
  const seen = new Set<string>();
  const signals: MissSignal[] = [];
  for (const event of events) {
    if (!(millis(event.ts) > passAt)) continue;
    if (event.reviewer) break;
    for (const hit of gateHits(event.text, pass.files)) {
      if (seen.has(hit.detail)) continue;
      seen.add(hit.detail);
      signals.push({ kind: "gate-fail", ts: event.ts, ref: hit.ref, detail: hit.detail });
    }
  }
  return signals;
}

export function detectPrThread(pass: SignalRecord, comments: PrComment[]): MissSignal[] {
  return comments
    .filter((c) => inWindow(c.created_at, pass.ts, PR_THREAD_DAYS) && touches([c.path], pass.files).length > 0)
    .map((c) => ({ kind: "pr-thread", ts: c.created_at, ref: String(c.id), detail: c.path }));
}

export const phaseOf = (pass: Pick<SignalRecord, "source" | "task">): string | null =>
  pass.source === "betterskills-chain" ? (PHASE_TASK.exec(pass.task)?.[1] ?? null) : null;

export function detectDesignEvalFail(pass: SignalRecord, summary: DesignSummary | null): MissSignal[] {
  const phase = phaseOf(pass);
  if (!phase || !summary || !(millis(summary.generatedAt) > millis(pass.ts))) return [];
  const failing = summary.results.filter((r) => !r.pass).map((r) => r.name);
  return failing.length > 0
    ? [{ kind: "design-eval-fail", ts: summary.generatedAt, ref: phase, detail: failing.join(", ") }]
    : [];
}

const byTime = (a: MissSignal, b: MissSignal) =>
  a.ts.localeCompare(b.ts) || a.kind.localeCompare(b.kind) || a.ref.localeCompare(b.ref);

function earliestPassByRepo(records: SignalRecord[]): Map<string, string> {
  const earliest = new Map<string, string>();
  for (const r of records) {
    if (r.verdict !== "pass" || !r.repo) continue;
    const current = earliest.get(r.repo);
    if (current === undefined || r.ts < current) earliest.set(r.repo, r.ts);
  }
  return earliest;
}

const plusDays = (ts: string, days: number) => new Date(millis(ts) + days * DAY_MS).toISOString();

function signalsFor(pass: SignalRecord, records: SignalRecord[], env: Env, prFor: (cwd: string, repo: string) => PrComment[]): MissSignal[] {
  const cwd = env.cwdOf(pass);
  const phase = phaseOf(pass);
  return [
    ...detectLaterReview(pass, records),
    ...(cwd ? detectFixCommit(pass, env.commits(cwd, pass.ts, plusDays(pass.ts, FIX_COMMIT_DAYS), pass.head_sha)) : []),
    ...detectGateFail(pass, env.eventsOf(pass)),
    ...(env.prComments && cwd && pass.repo ? detectPrThread(pass, prFor(cwd, pass.repo)) : []),
    ...detectDesignEvalFail(pass, phase ? env.designSummary(phase) : null),
  ].sort(byTime);
}

export function computeMissSignals(records: SignalRecord[], env: Env): Map<string, MissSignal[]> {
  const since = earliestPassByRepo(records);
  const cache = new Map<string, PrComment[]>();
  const prFor = (cwd: string, repo: string) => {
    if (!cache.has(repo)) cache.set(repo, env.prComments?.(cwd, repo, since.get(repo) ?? "") ?? []);
    return cache.get(repo) ?? [];
  };
  return new Map(
    records.map((r) => [r.review_id, r.verdict === "pass" ? signalsFor(r, records, env, prFor) : []]),
  );
}
