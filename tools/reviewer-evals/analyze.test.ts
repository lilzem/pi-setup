import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  categorize,
  confusion,
  coverage,
  definitions,
  effort,
  groupTasks,
  isRepeat,
  issueCategories,
  jaccard,
  loadCategories,
  main,
  missSignals,
  repeats,
  report,
  versions,
  wilson,
} from "./analyze.ts";
import type { CategoryFile, Rec } from "./analyze.ts";

let counter = 0;
const rec = (over: Partial<Rec> = {}): Rec => {
  counter++;
  return {
    review_id: `id${counter}`,
    source: "pi-subagent",
    reviewer_kind: "claim-check",
    session_id: "s1",
    ts: new Date(Date.UTC(2026, 0, 1) + counter * 1000).toISOString(),
    repo: "org/a",
    task: "task text",
    reviewer_model: null,
    reviewer_prompt_version: "v1",
    reviewer_prompt_commit: null,
    verdict: "pass",
    verdict_rule: [],
    issues: [],
    loop: 1,
    human_edited_after_pass: null,
    signal: null,
    head_sha: null,
    base_sha: null,
    files: [],
    cost_usd: null,
    duration_ms: null,
    output: "",
    human_label: null,
    human_note: null,
    ...over,
  } as Rec;
};

const labeled = (verdict: "pass" | "fail", label: "broken" | "fine", over: Partial<Rec> = {}) => rec({ verdict, human_label: label, ...over });

test("wilson matches known values", () => {
  const w = wilson(8, 10)!;
  assert.ok(Math.abs(w.low - 0.49) < 0.001);
  assert.ok(Math.abs(w.high - 0.943) < 0.001);
  assert.equal(wilson(0, 0), null);
  assert.equal(wilson(10, 10)!.high, 1);
  assert.equal(wilson(0, 10)!.low, 0);
});

test("jaccard ignores case, punctuation, numbers and markdown", () => {
  assert.equal(jaccard("Foo **bar** 12!", "foo bar"), 1);
  assert.equal(jaccard("a b c d", "a b e f"), 2 / 6);
  assert.equal(jaccard("", ""), 1);
  assert.equal(jaccard("a", "b"), 0);
});

test("definitions state the convention", () => {
  const text = definitions();
  assert.match(text, /Positive = the work is broken/);
  assert.match(text, /TPR = TP\/\(TP\+FN\)/);
  assert.match(text, /TNR = TN\/\(TN\+FP\)/);
});

test("coverage counts totals, labeled, source/kind and repo", () => {
  const text = coverage([
    labeled("fail", "broken"),
    rec(),
    rec({ source: "betterskills-chain", reviewer_kind: "blind", repo: "org/b" }),
    rec({ repo: null }),
  ]);
  assert.match(text, /Total records: 4/);
  assert.match(text, /Labeled records: 1/);
  assert.match(text, /\| pi-subagent \/ claim-check \| 3 \|/);
  assert.match(text, /\| betterskills-chain \/ blind \| 1 \|/);
  assert.match(text, /\| org\/b \| 1 \|/);
  assert.match(text, /\| \(none\) \| 1 \|/);
});

test("confusion matrix computes rates, lists misses and false alarms, and warns on small samples", () => {
  const records = [
    labeled("fail", "broken"),
    labeled("fail", "broken"),
    labeled("pass", "broken", { review_id: "MISS1", human_note: "note|x", issues: ["i1", "i2", "i3"], task: "the task" }),
    labeled("pass", "fine"),
    labeled("pass", "fine"),
    labeled("pass", "fine"),
    labeled("fail", "fine", { review_id: "ALARM1" }),
    rec({ verdict: "fail" }),
  ];
  const text = confusion(records);
  assert.match(text, /\| verdict fail \| 2 \| 1 \|/);
  assert.match(text, /\| verdict pass \| 1 \| 3 \|/);
  assert.match(text, /TPR: 66\.7% \[20\.8%, 93\.9%\] \(2\/3\)/);
  assert.match(text, /TNR: 75\.0% .* \(3\/4\)/);
  assert.match(text, /Precision: 66\.7% .* \(2\/3\)/);
  assert.match(text, /WARNING: only 7 labeled records/);
  assert.match(text, /MISS1 \| org\/a \| .* \| the task \| note: note\\\|x \| issues: i1 ;; i2$/m);
  assert.match(text, /ALARM1/);
  assert.match(text, /### blind\n\n.*WARNING: only 0 labeled[\s\S]*Misses \(pass \+ broken\): none/);
});

test("confusion has no warning at 20 labeled and ignores unlabeled or odd verdicts", () => {
  const records = Array.from({ length: 20 }, () => labeled("pass", "fine"));
  assert.doesNotMatch(confusion(records), /WARNING: only 20/);
  assert.match(confusion([labeled("pass", "fine"), rec({ verdict: "unknown" as never, human_label: "broken" })]), /WARNING: only 1 labeled/);
});

const proposed: CategoryFile = {
  status: "proposed",
  categories: [
    { id: "sec", label: "Security", patterns: ["xss", "csrf"] },
    { id: "tests", label: "Tests", patterns: ["^missing test"] },
  ],
};
const issueRecords = [
  rec({ issues: ["XSS in render", "Missing test for x", "unrelated thing", "CSRF and XSS"] }),
  rec({ repo: "org/b", issues: ["xss again", "other"] }),
  rec({ reviewer_kind: "blind", repo: "org/b", issues: ["missing test blind"] }),
];

test("categorize is case-insensitive and first match wins", () => {
  assert.equal(categorize("CSRF", proposed.categories), "sec");
  assert.equal(categorize("nothing", proposed.categories), null);
  assert.equal(categorize("missing test xss", proposed.categories), "sec");
});

test("proposed categories print a proposal and no result counts", () => {
  const text = issueCategories(issueRecords, proposed);
  assert.match(text, /Status: proposed/);
  assert.match(text, /- sec \(Security\): would match 3 issues\n {2}- XSS in render\n {2}- CSRF and XSS\n {2}- xss again/);
  assert.match(text, /- tests \(Tests\): would match 2 issues/);
  assert.match(text, /- uncategorized: 2 issues\n {2}- unrelated thing\n {2}- other/);
  assert.match(text, /save it as categories\.json with "status": "approved"/);
  assert.doesNotMatch(text, /\| category \|/);
});

test("proposal shows at most 3 category examples and 5 uncategorized examples, truncated", () => {
  const many = rec({ issues: [...Array.from({ length: 4 }, (_, i) => `xss ${i}`), ...Array.from({ length: 7 }, (_, i) => `zzz ${i}`), `zzz ${"y".repeat(200)}`] });
  const text = issueCategories([many], proposed);
  assert.doesNotMatch(text, /xss 3/);
  assert.doesNotMatch(text, /zzz 5/);
  assert.ok(text.split("\n").every((l) => l.length < 140));
});

test("missing categories file prints a proposal notice", () => {
  const text = issueCategories(issueRecords, null);
  assert.match(text, /Categories file is missing/);
  assert.match(text, /- uncategorized: 7 issues/);
  assert.match(text, /status": "approved"/);
});

test("approved categories print counts overall and per repo, split by kind", () => {
  const text = issueCategories(issueRecords, { ...proposed, status: "approved" });
  assert.match(text, /\| category \| overall \| org\/a \| org\/b \|/);
  assert.match(text, /\| sec \| 3 \| 2 \| 1 \|/);
  assert.match(text, /\| tests \| 1 \| 1 \| 0 \|/);
  assert.match(text, /\| uncategorized \| 2 \| 1 \| 1 \|/);
  assert.match(text, /### blind\n\n\| category \| overall \| org\/b \|\n.*\n\| sec \| 0 \| 0 \|\n\| tests \| 1 \| 1 \|/);
  assert.doesNotMatch(text, /would match/);
});

test("loadCategories reads a file or returns null", () => {
  const dir = mkdtempSync(join(tmpdir(), "an-"));
  writeFileSync(join(dir, "c.json"), JSON.stringify(proposed));
  assert.equal(loadCategories(join(dir, "c.json"))?.status, "proposed");
  assert.equal(loadCategories(join(dir, "none.json")), null);
});

const session = (id: string, verdicts: ("pass" | "fail")[], over: Partial<Rec> = {}, issues: string[][] = []) =>
  verdicts.map((verdict, i) => rec({ session_id: id, loop: i + 1, verdict, issues: issues[i] ?? [], ...over }));

test("groupTasks starts a new task at loop 1 and groups betterskills by phase", () => {
  const tasks = groupTasks([
    ...session("s1", ["fail", "pass", "pass"]),
    ...session("s2", ["pass"]),
    ...session("s1", ["fail"]),
    ...[1, 2].map((n) => rec({ source: "betterskills-chain", reviewer_kind: "blind", session_id: `b${n}`, loop: n, task: "E1 blind visual review" })),
    rec({ source: "betterskills-chain", reviewer_kind: "blind", task: "E2 blind visual review", loop: 1 }),
  ]);
  assert.deepEqual(tasks.map((t) => t.rounds.length), [3, 1, 1, 2, 1]);
});

test("effort reports tasks, rounds, first-try pass rate and cost per repo", () => {
  const records = [
    ...session("s1", ["fail", "pass"], { cost_usd: 1 }),
    ...session("s2", ["pass"], { cost_usd: 0.5 }),
    ...session("s3", ["pass"], { repo: "org/b" }),
  ];
  const text = effort(records);
  assert.match(text, /\| org\/a \| 2 \| 1\.50 \| 50\.0% \| \$1\.25 \|/);
  assert.match(text, /\| org\/b \| 1 \| 1\.00 \| 100\.0% \| n\/a \|/);
});

test("isRepeat uses similarity threshold or the same path:line", () => {
  assert.equal(isRepeat("Missing null check in parse", ["missing null check in parse!"]), true);
  assert.equal(isRepeat("alpha beta", ["gamma delta"]), false);
  assert.equal(isRepeat("`a/b.ts:10` first thing", ["`a/b.ts:10` entirely different words here"]), true);
  assert.equal(isRepeat("`a/b.ts:11` x", ["`c/d.ts:10` y"]), false);
  assert.equal(isRepeat("one two three four five", ["one two three zz yy"]), false);
  assert.equal(isRepeat("one two three four", ["one two three four five"]), true);
});

test("repeats reports per task and overall for 3+ round tasks", () => {
  const records = session("s1", ["fail", "fail", "pass"], {}, [["same issue here"], ["same issue here", "brand new problem"], ["totally different concern"]]);
  const text = repeats(records);
  assert.match(text, /\| org\/a \| task text \| 3 \| 3 \| 1 \| 33\.3% \|/);
  assert.match(text, /Overall repeat share: 33\.3% \(1\/3\)/);
  assert.doesNotMatch(text.split("### blind")[0], /2\+ rounds/);
});

test("repeats falls back to 2+ rounds, clearly labelled", () => {
  const records = session("s1", ["fail", "pass"], {}, [["same issue"], ["same issue"]]);
  const text = repeats(records);
  assert.match(text, /No task has 3\+ rounds\./);
  assert.match(text, /tasks with 2\+ rounds/);
  assert.match(text, /Overall repeat share: 100\.0% \(1\/1\)/);
});

test("repeats says so when there are no multi-round tasks", () => {
  assert.match(repeats(session("s1", ["pass"])), /No task has 2\+ rounds\./);
});

test("missSignals counts kinds on passes and compares with labels", () => {
  const records = [
    labeled("pass", "broken", { miss_signals: ["edited", { kind: "reopened" }, { other: 1 }] }),
    labeled("pass", "fine", { miss_signals: ["edited"] }),
    labeled("pass", "fine"),
    labeled("pass", "broken", { miss_signals: [] }),
    labeled("fail", "broken", { miss_signals: ["edited"] }),
    rec({ miss_signals: undefined }),
  ];
  const text = missSignals(records);
  assert.match(text, /Passes with any miss_signal: 2 of 5/);
  assert.match(text, /\| edited \| 2 \|/);
  assert.match(text, /\| reopened \| 1 \|/);
  assert.match(text, /\| unknown \| 1 \|/);
  assert.match(text, /\| miss_signals present \| 1 \| 1 \|/);
  assert.match(text, /\| miss_signals absent \| 1 \| 1 \|/);
  assert.match(text, /No miss_signals by kind\./);
});

test("versions report per kind with warnings", () => {
  const v1 = Array.from({ length: 25 }, (_, i) => labeled(i < 5 ? "fail" : "pass", i < 5 ? "broken" : "fine", { reviewer_prompt_version: "v1", loop: 1, session_id: `a${i}` }));
  const v2 = Array.from({ length: 25 }, (_, i) => labeled(i < 6 ? "fail" : "pass", i < 6 ? "broken" : "fine", { reviewer_prompt_version: "v2", loop: 1, session_id: `b${i}` }));
  const v3 = [labeled("fail", "broken", { reviewer_prompt_version: "v3" })];
  const text = versions([...v3, ...v2, ...v1]);
  assert.match(text, /\| v1 \| 25 \| 25 \| 20\.0% .* \| 100\.0% .* \| 100\.0% .* \| 80\.0% \| 1\.00 \|/);
  assert.match(text, /v3: sample too small \(1 labeled\)/);
  assert.doesNotMatch(text, /v1: sample too small/);
  assert.match(text, /v1 vs v2 \(fail rate\): difference not significant/);
  assert.match(text, /v2 vs v3 \(TPR\): difference not significant/);
  assert.match(text, /### blind\n\nNo records\./);
});

test("versions flags nothing when intervals are disjoint", () => {
  const low = Array.from({ length: 40 }, (_, i) => rec({ reviewer_prompt_version: "a", verdict: "pass", session_id: `a${i}` }));
  const high = Array.from({ length: 40 }, (_, i) => rec({ reviewer_prompt_version: "b", verdict: "fail", session_id: `b${i}` }));
  assert.doesNotMatch(versions([...low, ...high]), /vs b \(fail rate\)/);
  assert.match(versions([...low, ...high]), /a vs b \(TPR\)|sample too small/);
});

test("main writes the report to --out and stdout otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "an-"));
  const reviews = join(dir, "r.jsonl");
  writeFileSync(reviews, `${JSON.stringify(labeled("fail", "broken"))}\n`);
  const out = join(dir, "out.md");
  main(["--reviews", reviews, "--categories", join(dir, "none.json"), "--out", out]);
  assert.match(readFileSync(out, "utf8"), /^# Reviewer evaluation report/);
  const writes: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = ((chunk: string) => (writes.push(chunk), true)) as never;
  try {
    main(["--reviews", reviews, "--categories", join(dir, "none.json")]);
  } finally {
    process.stdout.write = original;
  }
  assert.match(writes.join(""), /## 7\. By reviewer_prompt_version/);
});

test("jaccard of an empty and a non-empty text is zero and a 0.6 overlap is a repeat", () => {
  assert.equal(jaccard("", "a"), 0);
  assert.equal(jaccard("a b c d", "a b c e"), 0.6);
  assert.equal(isRepeat("a b c d", ["a b c e"]), true);
});

test("coverage orders by count then name", () => {
  const text = coverage([rec({ repo: "z" }), rec({ repo: "b" }), rec({ repo: "a" }), rec({ repo: "c" }), rec({ repo: "c" })]);
  assert.ok(text.indexOf("| c | 2 |") < text.indexOf("| a | 1 |"));
  assert.ok(text.indexOf("| a | 1 |") < text.indexOf("| b | 1 |"));
  assert.ok(text.indexOf("| b | 1 |") < text.indexOf("| z | 1 |"));
});

test("misses and false alarms stay in their own lists", () => {
  const text = confusion([
    labeled("pass", "broken", { review_id: "MISSX" }),
    labeled("fail", "fine", { review_id: "ALARMX" }),
    labeled("fail", "broken", { review_id: "HITX" }),
    labeled("pass", "fine", { review_id: "OKX" }),
  ]);
  const [misses, alarms] = text.split("False alarms");
  assert.match(misses, /MISSX/);
  assert.doesNotMatch(misses, /ALARMX|HITX|OKX/);
  assert.match(alarms, /ALARMX/);
  assert.doesNotMatch(alarms, /MISSX|HITX|OKX/);
});

test("groupTasks orders rounds with the same timestamp by loop", () => {
  const ts = "2026-02-01T00:00:00.000Z";
  const tasks = groupTasks([rec({ session_id: "q", loop: 2, ts }), rec({ session_id: "q", loop: 1, ts })]);
  assert.deepEqual(tasks.map((t) => t.rounds.length), [2]);
  assert.deepEqual(tasks[0].rounds.map((r) => r.loop), [1, 2]);
});

test("repeat table names the task by its first round", () => {
  const records = session("s9", ["fail", "fail", "fail"]).map((r, i) => ({ ...r, task: `round ${i}` }));
  assert.match(repeats(records), /\| round 0 \|/);
});

test("miss signal kind falls back to unknown for null", () => {
  assert.match(missSignals([rec({ miss_signals: [null] })]), /\| unknown \| 1 \|/);
});

test("miss signal agreement table is asymmetric-safe", () => {
  const text = missSignals([
    labeled("pass", "broken", { miss_signals: ["a"] }),
    labeled("pass", "broken", { miss_signals: ["a"] }),
    labeled("pass", "fine", { miss_signals: ["a"] }),
    labeled("pass", "fine"),
    labeled("pass", "fine"),
    labeled("pass", "fine"),
    labeled("pass", "fine"),
  ]);
  assert.match(text, /\| miss_signals present \| 2 \| 1 \|/);
  assert.match(text, /\| miss_signals absent \| 0 \| 4 \|/);
});

test("versions count labeled records with misses and false alarms and drop the warning at 20", () => {
  const mixed = [
    ...Array.from({ length: 6 }, () => labeled("fail", "broken")),
    ...Array.from({ length: 3 }, () => labeled("pass", "broken")),
    ...Array.from({ length: 5 }, () => labeled("fail", "fine")),
    ...Array.from({ length: 6 }, () => labeled("pass", "fine")),
  ];
  const text = versions(mixed);
  assert.match(text, /\| v1 \| 20 \| 20 \| 55\.0% .* \| 66\.7% .* \(6\/9\) \| 54\.5% .* \(6\/11\) \|/);
  assert.doesNotMatch(text, /sample too small/);
  assert.match(text, /No warnings\./);
});

test("report ends with a target candidates section that points to candidates.ts", () => {
  const records = ["a", "b", "c"].map((x) => rec({ issues: [`useEffect at src/a.ts:1 ignores errors entirely ${x}`] }));
  const text = report(records, null, []);
  assert.match(text, /## 8\. Target candidates/);
  assert.match(text, /- [0-9a-f]{10} \| org\/a \| - \| 3 reviews \| 0 repeats \| score 3 \| lint/);
  assert.match(text, /candidates\.ts/);
});

test("target candidates section says none for an empty dataset", () => {
  assert.match(report([], null, []), /## 8\. Target candidates\n\nNo candidates\./);
});

test("main accepts repeatable --registry flags", () => {
  const dir = mkdtempSync(join(tmpdir(), "an-"));
  const reviews = join(dir, "r.jsonl");
  writeFileSync(reviews, `${JSON.stringify(labeled("fail", "broken"))}\n`);
  const registry = join(dir, "g.json");
  writeFileSync(registry, JSON.stringify({ schema: 1, repo: "org/a", rules: [], noise: [] }));
  const out = join(dir, "o.md");
  main(["--reviews", reviews, "--categories", join(dir, "none.json"), "--registry", registry, "--registry", registry, "--out", out]);
  assert.match(readFileSync(out, "utf8"), /## 8\. Target candidates/);
});

test("groupTasks groups design eval reruns of one phase (-rN) into one task", () => {
  const de = (phase: string, ts: string) => rec({ source: "betterskills-design-eval", reviewer_kind: "design-eval", task: phase + " design eval", ts, session_id: null });
  const tasks = groupTasks([de("CHAPR-r0", "2026-12-16T01:00:00Z"), de("CHAPR-r1", "2026-12-16T02:00:00Z"), de("CHAP", "2026-12-16T00:00:00Z")]);
  assert.deepEqual(tasks.map((t) => t.rounds.map((r) => r.task)), [["CHAP design eval"], ["CHAPR-r0 design eval", "CHAPR-r1 design eval"]]);
});
