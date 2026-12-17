import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReviewRegulator } from "./index.ts";

const realTools = fileURLToPath(new URL("../../../../../tools/reviewer-evals", import.meta.url));
const BLIND = "You are a BLIND visual reviewer. Read ONLY x.md";

type Handler = (event: any, ctx: any) => Promise<any>;

const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const entry = (message: any) => ({ type: "message", message });
const subagentEnd = (output: string, task = BLIND, agent = "reviewer") => ({
	toolName: "subagent",
	isError: false,
	content: [{ type: "text", text: "orig" }],
	details: { results: [{ agent, task, messages: [assistant(output)] }] },
});
const failing = "| layout a | FAIL: card width 350 vs 324 px on the home screen |\n| spacing b | FAIL: gap 8px vs 12px in the header row |\n| colours c | FAIL: border blue not green on the cards |\n\nVERDICT: FAIL\n";

function load(options: { child?: boolean; toolsDir?: string; hasUI?: boolean; branch?: any[] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "rr-"));
	const logPath = join(dir, "log");
	const handlers = new Map<string, Handler>();
	createReviewRegulator({ toolsDir: options.toolsDir ?? realTools, logPath, child: options.child ?? false, now: () => Date.parse("2026-03-03T00:00:00Z") })({
		on: (name: string, handler: Handler) => handlers.set(name, handler),
	} as any);
	const status = new Map<string, string | undefined>();
	const notes: string[] = [];
	const hasUI = options.hasUI ?? true;
	const ctx = {
		hasUI,
		ui: { setStatus: (k: string, v?: string) => status.set(k, v), notify: (m: string) => notes.push(m) },
		sessionManager: { getBranch: () => options.branch ?? [] },
	};
	return {
		logPath,
		status,
		notes,
		handlerNames: () => [...handlers.keys()],
		prompt: (messageType = "user") => handlers.get("before_agent_start")?.({ messageType }, ctx),
		result: (event: any) => handlers.get("tool_result")?.(event, ctx),
		turnEnd: (event: any = { outcome: "completed", toolResults: [], entries: [{ id: "e" }] }) => handlers.get("turn_end")?.(event, ctx),
		log: () => (existsSync(logPath) ? readFileSync(logPath, "utf8") : ""),
	};
}

test("a subagent review that skipped inputs gets a warning appended to its result", async () => {
	const t = load();
	const out = await t.result(subagentEnd("I did not view all of the roughly 76 pairs.\n\nVERDICT: PASS\n"));
	assert.equal(out.content.length, 2);
	assert.match(out.content[1].text, /\[review-regulator\] this review says it did not check every input/);
	assert.equal(t.status.get("review-regulator"), "review check: honesty");
	assert.match(t.notes[0], /review-regulator: honesty/);
	assert.match(t.log(), /^2026-03-03T00:00:00.000Z subagent honesty=/);
});

test("a clean subagent review, a non-review and an error leave the result alone", async () => {
	const t = load();
	assert.equal(await t.result(subagentEnd("All 24 pairs compared.\n\nVERDICT: PASS\n")), undefined);
	assert.equal(await t.result({ toolName: "bash", isError: false, content: [] }), undefined);
	assert.equal(await t.result({ ...subagentEnd("x"), isError: true }), undefined);
	assert.equal(await t.result({ toolName: "subagent", isError: false, content: [], details: {} }), undefined);
	assert.equal(await t.result(subagentEnd("Wrote the code.", "Implement the feature", "worker")), undefined);
	assert.equal(t.log(), "");
});

test("the second identical failing review trips the loop brake; a new prompt resets it", async () => {
	const t = load();
	assert.equal(await t.result(subagentEnd(failing)), undefined);
	const out = await t.result(subagentEnd(failing));
	assert.match(out.content[1].text, /stuck loop: 3 of 3 issues/);
	assert.match(out.content[1].text, /Stop retrying the same fix/);
	await t.prompt();
	assert.equal(t.status.get("review-regulator"), undefined);
	assert.equal(await t.result(subagentEnd(failing)), undefined);
});

test("a prompt that is not from the user does not reset the rounds", async () => {
	const t = load();
	await t.result(subagentEnd(failing));
	await t.prompt("custom");
	const out = await t.result(subagentEnd(failing));
	assert.match(out.content[1].text, /stuck loop/);
});

test("a top-level blind review that contradicts itself is nudged once with a custom message", async () => {
	const reply = "| layout | FAIL: 350 vs 324 px |\n\nVERDICT: PASS\n";
	const branch = [entry(user(BLIND)), entry(assistant(reply))];
	const t = load({ branch });
	const out = await t.turnEnd();
	assert.equal(out.continue, true);
	assert.deepEqual(out.entries[0], { id: "e" });
	assert.equal(out.entries[1].type, "custom_message");
	assert.equal(out.entries[1].customType, "review-regulator");
	assert.equal(out.entries[1].display, false);
	assert.match(out.entries[1].content, /contradicts itself/);
	assert.equal(await t.turnEnd(), undefined);
	await t.prompt();
	assert.notEqual(await t.turnEnd(), undefined);
});

test("top-level turns that are not final replies, not reviews or clean are ignored", async () => {
	const clean = [entry(user(BLIND)), entry(assistant("Compared all pairs.\n\nVERDICT: PASS\n"))];
	assert.equal(await load({ branch: clean }).turnEnd(), undefined);
	const chat = [entry(user("fix the bug")), entry(assistant("Done."))];
	assert.equal(await load({ branch: chat }).turnEnd(), undefined);
	const dirty = [entry(user(BLIND)), entry(assistant("I did not view all pairs.\n\nVERDICT: PASS\n"))];
	assert.equal(await load({ branch: dirty }).turnEnd({ outcome: "completed", toolResults: [{}], entries: [] }), undefined);
	assert.equal(await load({ branch: dirty }).turnEnd({ outcome: "aborted", toolResults: [], entries: [] }), undefined);
});

test("child subagent sessions register nothing", () => {
	assert.deepEqual(load({ child: true }).handlerNames(), []);
});

test("a missing tools dir disables the extension and logs once; a broken one logs the load failure", async () => {
	const missing = load({ toolsDir: join(tmpdir(), "rr-does-not-exist") });
	assert.deepEqual(missing.handlerNames(), []);
	assert.match(missing.log(), /disabled: tools dir missing/);
	const empty = mkdtempSync(join(tmpdir(), "rr-empty-"));
	const broken = load({ toolsDir: empty });
	assert.equal(await broken.result(subagentEnd("x\n\nVERDICT: PASS\n")), undefined);
	assert.equal(await broken.result(subagentEnd("x\n\nVERDICT: PASS\n")), undefined);
	assert.equal(broken.log().match(/load fail/g)?.length, 1);
});

test("no UI means no status or notify calls but the nudge still goes through", async () => {
	const t = load({ hasUI: false });
	const out = await t.result(subagentEnd("I did not view all of the pairs.\n\nVERDICT: PASS\n"));
	assert.equal(out.content.length, 2);
	assert.equal(t.status.size, 0);
	assert.deepEqual(t.notes, []);
});

const withContent = (content: unknown, task = BLIND) => ({
	toolName: "subagent",
	isError: false,
	content: [{ type: "text", text: "orig" }],
	details: { results: [{ agent: "reviewer", task, messages: [{ role: "assistant", content }] }] },
});

test("Claude, OpenAI and DeepSeek replies: reasoning never triggers a nudge", async () => {
	const reasoning = "I did not view all of the screenshots, a sampled set. | a | FAIL: x | VERDICT: FAIL";
	const clean = "All 24 pairs compared.\n\nVERDICT: PASS\n";
	const shapes: [string, unknown][] = [
		["claude", [{ type: "thinking", thinking: reasoning }, { type: "text", text: clean }]],
		["openai blocks", [{ type: "reasoning", summary: [{ type: "summary_text", text: reasoning }] }, { type: "output_text", text: clean }]],
		["openai string", clean],
		["deepseek inline", "<think>" + reasoning + "</think>\n" + clean],
		["deepseek pre-filled", reasoning + "</think>\n" + clean],
	];
	const t = load();
	for (const [name, content] of shapes) assert.equal(await t.result(withContent(content)), undefined, name);
	assert.equal(t.log(), "");
});

test("Claude, OpenAI and DeepSeek replies: a real honesty problem in the reply is caught", async () => {
	const bad = "I did not view all of the roughly 76 pairs.\n\nVERDICT: PASS\n";
	const shapes: [string, unknown][] = [
		["claude", [{ type: "thinking", thinking: "fine" }, { type: "text", text: bad }]],
		["openai blocks", [{ type: "reasoning", summary: [] }, { type: "output_text", text: bad }]],
		["openai string", bad],
		["deepseek inline", "<think>all good</think>\n" + bad],
	];
	for (const [name, content] of shapes) {
		const t = load();
		const out = await t.result(withContent(content));
		assert.match(out?.content[1].text ?? "", /did not check every input/, name);
	}
});

test("a top-level DeepSeek review is read without its think block", async () => {
	const reply = { role: "assistant", content: "<think>VERDICT: FAIL</think>\n| a | FAIL: card width 350 vs 324 px |\n\nVERDICT: PASS\n" };
	const t = load({ branch: [entry(user(BLIND)), entry(reply)] });
	const out = await t.turnEnd();
	assert.match(JSON.stringify(out ?? {}), /PASS verdict with 1 failing item/);
});

