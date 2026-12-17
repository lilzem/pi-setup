import { test } from "node:test";
import assert from "node:assert/strict";
import {
	candidateKey,
	createSingleFlight,
	formatCandidates,
	isReviewerCall as isReviewerCallWith,
	markSeen,
	newCandidates,
	parseCandidatesJson,
	parseSuiteJson,
	belowBar,
	formatSuite,
	formatSuiteStatus,
	type Candidate,
	type Suite,
} from "./core.ts";

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
	id: "abc",
	repos: ["/r/app"],
	area: "padding|card",
	members: 3,
	reviews: 3,
	repeats: 1,
	score: 5,
	examples: ["a"],
	reviewIds: ["x"],
	checkType: "design-eval",
	evidence: "e",
	brief: "BRIEF FROM candidates.ts",
	...over,
});

test("key is stable when a cluster grows and its id changes", () => {
	const small = candidate({ id: "aaa", members: 3 });
	const grown = candidate({ id: "bbb", members: 9, reviews: 7 });
	assert.equal(candidateKey(small), candidateKey(grown));
	assert.equal(candidateKey(small), "/r/app|padding|card|design-eval");
});

test("key falls back to the id when the area is missing", () => {
	assert.equal(candidateKey(candidate({ area: null, id: "h1" })), "/r/app|design-eval|h1");
});

test("key joins several repos", () => {
	assert.equal(candidateKey(candidate({ repos: ["/a", "/b"] })), "/a,/b|padding|card|design-eval");
});

test("newCandidates returns only unseen keys", () => {
	const known = candidate();
	const fresh = candidate({ area: "gap|nav" });
	const seen = { [candidateKey(known)]: "2026-01-01T00:00:00.000Z" };
	assert.deepEqual(newCandidates([known, fresh], seen), [fresh]);
});

test("markSeen keeps old first-seen times and adds new keys", () => {
	const known = candidate();
	const fresh = candidate({ area: "gap|nav" });
	const seen = { [candidateKey(known)]: "2026-01-01T00:00:00.000Z" };
	const next = markSeen(seen, [known, fresh], "2026-02-02T00:00:00.000Z");
	assert.equal(next[candidateKey(known)], "2026-01-01T00:00:00.000Z");
	assert.equal(next[candidateKey(fresh)], "2026-02-02T00:00:00.000Z");
	assert.deepEqual(Object.keys(seen), [candidateKey(known)]);
});

test("parseCandidatesJson accepts the candidates.ts shape", () => {
	const parsed = parseCandidatesJson(JSON.stringify({ candidates: [candidate()], covered: {}, noise: {}, rules: [] }));
	assert.equal(parsed.length, 1);
	assert.equal(parsed[0].checkType, "design-eval");
});

test("parseCandidatesJson rejects invalid JSON", () => {
	assert.throws(() => parseCandidatesJson("not json"), /invalid JSON/);
});

test("parseCandidatesJson rejects a missing candidates array", () => {
	assert.throws(() => parseCandidatesJson("{}"), /candidates/);
});

test("parseCandidatesJson rejects a malformed candidate", () => {
	assert.throws(() => parseCandidatesJson(JSON.stringify({ candidates: [{ id: 1 }] })), /candidate 0/);
	assert.throws(() => parseCandidatesJson(JSON.stringify({ candidates: [candidate({ repos: [] })] })), /candidate 0/);
});

test("single flight runs the job once per trigger when idle", async () => {
	let runs = 0;
	const run = createSingleFlight(async () => {
		runs++;
	});
	await run();
	await run();
	assert.equal(runs, 2);
});

test("two triggers during a run cause exactly one extra run", async () => {
	let runs = 0;
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	const run = createSingleFlight(async () => {
		runs++;
		if (runs === 1) await gate;
	});
	const first = run();
	const second = run();
	const third = run();
	release();
	await Promise.all([first, second, third]);
	assert.equal(runs, 2);
});

test("single flight recovers after a failing job", async () => {
	let runs = 0;
	const run = createSingleFlight(async () => {
		runs++;
		if (runs === 1) throw new Error("boom");
	});
	await assert.rejects(run(), /boom/);
	await run();
	assert.equal(runs, 2);
});

const isReviewerCall = (event: any) => isReviewerCallWith(event, (r) => r.agent === "reviewer");

const call = (results: unknown, isError = false) => ({ toolName: "subagent", isError, result: { details: { results } } });

test("isReviewerCall is true for a successful reviewer result", () => {
	assert.equal(isReviewerCall(call([{ agent: "worker" }, { agent: "reviewer" }])), true);
});

test("isReviewerCall is false for other agents", () => {
	assert.equal(isReviewerCall(call([{ agent: "worker" }])), false);
});

test("isReviewerCall is false for an error call", () => {
	assert.equal(isReviewerCall(call([{ agent: "reviewer" }], true)), false);
});

test("isReviewerCall is false for other tools and malformed events", () => {
	assert.equal(isReviewerCall({ ...call([{ agent: "reviewer" }]), toolName: "bash" }), false);
	assert.equal(isReviewerCall(call("nope")), false);
	assert.equal(isReviewerCall({ toolName: "subagent", isError: false, result: {} }), false);
	assert.equal(isReviewerCall({ toolName: "subagent", isError: false }), false);
	assert.equal(isReviewerCall(null), false);
});

test("formatCandidates lists new ones first with NEW marks and brief text", () => {
	const old = candidate({ area: "gap|nav", score: 9 });
	const fresh = candidate({ area: "padding|card", score: 2 });
	const text = formatCandidates([old, fresh], { [candidateKey(old)]: "t" });
	assert.ok(text.indexOf("padding|card") < text.indexOf("gap|nav"));
	assert.match(text, /NEW .*padding\|card/);
	assert.doesNotMatch(text, /NEW .*gap\|nav/);
	assert.match(text, /repo: \/r\/app/);
	assert.match(text, /reviews: 3/);
	assert.match(text, /repeats: 1/);
	assert.match(text, /score: 2/);
	assert.match(text, /BRIEF FROM candidates\.ts/);
});

test("a candidate without the brief from candidates.ts is malformed", () => {
	const { brief: _, ...noBrief } = candidate();
	assert.throws(() => parseCandidatesJson(JSON.stringify({ candidates: [noBrief] })), /candidate 0 is malformed/);
});

test("formatCandidates reports an empty list", () => {
	assert.equal(formatCandidates([], {}), "No eval target candidates.");
});

test("parseCandidatesJson rejects null JSON and non-string list members", () => {
	assert.throws(() => parseCandidatesJson("null"), /no candidates array/);
	assert.throws(() => parseCandidatesJson(JSON.stringify({ candidates: [candidate({ repos: ["/a", 3 as any] })] })), /candidate 0/);
	assert.throws(() => parseCandidatesJson(JSON.stringify({ candidates: [candidate({ area: 5 as any })] })), /candidate 0/);
});

test("parseCandidatesJson accepts a null area", () => {
	assert.equal(parseCandidatesJson(JSON.stringify({ candidates: [candidate({ area: null })] })).length, 1);
});

test("isReviewerCall ignores null entries in results", () => {
	assert.equal(isReviewerCall(call([null, { agent: "reviewer" }])), true);
	assert.equal(isReviewerCall(call([null])), false);
});

test("formatCandidates names a missing area", () => {
	const text = formatCandidates([candidate({ area: null })], {});
	assert.match(text, /area: -/);
});

test("a null candidate is malformed, not a crash", () => {
	assert.throws(() => parseCandidatesJson(JSON.stringify({ candidates: [null] })), /candidate 0 is malformed/);
});

test("parseSuiteJson accepts the suite.ts --json shape and rejects malformed input", () => {
	const good = JSON.stringify({ overall: { passed: 1, total: 2, pass_rate: 0.5 }, evals: [{ id: "G1", name: "n", passed: 1, total: 2, pass_rate: 0.5, failing: [{ id: "a", label: "l", reason: "r" }] }] });
	assert.equal(parseSuiteJson(good).evals[0].id, "G1");
	assert.throws(() => parseSuiteJson("nope"), /invalid JSON/);
	assert.throws(() => parseSuiteJson("{}"), /no overall rate/);
	assert.throws(() => parseSuiteJson(JSON.stringify({ overall: { passed: 1, total: 1, pass_rate: 2 }, evals: [] })), /no overall rate/);
	assert.throws(() => parseSuiteJson(JSON.stringify({ overall: { passed: 0, total: 0, pass_rate: null }, evals: [{ id: 1 }] })), /malformed eval/);
});

const suite = (rates: Array<[string, number, number]>): Suite => {
	const evals = rates.map(([id, passed, total]) => ({ id, name: "n-" + id, passed, total, pass_rate: total === 0 ? null : passed / total, failing: [] }));
	const passed = evals.reduce((a, e) => a + e.passed, 0);
	const total = evals.reduce((a, e) => a + e.total, 0);
	return { overall: { passed, total, pass_rate: total === 0 ? null : passed / total }, evals };
};

test("belowBar lists evals and the overall rate under the bar, ignoring empty evals", () => {
	assert.deepEqual(belowBar(suite([["G1", 24, 29], ["G2", 15, 15], ["G3", 0, 0]]), 85).map((r) => r.id), ["G1"]);
	assert.deepEqual(belowBar(suite([["G1", 17, 20]]), 85), []);
	assert.deepEqual(belowBar(suite([["G1", 17, 20]]), 85.5).map((r) => r.id), ["G1", "all"]);
	assert.deepEqual(belowBar(suite([["G1", 18, 20]]), 90), []);
});

test("formatSuiteStatus is undefined at or above the bar and short below it", () => {
	assert.equal(formatSuiteStatus(suite([["G1", 17, 20]]), 85), undefined);
	assert.equal(formatSuiteStatus(suite([["G1", 24, 29], ["G2", 11, 15]]), 85), "evals: G1 82.8% G2 73.3% all 79.5% (<85%)");
});

test("formatSuite prints every rate with the failing cases", () => {
	const s = suite([["G1", 1, 2]]);
	s.evals[0].failing = [{ id: "01a27ade", label: "E2b-r4", reason: "contradicted" }];
	assert.equal(formatSuite(s, 85), ["all overall: 1/2 = 50.0% (below 85%)", "G1 n-G1: 1/2 = 50.0% (below 85%)", "", "Failing cases:", "- G1 01a27ade | E2b-r4 | contradicted"].join("\n"));
});
