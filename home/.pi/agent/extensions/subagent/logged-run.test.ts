import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readAgentSha, readGitHead, runAndLog, type LoggedResult } from "./logged-run.ts";
import type { RunRecord } from "./run-log.ts";

const usage = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.5, contextTokens: 6, turns: 7 };

function result(): LoggedResult {
	return { agent: "worker", agentSource: "user", task: "t", exitCode: 0, usage, model: "m1", messages: ["hello"] };
}

function options(overrides: Record<string, unknown> = {}) {
	return {
		meta: { sessionId: "s1", toolCallId: "c1", mode: "parallel" as const, index: 3 },
		cwd: "/work",
		agentFile: "/a.md",
		agentSha256: "sha",
		gitHead: "head",
		run: async () => result(),
		append: () => {},
		finalOutput: (r: LoggedResult) => String(r.messages[0]),
		...overrides,
	};
}

function captureStderr<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
	const lines: string[] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => {
		lines.push(args.join(" "));
	};
	return fn()
		.then((value) => ({ value, lines }))
		.finally(() => {
			console.error = original;
		});
}

test("returns the same result object and logs one line when append throws", async () => {
	const res = result();
	const { value, lines } = await captureStderr(() =>
		runAndLog(
			options({
				run: async () => res,
				append: () => {
					throw new Error("disk full");
				},
			}),
		),
	);
	assert.equal(value, res);
	assert.deepEqual(lines, ["subagent run log: disk full"]);
});

test("returns the result and logs one line when finalOutput throws", async () => {
	const res = result();
	const { value, lines } = await captureStderr(() =>
		runAndLog(
			options({
				run: async () => res,
				finalOutput: () => {
					throw new Error("bad messages");
				},
			}),
		),
	);
	assert.equal(value, res);
	assert.deepEqual(lines, ["subagent run log: bad messages"]);
});

test("propagates run errors and appends nothing", async () => {
	const appended: RunRecord[] = [];
	await assert.rejects(
		runAndLog(
			options({
				run: async () => {
					throw new Error("aborted");
				},
				append: (r: RunRecord) => appended.push(r),
			}),
		),
		/aborted/,
	);
	assert.equal(appended.length, 0);
});

test("record carries meta, result and context", async () => {
	const appended: RunRecord[] = [];
	await runAndLog(options({ append: (r: RunRecord) => appended.push(r) }));
	assert.equal(appended.length, 1);
	const r = appended[0];
	assert.equal(r.index, 3);
	assert.equal(r.mode, "parallel");
	assert.equal(r.sessionId, "s1");
	assert.equal(r.toolCallId, "c1");
	assert.equal(r.output, "hello");
	assert.equal(r.agentSha256, "sha");
	assert.equal(r.gitHead, "head");
	assert.equal(r.agentFile, "/a.md");
	assert.equal(r.cwd, "/work");
	assert.equal(r.agent, "worker");
	assert.equal(r.model, "m1");
});

test("readAgentSha hashes a file and gives undefined on failure", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lr-"));
	const file = path.join(dir, "a.md");
	fs.writeFileSync(file, "abc");
	assert.equal(await readAgentSha(file), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	assert.equal(await readAgentSha(path.join(dir, "missing")), undefined);
	assert.equal(await readAgentSha(undefined), undefined);
});

test("readGitHead gives undefined outside a repo", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lr-"));
	assert.equal(await readGitHead(dir), undefined);
	assert.equal(await readGitHead(path.join(dir, "nope")), undefined);
});
