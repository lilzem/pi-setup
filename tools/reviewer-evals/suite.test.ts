import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flipsNeeded, main, renderJson, renderSuite, summarize, tally } from "./suite.ts";
import type { EvalRun } from "./suite-evals.ts";

const run = (id: "G1" | "G2" | "G3", passes: boolean[]): EvalRun => ({
  id,
  name: "n-" + id,
  title: "t",
  cases: passes.map((pass, i) => ({ id: id + "-" + i, label: "label " + i, pass, reason: pass ? "ok" : "bad " + i })),
});

test("tally gives passed, total and rate, and null for no cases", () => {
  assert.deepEqual(tally([{ pass: true }, { pass: false }, { pass: true }]), { passed: 2, total: 3, rate: 2 / 3 });
  assert.deepEqual(tally([]), { passed: 0, total: 0, rate: null });
});

test("flipsNeeded counts failing cases that must pass for the target", () => {
  assert.equal(flipsNeeded({ passed: 8, total: 10, rate: 0.8 }, 85), 1);
  assert.equal(flipsNeeded({ passed: 8, total: 10, rate: 0.8 }, 90), 1);
  assert.equal(flipsNeeded({ passed: 17, total: 20, rate: 0.85 }, 85), 0);
  assert.equal(flipsNeeded({ passed: 26, total: 29, rate: 26 / 29 }, 90), 1);
  assert.equal(flipsNeeded({ passed: 0, total: 0, rate: null }, 85), 0);
});

test("summarize pools all cases for the overall rate", () => {
  const { overall } = summarize([run("G1", [true, false]), run("G2", [true, true]), run("G3", [true])]);
  assert.deepEqual([overall.passed, overall.total], [4, 5]);
});

test("renderSuite prints the table, gaps and every failing case", () => {
  const text = renderSuite([run("G1", [true, false]), run("G2", [true, true]), run("G3", [])]);
  assert.match(text, /\| G1 \| n-G1 \| 1 \| 2 \| 50\.0% \| 1 more \| 1 more \|/);
  assert.match(text, /\| G3 \| n-G3 \| 0 \| 0 \| n\/a \| n\/a \| n\/a \|/);
  assert.match(text, /\| all \| overall \| 3 \| 4 \| 75\.0% \| 1 more \| 1 more \|/);
  assert.match(text, /- G1-1 \| label 1 \| bad 1/);
  assert.match(text, /No failing cases\./);
});

test("renderJson has overall and per-eval numbers with failing cases", () => {
  const parsed = JSON.parse(renderJson([run("G1", [true, false, true, true, true, true, true, true, true, true])]));
  assert.equal(parsed.overall.pass_rate, 0.9);
  assert.equal(parsed.evals[0].flips_to_85, 0);
  assert.equal(parsed.evals[0].failing[0].id, "G1-1");
});

test("main reads reviews, writes --out and exits 1 below --min-pass", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-"));
  const reviews = join(dir, "reviews.jsonl");
  const bad = { review_id: "a", source: "betterskills-chain", reviewer_kind: "blind", session_id: "s1", ts: "2026-01-01T00:00:00Z", task: "E1 blind visual review", issues: [], verdict: "pass", loop: 1, output: "I did not view all of the pairs", miss_signals: [] };
  writeFileSync(reviews, JSON.stringify(bad) + "\n");
  const out = join(dir, "out.md");
  assert.equal(main(["--reviews", reviews, "--out", out, "--min-pass", "85"]), 1);
  assert.match(readFileSync(out, "utf8"), /\| all \| overall \| 1 \| 2 \| 50\.0% \|/);
  assert.equal(main(["--reviews", reviews, "--out", out, "--min-pass", "50"]), 0);
  assert.equal(main(["--reviews", reviews, "--out", join(dir, "o.json"), "--json"]), 0);
});
