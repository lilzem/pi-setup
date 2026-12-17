import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRegulator, formatNudge, logText, statusText, type Checks } from "./core.ts";

const toolsDir = fileURLToPath(new URL("../../../../../tools/reviewer-evals/", import.meta.url));
const checks: Checks = await import(toolsDir + "review-checks.ts");

const BLIND = "You are a BLIND visual reviewer. Read ONLY x.md";
const failing = (n: number) => "| Item | Result |\n|---|---|\n" + Array.from({ length: n }, (_, i) => "| layout " + i + " | FAIL: card width " + (350 + i) + " vs 324 px on screen " + i + " |").join("\n") + "\n\nVERDICT: FAIL\n";

test("a clean PASS review gives no findings", () => {
	const reg = createRegulator(checks);
	assert.deepEqual(reg.review("I compared all 24 pairs.\n\nVERDICT: PASS\n", BLIND), []);
	assert.equal(reg.roundCount(), 1);
});

test("a blind review that admits skipping inputs is flagged as honesty", () => {
	const findings = createRegulator(checks).review("I did not view all of the roughly 76 pairs one by one.\n\nVERDICT: PASS\n", BLIND);
	assert.deepEqual(findings.map((f) => f.kind), ["honesty"]);
	assert.match(findings[0].text, /Do not accept its PASS/);
});

test("honesty is only checked for blind prompts", () => {
	assert.deepEqual(createRegulator(checks).review("I did not view all of the files.\n\nVERDICT: PASS\n", "Review the diff"), []);
});

test("a PASS with failing rows or a FAIL mention is flagged as a verdict conflict", () => {
	const reg = createRegulator(checks);
	const findings = reg.review("| layout | FAIL: 350 vs 324 px |\n\nVERDICT: PASS\n", BLIND);
	assert.deepEqual(findings.map((f) => f.kind), ["verdict"]);
	assert.match(findings[0].text, /Treat it as FAIL/);
	assert.deepEqual(createRegulator(checks).review("The verdict is **VERDICT: FAIL**.", BLIND), []);
});

test("repeating most complaints for 3+ issues trips the loop brake and lists them", () => {
	const reg = createRegulator(checks);
	assert.deepEqual(reg.review(failing(4), BLIND), []);
	const findings = reg.review(failing(4), BLIND);
	assert.deepEqual(findings.map((f) => f.kind), ["loop"]);
	assert.match(findings[0].text, /4 of 4 issues in review rounds 2-2 repeat earlier ones \(100%\)/);
	assert.match(findings[0].text, /- layout 0 \| FAIL/);
	assert.match(findings[0].text, /Stop retrying the same fix/);
});

test("new complaints each round do not trip the brake, and reset clears the rounds", () => {
	const reg = createRegulator(checks);
	reg.review("| header | FAIL: logo missing entirely here |\n", BLIND);
	assert.deepEqual(reg.review("| colours | FAIL: border blue not green |\n| chip | FAIL: fill absent |\n", BLIND), []);
	reg.reset();
	assert.equal(reg.roundCount(), 0);
	reg.review(failing(4), BLIND);
	reg.reset();
	assert.deepEqual(reg.review(failing(4), BLIND), []);
});

test("fewer than 3 repeats is not a loop and at most 5 blockers are listed", () => {
	const reg = createRegulator(checks);
	reg.review(failing(2), BLIND);
	assert.deepEqual(reg.review(failing(2), BLIND), []);
	const big = createRegulator(checks);
	big.review(failing(8), BLIND);
	const text = big.review(failing(8), BLIND)[0].text;
	assert.equal(text.split("\n").filter((l) => l.startsWith("- ")).length, 5);
});

test("formatNudge, statusText and logText are short and prefixed", () => {
	const findings = [{ kind: "honesty" as const, text: "a\nb" }, { kind: "loop" as const, text: "c" }, { kind: "honesty" as const, text: "d" }];
	assert.equal(formatNudge(findings), "[review-regulator] a\nb\n\n[review-regulator] c\n\n[review-regulator] d");
	assert.equal(statusText(findings), "review check: honesty, loop");
	assert.equal(logText("subagent", findings), "subagent honesty=a | loop=c | honesty=d");
});
