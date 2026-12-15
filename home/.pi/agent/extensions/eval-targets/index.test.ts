import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEvalTargets } from "./index.ts";
import { candidateKey } from "./core.ts";

type Handler = (event: any, ctx: any) => Promise<any>;

const candidate = (area: string) => ({
	id: "id1",
	repos: ["/r/app"],
	area,
	members: 3,
	reviews: 3,
	repeats: 1,
	score: 5,
	examples: ["x"],
	reviewIds: ["a"],
	checkType: "design-eval",
	evidence: "e",
	brief: "b",
});

const reviewerEnd = { toolName: "subagent", isError: false, result: { details: { results: [{ agent: "reviewer" }] } } };

function load(options: { child?: boolean; toolsDir?: string; outputs?: (() => string | Error)[] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "evt-"));
	const toolsDir = options.toolsDir ?? dir;
	const paths = { statePath: join(dir, "seen.json"), lastPath: join(dir, "last.json"), logPath: join(dir, "log") };
	const calls: string[][] = [];
	const outputs = options.outputs ?? [];
	const exec = async (file: string, args: string[], timeoutMs: number) => {
		calls.push([file, ...args, String(timeoutMs)]);
		const next = outputs.length > 1 ? outputs.shift()! : outputs[0];
		const out = next ? next() : "";
		if (out instanceof Error) throw out;
		return out;
	};
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
	createEvalTargets({ toolsDir, ...paths, child: options.child ?? false, now: () => Date.parse("2026-03-03T00:00:00Z"), exec })({
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		registerCommand: (name: string, def: any) => commands.set(name, def),
	} as any);
	const status = new Map<string, string | undefined>();
	const notes: string[] = [];
	const ctx = {
		hasUI: true,
		ui: { setStatus: (k: string, v?: string) => status.set(k, v), notify: (m: string) => notes.push(m) },
	};
	return {
		...paths,
		calls,
		status,
		notes,
		ctx,
		end: (event: any = reviewerEnd) => handlers.get("tool_execution_end")?.(event, ctx),
		start: () => handlers.get("session_start")?.({ reason: "startup" }, ctx),
		command: () => commands.get("eval-targets")!.handler("", ctx),
		registered: () => [...handlers.keys(), ...commands.keys()],
	};
}

const json = (...areas: string[]) => () => JSON.stringify({ candidates: areas.map(candidate), covered: {}, noise: {}, rules: [] });
const settle = () => new Promise((r) => setTimeout(r, 20));

test("child mode registers nothing", () => {
	assert.deepEqual(load({ child: true }).registered(), []);
});

test("missing tools dir registers nothing", () => {
	assert.deepEqual(load({ toolsDir: "/nonexistent/evals" }).registered(), []);
});

test("a reviewer call runs extract then candidates with timeouts and announces new targets", async () => {
	const ext = load({ outputs: [json("padding|card")] });
	await ext.end();
	await settle();
	assert.match(ext.calls[0].join(" "), /extract\.ts.* 120000$/);
	assert.match(ext.calls[1].join(" "), /candidates\.ts --json 60000$/);
	assert.deepEqual(ext.notes, ["1 new eval target(s): run /eval-targets"]);
	assert.equal(ext.status.get("eval-targets"), "eval targets: 1 new");
	assert.ok(existsSync(ext.lastPath));
	assert.equal(existsSync(ext.statePath), false);
});

test("non reviewer and error calls do not refresh", async () => {
	const ext = load({ outputs: [json("a|b")] });
	await ext.end({ ...reviewerEnd, isError: true });
	await ext.end({ toolName: "bash", isError: false, result: {} });
	await settle();
	assert.equal(ext.calls.length, 0);
});

test("a repeated refresh does not notify twice for the same candidate", async () => {
	const ext = load({ outputs: [json("padding|card")] });
	await ext.end();
	await settle();
	await ext.end();
	await settle();
	assert.equal(ext.notes.length, 1);
});

test("invalid candidates JSON sets the failed status and logs one line", async () => {
	const ext = load({ outputs: [() => "garbage"] });
	await ext.end();
	await settle();
	assert.equal(ext.status.get("eval-targets"), "eval targets: refresh failed");
	const lines = readFileSync(ext.logPath, "utf8").trim().split("\n");
	assert.equal(lines.length, 1);
	assert.match(lines[0], /^2026-03-03T00:00:00.000Z .*invalid JSON/);
});

test("an exec failure never throws into pi", async () => {
	const ext = load({ outputs: [() => new Error("timeout")] });
	await ext.end();
	await settle();
	assert.equal(ext.status.get("eval-targets"), "eval targets: refresh failed");
});

test("/eval-targets shows new candidates first, writes state and clears the footer", async () => {
	const ext = load({ outputs: [json("padding|card")] });
	await ext.command();
	assert.equal(ext.notes.length, 1);
	assert.match(ext.notes[0], /NEW .*padding\|card/);
	const state = JSON.parse(readFileSync(ext.statePath, "utf8"));
	assert.deepEqual(Object.keys(state), [candidateKey(candidate("padding|card") as any)]);
	assert.equal(ext.status.get("eval-targets"), undefined);
	await ext.command();
	assert.doesNotMatch(ext.notes[1], /NEW/);
	assert.equal(ext.calls.length, 2);
});

test("/eval-targets says so when there are no candidates", async () => {
	const ext = load({ outputs: [json()] });
	await ext.command();
	assert.deepEqual(ext.notes, ["No eval target candidates."]);
});

test("/eval-targets reports a failed refresh", async () => {
	const ext = load({ outputs: [() => "garbage"] });
	await ext.command();
	assert.match(ext.notes[0], /refresh failed/);
});

test("session_start sets the footer from the cached result without refreshing", async () => {
	const ext = load();
	writeFileSync(ext.lastPath, JSON.stringify({ candidates: [candidate("padding|card")] }));
	await ext.start();
	assert.equal(ext.status.get("eval-targets"), "eval targets: 1 new");
	assert.equal(ext.calls.length, 0);
});

test("session_start stays quiet with no cache or a corrupt cache", async () => {
	const ext = load();
	await ext.start();
	writeFileSync(ext.lastPath, "{{");
	await ext.start();
	assert.equal(ext.status.size, 0);
});
