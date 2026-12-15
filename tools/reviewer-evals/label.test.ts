import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendLabel, readLabels } from "./labels.ts";
import { buildQueue, findSessionCwd, main, renderReview, runLoop } from "./label.ts";
import type { LabelReview } from "./label.ts";

const rev = (id: string, o: Partial<LabelReview> = {}): LabelReview => ({
  review_id: id,
  source: "pi-subagent",
  reviewer_kind: "claim-check",
  session_id: null,
  ts: `2026-01-01T00:00:0${id.length}Z`,
  repo: "acme/app",
  task: "do thing",
  reviewer_model: null,
  reviewer_prompt_version: "v3",
  reviewer_prompt_commit: null,
  verdict: "pass",
  verdict_rule: ["R1"],
  issues: [],
  loop: 1,
  human_edited_after_pass: null,
  signal: null,
  head_sha: null,
  base_sha: null,
  files: [],
  cost_usd: null,
  duration_ms: null,
  output: "FULL OUTPUT",
  human_label: null,
  human_note: null,
  ...o,
});

const tmp = () => mkdtempSync(join(tmpdir(), "label-"));
const ids = (q: LabelReview[]) => q.map((r) => r.review_id);

test("readLabels returns empty map for missing file", () => {
  assert.equal(readLabels(join(tmp(), "none.jsonl")).size, 0);
});

test("readLabels latest line wins and appendLabel format", () => {
  const p = join(tmp(), "labels.jsonl");
  appendLabel(p, "a", "fine", null, new Date("2026-02-01T00:00:00Z"));
  appendLabel(p, "a", "broken", "oops", new Date("2026-02-02T00:00:00Z"));
  assert.deepEqual(JSON.parse(readFileSync(p, "utf8").split("\n")[0]), {
    review_id: "a",
    human_label: "fine",
    human_note: null,
    labeled_at: "2026-02-01T00:00:00.000Z",
  });
  assert.deepEqual(readLabels(p).get("a"), {
    human_label: "broken",
    human_note: "oops",
    labeled_at: "2026-02-02T00:00:00.000Z",
  });
});

test("buildQueue skips labeled, puts signalled first by ts, then alternates fail/pass", () => {
  const reviews = [
    rev("p1", { verdict: "pass", ts: "2026-01-05" }),
    rev("p2", { verdict: "pass", ts: "2026-01-06" }),
    rev("p3", { verdict: "pass", ts: "2026-01-07" }),
    rev("f1", { verdict: "fail", ts: "2026-01-08" }),
    rev("f2", { verdict: "fail", ts: "2026-01-09" }),
    rev("sig2", { verdict: "pass", ts: "2026-01-03", human_edited_after_pass: true }),
    rev("sig1", { verdict: "fail", ts: "2026-01-02", miss_signals: [{ kind: "k", detail: "d" }] }),
    rev("empty", { verdict: "pass", ts: "2026-01-04", miss_signals: [] }),
    rev("done", { verdict: "fail", ts: "2026-01-01", human_edited_after_pass: true }),
  ];
  const labels = new Map([["done", { human_label: "fine" as const, human_note: null, labeled_at: "x" }]]);
  const q = buildQueue(reviews, labels, 1);
  assert.deepEqual(ids(q).slice(0, 2), ["sig1", "sig2"]);
  const rest = q.slice(2);
  assert.equal(rest.length, 6);
  const kinds = rest.map((r) => r.verdict);
  assert.deepEqual(kinds.slice(0, 4), ["fail", "pass", "fail", "pass"]);
  assert.deepEqual(kinds.slice(4), ["pass", "pass"]);
  assert.deepEqual(ids(buildQueue(reviews, labels, 1)), ids(q));
  assert.notDeepEqual(
    ids(buildQueue(Array.from({ length: 12 }, (_, i) => rev(`x${i}`.padEnd(3 + (i % 3), "_"))), new Map(), 1)),
    ids(buildQueue(Array.from({ length: 12 }, (_, i) => rev(`x${i}`.padEnd(3 + (i % 3), "_"))), new Map(), 2)),
  );
});

test("buildQueue starts with pass when no fail remains and handles empty", () => {
  assert.deepEqual(buildQueue([], new Map(), 1), []);
  assert.equal(buildQueue([rev("a"), rev("bb")], new Map(), 1).length, 2);
});

test("renderReview shows all fields", () => {
  const long = "x".repeat(250);
  const issues = Array.from({ length: 17 }, (_, i) => (i === 0 ? long : `issue ${i}`));
  const out = renderReview(
    rev("a", {
      verdict: "fail",
      verdict_rule: ["R1", "R2"],
      issues,
      human_edited_after_pass: true,
      signal: "edited",
      head_sha: "h1",
      base_sha: "b1",
      miss_signals: [{ kind: "k1", detail: "d1" }],
    }),
    "2 files changed",
    { index: 3, total: 10 },
  );
  for (const s of [
    "[3/10]",
    "acme/app",
    "2026-01-01",
    "loop 1",
    "claim-check",
    "v3",
    "do thing",
    "FAIL",
    "R1, R2",
    "true",
    "edited",
    "k1",
    "d1",
    "1. ",
    "15. issue 14",
    "+2 more",
    "b1..h1",
    "2 files changed",
  ]) {
    assert.ok(out.includes(s), `missing ${s}\n${out}`);
  }
  assert.ok(!out.includes("x".repeat(201)));
  assert.ok(out.includes("x".repeat(200)));
  assert.ok(!out.includes("16. "));
});

test("renderReview omits optional sections", () => {
  const out = renderReview(rev("a"), null, { index: 1, total: 1 });
  assert.ok(!out.includes("miss_signals"));
  assert.ok(!out.includes(".."));
  assert.ok(out.includes("PASS"));
});

test("findSessionCwd reads session header by id", () => {
  const dir = tmp();
  mkdirSync(join(dir, "--x--"));
  writeFileSync(
    join(dir, "--x--", "2026-01-01T00-00-00-000Z_sess-1.jsonl"),
    `${JSON.stringify({ type: "session", id: "sess-1", cwd: "/repo" })}\n{"type":"other"}\n`,
  );
  assert.equal(findSessionCwd(dir, "sess-1"), "/repo");
  assert.equal(findSessionCwd(dir, "nope"), null);
  assert.equal(findSessionCwd(join(dir, "missing"), "sess-1"), null);
});

const scripted = (answers: string[]) => {
  const prompts: string[] = [];
  const printed: string[] = [];
  return {
    prompts,
    printed,
    io: {
      ask: async (p: string) => {
        prompts.push(p);
        return answers.shift() ?? null;
      },
      print: (s: string) => printed.push(s),
    },
  };
};

test("runLoop labels, skips, quits and persists", async () => {
  const dir = tmp();
  const labelsPath = join(dir, "labels.jsonl");
  const queue = [rev("a", { head_sha: "h", base_sha: "b", session_id: "s" }), rev("bb"), rev("ccc")];
  const { io, printed } = scripted(["f", "looks right", "s", "q"]);
  const calls: string[][] = [];
  const summary = await runLoop(queue, {
    io,
    labelsPath,
    cwdOf: () => "/repo",
    git: (args) => {
      calls.push(args);
      return "stat";
    },
    now: () => new Date("2026-03-01T00:00:00Z"),
  });
  assert.deepEqual(readLabels(labelsPath).get("a"), {
    human_label: "fine",
    human_note: "looks right",
    labeled_at: "2026-03-01T00:00:00.000Z",
  });
  assert.equal(readLabels(labelsPath).size, 1);
  assert.deepEqual(calls[0], ["-C", "/repo", "diff", "--stat", "b..h"]);
  assert.ok(printed.some((p) => p.includes("stat")));
  assert.deepEqual(summary, { labeled: 1, remaining: 2 });
});

test("runLoop o and d print then reprompt; empty note is null; unknown key reprompts", async () => {
  const dir = tmp();
  const labelsPath = join(dir, "labels.jsonl");
  const { io, printed, prompts } = scripted(["o", "d", "zzz", "b", "", "q"]);
  const summary = await runLoop([rev("a", { head_sha: "h", base_sha: "b" })], {
    io,
    labelsPath,
    cwdOf: () => "/repo",
    git: (args) => (args[2] === "diff" && args.length === 4 ? "FULLDIFF" : "stat"),
    now: () => new Date("2026-03-01T00:00:00Z"),
  });
  assert.ok(printed.includes("FULL OUTPUT"));
  assert.ok(printed.includes("FULLDIFF"));
  assert.equal(readLabels(labelsPath).get("a")?.human_label, "broken");
  assert.equal(readLabels(labelsPath).get("a")?.human_note, null);
  assert.ok(prompts.includes("note (one line, enter for none): "));
  assert.deepEqual(summary, { labeled: 1, remaining: 0 });
});

test("runLoop treats end of input as quit and never labels", async () => {
  const labelsPath = join(tmp(), "labels.jsonl");
  const { io } = scripted([]);
  const summary = await runLoop([rev("a")], { io, labelsPath, cwdOf: () => null, git: () => null, now: () => new Date() });
  assert.deepEqual(summary, { labeled: 0, remaining: 1 });
  assert.equal(readLabels(labelsPath).size, 0);
});

test("main builds the queue from files with filters and never writes reviews", async () => {
  const dir = tmp();
  const reviewsPath = join(dir, "reviews.jsonl");
  const labelsPath = join(dir, "labels.jsonl");
  const rows = [rev("a", { verdict: "fail" }), rev("bb", { repo: "other" }), rev("ccc")];
  const body = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  writeFileSync(reviewsPath, body);
  const { io } = scripted(["b", "", "q"]);
  const base = ["--reviews", reviewsPath, "--labels", labelsPath, "--sessions", join(dir, "s")];
  const result = await main([...base, "--only-pass", "--repo", "acme/app"], { io, git: () => null });
  assert.deepEqual(result, { labeled: 1, remaining: 0 });
  assert.equal(readLabels(labelsPath).get("ccc")?.human_label, "broken");
  assert.equal(readFileSync(reviewsPath, "utf8"), body);
  const failOnly = scripted([]);
  const freshBase = ["--reviews", reviewsPath, "--labels", join(dir, "fresh.jsonl"), "--sessions", join(dir, "s")];
  const r2 = await main([...freshBase, "--only-fail"], { io: failOnly.io, git: () => null });
  assert.deepEqual(r2, { labeled: 0, remaining: 1 });
});

test("renderReview falls back for missing repo, loop and prompt version; head without base", () => {
  const out = renderReview(
    rev("a", { repo: null, loop: null, reviewer_prompt_version: null, head_sha: "h9", reviewer_kind: "blind" }),
    null,
    { index: 1, total: 2 },
  );
  assert.ok(out.includes("unknown repo"));
  assert.ok(out.includes("loop ? | blind | prompt ?"));
  assert.ok(out.split("\n").includes("h9"));
});

test("buildQueue is a permutation of the open reviews", () => {
  const reviews = Array.from({ length: 12 }, (_, i) => rev(`r${i}`, { verdict: i % 3 === 0 ? "fail" : "pass" }));
  const queue = buildQueue(reviews, new Map(), 7);
  assert.deepEqual(ids(queue).sort(), ids(reviews).sort());
});

test("renderReview truncates only above 15 issues", () => {
  const fifteen = renderReview(rev("a", { issues: Array(15).fill("i") }), null, { index: 1, total: 1 });
  assert.ok(!fifteen.includes("more"));
  const sixteen = renderReview(rev("a", { issues: Array(16).fill("i") }), null, { index: 1, total: 1 });
  assert.ok(sixteen.includes("+1 more"));
});

test("findSessionCwd ignores headers that are not session records", () => {
  const dir = tmp();
  mkdirSync(join(dir, "--x--"));
  writeFileSync(join(dir, "--x--", "t_sess-2.jsonl"), `${JSON.stringify({ type: "other", cwd: "/repo" })}\n`);
  assert.equal(findSessionCwd(dir, "sess-2"), null);
});

test("runLoop shows each review with progress, quit stops, keys are case-insensitive, other keys print nothing", async () => {
  const labelsPath = join(tmp(), "labels.jsonl");
  const { io, printed } = scripted(["x", "F", "", "q"]);
  const queue = [rev("a"), rev("bb"), rev("ccc")];
  const summary = await runLoop(queue, { io, labelsPath, cwdOf: () => null, git: () => null, now: () => new Date() });
  assert.deepEqual(summary, { labeled: 1, remaining: 2 });
  assert.equal(printed.filter((p) => p.startsWith("[")).length, 2);
  assert.ok(printed.some((p) => p.startsWith("[2/3]")));
  assert.ok(!printed.some((p) => p === "FULL OUTPUT" || p === "no diff available"));
  assert.equal(readLabels(labelsPath).get("a")?.human_label, "fine");
});

test("runLoop d without a checkout says no diff", async () => {
  const { io, printed } = scripted(["d", "q"]);
  await runLoop([rev("a")], { io, labelsPath: join(tmp(), "l.jsonl"), cwdOf: () => null, git: () => "X", now: () => new Date() });
  assert.ok(printed.includes("no diff available"));
});

test("buildQueue order is stable for a given seed", () => {
  const make = (prefix: string, verdict: "pass" | "fail") =>
    Array.from({ length: 6 }, (_, i) => rev(`${prefix}${i}`, { verdict, ts: `2026-01-0${i + 1}` }));
  const reviews = [...make("p", "pass"), ...make("f", "fail")];
  assert.equal(ids(buildQueue(reviews, new Map(), 1)).join(","), "f4,p0,f1,p4,f5,p5,f2,p2,f0,p3,f3,p1");
  assert.equal(ids(buildQueue(reviews, new Map(), 2)).join(","), "f0,p5,f2,p0,f3,p4,f5,p1,f1,p2,f4,p3");
});
