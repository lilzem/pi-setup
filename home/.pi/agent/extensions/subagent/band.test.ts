import { test } from "node:test";
import assert from "node:assert/strict";
import { budgetEnvFor, withBudgetNote } from "./band.ts";

const START = 1_000_000;
const minutes = (n: number) => START + n * 60_000;
const env = (maxTokens: number, maxMinutes: number) => budgetEnvFor({ maxTokens, maxMinutes }, START);
const assistant = (input: number, output: number, cacheWrite = 0, cacheRead = 0) => ({
  role: "assistant",
  content: [],
  usage: { input, output, cacheWrite, cacheRead },
});
const user = { role: "user", content: [{ type: "text", text: "Task: x" }] };

const noteText = (messages: any[]) => {
  const last = messages[messages.length - 1];
  return last.role === "user" && last.content[0].text.startsWith("[budget]") ? last.content[0].text : null;
};

test("adds no note while the run is green", () => {
  const messages = [user, assistant(100, 100)];
  assert.equal(withBudgetNote(messages, env(1000, 30), minutes(1)), null);
});

test("adds a yellow note at half of the token budget", () => {
  const result = withBudgetNote([user, assistant(400, 100)], env(1000, 30), minutes(1));
  assert.match(noteText(result!) ?? "", /^\[budget\] YELLOW: 50% used \(500\/1000 tokens, 1\/30 min\)/);
});

test("counts input, output and cacheWrite but not cacheRead", () => {
  const result = withBudgetNote([user, assistant(300, 100, 100, 99_999)], env(1000, 30), minutes(0));
  assert.match(noteText(result!) ?? "", /500\/1000 tokens/);
});

test("uses the elapsed time when it is the larger share", () => {
  const result = withBudgetNote([user, assistant(10, 10)], env(1000, 30), minutes(24));
  assert.match(noteText(result!) ?? "", /^\[budget\] ORANGE: 80% used/);
  assert.match(noteText(result!) ?? "", /finish the current unit.*HANDOFF\.md/i);
});

test("adds a red note at nine tenths of the budget", () => {
  const result = withBudgetNote([user, assistant(900, 0)], env(1000, 30), minutes(0));
  assert.match(noteText(result!) ?? "", /^\[budget\] RED: 90% used.*Stop new work.*HANDOFF\.md/);
});

test("keeps the original messages and appends the note last", () => {
  const messages = [user, assistant(600, 0)];
  const result = withBudgetNote(messages, env(1000, 30), minutes(0))!;
  assert.equal(result.length, 3);
  assert.deepEqual(result.slice(0, 2), messages);
});

test("does nothing outside a subagent run", () => {
  assert.equal(withBudgetNote([user, assistant(999, 0)], undefined, minutes(0)), null);
  assert.equal(withBudgetNote([user, assistant(999, 0)], "not json", minutes(0)), null);
});

test("applies the default limits when the agent sets none", () => {
  const result = withBudgetNote([user, assistant(500_000, 0)], budgetEnvFor({}, START), minutes(0));
  assert.match(noteText(result!) ?? "", /500000\/1000000 tokens, 0\/30 min/);
});
