import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";
import { blindIssues, firstLine, parseEvalDirReview, parseDesignEvalSummary, parseReviewOutput, repoFromRemote } from "./parse.ts";
import { providerOf, stripReasoning } from "./message-text.ts";
import type { DesignEvalResult, ReviewParse, Verdict } from "./parse.ts";
import { isBlindPrompt } from "./review-checks.ts";
import { inlineVerdict, reviewMarker } from "./review-detect.ts";
import type { AfterEvent, PiReview, SessionScan } from "./sources/pi-sessions.ts";
import { TOP_LEVEL_CALL_ID } from "./sources/pi-sessions.ts";
import type { RunLogEntry } from "./sources/run-log.ts";
import type { MissSignal } from "./signals.ts";

export type GitPort = {
  remoteUrl(cwd: string): string | null;
  reviewerCommitBefore(piSetup: string, ts: string): string | null;
  reviewerPromptAt(piSetup: string, commit: string): Buffer | string | null;
};

export type ReviewRecord = {
  review_id: string;
  source: "pi-subagent" | "pi-session" | "eval-dir-review" | "eval-dir-design-eval";
  reviewer_kind: "claim-check" | "blind" | "design-eval";
  session_id: string | null;
  ts: string;
  repo: string | null;
  task: string;
  reviewer_model: string | null;
  reviewer_provider: string | null;
  reviewer_prompt_version: string | null;
  reviewer_prompt_commit: string | null;
  verdict: Verdict;
  verdict_rule: string[];
  issues: string[];
  loop: number | null;
  human_edited_after_pass: boolean | null;
  signal: string | null;
  head_sha: string | null;
  base_sha: string | null;
  files: string[];
  cost_usd: number | null;
  duration_ms: number | null;
  output: string;
  human_label: string | null;
  human_note: string | null;
  miss_signals: MissSignal[];
};

export type Context = {
  repoOf(cwd: string): string | null;
  promptAt(ts: string): PromptIdentity | null;
};

export type PromptIdentity = { version: string; commit: string | null };

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

const contentVersion = (content: string | Buffer) => `sha:${sha256(content).slice(0, 8)}`;

export const piReviewId = (sessionId: string, toolCallId: string, index: number) =>
  sha256(`${sessionId}|${toolCallId}|${index}`).slice(0, 16);

export const evalDirReviewId = (phase: string, n: number) => sha256(`bs|${phase}|${n}`).slice(0, 16);

export const evalDirDesignEvalId = (phase: string) => sha256(`bs-design-eval|${phase}`).slice(0, 16);

export { isBlindPrompt };

export function makeContext(git: GitPort, piSetup: string): Context {
  const repos = new Map<string, string | null>();
  const prompts = new Map<string, string | null>();
  return {
    repoOf(cwd) {
      if (!cwd) return null;
      if (!repos.has(cwd)) repos.set(cwd, repoFromRemote(git.remoteUrl(cwd)) ?? basename(cwd));
      return repos.get(cwd) ?? null;
    },
    promptAt(ts) {
      const commit = git.reviewerCommitBefore(piSetup, ts);
      if (!commit) return null;
      if (!prompts.has(commit)) {
        const content = git.reviewerPromptAt(piSetup, commit);
        prompts.set(commit, content === null ? null : contentVersion(content));
      }
      const version = prompts.get(commit);
      return version ? { version, commit } : null;
    },
  };
}

export function assessHumanEdit(
  after: AfterEvent[],
  files: string[],
  cwd: string,
): { value: boolean | null; signal: string } {
  if (after.length === 0) return { value: null, signal: "no activity after pass in session" };
  const reviewed = new Set(files.map((f) => resolve(cwd, f)));
  let userSeen = false;
  for (const event of after) {
    if (event.kind === "user") userSeen = true;
    if (event.kind === "edit" && userSeen && (reviewed.size === 0 || reviewed.has(resolve(cwd, event.path)))) {
      return { value: true, signal: `user-msg then edit ${event.path}` };
    }
  }
  return { value: false, signal: "activity, no edit to reviewed files" };
}

function humanEditFor(verdict: Verdict, review: PiReview, files: string[]) {
  if (verdict !== "pass") return { value: null, signal: "not a pass" };
  if (review.after === null) return { value: null, signal: "session not available" };
  return assessHumanEdit(review.after, files, review.cwd);
}

function withRunLog(review: PiReview, log: RunLogEntry | null): PiReview {
  if (!log) return review;
  return {
    ...review,
    output: log.output || review.output,
    model: log.model ?? review.model,
    costUsd: log.costUsd ?? review.costUsd,
  };
}

function promptIdentityFor(review: PiReview, log: RunLogEntry | null, ctx: Context): PromptIdentity | null {
  if (log?.agentSha256) return { version: `sha:${log.agentSha256.slice(0, 8)}`, commit: null };
  if (isTopLevel(review)) return { version: contentVersion(review.task), commit: null };
  return ctx.promptAt(review.ts);
}

const isTopLevel = (review: PiReview) => review.toolCallId === TOP_LEVEL_CALL_ID;

const sourceOf = (review: PiReview): ReviewRecord["source"] => (isTopLevel(review) ? "pi-session" : "pi-subagent");

function withMarker(parsed: ReviewParse, output: string, blind: boolean): ReviewParse {
  const marker = reviewMarker(output);
  if (marker) return { ...parsed, verdict: marker, verdictRule: [`marker-line:${marker}`] };
  const inline = blind ? inlineVerdict(output) : null;
  return inline ? { ...parsed, verdict: inline, verdictRule: [`inline-verdict:${inline}`] } : parsed;
}

export function buildPiRecord(raw: PiReview, log: RunLogEntry | null, ctx: Context): ReviewRecord {
  const logged = withRunLog(raw, log);
  const review = { ...logged, output: stripReasoning(logged.output) };
  const blind = isBlindPrompt(review.task);
  const marked = withMarker(parseReviewOutput(review.output), review.output, blind);
  const parsed = blind && marked.issues.length === 0 ? { ...marked, issues: blindIssues(review.output) } : marked;
  const edit = humanEditFor(parsed.verdict, review, parsed.files);
  const prompt = promptIdentityFor(review, log, ctx);
  return {
    review_id: piReviewId(review.sessionId, review.toolCallId, review.index),
    source: sourceOf(review),
    reviewer_kind: blind ? "blind" : "claim-check",
    session_id: review.sessionId,
    ts: review.ts,
    repo: ctx.repoOf(review.cwd),
    task: firstLine(review.task),
    reviewer_model: review.model,
    reviewer_provider: providerOf(review.model, log?.model ? null : review.provider),
    reviewer_prompt_version: prompt?.version ?? null,
    reviewer_prompt_commit: prompt?.commit ?? null,
    verdict: parsed.verdict,
    verdict_rule: parsed.verdictRule,
    issues: parsed.issues,
    loop: review.loop,
    human_edited_after_pass: edit.value,
    signal: edit.signal,
    head_sha: parsed.headSha ?? log?.gitHead ?? null,
    base_sha: parsed.baseSha,
    files: parsed.files,
    cost_usd: review.costUsd,
    duration_ms: log?.durationMs ?? null,
    output: review.output,
    human_label: null,
    human_note: null,
    miss_signals: [],
  };
}

export type EvalDirInput = {
  phase: string;
  n: number;
  md: string;
  statusVerdict: Verdict | null;
  fallbackTs: string;
  session: EvalDirSession | null;
  defaultRepo?: string | null;
};

type EvalDirSession = Pick<SessionScan, "id" | "cwd" | "startedAt" | "firstUserText" | "firstModel" | "totalCostUsd"> & { firstProvider?: string | null };

const NO_SESSION: EvalDirSession = {
  id: "", cwd: "", startedAt: null, firstUserText: null, firstModel: null, totalCostUsd: null,
};

function normalisedPromptVersion(prompt: string | null, phase: string, n: number): string | null {
  if (!prompt) return null;
  const normalised = prompt.split(phase).join("PH").replace(new RegExp(`\\b${n}\\b`, "g"), "N");
  return `rv:${sha256(normalised).slice(0, 8)}`;
}

export function buildEvalDirRecord(input: EvalDirInput, ctx: Context): ReviewRecord {
  const { phase, n } = input;
  const session = input.session ?? NO_SESSION;
  const parsed = parseEvalDirReview(stripReasoning(input.md), input.statusVerdict);
  return {
    review_id: evalDirReviewId(phase, n),
    source: "eval-dir-review",
    reviewer_kind: "blind",
    session_id: session.id || null,
    ts: session.startedAt ?? input.fallbackTs,
    repo: ctx.repoOf(session.cwd) ?? input.defaultRepo ?? null,
    task: `${phase} blind visual review`,
    reviewer_model: session.firstModel,
    reviewer_provider: providerOf(session.firstModel, session.firstProvider),
    reviewer_prompt_version: normalisedPromptVersion(session.firstUserText, phase, n),
    reviewer_prompt_commit: null,
    verdict: parsed.verdict,
    verdict_rule: parsed.verdictRule,
    issues: parsed.issues,
    loop: n,
    human_edited_after_pass: null,
    signal: "chain has no human step",
    head_sha: null,
    base_sha: null,
    files: [],
    cost_usd: session.totalCostUsd,
    duration_ms: null,
    output: input.md,
    human_label: null,
    human_note: null,
    miss_signals: [],
  };
}

export type DesignEvalInput = {
  phase: string;
  generatedAt: string;
  command: string | null;
  results: DesignEvalResult[];
  defaultRepo?: string | null;
};

const ROUND_SUFFIX = /-r(\d+)$/;

export function buildDesignEvalRecord(input: DesignEvalInput): ReviewRecord {
  const parsed = parseDesignEvalSummary(input.results);
  const round = ROUND_SUFFIX.exec(input.phase);
  return {
    review_id: evalDirDesignEvalId(input.phase),
    source: "eval-dir-design-eval",
    reviewer_kind: "design-eval",
    session_id: null,
    ts: input.generatedAt,
    repo: input.defaultRepo ?? null,
    task: `${input.phase} design eval`,
    reviewer_model: null,
    reviewer_provider: null,
    reviewer_prompt_version: null,
    reviewer_prompt_commit: null,
    verdict: parsed.verdict,
    verdict_rule: [`design-eval:${parsed.verdict}`],
    issues: parsed.issues,
    loop: round ? Number(round[1]) : null,
    human_edited_after_pass: null,
    signal: "deterministic eval run, last summary.json only",
    head_sha: null,
    base_sha: null,
    files: [],
    cost_usd: null,
    duration_ms: null,
    output: input.command ?? "",
    human_label: null,
    human_note: null,
    miss_signals: [],
  };
}
