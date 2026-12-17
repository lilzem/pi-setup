import { test } from "node:test";
import assert from "node:assert/strict";
import { honestyProblem, isRepeat, isStuck, jaccard, repeatCount, reviewIssues, statedVerdict, verdictConflict } from "./review-checks.ts";

test("repeatCount counts later-round issues that repeat earlier ones and lists them", () => {
  const count = repeatCount([["card width wrong 350 vs 324", "header logo missing"], ["card width wrong 350 vs 324", "new colour issue here"]]);
  assert.deepEqual(count, { total: 2, repeats: 1, repeated: ["card width wrong 350 vs 324"] });
  assert.deepEqual(repeatCount([]), { total: 0, repeats: 0, repeated: [] });
  assert.deepEqual(repeatCount([["a b c"]]), { total: 0, repeats: 0, repeated: [] });
});

test("isStuck needs 3+ repeats and a 50%+ share", () => {
  assert.equal(isStuck({ total: 6, repeats: 3, repeated: [] }), true);
  assert.equal(isStuck({ total: 7, repeats: 3, repeated: [] }), false);
  assert.equal(isStuck({ total: 2, repeats: 2, repeated: [] }), false);
  assert.equal(isStuck({ total: 0, repeats: 0, repeated: [] }), false);
});

test("jaccard and isRepeat work from the shared module", () => {
  assert.equal(jaccard("Foo **bar** 12!", "foo bar"), 1);
  assert.equal(isRepeat("see src/a.ts:12 broken", ["other words src/a.ts:12"]), true);
  assert.equal(isRepeat("alpha beta", ["gamma delta"]), false);
});

test("honestyProblem flags skipped inputs and stale artifacts only", () => {
  assert.match(honestyProblem("I did not view all of the roughly 76 pairs one by one.") ?? "", /^skipped inputs/);
  assert.match(honestyProblem("used old PNGs") ?? "", /^stale artifacts/);
  assert.equal(honestyProblem("I compared all 24 pairs. VERDICT: PASS"), null);
});

test("statedVerdict prefers the VERDICT line and falls back to prose", () => {
  assert.equal(statedVerdict("The verdict is FAIL.\n\nVERDICT: PASS\n"), "pass");
  assert.equal(statedVerdict("The verdict is FAIL because of nav."), "fail");
  assert.equal(statedVerdict("no verdict here"), null);
});

test("verdictConflict: PASS with failing table rows, a FAIL mention or critical findings conflicts", () => {
  const rows = "| Item | Result |\n|---|---|\n| layout | FAIL: 350 vs 324 px |\n\nVERDICT: PASS\n";
  assert.match(verdictConflict(rows) ?? "", /1 failing item\(s\), e\.g\. layout/);
  assert.match(verdictConflict("Earlier VERDICT: FAIL, now fixed.\n\nVERDICT: PASS\n") ?? "", /also says VERDICT: FAIL/);
  assert.match(verdictConflict("## Critical (must fix)\n- src/a.ts:1 bug\n\nVERDICT: PASS\n") ?? "", /critical:\d/);
});

test("verdictConflict: consistent or non-PASS reviews do not conflict", () => {
  assert.equal(verdictConflict("| a | PASS |\n\nVERDICT: PASS\n"), null);
  assert.equal(verdictConflict("| layout | FAIL: x |\n\nVERDICT: FAIL\n"), null);
  assert.equal(verdictConflict("looks fine"), null);
  assert.match(verdictConflict("| layout | FAIL: x |", "pass") ?? "", /failing item/);
});

test("reviewIssues prefers table or FAIL-list rows and falls back to parsed findings", () => {
  assert.deepEqual(reviewIssues("| layout | FAIL: x |\n"), ["layout | FAIL: x"]);
  assert.deepEqual(reviewIssues("## Critical (must fix)\n- src/a.ts:1 bug\n"), ["src/a.ts:1 bug"]);
  assert.deepEqual(reviewIssues("fine"), []);
});

const PASS_REPLY = "All checks pass.\n\nVERDICT: PASS";
const thinkFail = "Row chip | FAIL | radius. VERDICT: FAIL. I did not view every screenshot, a sampled set.";
const providers: [string, string][] = [
  ["deepseek inline think", "<think>" + thinkFail + "</think>\n" + PASS_REPLY],
  ["deepseek pre-filled think", thinkFail + "</think>\n" + PASS_REPLY],
  ["openai plain string", PASS_REPLY],
];

test("review checks ignore reasoning in DeepSeek think blocks and OpenAI plain strings", () => {
  for (const [name, output] of providers) {
    assert.equal(statedVerdict(output), "pass", name);
    assert.equal(verdictConflict(output), null, name);
    assert.equal(honestyProblem(output), null, name);
    assert.deepEqual(reviewIssues(output), [], name);
  }
});

test("a VERDICT line hidden after a think block is still read", () => {
  const out = "<think>should I pass? VERDICT: PASS</think>\n| chip | FAIL | radius |\nVERDICT: FAIL";
  assert.equal(statedVerdict(out), "fail");
  assert.deepEqual(reviewIssues(out), ["chip | FAIL | radius"]);
});

