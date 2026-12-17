import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { areaKey, classify, findCandidates, main, registryFor, render } from "./candidates.ts";
import { ruleEffect } from "./registry.ts";
import type { Registry } from "./registry.ts";
import type { Rec } from "./analyze.ts";

let counter = 0;
const rec = (issues: string[], over: Partial<Rec> = {}): Rec => {
  counter++;
  return {
    review_id: `r${String(counter).padStart(3, "0")}`,
    source: "pi-subagent",
    reviewer_kind: "claim-check",
    session_id: `s${counter}`,
    ts: new Date(Date.UTC(2026, 0, 1) + counter * 1000).toISOString(),
    repo: "org/a",
    task: "t",
    issues,
    loop: 1,
    cost_usd: null,
    ...over,
  } as unknown as Rec;
};

const empty: Registry[] = [];
const noRegistry = (over: Partial<Registry> = {}): Registry => ({ schema: 1, repo: "*", rules: [], noise: [], ...over });

test("clusters similar issues across three reviews into one candidate", () => {
  const records = ["a", "b", "c"].map((x) => rec([`Subscription handler leaks memory without unsubscribe call number ${x}`]));
  const { candidates } = findCandidates(records, empty, {});
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].reviews, 3);
  assert.equal(candidates[0].members, 3);
});

test("fewer than minReviews without repeats is not a candidate", () => {
  const records = [rec(["Alpha beta gamma delta epsilon"]), rec(["Alpha beta gamma delta epsilon"])];
  assert.equal(findCandidates(records, empty, {}).candidates.length, 0);
  assert.equal(findCandidates(records, empty, { minReviews: 2 }).candidates.length, 1);
});

test("dissimilar issues stay in separate clusters", () => {
  const records = [rec(["alpha beta gamma delta"]), rec(["one two three four"]), rec(["alpha beta gamma delta"]), rec(["one two three four"])];
  const { candidates } = findCandidates(records, empty, { minReviews: 2 });
  assert.equal(candidates.length, 2);
});

test("similarity option controls clustering", () => {
  const records = [rec(["red green blue yellow"]), rec(["red green blue purple"])];
  assert.equal(findCandidates(records, empty, { minReviews: 2, similarity: 0.5 }).candidates.length, 1);
  assert.equal(findCandidates(records, empty, { minReviews: 2, similarity: 0.9 }).candidates.length, 0);
});

test("eval-dir rows cluster by first cell", () => {
  const records = [
    rec(["chip | FAIL | radius differs from the design"], { source: "eval-dir-review" }),
    rec(["chip | FAIL | colour is lighter than expected here"], { source: "eval-dir-review" }),
    rec(["chip | FAIL | wholly different words appear again"], { source: "eval-dir-review" }),
  ];
  const { candidates } = findCandidates(records, empty, {});
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].area, "chip");
});

test("pi issues cluster by css property plus component basename", () => {
  const records = [
    rec(["`src/ui/card.tsx:10` font-size is 12px where the brief wants larger text"]),
    rec(["The title in src/ui/card.tsx:99 shows wrong font-size compared to spec sentence"]),
    rec(["card.tsx:5 has a font-size mismatch unrelated wording entirely here"]),
  ];
  const { candidates } = findCandidates(records, empty, {});
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].area, "font-size|card");
});

test("a repeat across rounds in one task makes a candidate with one review", () => {
  const first = rec(["Missing null check in handler at src/a.ts:10 causes crash"], { session_id: "same", loop: 1 });
  const second = rec(["Missing null check in handler at src/a.ts:10 causes crash"], { session_id: "same", loop: 2 });
  const { candidates } = findCandidates([first, second], empty, {});
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].repeats, 1);
  assert.equal(candidates[0].reviews, 2);
});

test("noise and covered issues are dropped and counted", () => {
  const records = ["a", "b", "c", "d"].map((x) => rec([`Geist glyph width ${x} differs`, `token defined only in dark ${x} variant`]));
  const registry = noRegistry({
    noise: [{ pattern: "geist", reason: "approved" }],
    rules: [{ id: "dark", kind: "eval-script", where: "w", covers: ["defined only in dark"], shipped: "2026-01-01" }],
  });
  const result = findCandidates(records, [registry], {});
  assert.equal(result.candidates.length, 0);
  assert.deepEqual(result.noise, { approved: 4 });
  assert.deepEqual(result.covered, { dark: 4 });
});

test("repo-scoped registry does not drop other repos", () => {
  const records = ["a", "b", "c"].map((x) => rec([`token defined only in dark ${x} variant`], { repo: "org/b" }));
  const scoped = noRegistry({ repo: "org/a", rules: [{ id: "dark", kind: "lint", where: "w", covers: ["defined only"], shipped: "2026-01-01" }] });
  assert.equal(findCandidates(records, [scoped], {}).candidates.length, 1);
});

test("score adds reviews, doubled repeats and ten times cost; fields are filled", () => {
  const a = rec(["Handler at src/a.ts:1 ignores errors entirely"], { session_id: "x", loop: 1, cost_usd: 0.25 });
  const b = rec(["Handler at src/a.ts:1 ignores errors entirely"], { session_id: "x", loop: 2, cost_usd: 0.5 });
  const c = rec(["Handler at src/a.ts:1 ignores errors entirely"], { session_id: "y", loop: 1 });
  const [candidate] = findCandidates([a, b, c], empty, {}).candidates;
  assert.equal(candidate.score, 3 + 2 * 1 + 7.5);
  assert.deepEqual(candidate.repos, ["org/a"]);
  assert.deepEqual(candidate.reviewIds, [a.review_id, b.review_id, c.review_id]);
  assert.equal(candidate.examples.length, 3);
  assert.match(candidate.id, /^[0-9a-f]{10}$/);
});

test("examples are truncated to 160 characters", () => {
  const long = `Handler ${"word ".repeat(100)}`;
  const records = [rec([long]), rec([long]), rec([long])];
  assert.equal(findCandidates(records, empty, {}).candidates[0].examples[0].length, 160);
});

test("ids and ordering are deterministic and sorted by score", () => {
  const records = [
    ...["a", "b", "c"].map((x) => rec([`alpha beta gamma delta ${x}`])),
    ...["a", "b", "c", "d"].map((x) => rec([`one two three four ${x}`])),
  ];
  const first = findCandidates(records, empty, {}).candidates;
  const second = findCandidates([...records].reverse(), empty, {}).candidates;
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((c) => c.reviews), [4, 3]);
});

const members = (texts: string[], source = "pi-subagent") => ({ members: texts.map((text) => ({ text, source })) });

test("classify design-eval from measurements", () => {
  const result = classify(members(["font-size is 14px not 16px", "line-height wrong", "text is not centred"]));
  assert.equal(result.checkType, "design-eval");
  assert.match(result.evidence, /3\/3/);
});

test("classify design-eval from eval-dir-review", () => {
  assert.equal(classify(members(["chip | FAIL | wrong", "chip | FAIL | wrong again"], "eval-dir-review")).checkType, "design-eval");
});

test("classify eval-script before lint", () => {
  const texts = ["src/a.ts:3 duplicated token in constructor", "src/b.ts:4 written twice in import list"];
  assert.equal(classify(members(texts)).checkType, "eval-script");
});

test("classify lint from path:line plus a code construct", () => {
  const texts = ["src/a.ts:3 missing shareReplay on stream", "src/b.ts:9 useEffect lacks cleanup", "no reference here"];
  const result = classify(members(texts));
  assert.equal(result.checkType, "lint");
  assert.match(result.evidence, /2\/3/);
});

test("classify reviewer-only otherwise", () => {
  const result = classify(members(["The naming is confusing to readers", "Tests lack a clear intent"]));
  assert.equal(result.checkType, "reviewer-only");
});

test("classify needs a strict majority", () => {
  assert.equal(classify(members(["font-size 12px", "naming unclear"])).checkType, "reviewer-only");
});

test("main writes identical output on two runs, md and json", () => {
  const dir = mkdtempSync(join(tmpdir(), "cand-"));
  const reviews = join(dir, "r.jsonl");
  const records = ["a", "b", "c"].map((x) => rec([`useEffect at src/a.ts:1 ignores errors entirely ${x}`, "Geist is narrower"], { cost_usd: 0.1 }));
  writeFileSync(reviews, records.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const registryFile = join(dir, "reg.json");
  writeFileSync(registryFile, JSON.stringify(noRegistry({ repo: "org/a", noise: [{ pattern: "geist", reason: "approved" }] })));
  const run = (flags: string[], name: string) => {
    const out = join(dir, name);
    main(["--reviews", reviews, "--registry", registryFile, "--out", out, ...flags]);
    return readFileSync(out, "utf8");
  };
  const md = run([], "a.md");
  assert.equal(md, run([], "b.md"));
  for (const heading of ["## Candidates", "## Covered by registry", "## Noise suppressed", "## Rule effect"]) assert.match(md, new RegExp(heading));
  assert.match(md, /Build a lint check for/);
  assert.match(md, /approved \| 3|approved: 3/);
  const json = run(["--json"], "a.json");
  assert.equal(json, run(["--json"], "b.json"));
  assert.equal(JSON.parse(json).candidates.length, 1);
  assert.match(JSON.parse(json).candidates[0].brief, /^Build a lint check for .* add the rule to .*reg\.json/);
});

const emptyFound = { candidates: [], covered: {}, noise: {} };

test("render shows None. for every empty section", () => {
  const md = render(emptyFound, [], []);
  assert.equal(md.match(/None\./g)?.length, 4);
});

test("render orders counts by size then name", () => {
  const md = render({ ...emptyFound, covered: { b: 1, a: 1, c: 3 } }, [], []);
  assert.match(md, /\| c \| 3 \|\n\| a \| 1 \|\n\| b \| 1 \|/);
});

test("render prints rule effect percentages and the candidate table", () => {
  const rule = { id: "r", kind: "lint" as const, where: "w", covers: ["x"], shipped: "2026-01-01" };
  const effect = ruleEffect([rec(["x", "y"], { ts: "2025-12-01T00:00:00Z" })], rule, "org/a");
  const md = render(emptyFound, [{ registry: "p", repo: "org/a", rule, effect }], []);
  assert.match(md, /\| r \| org\/a \| 2026-01-01 \| 1\/2 in 1 \(50\.0%\) \| 0\/0 in 0 \(0\.0%\) \| too early \(0 reviews after\) \|/);
  const records = ["a", "b", "c"].map((x) => rec([`useEffect at src/a.ts:1 ignores errors entirely ${x}`]));
  assert.match(render(findCandidates(records, empty, {}), [], []), /\| id \| repo \| area \| reviews \| repeats \| score \| checkType \|/);
});

test("registryFor uses the matching registry path or a default", () => {
  const own = noRegistry({ repo: "org/a", path: "x/own.json" });
  assert.equal(registryFor("org/a", [own]), "x/own.json");
  assert.equal(registryFor("org/a", [{ ...own, repo: "org/b" }]), "a registry file for org/a (pass it with --registry or PI_EVAL_REGISTRY)");
  assert.equal(registryFor("org/a", []), "a registry file for org/a (pass it with --registry or PI_EVAL_REGISTRY)");
});

test("areaKey handles property without reference and case", () => {
  assert.equal(areaKey("The Font-Size is too small", "pi-subagent"), "font-size");
  assert.equal(areaKey("nothing here", "pi-subagent"), null);
  assert.equal(areaKey(" | FAIL", "eval-dir-review"), null);
});

test("evidence reports the rounded share", () => {
  const texts = ["font-size 12px", "font-size 13px", "naming unclear"];
  assert.equal(classify(members(texts)).evidence, "measurement or eval-dir-review: 2/3 (67%)");
});

test("similarity equal to the threshold clusters", () => {
  const records = [rec(["red green blue yellow"]), rec(["red green blue purple"])];
  assert.equal(findCandidates(records, empty, { minReviews: 2, similarity: 0.6 }).candidates.length, 1);
});

test("equal scores are ordered by id", () => {
  const first = ["alpha beta gamma delta", "one two three four"];
  for (const order of [first, [...first].reverse()]) {
    const records = order.flatMap((text) => ["a", "b", "c"].map((x) => rec([`${text} ${x}`])));
    const ids = findCandidates(records, empty, {}).candidates.map((c) => c.id);
    assert.deepEqual(ids, [...ids].sort());
  }
});

test("score rounds to one decimal", () => {
  const records = ["a", "b", "c"].map((x) => rec([`useEffect handler ignores errors ${x}`], { cost_usd: 0.0123 }));
  assert.equal(findCandidates(records, empty, {}).candidates[0].score, 3.4);
});

test("eval-dir checklist rows with similar text but different rows stay in separate candidates", () => {
  const r = (_id: string, issues: string[]) => rec(issues, { source: "eval-dir-design-eval", reviewer_kind: "design-eval" } as Partial<Rec>);
  const found = findCandidates(
    [r("a", ["nav | FAIL | my-home @1440 light: size differs by 26%"]), r("b", ["type sizes | FAIL | my-home @1440 light: size differs by 40%"]), r("c", ["nav | FAIL | home @390 dark: size differs by 20%"]), r("d", ["type sizes | FAIL | home @390 dark: size differs by 30%"])],
    [],
    { minReviews: 1 },
  );
  assert.deepEqual(found.candidates.map((c) => c.area).sort(), ["nav", "type sizes"]);
});
