import { test } from "node:test";
import assert from "node:assert/strict";
import { blindIssues, failListItems, parseDesignEvalSummary } from "./parse.ts";
import {
  firstLine,
  parseBetterskillsReview,
  parseChainStatus,
  parseReviewOutput,
  repoFromRemote,
} from "./parse.ts";

const passing = [
  "## Files Reviewed",
  "- `src/a.ts` (lines 1-10)",
  "- `src/b.ts`",
  "",
  "## Claim Check",
  "HEAD abc1234 vs base def5678",
  "PASS (evidence: a.ts:3)",
  "",
  "## Task Fit",
  "Matches",
  "",
  "## Critical (must fix)",
  "- None.",
  "",
  "## Warnings (should fix)",
  "- `src/a.ts:4` - naming",
  "",
  "## Summary",
  "Fine.",
].join("\n");

test("passing review has no rules, one warning issue, files and shas", () => {
  const r = parseReviewOutput(passing);
  assert.equal(r.verdict, "pass");
  assert.deepEqual(r.verdictRule, []);
  assert.deepEqual(r.issues, ["`src/a.ts:4` - naming"]);
  assert.deepEqual(r.files, ["src/a.ts", "src/b.ts"]);
  assert.equal(r.headSha, "abc1234");
  assert.equal(r.baseSha, "def5678");
});

test("critical bullets fail the review and count", () => {
  const text = passing.replace("- None.", "- `x.ts:1` - bug\n- `y.ts:2` - worse");
  const r = parseReviewOutput(text);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["critical:2"]);
  assert.deepEqual(r.issues.slice(0, 2), ["`x.ts:1` - bug", "`y.ts:2` - worse"]);
});

test("n/a and none variants in Critical do not fail", () => {
  for (const none of ["- n/a", "- None found", "- **None**", "- No issues"]) {
    const r = parseReviewOutput(passing.replace("- None.", none));
    assert.equal(r.verdict, "pass", none);
  }
});

test("claim check FAIL lines fail the review and become issues", () => {
  const text = passing.replace("PASS (evidence: a.ts:3)", "- **FAIL** (test missing)\n- PASS (ok)");
  const r = parseReviewOutput(text);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["claim-fail:1"]);
  assert.ok(r.issues.includes("FAIL (test missing)"));
});

test("task fit Partial and Off-target fail the review", () => {
  const partial = parseReviewOutput(passing.replace("Matches", "**Partial** - missing docs"));
  assert.deepEqual(partial.verdictRule, ["task-fit:partial"]);
  const off = parseReviewOutput(passing.replace("Matches", "Off-target - wrong file"));
  assert.deepEqual(off.verdictRule, ["task-fit:off-target"]);
  assert.equal(off.verdict, "fail");
});

test("BLOCKER and Major headings count as critical-equivalent", () => {
  const text = passing + "\n\n## BLOCKER\n- one\n\n## Major\n- two\n- three";
  const r = parseReviewOutput(text);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["blocker:1", "major:2"]);
});

test("multiple conditions are all recorded in order", () => {
  const text = passing
    .replace("- None.", "- bug")
    .replace("PASS (evidence: a.ts:3)", "FAIL (x)")
    .replace("Matches", "Partial");
  assert.deepEqual(parseReviewOutput(text).verdictRule, ["critical:1", "claim-fail:1", "task-fit:partial"]);
});

test("missing SHAs give nulls", () => {
  const r = parseReviewOutput("## Summary\nok");
  assert.equal(r.headSha, null);
  assert.equal(r.baseSha, null);
  assert.deepEqual(r.files, []);
});

test("betterskills review: verdict line, FAIL rows as issues", () => {
  const md = [
    "# E1 blind visual review 1",
    "",
    "| Item | Result | Evidence |",
    "|---|---|---|",
    "| header | FAIL | order differs |",
    "| nav | pass | ok |",
    "",
    "VERDICT: FAIL",
  ].join("\n");
  const r = parseBetterskillsReview(md, null);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["verdict-line:fail"]);
  assert.deepEqual(r.issues, ["header | FAIL | order differs"]);
});

test("betterskills review without verdict line falls back to chain status then rows", () => {
  const md = "| a | pass | x |\n";
  assert.deepEqual(parseBetterskillsReview(md, "fail").verdictRule, ["chain-status:fail"]);
  assert.equal(parseBetterskillsReview(md, null).verdict, "pass");
  assert.deepEqual(parseBetterskillsReview("| a | FAIL | x |", null).verdictRule, ["table-rows"]);
});

test("chain status parser keys by label and number", () => {
  const status = ["15:49:00 E1-rv1 review 1 FAIL", "15:50:00 start E1", "16:00:00 E2-rv1 review 1 PASS"].join("\n");
  const map = parseChainStatus(status);
  assert.equal(map.get("E1-rv1 1"), "fail");
  assert.equal(map.get("E2-rv1 1"), "pass");
  assert.equal(map.size, 2);
});

test("repoFromRemote handles ssh and https", () => {
  assert.equal(repoFromRemote("git@github.com:cfinity/app.git"), "cfinity/app");
  assert.equal(repoFromRemote("https://github.com/cfinity/app"), "cfinity/app");
  assert.equal(repoFromRemote("https://github.com/cfinity/app.git\n"), "cfinity/app");
  assert.equal(repoFromRemote(null), null);
  assert.equal(repoFromRemote(""), null);
});

test("firstLine skips blanks and truncates to 120", () => {
  assert.equal(firstLine("\n\n  hello \nworld"), "hello");
  assert.equal(firstLine("x".repeat(200)).length, 120);
  assert.equal(firstLine(""), "");
});

test("task fit value can sit in the heading", () => {
  const text = passing.replace("## Task Fit\nMatches", "## Task Fit: Partial");
  assert.deepEqual(parseReviewOutput(text).verdictRule, ["task-fit:partial"]);
});

test("files without backticks keep the path before the line range", () => {
  const text = passing.replace("- `src/b.ts`", "- src/c.ts (lines 1-2)");
  assert.deepEqual(parseReviewOutput(text).files, ["src/a.ts", "src/c.ts"]);
});

test("single FAIL row without a verdict line fails", () => {
  assert.equal(parseBetterskillsReview("| a | FAIL | x |", null).verdict, "fail");
});

test("repoFromRemote accepts a two segment path", () => {
  assert.equal(repoFromRemote("acme/app"), "acme/app");
  assert.equal(repoFromRemote("app"), null);
});

const withCritical = (body: string[]) =>
  ["## Files Reviewed", "- `a.ts`", "", "## Claim Check", "PASS (x)", "", "## Critical (must fix)", ...body, "", "## Warnings", "- minor", ""].join("\n");

test("critical bullets each count as one finding", () => {
  const r = parseReviewOutput(withCritical(["- first", "- second", "  - nested detail"]));
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["critical:2"]);
  assert.deepEqual(r.issues, ["first", "second", "minor"]);
});

test("critical ### sub-headings with prose each count as one finding", () => {
  const r = parseReviewOutput(withCritical(["### 1. a.ts:93 — bad cast", "It breaks.", "- detail", "", "### 2. b.ts:4 — leak", "Leaks handles."]));
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["critical:2"]);
  assert.deepEqual(r.issues.slice(0, 2), ["1. a.ts:93 — bad cast", "2. b.ts:4 — leak"]);
});

test("critical prose paragraphs each count as one finding", () => {
  const r = parseReviewOutput(withCritical(["The build is broken", "on main.", "", "Second problem."]));
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["critical:2"]);
});

test("critical section holding only a none phrase passes", () => {
  for (const body of ["None.", "**None**", "_n/a_", "Nothing", "No critical issues", "—", "- None", "*None.*"]) {
    assert.equal(parseReviewOutput(withCritical([body])).verdict, "pass", body);
  }
});

test("empty critical section passes", () => {
  assert.equal(parseReviewOutput(withCritical([])).verdict, "pass");
});

test("none phrase followed by real text still fails", () => {
  assert.equal(parseReviewOutput(withCritical(["None of the tests run, build broken"])).verdict, "fail");
  assert.equal(parseReviewOutput(withCritical(["None.", "", "### 1. x.ts:1 — real"])).verdict, "fail");
});

test("blocker, major and blockers headings count like critical", () => {
  for (const title of ["BLOCKER", "Major", "Blockers"]) {
    const r = parseReviewOutput(`## ${title}\n### 1. a.ts:1 — x\nprose\n`);
    assert.equal(r.verdict, "fail", title);
    assert.deepEqual(r.verdictRule, [`${title.toLowerCase()}:1`]);
  }
});

test("critical content ends at the next two-hash heading", () => {
  const r = parseReviewOutput("## Critical\nNone.\n\n## Notes\nSome prose here.\n");
  assert.equal(r.verdict, "pass");
});

test("claim FAIL is detected mid-line, in tables and bold; PASS and NOT CHECKED are ignored", () => {
  const body = (line: string) => `## Claim Check\n${line}\n\n## Critical\nNone.\n`;
  for (const line of ["- Claim X: FAIL (no evidence)", "| claim | FAIL |", "Claim X — **FAIL**", "1. `Claim`: FAIL"]) {
    const r = parseReviewOutput(body(line));
    assert.equal(r.verdict, "fail", line);
    assert.deepEqual(r.verdictRule, ["claim-fail:1"]);
  }
  for (const line of ["PASS (x)", "- Claim X: PASS (earlier FAIL fixed)", "| claim | NOT CHECKED |", "NOT CHECKED (FAIL unknown)", "| Claim | Status |"]) {
    assert.equal(parseReviewOutput(body(line)).verdict, "pass", line);
  }
});

test("### BLOCKER and MAJOR headings under a findings section count as findings", () => {
  const text = "## Findings\n\n### BLOCKER\nNone.\n\n### MAJOR\n- **one**\n- two\n\n### MINOR\n- small\n";
  const r = parseReviewOutput(text);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.verdictRule, ["major:2"]);
});

test("only two-hash headings and unnested three-hash headings start a critical section", () => {
  assert.equal(parseReviewOutput("# Critical\n- x\n").verdict, "pass");
  assert.equal(parseReviewOutput("#### Critical\n- x\n").verdict, "pass");
});

test("a critical section that leads with a none statement has zero findings", () => {
  const openings = [
    ["None found. All spec requirements are correctly implemented."],
    ["None. The bare-email vulnerability from pre-diff code was **fixed** by this diff (see a.ts:3)."],
    ["None found. Secret stripping is implemented correctly."],
    ["None. The known deviation (Undo button in body vs footer) is **acceptable** for these reasons:", "- reason one", "- reason two"],
    ["- None found statically."],
    ["None confirmed."],
    ["None."],
    ["**None.**"],
    ["", "None found. Everything checks out.", "", "More prose."],
  ];
  for (const body of openings) {
    const r = parseReviewOutput(withCritical(body));
    assert.equal(r.verdict, "pass", body.join("|"));
    assert.deepEqual(r.verdictRule, [], body.join("|"));
    assert.deepEqual(r.issues, ["minor"], body.join("|"));
  }
});

test("a none-leading section with the heading Major or Blockers also has zero findings", () => {
  for (const title of ["Major", "Blockers", "BLOCKER", "Blocking"]) {
    const text = ["## Files Reviewed", "- `a.ts`", "", `## ${title}`, "None found. Fine.", ""].join("\n");
    assert.equal(parseReviewOutput(text).verdict, "pass", title);
  }
});

test("none-like openings that carry a real claim still count as findings", () => {
  const real = ["None of the new guards is covered by a test.", "Nothing validates the redirect URL."];
  for (const line of real) {
    const r = parseReviewOutput(withCritical([line]));
    assert.equal(r.verdict, "fail", line);
    assert.deepEqual(r.issues, [line, "minor"], line);
  }
});

test("a none line above sub-headed findings still counts those findings", () => {
  const r = parseReviewOutput(withCritical(["None found. Mostly fine.", "", "### 1. file.ts:93 \u2014 bug", "details"]));
  assert.deepEqual(r.verdictRule, ["critical:1"]);
  assert.deepEqual(r.issues[0], "1. file.ts:93 \u2014 bug");
});

test("betterskills: FAIL cells with a detail count as fail rows", () => {
  const md = "| Item | Result |\n|---|---|\n| header | PASS |\n| layout | FAIL: design 324 px, ours 350 px |\n\nVERDICT: FAIL\n";
  const parsed = parseBetterskillsReview(md, null);
  assert.equal(parsed.verdict, "fail");
  assert.deepEqual(parsed.issues, ["layout | FAIL: design 324 px, ours 350 px"]);
});

test("betterskills: a FAIL cell in the first column alone is not a fail row", () => {
  assert.deepEqual(parseBetterskillsReview("| FAIL | count |\n|---|---|\n| a | PASS |\n", null).issues, []);
});

test("betterskills: multi-column rows with FAIL details are kept once", () => {
  const md = "| Item | 390 light | 390 dark |\n|---|---|---|\n| bookmark | FAIL: missing | FAIL: missing |\n| chip | PASS | PASS |\n";
  assert.deepEqual(parseBetterskillsReview(md, null).issues, ["bookmark | FAIL: missing | FAIL: missing"]);
});

test("betterskills: FAIL list items are the issues when no table row fails", () => {
  const md = "## Results\nAll rows pass.\n\n## FAIL list\n1. streak-home-tile 390: width 350 vs design 358.\n2. divider colour grey, design green.\n\nVERDICT: FAIL\n";
  assert.deepEqual(failListItems(md), ["streak-home-tile 390: width 350 vs design 358.", "divider colour grey, design green."]);
  assert.deepEqual(parseBetterskillsReview(md, null).issues, failListItems(md));
});

test("betterskills: a FAIL list that says none gives no issues", () => {
  assert.deepEqual(failListItems("## FAIL list\n- None\n"), []);
});

test("blind reply: bold-labelled numbered findings become issues, pass and ignored items do not", () => {
  const reply = "I wrote review-1.md.\n\n1. **Card width (layout):** ours 684 px vs 642 px.\n2. **Flame icon:** orange vs white.\n- **Pass:** account-delete.\n- **Ignored:** 1 px offsets.\n\nVERDICT: FAIL\n";
  assert.deepEqual(blindIssues(reply), ["Card width (layout) | FAIL | ours 684 px vs 642 px.", "Flame icon | FAIL | orange vs white."]);
});

test("blind reply: table rows win over labelled items", () => {
  assert.deepEqual(blindIssues("| spacing | FAIL: 8px |\n1. **X:** y\n"), ["spacing | FAIL: 8px"]);
});

test("design eval summary: failing checks become area-keyed issues, deduped across cases", () => {
  const results = [
    { name: "ok", pass: true, cases: [] },
    {
      name: "phone-ai",
      pass: false,
      cases: [
        { viewport: 390, theme: "light", pass: false, checks: [{ name: "c", checklist: "Layout", status: "fail", failures: ["height: design 86px vs ours 57px", "more"] }, { checklist: "colours", status: "pass" }] },
        { viewport: 390, theme: "light", pass: false, checks: [{ name: "c", checklist: "Layout", status: "fail", failures: ["height: design 86px vs ours 57px"] }] },
        { viewport: 1440, theme: "dark", pass: true, checks: [] },
      ],
    },
    { name: "chapter-outline", pass: false, configFailures: ["timeout waiting for m(course-outline:burger)"] },
    { name: "bare", pass: false },
  ];
  const parsed = parseDesignEvalSummary(results);
  assert.equal(parsed.verdict, "fail");
  assert.deepEqual(parsed.issues, [
    "layout | FAIL | phone-ai @390 light: height: design 86px vs ours 57px",
    "config | FAIL | chapter-outline: timeout waiting for m(course-outline:burger)",
    "eval | FAIL | bare failed",
  ]);
});

test("design eval summary: all passing results give a pass with no issues", () => {
  assert.deepEqual(parseDesignEvalSummary([{ name: "a", pass: true }]), { verdict: "pass", issues: [] });
});

test("betterskills: P/F legend cells and a Findings that cause FAIL list are parsed", () => {
  const md = "## Findings that cause FAIL\n1. Counter 12 vs 14 px.\n\n## course\n| Item | 390 light |\n|---|---|\n| type sizes | F: counter 12 vs 14 px |\n| spacing | F |\n| header | P |\n| footer | Fine |\n";
  assert.deepEqual(failListItems(md), ["Counter 12 vs 14 px."]);
  assert.deepEqual(parseBetterskillsReview(md, null).issues, ["type sizes | F: counter 12 vs 14 px", "spacing | F"]);
});
