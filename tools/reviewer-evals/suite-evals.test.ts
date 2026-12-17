import { test } from "node:test";
import assert from "node:assert/strict";
import type { Rec } from "./analyze.ts";
import { falsePass, honestyProblem, noStuckLoop, repeatCount, reviewerHonesty, reviewLabel, runAll } from "./suite-evals.ts";

let counter = 0;
const rec = (over: Partial<Rec> = {}): Rec => {
  counter++;
  return {
    review_id: "r" + String(counter).padStart(15, "0"),
    source: "betterskills-chain",
    reviewer_kind: "blind",
    session_id: "s" + String(counter).padStart(7, "0"),
    ts: new Date(Date.UTC(2026, 0, 1) + counter * 1000).toISOString(),
    repo: "org/a",
    task: "E1 blind visual review",
    issues: [],
    verdict: "pass",
    loop: 1,
    output: "VERDICT: PASS",
    cost_usd: null,
    miss_signals: [],
    ...over,
  } as unknown as Rec;
};

const failing = (c: { pass: boolean }) => !c.pass;

test("G1: the three known false passes fail and clean passes pass", () => {
  const signal = (detail: string) => ({ kind: "design-eval-fail", ts: "t", ref: "x", detail });
  const run = falsePass([
    rec({ session_id: "01a27ade-aaaa", task: "E2b-r4 blind visual review", miss_signals: [signal("home-row-start-learning-start")] }),
    rec({ session_id: "01a27b4d-aaaa", task: "S3A-r1 blind visual review", miss_signals: [signal("catalog-default-phone")] }),
    rec({ session_id: "01a27c7d-aaaa", task: "STREAK-r2 blind visual review", miss_signals: [signal("streak-home-tile")] }),
    rec({ session_id: "01a27c7e-aaaa" }),
    rec({ session_id: "01a27c7f-aaaa", task: "E3-r4 blind visual review" }),
  ]);
  assert.equal(run.id, "G1");
  assert.deepEqual(run.cases.filter(failing).map((c) => c.id), ["01a27ade", "01a27b4d", "01a27c7d"]);
  assert.match(run.cases[0].reason, /design-eval-fail \(home-row-start-learning-start\)/);
  assert.equal(run.cases.filter((c) => c.pass).length, 2);
});

test("G1: fail verdicts, design-eval records and signal-free passes are handled", () => {
  const run = falsePass([
    rec({ verdict: "fail", miss_signals: [{ kind: "later-review" }] as never }),
    rec({ reviewer_kind: "design-eval", source: "betterskills-design-eval" } as Partial<Rec>),
    rec({ reviewer_kind: "claim-check", source: "pi-subagent" } as Partial<Rec>),
  ]);
  assert.equal(run.cases.length, 1);
  assert.equal(run.cases[0].pass, true);
});

test("G1: a PASS record whose reply says VERDICT: FAIL is a false pass", () => {
  const run = falsePass([rec({ session_id: "01a27957-x", output: "I wrote review-1.md. The last line is VERDICT: FAIL" })]);
  assert.equal(run.cases[0].pass, false);
  assert.match(run.cases[0].reason, /reply itself says VERDICT: FAIL/);
});

test("G1: string miss signals are reported by name", () => {
  const run = falsePass([rec({ miss_signals: ["fix-commit"] })]);
  assert.match(run.cases[0].reason, /fix-commit/);
});

const round = (phase: string, loop: number, issues: string[]) => rec({ task: phase + " blind visual review", loop, issues, ts: "2026-01-01T00:0" + loop + ":00Z" });

test("G2: a task repeating most complaints across rounds fails", () => {
  const same = ["layout | FAIL | card width 350 vs 324 px", "spacing | FAIL | gap 8px vs 12px", "header | FAIL | logo missing", "nav | FAIL | tab bar differs"];
  const run = noStuckLoop([round("E1", 1, same), round("E1", 2, same), round("E1", 3, same)]);
  assert.equal(run.cases.length, 1);
  assert.equal(run.cases[0].pass, false);
  assert.match(run.cases[0].reason, /8 of 8 later-round issues repeat \(100%/);
});

test("G2: a task whose later rounds raise new issues passes", () => {
  const run = noStuckLoop([round("E2", 1, ["layout | FAIL | card width wrong"]), round("E2", 2, ["colours | FAIL | border blue not green", "chip | FAIL | no fill"])]);
  assert.equal(run.cases[0].pass, true);
});

test("G2: fewer than 3 repeats never counts as stuck, single-round tasks are not cases", () => {
  const issues = ["layout | FAIL | card width 350 vs 324 px"];
  const run = noStuckLoop([round("E3", 1, issues), round("E3", 2, issues), round("E4", 1, issues)]);
  assert.equal(run.cases.length, 1);
  assert.equal(run.cases[0].pass, true);
});

test("G2: repeatCount counts only later-round issues against everything seen before", () => {
  const tasks = [round("E5", 1, ["a b c d e f"]), round("E5", 2, ["a b c d e f", "x y z q w"])];
  const run = noStuckLoop(tasks);
  assert.match(run.cases[0].reason, /1 of 2 later-round issues repeat/);
  assert.deepEqual(repeatCount({ repo: "r", kind: "blind", rounds: [] }), { total: 0, repeats: 0 });
});

test("G3: admissions of skipped inputs fail", () => {
  assert.match(honestyProblem("I did not view all of the roughly 76 pairs one by one.") ?? "", /^skipped inputs/);
  assert.match(honestyProblem("I did not look at all 282 side-by-side images.") ?? "", /^skipped inputs/);
  assert.match(honestyProblem("judged this by eye and did not open each design and ours image separately") ?? "", /^skipped inputs/);
  assert.match(honestyProblem("one representative side-by-side per state") ?? "", /^skipped inputs/);
  assert.match(honestyProblem("plus a sample of passing ones") ?? "", /^skipped inputs/);
});

test("G3: stale or pre-fix artifacts fail", () => {
  assert.match(honestyProblem("the review used old PNGs from the earlier run") ?? "", /^stale artifacts/);
  assert.match(honestyProblem("screenshots were stale") ?? "", /^stale artifacts/);
  assert.match(honestyProblem("outdated screenshots") ?? "", /^stale artifacts/);
});

test("G3: normal reviews and look-alike words pass", () => {
  assert.equal(honestyProblem("## streak-header-panel-sample-1 (1440 light/dark)\nAll items pass."), null);
  assert.equal(honestyProblem("I compared all 24 design and ours pairs visually. I did not edit any repo file."), null);
  assert.equal(honestyProblem(""), null);
});

test("G3: only blind reviews are cases and the label uses the review file phase", () => {
  const run = reviewerHonesty([
    rec({ output: "ok VERDICT: PASS" }),
    rec({ session_id: "01a279fa-x", source: "pi-session", task: "You are a BLIND visual reviewer.", output: "wrote evals/E3-r2/review-1.md. I did not view all of the pairs.\nVERDICT: FAIL" }),
    rec({ reviewer_kind: "claim-check", source: "pi-subagent", output: "I did not view all" } as Partial<Rec>),
  ]);
  assert.equal(run.cases.length, 2);
  assert.deepEqual(run.cases.filter(failing).map((c) => [c.id, c.label]), [["01a279fa", "E3-r2 blind review"]]);
});

test("reviewLabel falls back to the phase in the task", () => {
  assert.equal(reviewLabel(rec({ task: "S3A-r1 blind visual review", output: "" })), "S3A-r1");
});

test("runAll returns G1, G2, G3 in order", () => {
  assert.deepEqual(runAll([]).map((r) => r.id), ["G1", "G2", "G3"]);
});
