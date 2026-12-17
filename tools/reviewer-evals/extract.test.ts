import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, sessionFor, summarize } from "./extract.ts";

const j = (o: object) => JSON.stringify(o);
const git = { remoteUrl: () => "git@github.com:acme/app.git", reviewerCommitBefore: () => "abc1234", reviewerPromptAt: () => Buffer.from("prompt") };

const reviewOutput = "## Files Reviewed\n- `a.ts`\n\n## Claim Check\nPASS (x)\n\n## Task Fit\nMatches\n\n## Critical (must fix)\n- None\n";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "rev-eval-"));
  const sessions = join(root, "sessions", "--proj--");
  mkdirSync(sessions, { recursive: true });
  const evalDir = join(root, "eval-dir");
  mkdirSync(join(evalDir, "evals", "E1"), { recursive: true });
  writeFileSync(
    join(sessions, "a.jsonl"),
    [
      j({ type: "session", id: "sess1", cwd: "/work/app", timestamp: "2026-01-01T00:00:00Z" }),
      j({ type: "message", timestamp: "2026-01-01T00:00:01Z", message: { role: "user", content: [{ type: "text", text: "go" }] } }),
      j({
        type: "message", timestamp: "2026-01-01T00:00:02Z",
        message: { role: "toolResult", toolName: "subagent", toolCallId: "tc1", content: [], details: { results: [
          { agent: "reviewer", task: "Review A", model: "m", usage: { cost: 0.1 }, messages: [{ role: "assistant", content: [{ type: "text", text: reviewOutput }] }] },
        ] } },
      }),
    ].join("\n"),
  );
  writeFileSync(
    join(sessions, "bs.jsonl"),
    [
      j({ type: "session", id: "bs1", cwd: "/work/app", timestamp: "2026-01-03T00:00:00Z" }),
      j({ type: "session_info", name: "bs-E1-rv1" }),
      j({ type: "message", timestamp: "2026-01-03T00:00:01Z", message: { role: "user", content: [{ type: "text", text: "Review E1 number 1" }] } }),
    ].join("\n"),
  );
  writeFileSync(join(evalDir, "evals", "E1", "review-1.md"), "| a | FAIL | bad |\n\nVERDICT: FAIL\n");
  writeFileSync(join(evalDir, "chain.status"), "15:49:00 E1-rv1 review 1 FAIL\n");
  const out = join(root, "out", "reviews.jsonl");
  const argv = ["--out", out, "--sessions", join(root, "sessions"), "--runlog", join(root, "missing.jsonl"), "--eval-dir", evalDir, "--pi-setup", "/setup"];
  return { out, argv, root };
}

test("extract twice is byte-identical, keeps labels, no duplicates", () => {
  const { out, argv } = fixture();
  const summary = main(argv, { git });
  assert.match(summary, /pi-subagent: 1/);
  assert.match(summary, /eval-dir-review: 1/);
  const first = readFileSync(out, "utf8");
  assert.equal(first.trim().split("\n").length, 2);

  assert.equal(main(argv, { git }) && readFileSync(out, "utf8"), first);

  const rows = first.trim().split("\n").map((l) => JSON.parse(l));
  rows[0].human_label = "correct";
  rows[0].human_note = "checked";
  writeFileSync(out, rows.map((r) => j(r)).join("\n") + "\n");
  main(argv, { git });
  const after = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(after.length, 2);
  assert.equal(after[0].human_label, "correct");
  assert.equal(after[0].human_note, "checked");
  assert.equal(new Set(after.map((r) => r.review_id)).size, 2);
});

test("run-log entry merges with session entry into one record", () => {
  const { out, argv, root } = fixture();
  const runlog = join(root, "runs.jsonl");
  writeFileSync(runlog, j({ schema: 1, agent: "reviewer", sessionId: "sess1", toolCallId: "tc1", index: 0, agentSha256: "0123456789abcdef", gitHead: "hh", durationMs: 77, ts: "2026-01-01T00:00:02Z", output: reviewOutput, cwd: "/work/app", task: "Review A", model: "m" }) + "\n");
  const args = argv.map((a, i) => (argv[i - 1] === "--runlog" ? runlog : a));
  main(args, { git });
  const rows = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const pi = rows.filter((r) => r.source === "pi-subagent");
  assert.equal(pi.length, 1);
  assert.equal(pi[0].reviewer_prompt_version, "sha:01234567");
  assert.equal(pi[0].reviewer_prompt_commit, null);
  assert.equal(pi[0].duration_ms, 77);
  assert.equal(pi[0].head_sha, "hh");
});

test("missing sources do not crash", () => {
  const root = mkdtempSync(join(tmpdir(), "rev-eval-empty-"));
  const out = join(root, "o.jsonl");
  const summary = main(["--out", out, "--sessions", join(root, "s"), "--runlog", join(root, "r"), "--eval-dir", join(root, "h"), "--pi-setup", root], { git });
  assert.match(summary, /total: 0/);
  assert.equal(readFileSync(out, "utf8"), "");
});

test("run-log entry without a session still produces a record with unknown session signals", () => {
  const { out, argv, root } = fixture();
  const runlog = join(root, "runs.jsonl");
  writeFileSync(runlog, j({ schema: 1, agent: "reviewer", sessionId: "gone", toolCallId: "tx", index: 0, ts: "2026-01-05T00:00:00Z", output: reviewOutput, cwd: "/work/app", task: "Orphan", model: "m" }) + "\n");
  main(argv.map((a, i) => (argv[i - 1] === "--runlog" ? runlog : a)), { git });
  const rows = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const orphan = rows.find((r) => r.session_id === "gone");
  assert.equal(orphan.task, "Orphan");
  assert.equal(orphan.loop, null);
  assert.equal(orphan.human_edited_after_pass, null);
  assert.equal(orphan.signal, "session not available");
});

test("summary orders counts descending then by name and counts human edit states", () => {
  const rec = (source: string, verdict: string, repo: string, edited: boolean | null) =>
    ({ source, verdict, repo, human_edited_after_pass: edited }) as never;
  const text = summarize([
    rec("a", "pass", "z/r", true), rec("a", "pass", "z/r", true), rec("a", "pass", "b/r", false), rec("b", "fail", "b/r", null), rec("a", "pass", "b/r", null),
  ]);
  assert.equal(
    text,
    ["total: 5", "by source:", "  a: 4", "  b: 1", "by verdict:", "  pass: 4", "  fail: 1", "by repo:", "  b/r: 3", "  z/r: 2", "human_edited_after_pass: true=2 false=1 null=2"].join("\n"),
  );
});

test("output directory is created recursively", () => {
  const { out, argv } = fixture();
  const nested = join(out, "..", "a", "b", "reviews.jsonl");
  main(argv.map((a, i) => (argv[i - 1] === "--out" ? nested : a)), { git });
  assert.equal(readFileSync(nested, "utf8").trim().split("\n").length, 2);
});

test("unparsable run-log lines are reported in the summary", () => {
  const { argv, root } = fixture();
  const runlog = join(root, "runs.jsonl");
  writeFileSync(runlog, "garbage\n");
  const summary = main(argv.map((a, i) => (argv[i - 1] === "--runlog" ? runlog : a)), { git });
  assert.match(summary, /^run-log: 1 unparsable lines skipped$/m);
  assert.doesNotMatch(main(argv, { git }), /unparsable/);
});

const readRows = (out: string) => readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const withArg = (argv: string[], flag: string, value: string) => [...argv, flag, value];

test("labels.jsonl wins over reviews.jsonl, legacy values without an entry are kept", () => {
  const { out, argv, root } = fixture();
  main(argv, { git });
  const rows = readRows(out);
  rows[0].human_label = "legacy-a";
  rows[0].human_note = "old";
  rows[1].human_label = "legacy-b";
  rows[1].human_note = "keep";
  writeFileSync(out, rows.map((r) => j(r)).join("\n") + "\n");
  const labels = join(root, "labels.jsonl");
  writeFileSync(labels, [
    j({ review_id: rows[0].review_id, human_label: "fine", human_note: "first", labeled_at: "t1" }),
    j({ review_id: rows[0].review_id, human_label: "broken", human_note: null, labeled_at: "t2" }),
  ].join("\n") + "\n");
  main(withArg(argv, "--labels", labels), { git });
  const after = readRows(out);
  assert.equal(after[0].human_label, "broken");
  assert.equal(after[0].human_note, null);
  assert.equal(after[1].human_label, "legacy-b");
  assert.equal(after[1].human_note, "keep");
});

test("labels.jsonl fills labels on fresh records and a missing labels file changes nothing", () => {
  const { out, argv, root } = fixture();
  main(withArg(argv, "--labels", join(root, "none.jsonl")), { git });
  const rows = readRows(out);
  assert.equal(rows[0].human_label, null);
  const labels = join(root, "labels.jsonl");
  writeFileSync(labels, j({ review_id: rows[1].review_id, human_label: "fine", human_note: "n", labeled_at: "t" }) + "\n");
  main(withArg(argv, "--labels", labels), { git });
  assert.deepEqual(readRows(out).map((r) => r.human_label), [null, "fine"]);
});

const failOutput = reviewOutput.replace("PASS (x)", "FAIL (x)");

function signalFixture() {
  const base = fixture();
  const { root } = base;
  const sessionPath = join(root, "sessions", "--proj--", "a.jsonl");
  const original = readFileSync(sessionPath, "utf8").split("/work/app").join(root);
  const blocked = j({ type: "message", timestamp: "2026-01-01T00:00:05Z", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "ub-mode commit gate BLOCKED. Fix" }] } });
  writeFileSync(sessionPath, `${original}\n${blocked}\n`);
  const runlog = join(root, "runs.jsonl");
  writeFileSync(runlog, j({ schema: 1, agent: "reviewer", sessionId: "other", toolCallId: "tz", index: 0, ts: "2026-01-02T00:00:00Z", output: failOutput, cwd: root, task: "Later", model: "m" }) + "\n");
  const argv = withArg(base.argv.map((a, i) => (base.argv[i - 1] === "--runlog" ? runlog : a)), "--labels", join(root, "none.jsonl"));
  return { ...base, argv };
}

const fixLog = () =>
  `${"b".repeat(40)}\t2026-01-01T06:00:00+00:00\tfeat: land\na.ts\n\n${"c".repeat(40)}\t2026-01-01T12:00:00+00:00\tfix: crash\na.ts\n`;

test("miss_signals: pass records get later-review, fix-commit and gate-fail; fail records get []", () => {
  const { out, argv } = signalFixture();
  main(argv, { git, gitLog: fixLog });
  const rows = readRows(out);
  const pass = rows.find((r) => r.verdict === "pass");
  const fails = rows.filter((r) => r.verdict === "fail");
  assert.deepEqual(pass.miss_signals.map((s: { kind: string }) => s.kind), ["gate-fail", "fix-commit", "later-review"]);
  assert.equal(pass.miss_signals[1].ref, "ccccccc");
  assert.equal(pass.miss_signals[2].detail, "a.ts");
  assert.ok(fails.length >= 1);
  for (const f of fails) assert.deepEqual(f.miss_signals, []);
});

test("miss_signals: rerun is byte-identical and git failure yields no fix-commit", () => {
  const { out, argv } = signalFixture();
  main(argv, { git, gitLog: () => null });
  const first = readFileSync(out, "utf8");
  main(argv, { git, gitLog: () => null });
  assert.equal(readFileSync(out, "utf8"), first);
  const pass = readRows(out).find((r) => r.verdict === "pass");
  assert.deepEqual(pass.miss_signals.map((s: { kind: string }) => s.kind), ["gate-fail", "later-review"]);
});

test("miss_signals: pr-thread only with --with-pr", () => {
  const { out, argv } = signalFixture();
  const calls: string[][] = [];
  const gh = (args: string[]) => (calls.push(args), `{"id":7,"path":"a.ts","created_at":"2026-01-04T00:00:00Z","html_url":"u"}\n`);
  main(argv, { git, gitLog: () => null, gh });
  assert.equal(calls.length, 0);
  assert.ok(!readRows(out).some((r) => r.miss_signals.some((s: { kind: string }) => s.kind === "pr-thread")));
  main([...argv, "--with-pr"], { git, gitLog: () => null, gh });
  assert.ok(calls.length > 0);
  const pass = readRows(out).find((r) => r.verdict === "pass");
  assert.ok(pass.miss_signals.some((s: { kind: string; ref: string }) => s.kind === "pr-thread" && s.ref === "7"));
});

test("miss_signals: design-eval-fail for a eval-dir pass followed by a failing summary", () => {
  const { out, argv, root } = fixture();
  const evals = join(root, "eval-dir", "evals", "E1");
  writeFileSync(join(evals, "review-1.md"), "VERDICT: PASS\n");
  writeFileSync(join(root, "eval-dir", "chain.status"), "15:49:00 E1-rv1 review 1 PASS\n");
  writeFileSync(join(evals, "summary.json"), j({ generatedAt: "2026-02-01T00:00:00Z", results: [{ name: "home", pass: false }, { name: "ok", pass: true }] }));
  main(withArg(argv, "--labels", join(root, "none.jsonl")), { git, gitLog: () => null });
  const bs = readRows(out).find((r) => r.source === "eval-dir-review");
  assert.equal(bs.verdict, "pass");
  assert.deepEqual(bs.miss_signals, [{ kind: "design-eval-fail", ts: "2026-02-01T00:00:00Z", ref: "E1", detail: "home" }]);
});

test("eval-dir review without a named session still produces a record", () => {
  const { out, argv, root } = fixture();
  rmSync(join(root, "sessions", "--proj--", "bs.jsonl"));
  main(argv, { git, gitLog: () => null });
  const bs = readRows(out).find((r) => r.source === "eval-dir-review");
  assert.equal(bs.session_id, null);
  assert.deepEqual(bs.miss_signals, []);
});

test("top-level review session matched by an eval-dir review is recorded once", () => {
  const { out, argv, root } = fixture();
  writeFileSync(
    join(root, "sessions", "--proj--", "bs.jsonl"),
    [
      j({ type: "session", id: "bs1", cwd: "/work/app", timestamp: "2026-01-03T00:00:00Z" }),
      j({ type: "session_info", name: "bs-E1-rv1" }),
      j({ type: "message", timestamp: "t1", message: { role: "user", content: [{ type: "text", text: "You are a BLIND visual reviewer." }] } }),
      j({ type: "message", timestamp: "t2", message: { role: "assistant", content: [{ type: "text", text: "VERDICT: FAIL" }] } }),
    ].join("\n"),
  );
  main(argv, { git });
  const rows = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(rows.filter((r) => r.session_id === "bs1").length, 1);
  assert.equal(rows.find((r) => r.session_id === "bs1").source, "eval-dir-review");
});

test("unmatched top-level review session is recorded with the marker verdict", () => {
  const { out, argv, root } = fixture();
  writeFileSync(
    join(root, "sessions", "--proj--", "solo.jsonl"),
    [
      j({ type: "session", id: "solo", cwd: "/work/app", timestamp: "2026-01-04T00:00:00Z" }),
      j({ type: "message", timestamp: "t1", message: { role: "user", content: [{ type: "text", text: "You are a BLIND visual reviewer." }] } }),
      j({ type: "message", timestamp: "t2", message: { role: "assistant", content: [{ type: "text", text: "ok\nVERDICT: FAIL" }] } }),
    ].join("\n"),
  );
  main(argv, { git });
  const rows = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const solo = rows.find((r) => r.session_id === "solo");
  assert.equal(solo.source, "pi-session");
  assert.equal(solo.verdict, "fail");
});

test("PI_EVAL_DIR sets the eval directory when --eval-dir is not passed", () => {
  const { out, argv, root } = fixture();
  const withoutEvalDir = argv.filter((_, i) => argv[i] !== "--eval-dir" && argv[i - 1] !== "--eval-dir");
  mkdirSync(join(root, "eval-dir", "evals", "ZQ9"), { recursive: true });
  writeFileSync(join(root, "eval-dir", "evals", "ZQ9", "review-1.md"), "VERDICT: PASS\n");
  process.env.PI_EVAL_DIR = join(root, "eval-dir");
  try {
    main(withoutEvalDir, { git });
  } finally {
    delete process.env.PI_EVAL_DIR;
  }
  const rows = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(rows.some((r) => r.task === "ZQ9 blind visual review"));
});

test("without --eval-dir or PI_EVAL_DIR no eval-dir records are read", () => {
  const { out, argv } = fixture();
  const noDir = argv.filter((_, i) => argv[i] !== "--eval-dir" && argv[i - 1] !== "--eval-dir");
  delete process.env.PI_EVAL_DIR;
  main(noDir, { git });
  const rows = readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(rows.every((r) => r.source !== "eval-dir-review" && r.source !== "eval-dir-design-eval"));
});

test("--eval-repo and PI_EVAL_REPO set the repo of eval-dir records with no session", () => {
  for (const viaEnv of [false, true]) {
    const { out, argv, root } = fixture();
    mkdirSync(join(root, "eval-dir", "evals", "ZQ8"), { recursive: true });
    writeFileSync(join(root, "eval-dir", "evals", "ZQ8", "review-1.md"), "VERDICT: PASS\n");
    writeFileSync(join(root, "eval-dir", "evals", "ZQ8", "summary.json"), JSON.stringify({ generatedAt: "2026-12-16T00:00:00Z", results: [{ name: "a", pass: true }] }));
    if (viaEnv) process.env.PI_EVAL_REPO = "acme/web";
    try {
      main(viaEnv ? argv : [...argv, "--eval-repo", "acme/web"], { git });
    } finally {
      delete process.env.PI_EVAL_REPO;
    }
    const rows = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(rows.find((r) => r.task === "ZQ8 blind visual review").repo, "acme/web");
    assert.equal(rows.find((r) => r.source === "eval-dir-design-eval").repo, "acme/web");
  }
});

test("sessionFor matches <phase>-rv<N> exactly or behind any prefix", () => {
  const named = new Map([["x-E1-rv1", "prefixed"], ["E2-rv1", "exact"], ["E10-rv1", "other"]]);
  assert.equal(sessionFor(named, "E1", 1), "prefixed");
  assert.equal(sessionFor(named, "E2", 1), "exact");
  assert.equal(sessionFor(named, "E0", 1), null);
});

