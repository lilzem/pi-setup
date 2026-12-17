import { test } from "node:test";
import assert from "node:assert/strict";
import { scanSession, sessionEvents } from "./sources/pi-sessions.ts";

const j = (o: object) => JSON.stringify(o);
const header = j({ type: "session", id: "sess1", cwd: "/work/app", timestamp: "2026-01-01T00:00:00.000Z" });
const user = (text: string, ts: string) =>
  j({ type: "message", timestamp: ts, message: { role: "user", content: [{ type: "text", text }] } });
const assistantCall = (name: string, args: object, ts: string) =>
  j({ type: "message", timestamp: ts, message: { role: "assistant", content: [{ type: "toolCall", id: "c", name, arguments: args }] } });
const reviewResult = (toolCallId: string, ts: string, results: object[], isError = false) =>
  j({ type: "message", timestamp: ts, message: { role: "toolResult", toolName: "subagent", toolCallId, isError, content: [], details: { mode: "single", results } } });
const result = (task: string, finalText: string, extra: object = {}) => ({
  agent: "reviewer",
  task,
  exitCode: 0,
  model: "claude-x",
  usage: { cost: 0.25 },
  messages: [
    { role: "assistant", content: [{ type: "text", text: "draft" }] },
    { role: "assistant", content: [{ type: "text", text: finalText }, { type: "thinking", thinking: "skip" }, { type: "text", text: " tail" }] },
  ],
  ...extra,
});

test("extracts a review with final text, model, cost, cwd and session id", () => {
  const text = [header, user("go", "2026-01-01T00:00:01Z"), reviewResult("tc1", "2026-01-01T00:00:02Z", [result("Review it\nmore", "## Summary\nok")])].join("\n");
  const scan = scanSession(text);
  assert.equal(scan.id, "sess1");
  assert.equal(scan.cwd, "/work/app");
  assert.equal(scan.reviews.length, 1);
  const r = scan.reviews[0];
  assert.equal(r.toolCallId, "tc1");
  assert.equal(r.index, 0);
  assert.equal(r.task, "Review it\nmore");
  assert.equal(r.output, "## Summary\nok tail");
  assert.equal(r.model, "claude-x");
  assert.equal(r.costUsd, 0.25);
  assert.equal(r.ts, "2026-01-01T00:00:02Z");
});

test("ignores non-reviewer agents but keeps position index for reviewers", () => {
  const text = [header, reviewResult("tc", "2026-01-01T00:00:02Z", [{ agent: "worker", messages: [] }, result("t", "out")])].join("\n");
  const scan = scanSession(text);
  assert.equal(scan.reviews.length, 1);
  assert.equal(scan.reviews[0].index, 1);
});

test("skips error results without details and results with no output", () => {
  const errored = j({ type: "message", timestamp: "2026-01-01T00:00:02Z", message: { role: "toolResult", toolName: "subagent", toolCallId: "e", isError: true, content: [] } });
  const empty = reviewResult("e2", "2026-01-01T00:00:03Z", [{ agent: "reviewer", task: "t", messages: [] }]);
  assert.equal(scanSession([header, errored, empty].join("\n")).reviews.length, 0);
});

test("loop counts reviews since last user message", () => {
  const text = [
    header,
    user("a", "2026-01-01T00:00:01Z"),
    reviewResult("t1", "2026-01-01T00:00:02Z", [result("t", "o1")]),
    reviewResult("t2", "2026-01-01T00:00:03Z", [result("t", "o2")]),
    user("b", "2026-01-01T00:00:04Z"),
    reviewResult("t3", "2026-01-01T00:00:05Z", [result("t", "o3")]),
  ].join("\n");
  assert.deepEqual(scanSession(text).reviews.map((r) => r.loop), [1, 2, 1]);
});

test("after-events run until the next reviewer review", () => {
  const text = [
    header,
    reviewResult("t1", "2026-01-01T00:00:02Z", [result("t", "o1")]),
    user("fix it", "2026-01-01T00:00:03Z"),
    assistantCall("edit", { path: "/work/app/src/a.ts" }, "2026-01-01T00:00:04Z"),
    assistantCall("write", { file_path: "/work/app/b.ts" }, "2026-01-01T00:00:05Z"),
    assistantCall("bash", { command: "ls" }, "2026-01-01T00:00:06Z"),
    reviewResult("t2", "2026-01-01T00:00:07Z", [result("t", "o2")]),
    user("later", "2026-01-01T00:00:08Z"),
  ].join("\n");
  const [first, second] = scanSession(text).reviews;
  assert.deepEqual(first.after, [
    { kind: "user" },
    { kind: "edit", path: "/work/app/src/a.ts" },
    { kind: "edit", path: "/work/app/b.ts" },
    { kind: "activity" },
  ]);
  assert.deepEqual(second.after, [{ kind: "user" }]);
});

test("assistant text without tool calls is not activity", () => {
  const text = [
    header,
    reviewResult("t1", "2026-01-01T00:00:02Z", [result("t", "o1")]),
    j({ type: "message", timestamp: "2026-01-01T00:00:03Z", message: { role: "assistant", content: [{ type: "text", text: "relay" }] } }),
  ].join("\n");
  assert.deepEqual(scanSession(text).reviews[0].after, []);
});

test("session name, first user text, first assistant model and cost are captured", () => {
  const text = [
    header,
    j({ type: "session_info", timestamp: "2026-01-01T00:00:00Z", name: "bs-E1-rv1" }),
    user("PROMPT E1 review 1", "2026-01-01T00:00:01Z"),
    j({ type: "message", timestamp: "2026-01-01T00:00:02Z", message: { role: "assistant", model: "opus", usage: { cost: { total: 0.5 } }, content: [{ type: "text", text: "x" }] } }),
    j({ type: "message", timestamp: "2026-01-01T00:00:03Z", message: { role: "assistant", model: "opus", usage: { cost: { total: 0.25 } }, content: [{ type: "text", text: "y" }] } }),
    "garbage",
  ].join("\n");
  const scan = scanSession(text);
  assert.equal(scan.name, "bs-E1-rv1");
  assert.equal(scan.firstUserText, "PROMPT E1 review 1");
  assert.equal(scan.firstModel, "opus");
  assert.equal(scan.totalCostUsd, 0.75);
  assert.equal(scan.startedAt, "2026-01-01T00:00:00.000Z");
});

test("first review without a user message has loop 1", () => {
  const text = [header, reviewResult("t1", "2026-01-01T00:00:02Z", [result("t", "o")])].join("\n");
  assert.equal(scanSession(text).reviews[0].loop, 1);
});

test("two reviewers in one result get consecutive loops", () => {
  const text = [header, reviewResult("t1", "2026-01-01T00:00:02Z", [result("t", "a"), result("t", "b")])].join("\n");
  assert.deepEqual(scanSession(text).reviews.map((r) => r.loop), [1, 2]);
});

test("tool results from other tools and non-array results are ignored", () => {
  const other = j({ type: "message", timestamp: "t", message: { role: "toolResult", toolName: "bash", toolCallId: "x", details: { results: [result("t", "o")] } } });
  const bad = j({ type: "message", timestamp: "t", message: { role: "toolResult", toolName: "subagent", toolCallId: "y", details: { results: "no" } } });
  assert.equal(scanSession([header, other, bad].join("\n")).reviews.length, 0);
});

test("tool calls without path or arguments, and non-edit tools with a path, are plain activity", () => {
  const noArgs = j({ type: "message", timestamp: "t", message: { role: "assistant", content: [{ type: "toolCall", id: "c", name: "edit" }] } });
  const text = [
    header,
    reviewResult("t1", "2026-01-01T00:00:02Z", [result("t", "o1")]),
    noArgs,
    assistantCall("read", { path: "/work/app/a.ts" }, "t"),
  ].join("\n");
  assert.deepEqual(scanSession(text).reviews[0].after, [{ kind: "activity" }, { kind: "activity" }]);
});

test("session_info without the right type or name does not set the name", () => {
  const text = [header, j({ type: "custom", name: "bs-X-rv1" }), j({ type: "session_info" })].join("\n");
  assert.equal(scanSession(text).name, null);
});

test("only text items contribute to the final output", () => {
  const odd = { agent: "reviewer", task: "t", messages: [{ role: "assistant", content: [{ type: "thinking", text: "hidden" }, { type: "text", text: "shown" }] }] };
  assert.equal(scanSession([header, reviewResult("t", "2026-01-01T00:00:02Z", [odd])].join("\n")).reviews[0].output, "shown");
});

test("sessionEvents lists tool results in order with text and reviewer flag", () => {
  const plain = j({ type: "message", timestamp: "2026-01-01T00:00:03Z", message: { role: "toolResult", toolName: "edit", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] } });
  const text = [header, user("go", "2026-01-01T00:00:01Z"), "garbage", plain, reviewResult("tc1", "2026-01-01T00:00:04Z", [result("t", "out")])].join("\n");
  assert.deepEqual(sessionEvents(text), [
    { ts: "2026-01-01T00:00:03Z", text: "ab", reviewer: false },
    { ts: "2026-01-01T00:00:04Z", text: "", reviewer: true },
  ]);
});

test("sessionEvents does not flag non-reviewer subagent results", () => {
  const text = reviewResult("tc2", "2026-01-01T00:00:05Z", [result("t", "out", { agent: "worker" })]);
  assert.deepEqual(sessionEvents(text).map((e) => e.reviewer), [false]);
});

test("sessionEvents tolerates message entries without a message and subagent results without details", () => {
  const text = [
    j({ type: "message", timestamp: "2026-01-01T00:00:01Z" }),
    j({ type: "message", timestamp: "2026-01-01T00:00:02Z", message: { role: "toolResult", toolName: "subagent", content: [] } }),
  ].join("\n");
  assert.deepEqual(sessionEvents(text), [{ ts: "2026-01-01T00:00:02Z", text: "", reviewer: false }]);
});

const assistant = (text: string, ts: string) =>
  j({ type: "message", timestamp: ts, message: { role: "assistant", content: [{ type: "text", text }] } });

test("subagent result from another agent counts as a review when it ends with a verdict marker", () => {
  const text = [header, user("go", "t1"), reviewResult("tc1", "t2", [result("check", "notes\nVERDICT: PASS\n", { agent: "worker" })])].join("\n");
  assert.equal(scanSession(text).reviews.length, 1);
});

test("subagent result from another agent is not a review without role or marker", () => {
  const text = [header, user("go", "t1"), reviewResult("tc1", "t2", [result("fix it", "done", { agent: "worker" })])].join("\n");
  assert.equal(scanSession(text).reviews.length, 0);
});

test("top-level session with a reviewer role prompt is one review", () => {
  const text = [header, user("You are a BLIND visual reviewer. Judge it.", "t1"), assistant("looks off", "t2"), assistant("final\nVERDICT: FAIL", "t3")].join("\n");
  const reviews = scanSession(text).reviews;
  assert.equal(reviews.length, 1);
  assert.deepEqual(
    { sessionId: reviews[0].sessionId, cwd: reviews[0].cwd, toolCallId: reviews[0].toolCallId, index: reviews[0].index, task: reviews[0].task, output: reviews[0].output, ts: reviews[0].ts },
    { sessionId: "sess1", cwd: "/work/app", toolCallId: "session", index: 0, task: "You are a BLIND visual reviewer. Judge it.", output: "final\nVERDICT: FAIL", ts: "t3" },
  );
});

test("top-level session ending with a verdict marker is a review", () => {
  const text = [header, user("look at the PR", "t1"), assistant("VERDICT: PASS", "t2")].join("\n");
  assert.equal(scanSession(text).reviews.length, 1);
});

test("top-level fix and triage sessions are not reviews", () => {
  const fix = [header, user("Fresh session. Read these blind review files and fix the findings", "t1"), assistant("fixed", "t2")].join("\n");
  const triage = [header, user("You are the TRIAGE step (no code changes). Read these blind review files", "t1"), assistant("plan", "t2")].join("\n");
  assert.equal(scanSession(fix).reviews.length, 0);
  assert.equal(scanSession(triage).reviews.length, 0);
});

test("top-level session without an assistant reply is not a review", () => {
  const text = [header, user("You are the reviewer.", "t1")].join("\n");
  assert.equal(scanSession(text).reviews.length, 0);
});

const costed = (text: string, cost: number, ts: string) =>
  j({ type: "message", timestamp: ts, message: { role: "assistant", model: "m", usage: { cost: { total: cost } }, content: [{ type: "text", text }] } });

test("top-level review is the final turn: last user prompt, its cost, final reply ts", () => {
  const text = [
    header,
    user("You are the reviewer. Plan.", "t1"),
    costed("plan", 1, "t2"),
    user("commit and push", "t3"),
    costed("pushed\nVERDICT: PASS", 0.5, "t4"),
  ].join("\n");
  const [review] = scanSession(text).reviews;
  assert.deepEqual({ task: review.task, costUsd: review.costUsd, ts: review.ts }, { task: "commit and push", costUsd: 0.5, ts: "t4" });
});

test("a long normal session whose first prompt is a reviewer role is not a review", () => {
  const text = [header, user("You are the reviewer. Plan.", "t1"), costed("plan", 1, "t2"), user("commit and push", "t3"), costed("pushed", 0.5, "t4")].join("\n");
  assert.equal(scanSession(text).reviews.length, 0);
});

test("top-level review counts assistant cost after the last user message, including tool-only turns", () => {
  const text = [header, user("You are the reviewer.", "t1"), costed("VERDICT: PASS", 1, "t2"), assistantCall("bash", {}, "t3")].join("\n");
  assert.equal(scanSession(text).reviews[0].costUsd, 1);
});

test("top-level session whose final turn ran a subagent review yields only the subagent review", () => {
  const text = [header, user("check it", "t1"), reviewResult("tc1", "t2", [result("Review", "ok")]), assistant("VERDICT: PASS", "t3")].join("\n");
  const reviews = scanSession(text).reviews;
  assert.deepEqual(reviews.map((r) => r.toolCallId), ["tc1"]);
});

test("a subagent review in an earlier turn does not hide the top-level review of the final turn", () => {
  const text = [header, user("check it", "t1"), reviewResult("tc1", "t2", [result("Review", "ok")]), user("again", "t3"), assistant("VERDICT: PASS", "t4")].join("\n");
  assert.deepEqual(scanSession(text).reviews.map((r) => r.toolCallId), ["tc1", "session"]);
});

test("sessionEvents flags subagent results that are reviews by marker", () => {
  const text = [header, reviewResult("tc1", "t2", [result("check", "VERDICT: PASS\n", { agent: "worker" })])].join("\n");
  assert.equal(sessionEvents(text)[0].reviewer, true);
});

test("provider-agnostic: DeepSeek think tags, OpenAI string content and the message provider", () => {
  const ds = result("Review it", "", { model: "deepseek-reasoner", provider: "deepseek", messages: [{ role: "assistant", content: "<think>VERDICT: PASS</think>\n| a | FAIL | x |\nVERDICT: FAIL" }] });
  const oa = result("Review it", "", { model: "gpt-5", messages: [{ role: "assistant", content: [{ type: "reasoning", summary: [] }, { type: "output_text", text: "VERDICT: PASS" }] }] });
  const reply = j({ type: "message", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", provider: "openai", model: "gpt-5", content: "hi" } });
  const scan = scanSession([header, user("go", "2026-01-01T00:00:00Z"), reply, reviewResult("tc", "2026-01-01T00:00:02Z", [ds, oa])].join("\n"));
  assert.equal(scan.firstProvider, "openai");
  assert.equal(scan.reviews[0].output, "| a | FAIL | x |\nVERDICT: FAIL");
  assert.equal(scan.reviews[0].provider, "deepseek");
  assert.equal(scan.reviews[1].output, "VERDICT: PASS");
  assert.equal(scan.reviews[1].provider, null);
});

