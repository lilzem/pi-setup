import { test } from "node:test";
import assert from "node:assert/strict";
import { hasReviewerRole, inlineVerdict, lastAssistantText, isReview, isReviewConversation, isReviewResult, reviewMarker } from "./review-detect.ts";

const markerCases: Array<[string, string, "pass" | "fail" | null]> = [
  ["plain pass", "notes\nVERDICT: PASS", "pass"],
  ["plain fail", "VERDICT: FAIL\n", "fail"],
  ["bold", "**VERDICT: FAIL**", "fail"],
  ["bold label only", "**VERDICT:** PASS", "pass"],
  ["backticks", "`VERDICT: PASS`", "pass"],
  ["lowercase", "verdict: pass", "pass"],
  ["last marker wins", "VERDICT: FAIL\nfixed\nVERDICT: PASS", "pass"],
  ["text after on the same line", "VERDICT: PASS because", null],
  ["mid-sentence", "the VERDICT: PASS is wrong", null],
  ["no marker", "## Summary\nall good", null],
  ["empty", "", null],
];

for (const [name, text, expected] of markerCases) {
  test(`reviewMarker: ${name}`, () => assert.equal(reviewMarker(text), expected));
}

const roleCases: Array<[string, string, boolean]> = [
  ["blind visual reviewer", "You are a BLIND visual reviewer. Look at the screenshots.", true],
  ["the reviewer", "You are the reviewer. Check the diff.", true],
  ["act as", "Act as a code reviewer for this PR.", true],
  ["named agent", "Use the agent named `reviewer` on this.", true],
  ["fix prompt", "Fresh session. Read /x/review-1.md these blind review files and fix the findings", false],
  ["triage prompt", "You are the TRIAGE step (no code changes...). Read /x these blind review files", false],
  ["preamble then role", "Fresh session. You are the reviewer. Check the diff.", true],
  ["role after colon", "Write a prompt: You are a code reviewer. Check things.", false],
  ["role of essay tone", "You are a reviewer of my essay tone, help me write", false],
  ["role of the diff", "You are a reviewer of the diff. Look.", true],
  ["role late in prompt", "Please help with the build. You are the reviewer.", false],
  ["fix reviewer findings", "Fix the issues the reviewer found", false],
  ["fix with preamble", "Fresh session. Read /x/review-2.md and fix the findings in review-2.md", false],
  ["plain task", "Implement the login page", false],
  ["empty", "", false],
];

for (const [name, prompt, expected] of roleCases) {
  test(`hasReviewerRole: ${name}`, () => assert.equal(hasReviewerRole(prompt), expected));
}

test("isReview: agent reviewer alone", () => assert.equal(isReview({ prompt: "x", output: "y", agent: "reviewer" }), true));
test("isReview: marker alone", () => assert.equal(isReview({ prompt: "x", output: "VERDICT: PASS" }), true));
test("isReview: role alone", () => assert.equal(isReview({ prompt: "You are the reviewer.", output: "y" }), true));
test("isReview: none", () => assert.equal(isReview({ prompt: "fix it", output: "done", agent: "worker" }), false));

const turn = (role: string, text: string) => ({ role, content: [{ type: "text", text }] });

test("isReviewConversation: reviewer role prompt and final reply", () => {
  assert.equal(isReviewConversation([turn("user", "You are the reviewer."), turn("assistant", "fine")]), true);
});

test("isReviewConversation: marker on the final text reply, not on a later tool-only turn", () => {
  const messages = [turn("user", "check"), turn("assistant", "VERDICT: PASS"), { role: "assistant", content: [{ type: "toolCall" }] }];
  assert.equal(isReviewConversation(messages), true);
});

test("isReviewConversation: fix prompt, empty and malformed input", () => {
  assert.equal(isReviewConversation([turn("user", "fix the review findings"), turn("assistant", "done")]), false);
  assert.equal(isReviewConversation([turn("user", "You are the reviewer.")]), false);
  assert.equal(isReviewConversation(undefined), false);
});

test("subagent result is a review by its task role alone, not by a non-string task", () => {
  const reply = [{ role: "assistant", content: [{ type: "text", text: "Looks fine." }] }];
  assert.equal(isReviewResult({ agent: "worker", task: "You are the reviewer. Check the diff.", messages: reply }), true);
  assert.equal(isReviewResult({ agent: "worker", task: "Fix the failing test.", messages: reply }), false);
  assert.equal(isReviewResult({ agent: "worker", task: ["You are the reviewer."], messages: reply }), false);
});

test("isReviewConversation ignores undefined and malformed items", () => {
  const messages = [undefined, null, 5, {}, { role: 3 }, turn("user", "You are the reviewer."), undefined, turn("assistant", "fine")];
  assert.equal(isReviewConversation(messages), true);
  assert.equal(lastAssistantText([undefined, null, turn("assistant", "x")]), "x");
});

test("isReviewConversation judges the final turn, not the first prompt", () => {
  const long = [turn("user", "You are the reviewer."), turn("assistant", "ok"), turn("user", "commit and push"), turn("assistant", "pushed")];
  assert.equal(isReviewConversation(long), false);
  assert.equal(isReviewConversation([...long.slice(0, 3), turn("assistant", "pushed\nVERDICT: PASS")]), true);
  assert.equal(isReviewConversation([turn("user", "commit"), turn("assistant", "ok"), turn("user", "You are the reviewer."), turn("assistant", "fine")]), true);
});

test("inlineVerdict reads a verdict stated in prose", () => {
  assert.equal(inlineVerdict("I wrote review-1.md. The last line is `VERDICT: FAIL`."), "fail");
  assert.equal(inlineVerdict("The verdict is **VERDICT: FAIL**."), "fail");
  assert.equal(inlineVerdict("The verdict is FAIL because of one nav difference."), "fail");
  assert.equal(inlineVerdict("The verdict is PASS."), "pass");
  assert.equal(inlineVerdict("Verdict: pass"), "pass");
});

test("inlineVerdict ignores text with no stated verdict", () => {
  assert.equal(inlineVerdict("I cannot do this review. No verdict was possible."), null);
  assert.equal(inlineVerdict("Category tile: the verdict section is below."), null);
  assert.equal(inlineVerdict(""), null);
});
