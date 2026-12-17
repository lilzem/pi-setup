import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDesignEvalRecord, evalDirDesignEvalId, isBlindPrompt } from "./record.ts";
import { createHash } from "node:crypto";
import {
  assessHumanEdit,
  buildEvalDirRecord,
  buildPiRecord,
  evalDirReviewId,
  makeContext,
  piReviewId,
} from "./record.ts";
import type { PiReview } from "./sources/pi-sessions.ts";
import { TOP_LEVEL_CALL_ID } from "./sources/pi-sessions.ts";
import type { RunLogEntry } from "./sources/run-log.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const calls: string[] = [];
const promptReads: string[] = [];
const git = {
  remoteUrl: (cwd: string) => {
    calls.push(cwd);
    return cwd === "/work/app" ? "git@github.com:acme/app.git" : null;
  },
  reviewerCommitBefore: (_repo: string, ts: string) => (ts.startsWith("1999") ? null : `c${ts.slice(0, 4)}`),
  reviewerPromptAt: (_repo: string, commit: string) => {
    promptReads.push(commit);
    return Buffer.from(`prompt@${commit}`);
  },
};
const ctx = makeContext(git, "/setup");

const output = "## Files Reviewed\n- `src/a.ts`\n\n## Claim Check\nHEAD aaa1111 vs base bbb2222\nPASS (x)\n\n## Task Fit\nMatches\n\n## Critical (must fix)\n- None\n";

const review = (over: Partial<PiReview> = {}): PiReview => ({
  sessionId: "s1",
  cwd: "/work/app",
  toolCallId: "tc",
  index: 0,
  ts: "2026-01-02T00:00:00Z",
  task: "\n  Review the thing please\nsecond",
  output,
  model: "m1",
  costUsd: 0.5,
  loop: 2,
  after: [],
  ...over,
});

test("ids are the first 16 hex of the documented hashes", () => {
  assert.equal(piReviewId("s1", "tc", 0), sha("s1|tc|0").slice(0, 16));
  assert.equal(evalDirReviewId("E1", 2), sha("bs|E1|2").slice(0, 16));
});

test("pi record has every key with derived values", () => {
  const r = buildPiRecord(review(), null, ctx);
  assert.deepEqual(Object.keys(r), [
    "review_id", "source", "reviewer_kind", "session_id", "ts", "repo", "task", "reviewer_model", "reviewer_provider",
    "reviewer_prompt_version", "reviewer_prompt_commit", "verdict", "verdict_rule", "issues", "loop", "human_edited_after_pass",
    "signal", "head_sha", "base_sha", "files", "cost_usd", "duration_ms", "output", "human_label", "human_note",
    "miss_signals",
  ]);
  assert.equal(r.source, "pi-subagent");
  assert.equal(r.reviewer_kind, "claim-check");
  assert.equal(r.repo, "acme/app");
  assert.equal(r.task, "Review the thing please");
  assert.equal(r.reviewer_model, "m1");
  assert.equal(r.reviewer_prompt_version, `sha:${sha("prompt@c2026").slice(0, 8)}`);
  assert.equal(r.reviewer_prompt_commit, "c2026");
  assert.equal(r.verdict, "pass");
  assert.equal(r.loop, 2);
  assert.equal(r.head_sha, "aaa1111");
  assert.equal(r.base_sha, "bbb2222");
  assert.deepEqual(r.files, ["src/a.ts"]);
  assert.equal(r.cost_usd, 0.5);
  assert.equal(r.duration_ms, null);
  assert.equal(r.human_label, null);
  assert.equal(r.human_note, null);
});

test("repo falls back to cwd basename and is cached per cwd", () => {
  calls.length = 0;
  const c = makeContext(git, "/setup");
  assert.equal(c.repoOf("/other/proj"), "proj");
  assert.equal(c.repoOf("/other/proj"), "proj");
  assert.equal(calls.length, 1);
});

test("run-log fields win: sha version, gitHead, duration, output", () => {
  const log: RunLogEntry = {
    sessionId: "s1", toolCallId: "tc", index: 0, agentSha256: "deadbeef00112233", gitHead: "headfromlog",
    durationMs: 1234, ts: "2026-01-02T00:00:01Z", output: output.replace("HEAD aaa1111 vs base bbb2222", "no sha"),
    cwd: "/work/app", task: "t", model: "m2", costUsd: 0.9,
  };
  const r = buildPiRecord(review(), log, ctx);
  assert.equal(r.reviewer_prompt_version, "sha:deadbeef");
  assert.equal(r.reviewer_prompt_commit, null);
  assert.equal(r.head_sha, "headfromlog");
  assert.equal(r.base_sha, null);
  assert.equal(r.duration_ms, 1234);
});

test("fail verdict gets null human edit with signal", () => {
  const r = buildPiRecord(review({ output: output.replace("- None", "- bug") }), null, ctx);
  assert.equal(r.verdict, "fail");
  assert.equal(r.human_edited_after_pass, null);
  assert.equal(r.signal, "not a pass");
});

test("assessHumanEdit: user message then edit to reviewed file is true", () => {
  const after = [{ kind: "user" as const }, { kind: "edit" as const, path: "/work/app/src/a.ts" }];
  assert.deepEqual(assessHumanEdit(after, ["src/a.ts"], "/work/app"), { value: true, signal: "user-msg then edit /work/app/src/a.ts" });
});

test("assessHumanEdit: edit before any user message does not count", () => {
  const after = [{ kind: "edit" as const, path: "/work/app/src/a.ts" }, { kind: "user" as const }];
  assert.equal(assessHumanEdit(after, ["src/a.ts"], "/work/app").value, false);
});

test("assessHumanEdit: edit to an unrelated file is false; empty files matches any", () => {
  const after = [{ kind: "user" as const }, { kind: "edit" as const, path: "/work/app/other.ts" }];
  assert.deepEqual(assessHumanEdit(after, ["src/a.ts"], "/work/app"), { value: false, signal: "activity, no edit to reviewed files" });
  assert.equal(assessHumanEdit(after, [], "/work/app").value, true);
});

test("assessHumanEdit: no activity is null", () => {
  assert.deepEqual(assessHumanEdit([], ["a"], "/w"), { value: null, signal: "no activity after pass in session" });
});

test("eval-dir record", () => {
  const prompt = "Review E1 blind visual review 1 of phase E1";
  const r = buildEvalDirRecord(
    {
      phase: "E1", n: 1, md: "| a | FAIL | bad |\n\nVERDICT: FAIL\n", statusVerdict: null, fallbackTs: "2026-02-02T00:00:00Z",
      session: { id: "bs1", cwd: "/work/app", startedAt: "2026-02-01T00:00:00Z", firstUserText: prompt, firstModel: "opus", totalCostUsd: 1.5 },
    },
    ctx,
  );
  assert.equal(r.review_id, evalDirReviewId("E1", 1));
  assert.equal(r.source, "eval-dir-review");
  assert.equal(r.reviewer_kind, "blind");
  assert.equal(r.session_id, "bs1");
  assert.equal(r.ts, "2026-02-01T00:00:00Z");
  assert.equal(r.repo, "acme/app");
  assert.equal(r.task, "E1 blind visual review");
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.issues, ["a | FAIL | bad"]);
  assert.equal(r.loop, 1);
  assert.equal(r.human_edited_after_pass, null);
  assert.equal(r.signal, "chain has no human step");
  assert.equal(r.reviewer_model, "opus");
  assert.equal(r.cost_usd, 1.5);
  assert.equal(r.reviewer_prompt_version, `rv:${sha("Review PH blind visual review N of phase PH").slice(0, 8)}`);
  assert.equal(r.reviewer_prompt_commit, null);
  assert.deepEqual(r.miss_signals, []);
});

test("eval-dir record without a session uses fallback ts and nulls", () => {
  const r = buildEvalDirRecord(
    { phase: "E2", n: 1, md: "VERDICT: PASS", statusVerdict: null, fallbackTs: "2026-02-02T00:00:00Z", session: null },
    ctx,
  );
  assert.equal(r.session_id, null);
  assert.equal(r.ts, "2026-02-02T00:00:00Z");
  assert.equal(r.repo, null);
  assert.equal(r.reviewer_model, null);
  assert.equal(r.reviewer_prompt_version, null);
  assert.equal(r.verdict, "pass");
});

test("same prompt content gives the same label from run log and from git", () => {
  const content = "prompt@c2026";
  const log = { agentSha256: sha(content), gitHead: null, durationMs: null, output: "", model: null, costUsd: null } as unknown as RunLogEntry;
  const fromLog = buildPiRecord(review(), log, ctx);
  const fromGit = buildPiRecord(review(), null, ctx);
  assert.equal(fromLog.reviewer_prompt_version, fromGit.reviewer_prompt_version);
  assert.equal(fromLog.reviewer_prompt_commit, null);
});

test("prompt content is read once per commit", () => {
  promptReads.length = 0;
  const c = makeContext(git, "/setup");
  buildPiRecord(review({ ts: "2026-01-02T00:00:00Z" }), null, c);
  buildPiRecord(review({ ts: "2026-05-02T00:00:00Z", toolCallId: "x" }), null, c);
  buildPiRecord(review({ ts: "2026-09-02T00:00:00Z", toolCallId: "y" }), null, c);
  assert.deepEqual(promptReads, ["c2026"]);
});

test("no commit at or before ts gives null version and commit", () => {
  const r = buildPiRecord(review({ ts: "1999-01-01T00:00:00Z" }), null, ctx);
  assert.equal(r.reviewer_prompt_version, null);
  assert.equal(r.reviewer_prompt_commit, null);
});

test("commit whose prompt cannot be read gives null version and commit", () => {
  const c = makeContext({ ...git, reviewerPromptAt: () => null }, "/setup");
  const r = buildPiRecord(review(), null, c);
  assert.equal(r.reviewer_prompt_version, null);
  assert.equal(r.reviewer_prompt_commit, null);
});

test("verdict marker in output overrides the parsed verdict", () => {
  const r = buildPiRecord(review({ output: `${output}\nVERDICT: FAIL` }), null, ctx);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdict_rule, ["marker-line:fail"]);
  const p = buildPiRecord(review({ output: output.replace("- None", "- bug") + "\n**VERDICT: PASS**" }), null, ctx);
  assert.equal(p.verdict, "pass");
});

test("top-level review session: own source, prompt identity from its task", () => {
  const task = "You are a BLIND visual reviewer. Read ONLY the brief.";
  const r = buildPiRecord(review({ toolCallId: TOP_LEVEL_CALL_ID, task }), null, ctx);
  assert.equal(r.source, "pi-session");
  assert.equal(r.reviewer_prompt_version, `sha:${sha(task).slice(0, 8)}`);
  assert.equal(r.reviewer_prompt_commit, null);
  assert.equal(buildPiRecord(review(), null, ctx).source, "pi-subagent");
});

test("pi: a BLIND reviewer prompt gives reviewer_kind blind and issues from the reply", () => {
  const reply = "Wrote review-1.md.\n\n1. **Card width (layout):** ours 350 px vs 324 px.\n\nVERDICT: FAIL\n";
  const r = buildPiRecord(review({ toolCallId: TOP_LEVEL_CALL_ID, task: "You are a BLIND visual reviewer. Read ONLY x.md", output: reply }), null, ctx);
  assert.equal(r.reviewer_kind, "blind");
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.issues, ["Card width (layout) | FAIL | ours 350 px vs 324 px."]);
});

test("pi: a normal reviewer prompt stays claim-check", () => {
  assert.equal(buildPiRecord(review(), null, ctx).reviewer_kind, "claim-check");
  assert.equal(isBlindPrompt("Review the thing"), false);
  assert.equal(isBlindPrompt("  You are a blind visual reviewer."), true);
});

test("eval-dir: a review without a session falls back to the default repo", () => {
  const r = buildEvalDirRecord({ phase: "E0", n: 1, md: "VERDICT: PASS\n", statusVerdict: null, fallbackTs: "2026-12-14T00:00:00Z", session: null, defaultRepo: "acme/bs" }, ctx);
  assert.equal(r.repo, "acme/bs");
});

test("design eval record: kind, task, round from the -rN suffix and stable id", () => {
  const r = buildDesignEvalRecord({ phase: "CHAPR-r7", generatedAt: "2026-12-16T22:06:52.687Z", command: "bun run eval:design", results: [{ name: "phone-ai", pass: false }], defaultRepo: "acme/bs" });
  assert.equal(r.source, "eval-dir-design-eval");
  assert.equal(r.reviewer_kind, "design-eval");
  assert.equal(r.task, "CHAPR-r7 design eval");
  assert.equal(r.loop, 7);
  assert.equal(r.verdict, "fail");
  assert.equal(r.repo, "acme/bs");
  assert.equal(r.review_id, evalDirDesignEvalId("CHAPR-r7"));
  assert.deepEqual(r.issues, ["eval | FAIL | phone-ai failed"]);
  assert.equal(buildDesignEvalRecord({ phase: "CHAP", generatedAt: "t", command: null, results: [] }).loop, null);
});

test("pi: a BLIND reply that states VERDICT: FAIL in prose is a fail (session 01a27957)", () => {
  const reply = "I wrote the review to evals/E3/review-1.md. The last line is `VERDICT: FAIL`.\n\nI did not look at all 282 side-by-side images.";
  const r = buildPiRecord(review({ toolCallId: TOP_LEVEL_CALL_ID, task: "You are a BLIND visual reviewer. Read ONLY x.md", output: reply }), null, ctx);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdict_rule, ["inline-verdict:fail"]);
});

test("pi: a BLIND reply saying 'The verdict is **VERDICT: FAIL**' is a fail (session 01a27987)", () => {
  const reply = "I wrote the review to evals/E3/review-2.md. The verdict is **VERDICT: FAIL**.\n\nWhat passes:\n- cards";
  const r = buildPiRecord(review({ toolCallId: TOP_LEVEL_CALL_ID, task: "You are a BLIND visual reviewer. Read ONLY x.md", output: reply }), null, ctx);
  assert.equal(r.verdict, "fail");
});

test("pi: a marker line still wins over prose, and prose is ignored for non-blind reviews", () => {
  const blindTask = "You are a BLIND visual reviewer. Read ONLY x.md";
  const marked = buildPiRecord(review({ toolCallId: TOP_LEVEL_CALL_ID, task: blindTask, output: "The verdict is FAIL at first.\n\nVERDICT: PASS\n" }), null, ctx);
  assert.deepEqual([marked.verdict, marked.verdict_rule], ["pass", ["marker-line:pass"]]);
  const claim = buildPiRecord(review({ output: output + "\nThe verdict is FAIL." }), null, ctx);
  assert.equal(claim.verdict, "pass");
});

test("reviewer_provider for Claude, OpenAI and DeepSeek reviewers, and think tags never reach the verdict", () => {
  assert.equal(buildPiRecord(review({ model: "claude-sonnet-5-5" }), null, ctx).reviewer_provider, "anthropic");
  assert.equal(buildPiRecord(review({ model: "openai/gpt-5" }), null, ctx).reviewer_provider, "openai");
  assert.equal(buildPiRecord(review({ model: "deepseek-chat", provider: "deepseek" }), null, ctx).reviewer_provider, "deepseek");
  assert.equal(buildPiRecord(review({ model: null }), null, ctx).reviewer_provider, null);
  const r = buildPiRecord(review({ output: "<think>VERDICT: FAIL and Critical issues</think>\nVERDICT: PASS" }), null, ctx);
  assert.equal(r.verdict, "pass");
  assert.equal(r.output, "VERDICT: PASS");
});

