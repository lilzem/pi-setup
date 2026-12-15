import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { appendRunRecord, buildRunRecord, DEFAULT_RUN_LOG, runLogPath, type RunRecordInput } from "./run-log.ts";

const usage = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.5, contextTokens: 6, turns: 7 };

function input(overrides: Partial<RunRecordInput> = {}): RunRecordInput {
	return {
		runId: "run-1",
		startedAt: new Date("2026-01-01T00:00:00.000Z"),
		endedAt: new Date("2026-01-01T00:00:02.500Z"),
		sessionId: "sess-1",
		toolCallId: "call-1",
		mode: "chain",
		index: 2,
		agent: "worker",
		agentSource: "user",
		agentFile: "/agents/worker.md",
		agentSha256: "abc",
		model: "m1",
		cwd: "/work",
		gitHead: "deadbeef",
		task: "do it",
		output: "done",
		exitCode: 0,
		stopReason: "end",
		errorMessage: "boom",
		usage,
		...overrides,
	};
}

test("buildRunRecord maps every field", () => {
	assert.deepEqual(buildRunRecord(input()), {
		schema: 1,
		runId: "run-1",
		startedAt: "2026-01-01T00:00:00.000Z",
		ts: "2026-01-01T00:00:02.500Z",
		durationMs: 2500,
		sessionId: "sess-1",
		toolCallId: "call-1",
		mode: "chain",
		index: 2,
		agent: "worker",
		agentSource: "user",
		agentFile: "/agents/worker.md",
		agentSha256: "abc",
		model: "m1",
		cwd: "/work",
		gitHead: "deadbeef",
		task: "do it",
		output: "done",
		exitCode: 0,
		stopReason: "end",
		errorMessage: "boom",
		usage,
	});
});

test("buildRunRecord turns missing optional values into null", () => {
	const record = buildRunRecord(
		input({
			sessionId: undefined,
			toolCallId: undefined,
			agentSource: undefined,
			agentFile: undefined,
			agentSha256: undefined,
			model: undefined,
			gitHead: undefined,
			stopReason: undefined,
			errorMessage: undefined,
			mode: "single",
			index: 0,
		}),
	);
	assert.equal(record.sessionId, null);
	assert.equal(record.toolCallId, null);
	assert.equal(record.agentSource, null);
	assert.equal(record.agentFile, null);
	assert.equal(record.agentSha256, null);
	assert.equal(record.model, null);
	assert.equal(record.gitHead, null);
	assert.equal(record.stopReason, null);
	assert.equal(record.errorMessage, null);
	assert.equal(record.mode, "single");
	assert.equal(record.index, 0);
});

test("appendRunRecord writes one JSON line per call and appends", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-log-"));
	const file = path.join(dir, "nested", "runs.jsonl");
	appendRunRecord(buildRunRecord(input({ runId: "a" })), file);
	appendRunRecord(buildRunRecord(input({ runId: "b", index: 0, mode: "single" })), file);
	const lines = fs.readFileSync(file, "utf8").split("\n");
	assert.equal(lines.length, 3);
	assert.equal(lines[2], "");
	assert.equal(JSON.parse(lines[0]).runId, "a");
	assert.equal(JSON.parse(lines[1]).runId, "b");
	assert.equal(JSON.parse(lines[1]).mode, "single");
	console.log(lines[0]);
});

test("runLogPath honours PI_SUBAGENT_RUN_LOG and defaults to the evals file", () => {
	assert.equal(runLogPath({ PI_SUBAGENT_RUN_LOG: "/tmp/x.jsonl" }), "/tmp/x.jsonl");
	assert.equal(runLogPath({}), DEFAULT_RUN_LOG);
	assert.ok(DEFAULT_RUN_LOG.endsWith(path.join(".pi", "agent", "evals", "subagent-runs.jsonl")));
});

test("buildRunRecord keeps empty strings instead of turning them into null", () => {
	const record = buildRunRecord(
		input({
			sessionId: "",
			toolCallId: "",
			agentSource: "",
			agentFile: "",
			agentSha256: "",
			model: "",
			gitHead: "",
			stopReason: "",
			errorMessage: "",
		}),
	);
	assert.equal(record.sessionId, "");
	assert.equal(record.toolCallId, "");
	assert.equal(record.agentSource, "");
	assert.equal(record.agentFile, "");
	assert.equal(record.agentSha256, "");
	assert.equal(record.model, "");
	assert.equal(record.gitHead, "");
	assert.equal(record.stopReason, "");
	assert.equal(record.errorMessage, "");
});
