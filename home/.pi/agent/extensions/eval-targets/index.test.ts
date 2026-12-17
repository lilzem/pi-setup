import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

const realDetector = fileURLToPath(new URL("../../../../../tools/reviewer-evals/review-detect.ts", import.meta.url));

const entry = (role: string, text: string) => ({ type: "message", message: { role, content: [{ type: "text", text }] } });

function load(options: { child?: boolean; toolsDir?: string; outputs?: (() => string | Error)[]; hasUI?: boolean; branch?: any[]; hold?: Promise<void>; suite?: string | Error; bar?: number } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "evt-"));
	writeFileSync(join(dir, "review-detect.ts"), `export * from ${JSON.stringify(realDetector)};\n`);
	if (options.suite !== undefined) writeFileSync(join(dir, "suite.ts"), "");
	const toolsDir = options.toolsDir ?? dir;
	const stderr: string[] = [];
	const paths = { statePath: join(dir, "seen.json"), lastPath: join(dir, "last.json"), suitePath: join(dir, "suite.json"), logPath: join(dir, "log") };
	const calls: string[][] = [];
	const outputs = options.outputs ?? [];
	const exec = async (file: string, args: string[], timeoutMs: number) => {
		calls.push([file, ...args, String(timeoutMs)]);
		if (args[0].endsWith("suite.ts")) {
			if (options.suite instanceof Error) throw options.suite;
			return options.suite ?? "";
		}
		await options.hold;
		const next = outputs.length > 1 ? outputs.shift()! : outputs[0];
		const out = next ? next() : "";
		if (out instanceof Error) throw out;
		return out;
	};
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
	createEvalTargets({ toolsDir, ...paths, bar: options.bar ?? 85, child: options.child ?? false, stderr: (text: string) => stderr.push(text), now: () => Date.parse("2026-03-03T00:00:00Z"), exec })({
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		registerCommand: (name: string, def: any) => commands.set(name, def),
	} as any);
	const status = new Map<string, string | undefined>();
	const notes: string[] = [];
	const hasUI = options.hasUI ?? true;
	const ctx = {
		hasUI,
		ui: hasUI ? { setStatus: (k: string, v?: string) => status.set(k, v), notify: (m: string) => notes.push(m) } : undefined,
		sessionManager: { getBranch: () => options.branch ?? [] },
	};
	return {
		...paths,
		calls,
		stderr,
		status,
		notes,
		ctx,
		end: (event: any = reviewerEnd) => handlers.get("tool_execution_end")?.(event, ctx),
		agentEnd: (event: any = { aborted: false }) => handlers.get("agent_settled")?.(event, ctx),
		handlerNames: () => [...handlers.keys()],
		start: () => handlers.get("session_start")?.({ reason: "startup" }, ctx),
		command: () => commands.get("eval-targets")!.handler("", ctx),
		suiteCommand: () => commands.get("eval-suite")!.handler("", ctx),
		registered: () => [...handlers.keys(), ...commands.keys()],
	};
}

test("a missing review-detect.ts is loaded lazily on first use, retried after it appears, and logged once per failed load", async () => {
	const empty = mkdtempSync(join(tmpdir(), "evt-empty-"));
	const ext = load({ outputs: [json("a|b")], toolsDir: empty, branch: blindReview });
	const loadFailures = () => readFileSync(ext.logPath, "utf8").split("\n").filter((l) => l.includes("detector load fail")).length;
	await ext.agentEnd();
	assert.equal(loadFailures(), 1);
	await ext.end();
	await settle();
	assert.equal(ext.calls.length, 0);
	assert.equal(readFileSync(ext.logPath, "utf8").trim().split("\n").filter((l) => l.includes("detector load fail")).length, 1);
	writeFileSync(join(empty, "review-detect.ts"), `export * from ${JSON.stringify(realDetector)};\n`);
	await ext.agentEnd();
	await settle();
	assert.equal(ext.calls.length, 2);
});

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

const blindReview = [entry("user", "You are a BLIND visual reviewer. Judge it."), entry("assistant", "notes\nVERDICT: FAIL")];
const fixSession = [entry("user", "Fresh session. Read these blind review files and fix the findings"), entry("assistant", "fixed")];
const workerWithMarker = { toolName: "subagent", isError: false, result: { details: { results: [{ agent: "worker", task: "check", messages: [{ role: "assistant", content: [{ type: "text", text: "VERDICT: PASS" }] }] }] } } };

test("a subagent result that ends with a verdict marker refreshes", async () => {
	const ext = load({ outputs: [json("a|b")] });
	await ext.end(workerWithMarker);
	await settle();
	assert.equal(ext.calls.length, 2);
});

test("agent_settled of a review session refreshes", async () => {
	const ext = load({ outputs: [json("a|b")], branch: blindReview });
	await ext.agentEnd();
	await settle();
	assert.equal(ext.calls.length, 2);
});

test("agent_settled of a fix session does not refresh", async () => {
	const ext = load({ outputs: [json("a|b")], branch: fixSession });
	await ext.agentEnd();
	await settle();
	assert.equal(ext.calls.length, 0);
});

const realBranch = [
	{ type: "model_change", id: "1", provider: "anthropic", modelId: "m" },
	{ type: "thinking_level_change", id: "2", thinkingLevel: "high" },
	{ type: "custom", id: "3", customType: "x", data: {} },
	{ type: "custom_message", id: "4", customType: "y", content: "hi", display: false },
	{ type: "compaction", id: "5", summary: "s" },
	...blindReview.map((e) => ({ ...e, id: "m" })),
];

test("agent_settled with non-message branch entries still refreshes a review session", async () => {
	const ext = load({ outputs: [json("a|b")], branch: realBranch });
	await ext.agentEnd();
	await settle();
	assert.equal(ext.calls.length, 2);
	assert.equal(readFileSync(ext.logPath, "utf8").includes("detector fail"), false);
});

test("agent_settled registers instead of agent_end, and an aborted run does not refresh", async () => {
	const ext = load({ outputs: [json("a|b")], branch: blindReview });
	assert.equal(ext.handlerNames().includes("agent_end"), false);
	await ext.agentEnd({ aborted: true });
	await settle();
	assert.equal(ext.calls.length, 0);
});

test("headless agent_settled awaits the refresh and prints new targets on stderr", async () => {
	const ext = load({ outputs: [json("a|b")], branch: blindReview, hasUI: false });
	await ext.agentEnd();
	assert.equal(ext.calls.length, 2);
	assert.deepEqual(ext.stderr, [`eval-targets: 1 new eval target(s), see ~/.pi/agent/evals/candidates-last.json\n`]);
});

test("headless agent_settled with no new targets prints nothing", async () => {
	const ext = load({ outputs: [json()], branch: blindReview, hasUI: false });
	await ext.agentEnd();
	assert.deepEqual(ext.stderr, []);
});

test("headless failed refresh does not throw and logs", async () => {
	const ext = load({ outputs: [() => "garbage"], branch: blindReview, hasUI: false });
	await ext.agentEnd();
	assert.match(readFileSync(ext.logPath, "utf8"), /session-end fail/);
});

test("TUI agent_settled does not wait for the refresh", async () => {
	let release!: () => void;
	const hold = new Promise<void>((r) => (release = r));
	const ext = load({ outputs: [json("a|b")], branch: blindReview, hold });
	let done = false;
	const pending = Promise.resolve(ext.agentEnd()).then(() => (done = true));
	await settle();
	assert.equal(done, true);
	release();
	await pending;
	await settle();
	assert.equal(ext.calls.length, 2);
});

test("every run is logged with trigger, result and candidate counts", async () => {
	const ext = load({ outputs: [json("a|b")], branch: blindReview });
	await ext.end();
	await settle();
	await ext.agentEnd();
	await settle();
	await ext.command();
	const lines = readFileSync(ext.logPath, "utf8").trim().split("\n");
	assert.deepEqual(lines, [
		"2026-03-03T00:00:00.000Z subagent ok candidates=1 new=1",
		"2026-03-03T00:00:00.000Z session-end ok candidates=1 new=1",
	]);
});

test("a command refresh is logged as command", async () => {
	const ext = load({ outputs: [json("a|b")] });
	await ext.command();
	assert.equal(readFileSync(ext.logPath, "utf8").trim(), "2026-03-03T00:00:00.000Z command ok candidates=1 new=1");
});

test("disabling is logged once with the reason", () => {
	const child = load({ child: true });
	assert.equal(readFileSync(child.logPath, "utf8").trim(), "2026-03-03T00:00:00.000Z disabled: subagent child");
	const missing = load({ toolsDir: "/nonexistent/evals" });
	assert.equal(readFileSync(missing.logPath, "utf8").trim(), "2026-03-03T00:00:00.000Z disabled: tools dir missing");
});

const suiteJson = (rates: Record<string, [number, number]>) => {
	const evals = Object.entries(rates).map(([id, [passed, total]]) => ({ id, name: "n-" + id, passed, total, pass_rate: total === 0 ? null : passed / total, failing: passed < total ? [{ id: "c1", label: "case one", reason: "bad" }] : [] }));
	const p = evals.reduce((a, e) => a + e.passed, 0);
	const t = evals.reduce((a, e) => a + e.total, 0);
	return JSON.stringify({ overall: { passed: p, total: t, pass_rate: t === 0 ? null : p / t }, evals });
};

test("after a refresh the suite runs and evals below the bar show in the status", async () => {
	const ext = load({ outputs: [json("a|b")], suite: suiteJson({ G1: [24, 29], G2: [11, 15], G3: [51, 54] }) });
	await ext.end();
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(ext.calls.length, 3);
	assert.match(ext.calls[2].join(" "), /suite\.ts --json 60000$/);
	assert.equal(ext.status.get("eval-suite"), "evals: G1 82.8% G2 73.3% (<85%)");
	assert.match(readFileSync(ext.logPath, "utf8"), /subagent ok candidates=1 new=1 suite=/);
	assert.equal(existsSync(join(ext.logPath, "..", "suite.json")), true);
});

test("an eval suite at or above the bar clears the suite status", async () => {
	const ext = load({ outputs: [json("a|b")], suite: suiteJson({ G1: [26, 29], G2: [14, 15] }) });
	ext.status.set("eval-suite", "stale");
	await ext.end();
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(ext.status.get("eval-suite"), undefined);
});

test("a suite failure is logged and never breaks the candidate refresh", async () => {
	const ext = load({ outputs: [json("a|b")], suite: "garbage" });
	await ext.end();
	await new Promise((r) => setTimeout(r, 20));
	assert.match(readFileSync(ext.logPath, "utf8"), /suite fail suite\.ts printed invalid JSON/);
	assert.match(readFileSync(ext.logPath, "utf8"), /subagent ok candidates=1 new=1\n/);
	assert.equal(ext.status.get("eval-targets"), "eval targets: 1 new");
	const thrown = load({ outputs: [json("a|b")], suite: new Error("timeout") });
	await thrown.end();
	await new Promise((r) => setTimeout(r, 20));
	assert.match(readFileSync(thrown.logPath, "utf8"), /suite fail timeout/);
});

test("headless runs print the below-bar evals on stderr", async () => {
	const ext = load({ outputs: [json()], branch: blindReview, hasUI: false, suite: suiteJson({ G1: [8, 10] }) });
	await ext.agentEnd();
	assert.deepEqual(ext.stderr, ["eval-targets: evals: G1 80.0% all 80.0% (<85%)\n"]);
});

test("the bar is configurable", async () => {
	const ext = load({ outputs: [json("a|b")], suite: suiteJson({ G1: [8, 10] }), bar: 75 });
	await ext.end();
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(ext.status.get("eval-suite"), undefined);
});

test("/eval-suite shows rates and failing cases, refreshing when nothing is cached", async () => {
	const ext = load({ outputs: [json("a|b")], suite: suiteJson({ G1: [24, 29], G2: [11, 11] }) });
	await ext.suiteCommand();
	assert.match(ext.notes[0], /all overall: 35\/40 = 87\.5%/);
	assert.match(ext.notes[0], /G1 n-G1: 24\/29 = 82\.8% \(below 85%\)/);
	assert.match(ext.notes[0], /- G1 c1 \| case one \| bad/);
});

test("/eval-suite says so when the suite is unavailable", async () => {
	const ext = load({ outputs: [json("a|b")] });
	await ext.suiteCommand();
	assert.match(ext.notes[0], /eval suite: not available/);
});

test("session start restores the last suite status", async () => {
	const ext = load({ outputs: [json("a|b")], suite: suiteJson({ G1: [1, 2] }) });
	writeFileSync(join(ext.logPath, "..", "suite.json"), suiteJson({ G2: [3, 4] }));
	await ext.start();
	assert.equal(ext.status.get("eval-suite"), "evals: G2 75.0% all 75.0% (<85%)");
});
