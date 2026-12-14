import { test } from "node:test";
import assert from "node:assert/strict";
import { bashSymbols, findSymbols, grepSymbols } from "./detect.ts";

test("bash: a grep for an identifier in code finds the identifier", () => {
	assert.deepEqual(bashSymbols('grep -n -E "usage|cost|totalTokens" index.ts'), ["totalTokens"]);
	assert.deepEqual(bashSymbols("rg -n 'createBudgetMonitor' src/"), ["createBudgetMonitor"]);
	assert.deepEqual(bashSymbols("grep -rn UserService src"), ["UserService"]);
	assert.deepEqual(bashSymbols('cd ext && grep -n "parse_run_budget" band.py'), ["parse_run_budget"]);
});

test("bash: symbol shapes at their size limits", () => {
	assert.deepEqual(bashSymbols('grep -n "getX" src/a.ts'), ["getX"]);
	assert.deepEqual(bashSymbols('grep -n "configuration" src/a.ts'), []);
	assert.deepEqual(bashSymbols('grep -n "abc_de_fg" src/a.py'), ["abc_de_fg"]);
	assert.deepEqual(bashSymbols('grep -n "a_b_c_d" src/a.py'), []);
});

test("bash: a dotted pattern is checked part by part", () => {
	assert.deepEqual(bashSymbols('grep -n "ctx.ui.notify|hasUI" index.ts'), ["hasUI"]);
});

test("bash: plain words, constants and short names are not symbols", () => {
	assert.deepEqual(bashSymbols('grep -n "error|warning" index.ts'), []);
	assert.deepEqual(bashSymbols('grep -n "BUDGET_ENV" band.ts'), []);
	assert.deepEqual(bashSymbols('grep -n "TODO: fixMe" a.ts'), []);
	assert.deepEqual(bashSymbols('grep -n "abc" a.ts'), []);
});

test("bash: non-code targets and git grep are exempt", () => {
	assert.deepEqual(bashSymbols('grep -n "totalTokens" report.json'), []);
	assert.deepEqual(bashSymbols('grep -rn "totalTokens" --include=*.md .'), []);
	assert.deepEqual(bashSymbols('git grep -n "totalTokens"'), []);
	assert.deepEqual(bashSymbols('grep -rn "totalTokens" node_modules/x'), []);
});

test("bash: a symbol in a pipe from a log is exempt, a symbol in code output is not", () => {
	assert.deepEqual(bashSymbols('tail -50 run.log | grep "totalTokens"'), []);
	assert.deepEqual(bashSymbols('cat src/a.ts | grep "totalTokens"'), ["totalTokens"]);
});

test("bash: commands without a search tool are ignored", () => {
	assert.deepEqual(bashSymbols("node --test createBudgetMonitor.test.ts"), []);
	assert.deepEqual(bashSymbols("echo agrep UserService"), []);
});

test("bash: zero-width characters do not hide a symbol", () => {
	assert.deepEqual(bashSymbols('grep -n "total\u200BTokens" a.ts'), ["totalTokens"]);
});

test("grep tool: identifiers in code are found, docs and data are exempt", () => {
	assert.deepEqual(grepSymbols({ pattern: "withBudgetNote|budget" }), ["withBudgetNote"]);
	assert.deepEqual(grepSymbols({ pattern: "withBudgetNote", glob: "*.md" }), []);
	assert.deepEqual(grepSymbols({ pattern: "withBudgetNote", path: "docs/" }), []);
	assert.deepEqual(grepSymbols({ pattern: "with.*Note" }), []);
});

test("find tool: a symbol-shaped file name is found, extensions and plain names are not", () => {
	assert.deepEqual(findSymbols({ pattern: "**/UserService*" }), ["UserService"]);
	assert.deepEqual(findSymbols({ pattern: "**/*.test.ts" }), []);
	assert.deepEqual(findSymbols({ pattern: "src/**/index.ts" }), []);
});

test("each symbol is reported once", () => {
	assert.deepEqual(bashSymbols('grep -n "hasUI|hasUI" a.ts'), ["hasUI"]);
});
