import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRunLog, runLogKey } from "./sources/run-log.ts";

const line = (o: object) => JSON.stringify(o);

test("keeps only reviewer entries keyed by session, call, index", () => {
  const text = [
    line({ schema: 1, agent: "reviewer", sessionId: "s1", toolCallId: "t1", index: 0, agentSha256: "abcdef0123456789", gitHead: "h1", durationMs: 5, ts: "2026-01-01T00:00:00Z", output: "o", cwd: "/x", task: "t", usage: { cost: 0.5 }, model: "m" }),
    line({ schema: 1, agent: "worker", sessionId: "s1", toolCallId: "t2", index: 0 }),
    "not json",
    "",
  ].join("\n");
  const { entries } = parseRunLog(text);
  assert.equal(entries.length, 1);
  assert.equal(runLogKey(entries[0]), "s1|t1|0");
  assert.equal(entries[0].agentSha256, "abcdef0123456789");
  assert.equal(entries[0].durationMs, 5);
});

test("missing optional fields become null", () => {
  const [e] = parseRunLog(line({ schema: 1, agent: "reviewer", sessionId: "s", toolCallId: "t", index: 1 })).entries;
  assert.equal(e.agentSha256, null);
  assert.equal(e.gitHead, null);
  assert.equal(e.durationMs, null);
  assert.equal(e.output, "");
});

test("entries without session id or tool call id are dropped; missing index is 0", () => {
  const text = [
    line({ schema: 1, agent: "reviewer", sessionId: "", toolCallId: "t", index: 0 }),
    line({ schema: 1, agent: "reviewer", sessionId: "s", toolCallId: "", index: 0 }),
    line({ schema: 1, agent: "reviewer", sessionId: "s", toolCallId: "t" }),
  ].join("\n");
  const { entries } = parseRunLog(text);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].index, 0);
});

test("non-string ids are dropped", () => {
  assert.equal(parseRunLog(line({ schema: 1, agent: "reviewer", sessionId: 5, toolCallId: "t" })).entries.length, 0);
});

test("counts unparsable lines instead of skipping silently", () => {
  const text = ["not json", line({ schema: 1, agent: "reviewer", sessionId: "s", toolCallId: "t" }), "{broken", "", "   "].join("\n");
  const result = parseRunLog(text);
  assert.equal(result.entries.length, 1);
  assert.equal(result.unparsable, 2);
});
