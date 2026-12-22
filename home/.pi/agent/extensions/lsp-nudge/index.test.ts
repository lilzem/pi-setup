import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLspNudge } from "./index.ts";

type Handler = (event: any, ctx: any) => Promise<any>;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-21T09:00:00Z");

function load(options: { child?: boolean; firstLogAt?: number; reportExists?: boolean } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "lsp-nudge-"));
	const logPath = join(dir, "log.jsonl");
	const reportPath = join(dir, "report.md");
	if (options.firstLogAt !== undefined) {
		writeFileSync(logPath, `${JSON.stringify({ ts: new Date(options.firstLogAt).toISOString(), kind: "lens", tool: "symbol_search" })}\n`);
	}
	if (options.reportExists) writeFileSync(reportPath, "done\n");
	const handlers = new Map<string, Handler>();
	createLspNudge({ logPath, reportPath, child: options.child ?? false, now: () => NOW })({
		on: (name: string, handler: Handler) => handlers.set(name, handler),
	} as any);
	const notes: string[] = [];
	const status = new Map<string, string | undefined>();
	const ctx = {
		hasUI: true,
		ui: { notify: (m: string) => notes.push(m), setStatus: (k: string, v: string | undefined) => status.set(k, v) },
	};
	const entries = () =>
		existsSync(logPath)
			? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
			: [];
	return {
		notes,
		status,
		entries,
		sessionStart: () => handlers.get("session_start")?.({}, ctx),
		agentStart: () => handlers.get("before_agent_start")?.({ systemPrompt: "BASE", messageType: "user" }, ctx),
		toolResult: (toolName: string, input: unknown) =>
			handlers.get("tool_result")?.({ toolName, input, content: [{ type: "text", text: "out" }], isError: false }, ctx),
	};
}

test("a symbol grep keeps its output, gets a note and a log entry without the command", async () => {
	const ext = load();
	const result = await ext.toolResult("bash", { command: 'grep -n "totalTokens" src/index.ts' });
	assert.equal(result.content[0].text, "out");
	assert.match(result.content[1].text, /`totalTokens`.*symbol_search.*read_symbol/s);
	const [entry] = ext.entries();
	assert.equal(entry.kind, "nudge");
	assert.equal(entry.tool, "bash");
	assert.deepEqual(entry.symbols, ["totalTokens"]);
	assert.equal(entry.child, false);
	assert.equal(entry.ts, new Date(NOW).toISOString());
	assert.equal(typeof entry.pid, "number");
	assert.doesNotMatch(JSON.stringify(entry), /grep|src\/index/);
});

test("the grep and find tools are checked too", async () => {
	const ext = load();
	assert.ok(await ext.toolResult("grep", { pattern: "withBudgetNote" }));
	assert.ok(await ext.toolResult("find", { pattern: "**/UserService*" }));
	assert.deepEqual(ext.entries().map((e) => e.tool), ["grep", "find"]);
});

test("a text grep and other tools get no note and no log entry", async () => {
	const ext = load();
	assert.equal(await ext.toolResult("bash", { command: 'grep -n "error" run.log' }), undefined);
	assert.equal(await ext.toolResult("read", { path: "src/a.ts" }), undefined);
	assert.deepEqual(ext.entries(), []);
});

test("each pi-lens tool call is logged so follow-through can be measured", async () => {
	const ext = load({ child: true });
	for (const tool of ["symbol_search", "read_symbol", "read_enclosing", "module_report", "lsp_navigation"]) {
		assert.equal(await ext.toolResult(tool, { query: "x" }), undefined);
	}
	assert.deepEqual(ext.entries().map((e) => [e.kind, e.tool, e.child]), [
		["lens", "symbol_search", true],
		["lens", "read_symbol", true],
		["lens", "read_enclosing", true],
		["lens", "module_report", true],
		["lens", "lsp_navigation", true],
	]);
});

test("the review is due seven days after the first log entry", async () => {
	const ext = load({ firstLogAt: NOW - 7 * DAY });
	await ext.sessionStart();
	assert.match(ext.status.get("lsp-nudge") ?? "", /\/lsp-nudge-report/);
	assert.match(ext.notes[0], /lsp-nudge: the one-week review is due since 2026-12-21\..*\/lsp-nudge-report/);
	const first = await ext.agentStart();
	assert.equal(first.systemPrompt, undefined);
	assert.equal(first.message.customType, "lsp-nudge-reminder");
	assert.equal(first.message.display, false);
	assert.match(first.message.content, /\/lsp-nudge-report/s);
	assert.equal(await ext.agentStart(), undefined);
});

test("no reminder before day seven, after the report, without a log, or in a subagent", async () => {
	for (const options of [
		{ firstLogAt: NOW - 7 * DAY + 60_000 },
		{ firstLogAt: NOW - 30 * DAY, reportExists: true },
		{},
		{ firstLogAt: NOW - 30 * DAY, child: true },
	]) {
		const ext = load(options);
		await ext.sessionStart();
		assert.equal(ext.status.get("lsp-nudge"), undefined, JSON.stringify(options));
		assert.deepEqual(ext.notes, []);
		assert.equal(await ext.agentStart(), undefined);
	}
});
