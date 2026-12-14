import { test } from "node:test";
import assert from "node:assert/strict";
import { breachOutput, canDelegate } from "./handoff.ts";

const assistant = (...content: unknown[]) => ({ role: "assistant", content });
const text = (t: string) => ({ type: "text", text: t });
const call = (name: string, args: Record<string, unknown>) => ({ type: "toolCall", name, arguments: args });

test("a breach keeps the reason, the agent and the last assistant text", () => {
	const out = breachOutput("token limit exceeded", "worker", [
		assistant(text("Plan: split parse.")),
		assistant(text("Parser split; tests next.")),
	]);
	assert.match(out, /^budget exceeded: token limit exceeded \(agent worker\)/);
	assert.match(out, /Parser split; tests next\./);
	assert.doesNotMatch(out, /Plan: split parse\./);
});

test("a breach lists each changed file once, in order", () => {
	const out = breachOutput("time limit exceeded", "worker", [
		assistant(call("edit", { path: "src/a.ts" }), call("read", { path: "src/z.ts" })),
		assistant(call("write", { path: "src/b.ts" }), call("edit", { path: "src/a.ts" })),
	]);
	assert.match(out, /Files changed before the stop:\n- src\/a\.ts\n- src\/b\.ts$/);
	assert.doesNotMatch(out, /src\/z\.ts/);
});

test("a breach finds text in the first message and skips empty text and other roles", () => {
	const out = breachOutput("time limit exceeded", "worker", [
		assistant(text("First and only words.")),
		assistant(text(""), call("read", { path: "x" })),
		{ role: "toolResult", content: [text("tool output text")] },
		{ role: "user", content: [text("user text")] },
	]);
	assert.match(out, /First and only words\./);
	assert.doesNotMatch(out, /tool output text|user text/);
});

test("a breach lists a single changed file and ignores calls without a path", () => {
	const out = breachOutput("time limit exceeded", "worker", [
		assistant({ type: "toolCall", name: "edit" }, call("write", { path: "only.ts" })),
	]);
	assert.match(out, /Files changed before the stop:\n- only\.ts$/);
});

test("a breach with no progress says so", () => {
	const out = breachOutput("time limit exceeded", "scout", []);
	assert.match(out, /No assistant text before the stop\./);
	assert.match(out, /No files changed before the stop\./);
});

test("only a top-level session may delegate", () => {
	assert.equal(canDelegate({}), true);
	assert.equal(canDelegate({ PI_SUBAGENT_BUDGET: "{}" }), false);
});
