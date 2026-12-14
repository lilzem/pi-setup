import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPapercutCheck } from "./index.ts";

type Handler = (event: any, ctx: any) => Promise<any>;

function load(options: { inSubagent?: boolean; fileExists?: boolean } = {}) {
	const papercutsPath = join(mkdtempSync(join(tmpdir(), "papercut-")), "papercuts.md");
	if (options.fileExists ?? true) writeFileSync(papercutsPath, "old line\n");
	const handlers = new Map<string, Handler>();
	createPapercutCheck({ papercutsPath, inSubagent: options.inSubagent ?? false })({
		on: (name: string, handler: Handler) => handlers.set(name, handler),
	} as any);
	const ctx = { hasUI: false };
	return {
		papercutsPath,
		start: () => handlers.get("before_agent_start")?.({ systemPrompt: "BASE", messageType: "user" }, ctx),
		tool: (toolName: string, path: string, isError = false) =>
			handlers.get("tool_result")?.({ toolName, input: { path }, isError }, ctx),
		finish: (toolResults: unknown[] = []) =>
			handlers.get("turn_end")?.({ outcome: "completed", toolResults, entries: [] }, ctx),
	};
}

test("asks once when the run edited files and logged no papercut", async () => {
	const ext = load();
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts");
	const result = await ext.finish();
	assert.equal(result.continue, true);
	assert.equal(result.entries.length, 1);
	assert.equal(result.entries[0].display, false);
	assert.match(result.entries[0].content, /papercuts\.md/);
	assert.equal(await ext.finish(), undefined);
});

test("counts write as an edit", async () => {
	const ext = load();
	await ext.start();
	await ext.tool("write", "/repo/new.ts");
	assert.ok(await ext.finish());
});

test("stays silent when the run edited nothing", async () => {
	const ext = load();
	await ext.start();
	await ext.tool("read", "/repo/src/a.ts");
	assert.equal(await ext.finish(), undefined);
});

test("stays silent when the edit failed", async () => {
	const ext = load();
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts", true);
	assert.equal(await ext.finish(), undefined);
});

test("stays silent when the run logged a papercut", async () => {
	const ext = load();
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts");
	appendFileSync(ext.papercutsPath, "new line\n");
	assert.equal(await ext.finish(), undefined);
});

test("stays silent when the run creates papercuts.md", async () => {
	const ext = load({ fileExists: false });
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts");
	appendFileSync(ext.papercutsPath, "2026-12-14 | x | y | z\n");
	assert.equal(await ext.finish(), undefined);
});

test("asks when papercuts.md is still missing", async () => {
	const ext = load({ fileExists: false });
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts");
	assert.ok(await ext.finish());
});

test("waits for the final reply before asking", async () => {
	const ext = load();
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts");
	assert.equal(await ext.finish([{}]), undefined);
	assert.ok(await ext.finish());
});

test("checks each user prompt again", async () => {
	const ext = load();
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts");
	await ext.finish();
	await ext.start();
	assert.equal(await ext.finish(), undefined);
	await ext.tool("edit", "/repo/src/b.ts");
	assert.ok(await ext.finish());
});

test("does nothing inside a subagent", async () => {
	const ext = load({ inSubagent: true });
	await ext.start();
	await ext.tool("edit", "/repo/src/a.ts");
	assert.equal(await ext.finish(), undefined);
});
