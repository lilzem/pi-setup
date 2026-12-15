import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeMissSignals,
  detectDesignEvalFail,
  detectFixCommit,
  detectGateFail,
  detectLaterReview,
  detectPrThread,
  GATE_MARKERS,
  samePath,
} from "./signals.ts";
import type { Env, SignalRecord } from "./signals.ts";

const DAY = 86_400_000;
const at = (base: string, days: number) => new Date(Date.parse(base) + days * DAY).toISOString();
const T0 = "2026-03-01T10:00:00.000Z";

const rec = (extra: Partial<SignalRecord> = {}): SignalRecord => ({
  review_id: "p1", session_id: "s1", ts: T0, repo: "acme/app", verdict: "pass", files: ["src/a.ts"], issues: [], source: "pi-subagent", task: "t", head_sha: "h1", ...extra,
});

test("samePath matches relative against absolute and ignores ./", () => {
  assert.equal(samePath("src/a.ts", "/w/app/src/a.ts"), true);
  assert.equal(samePath("./src/a.ts", "src/a.ts"), true);
  assert.equal(samePath("src/a.ts", "src/b.ts"), false);
  assert.equal(samePath("a.ts", "xa.ts"), false);
});

test("later-review: fail in same repo within 14 days overlapping files", () => {
  const later = rec({ review_id: "f1", verdict: "fail", ts: at(T0, 3), files: ["/w/app/src/a.ts", "src/z.ts"] });
  assert.deepEqual(detectLaterReview(rec(), [later]), [
    { kind: "later-review", ts: later.ts, ref: "f1", detail: "/w/app/src/a.ts" },
  ]);
});

test("later-review: matches issue text basename when files do not overlap", () => {
  const later = rec({ review_id: "f2", verdict: "fail", ts: at(T0, 1), files: ["src/q.ts"], issues: ["a.ts line 3 broken"] });
  assert.deepEqual(detectLaterReview(rec(), [later]).map((s) => [s.ref, s.detail]), [["f2", "a.ts"]]);
});

test("later-review: ignores pass, other repo, earlier, too late, self, no overlap", () => {
  const base = { files: ["src/a.ts"], verdict: "fail" as const };
  const others = [
    rec({ ...base, review_id: "x1", verdict: "pass", ts: at(T0, 1) }),
    rec({ ...base, review_id: "x2", repo: "acme/other", ts: at(T0, 1) }),
    rec({ ...base, review_id: "x3", ts: at(T0, -1) }),
    rec({ ...base, review_id: "x4", ts: at(T0, 15) }),
    rec({ ...base, review_id: "p1", ts: at(T0, 1) }),
    rec({ ...base, review_id: "x6", ts: at(T0, 1), files: ["src/other.ts"] }),
    rec({ ...base, review_id: "x7", ts: "", files: ["src/a.ts"] }),
  ];
  assert.deepEqual(detectLaterReview(rec(), others), []);
});

test("later-review: pass with no files and null repo produce nothing", () => {
  const later = rec({ review_id: "f", verdict: "fail", ts: at(T0, 1), repo: null, files: [] });
  assert.deepEqual(detectLaterReview(rec({ repo: null, files: [] }), [later]), []);
});

const commit = (sha: string, days: number, subject: string, files: string[]) => ({
  sha: `${sha}0000000000`, ts: at(T0, days), subject, files,
});

test("fix-commit: fix/revert/hotfix subjects touching reviewed files within 7 days", () => {
  const commits = [
    commit("aaaaaaa", 1, "fix: crash on empty input", ["src/a.ts"]),
    commit("bbbbbbb", 2, "Revert \"add thing\"", ["src/a.ts"]),
    commit("ccccccc", 3, "hotfix prod", ["src/a.ts"]),
    commit("ddddddd", 3, "this fixes the bug", ["src/a.ts"]),
    commit("eeeeeee", 4, "feat: new thing", ["src/a.ts"]),
    commit("fffffff", 4, "fix: other file", ["src/other.ts"]),
    commit("0000001", 8, "fix: too late", ["src/a.ts"]),
    commit("0000002", -1, "fix: before", ["src/a.ts"]),
    commit("0000003", 2, "prefix tidy", ["src/a.ts"]),
    commit("0000004", 2, "feat(x): adds a thing that fixes the bug", ["src/a.ts"]),
    commit("0000005", 2, "fixes #3", ["src/a.ts"]),
    commit("0000006", 2, "Fixed typo", ["src/a.ts"]),
    commit("0000007", 2, "fix(core)!: breaking", ["src/a.ts"]),
    commit("0000008", 2, "fixture update", ["src/a.ts"]),
  ];
  const signals = detectFixCommit(rec(), commits);
  assert.deepEqual(signals.map((s) => [s.kind, s.ref, s.detail]), [
    ["fix-commit", "aaaaaaa", "fix: crash on empty input"],
    ["fix-commit", "bbbbbbb", "Revert \"add thing\""],
    ["fix-commit", "ccccccc", "hotfix prod"],
    ["fix-commit", "0000005", "fixes #3"],
    ["fix-commit", "0000006", "Fixed typo"],
    ["fix-commit", "0000007", "fix(core)!: breaking"],
  ]);
  assert.equal(signals[0].ts, at(T0, 1));
});

test("fix-commit: no reviewed files means nothing", () => {
  assert.deepEqual(detectFixCommit(rec({ files: [] }), [commit("aaaaaaa", 1, "fix: x", ["src/a.ts"])]), []);
});

const ev = (days: number, text: string, reviewer = false) => ({ ts: at(T0, days / 24), text, reviewer });

test("gate-fail: markers are documented and non-empty", () => {
  assert.ok(GATE_MARKERS.length >= 2);
});

test("gate-fail: edit complexity marker for a reviewed file", () => {
  const events = [ev(1, "[ub-mode] a.ts failed the complexity gate:\n  - f: CC 12")];
  assert.deepEqual(detectGateFail(rec(), events), [
    { kind: "gate-fail", ts: events[0].ts, ref: "ub-mode-complexity", detail: "[ub-mode] failed the complexity gate a.ts" },
  ]);
});

test("gate-fail: edit marker for another file is ignored unless files are empty", () => {
  const events = [ev(1, "[ub-mode] z.ts failed the complexity gate:\n  - f: CC 12")];
  assert.deepEqual(detectGateFail(rec(), events), []);
  assert.equal(detectGateFail(rec({ files: [] }), events).length, 1);
});

test("gate-fail: commit gate block counts without a file", () => {
  const events = [ev(2, "ub-mode commit gate BLOCKED. Fix before committing.\n\nComplexity (gate 10):")];
  assert.deepEqual(detectGateFail(rec(), events).map((s) => [s.ref, s.detail]), [
    ["ub-mode-commit-blocked", "ub-mode commit gate BLOCKED"],
  ]);
});

test("gate-fail: stops at the next reviewer review, skips events before the pass, dedupes", () => {
  const events = [
    ev(-1, "ub-mode commit gate BLOCKED"),
    ev(1, "ub-mode commit gate BLOCKED"),
    ev(2, "ub-mode commit gate BLOCKED"),
    ev(3, "review", true),
    ev(4, "ub-mode commit gate BLOCKED"),
  ];
  const signals = detectGateFail(rec(), events);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].ts, events[1].ts);
});

test("gate-fail: the pass review's own event does not stop the scan", () => {
  const events = [{ ts: T0, text: "review", reviewer: true }, ev(1, "ub-mode commit gate BLOCKED")];
  assert.equal(detectGateFail(rec(), events).length, 1);
});

const comment = (id: number, path: string, days: number) => ({ id, path, created_at: at(T0, days), html_url: `https://x/${id}` });

test("pr-thread: comments on reviewed files within 14 days after the pass", () => {
  const signals = detectPrThread(rec(), [
    comment(1, "src/a.ts", 2),
    comment(2, "src/b.ts", 2),
    comment(3, "src/a.ts", 15),
    comment(4, "src/a.ts", -1),
  ]);
  assert.deepEqual(signals, [{ kind: "pr-thread", ts: at(T0, 2), ref: "1", detail: "src/a.ts" }]);
});

test("design-eval-fail: failing targets after the pass", () => {
  const summary = {
    generatedAt: at(T0, 1),
    results: [{ name: "my-home", pass: false }, { name: "card", pass: true }, { name: "nav", pass: false }],
  };
  const pass = rec({ source: "betterskills-chain", task: "E1 blind visual review", files: [] });
  assert.deepEqual(detectDesignEvalFail(pass, summary), [
    { kind: "design-eval-fail", ts: summary.generatedAt, ref: "E1", detail: "my-home, nav" },
  ]);
});

test("design-eval-fail: ignores earlier summaries, no failures, no summary, other sources", () => {
  const pass = rec({ source: "betterskills-chain", task: "E1 blind visual review" });
  assert.deepEqual(detectDesignEvalFail(pass, { generatedAt: at(T0, -1), results: [{ name: "a", pass: false }] }), []);
  assert.deepEqual(detectDesignEvalFail(pass, { generatedAt: at(T0, 1), results: [{ name: "a", pass: true }] }), []);
  assert.deepEqual(detectDesignEvalFail(pass, null), []);
  assert.deepEqual(detectDesignEvalFail(rec(), { generatedAt: at(T0, 1), results: [{ name: "a", pass: false }] }), []);
  assert.deepEqual(detectDesignEvalFail(rec({ source: "betterskills-chain", task: "weird" }), { generatedAt: at(T0, 1), results: [{ name: "a", pass: false }] }), []);
});

const env = (extra: Partial<Env> = {}): Env => ({
  cwdOf: () => "/w/app",
  eventsOf: () => [],
  commits: () => [],
  prComments: null,
  designSummary: () => null,
  ...extra,
});

test("computeMissSignals: fail verdicts get an empty array and signals sort by ts", () => {
  const pass = rec();
  const fail = rec({ review_id: "f1", verdict: "fail", ts: at(T0, 3), files: ["src/a.ts"] });
  const result = computeMissSignals([pass, fail], env({
    commits: () => [commit("aaaaaaa", 1, "fix: x", ["src/a.ts"])],
    eventsOf: () => [ev(48, "ub-mode commit gate BLOCKED")],
  }));
  assert.deepEqual(result.get("f1"), []);
  assert.deepEqual(result.get("p1")?.map((s) => s.kind), ["fix-commit", "gate-fail", "later-review"]);
});

test("computeMissSignals: commits are skipped without cwd and passed the 7-day window", () => {
  const calls: unknown[][] = [];
  const spy = env({ cwdOf: () => null, commits: (...a) => (calls.push(a), []) });
  computeMissSignals([rec()], spy);
  assert.equal(calls.length, 0);
  const seen = env({ commits: (...a) => (calls.push(a), []) });
  computeMissSignals([rec()], seen);
  assert.deepEqual(calls, [["/w/app", T0, at(T0, 7), "h1"]]);
});

test("computeMissSignals: pr comments only when enabled, fetched once per repo from earliest pass", () => {
  const calls: unknown[][] = [];
  const prComments = (...a: unknown[]) => (calls.push(a), [comment(9, "src/a.ts", 1)]);
  const off = computeMissSignals([rec()], env());
  assert.deepEqual(off.get("p1"), []);
  const on = computeMissSignals(
    [rec(), rec({ review_id: "p2", ts: at(T0, 1) })],
    env({ prComments: prComments as Env["prComments"] }),
  );
  assert.deepEqual(calls, [["/w/app", "acme/app", T0]]);
  assert.deepEqual(on.get("p1")?.map((s) => s.kind), ["pr-thread"]);
  assert.deepEqual(on.get("p2")?.map((s) => s.kind), []);
});

test("computeMissSignals: design summary looked up by phase", () => {
  const pass = rec({ source: "betterskills-chain", task: "E1 blind visual review", files: [] });
  const asked: string[] = [];
  const result = computeMissSignals([pass], env({
    designSummary: (phase) => (asked.push(phase), { generatedAt: at(T0, 1), results: [{ name: "n", pass: false }] }),
  }));
  assert.deepEqual(asked, ["E1"]);
  assert.deepEqual(result.get("p1")?.map((s) => s.kind), ["design-eval-fail"]);
});

test("fix-commit: a commit exactly 7 days after the pass is included, one just later is not", () => {
  const exact = commit("aaaaaaa", 7, "fix: edge", ["src/a.ts"]);
  const late = { ...commit("bbbbbbb", 7, "fix: late", ["src/a.ts"]), ts: new Date(Date.parse(at(T0, 7)) + 1).toISOString() };
  assert.deepEqual(detectFixCommit(rec(), [exact, late]).map((s) => s.ref), ["aaaaaaa"]);
});

test("later-review: an overlapping path is not repeated as a basename mention", () => {
  const later = rec({ review_id: "f", verdict: "fail", ts: at(T0, 1), files: ["src/a.ts"], issues: ["a.ts is wrong"] });
  assert.equal(detectLaterReview(rec(), [later])[0].detail, "src/a.ts");
});

test("later-review: basename must match a whole token", () => {
  const later = rec({ review_id: "f", verdict: "fail", ts: at(T0, 1), files: [], issues: ["data.ts and a.tsx broke"] });
  assert.deepEqual(detectLaterReview(rec(), [later]), []);
});

test("design-eval-fail: a summary generated exactly at the pass time is not a miss", () => {
  const pass = rec({ source: "betterskills-chain", task: "E1 blind visual review" });
  assert.deepEqual(detectDesignEvalFail(pass, { generatedAt: T0, results: [{ name: "a", pass: false }] }), []);
});

test("computeMissSignals: equal timestamps order by kind then ref", () => {
  const f = (id: string) => rec({ review_id: id, verdict: "fail", ts: at(T0, 1), files: ["src/a.ts"] });
  const result = computeMissSignals([rec(), f("f2"), f("f1")], env({
    commits: () => [commit("aaaaaaa", 1, "fix: x", ["src/a.ts"])],
  }));
  assert.deepEqual(result.get("p1")?.map((s) => `${s.kind}:${s.ref}`), ["fix-commit:aaaaaaa", "later-review:f1", "later-review:f2"]);
});

test("computeMissSignals: pr comments start at the earliest pass, not an earlier fail", () => {
  const calls: unknown[][] = [];
  const earlierFail = rec({ review_id: "f0", verdict: "fail", ts: at(T0, -5) });
  const noRepoPass = rec({ review_id: "p0", repo: null, ts: at(T0, -9) });
  computeMissSignals([earlierFail, noRepoPass, rec()], env({ prComments: (...a) => (calls.push(a), []) }));
  assert.deepEqual(calls, [["/w/app", "acme/app", T0]]);
});

test("computeMissSignals: pr comments are not requested without cwd or repo", () => {
  const calls: unknown[][] = [];
  const prComments = (...a: unknown[]) => (calls.push(a), []);
  computeMissSignals([rec()], env({ cwdOf: () => null, prComments: prComments as Env["prComments"] }));
  computeMissSignals([rec({ repo: null })], env({ prComments: prComments as Env["prComments"] }));
  assert.equal(calls.length, 0);
});

test("fix-commit: with an unknown head the first touching commit is the landing commit and is skipped", () => {
  const commits = [
    commit("bbbbbbb", 2, "fix: real fix", ["src/a.ts"]),
    commit("aaaaaaa", 1, "fix: landing", ["src/a.ts"]),
    commit("ccccccc", 0.5, "chore: unrelated", ["src/other.ts"]),
  ];
  assert.deepEqual(detectFixCommit(rec({ head_sha: null }), commits).map((s) => s.ref), ["bbbbbbb"]);
});

test("fix-commit: with an unknown head a lone touching commit is the landing commit", () => {
  assert.deepEqual(detectFixCommit(rec({ head_sha: null }), [commit("aaaaaaa", 1, "fix: landing", ["src/a.ts"])]), []);
});

test("fix-commit: with an unknown head the landing commit is skipped even when it is not a fix", () => {
  const commits = [commit("aaaaaaa", 1, "feat: land", ["src/a.ts"]), commit("bbbbbbb", 2, "fix: later", ["src/a.ts"])];
  assert.deepEqual(detectFixCommit(rec({ head_sha: null }), commits).map((s) => s.ref), ["bbbbbbb"]);
});

test("fix-commit: with a known head the supplied commits are all considered", () => {
  const commits = [commit("aaaaaaa", 1, "fix: first", ["src/a.ts"])];
  assert.deepEqual(detectFixCommit(rec({ head_sha: "abc1234" }), commits).map((s) => s.ref), ["aaaaaaa"]);
});
