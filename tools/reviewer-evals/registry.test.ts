import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { coveredBy, loadRegistries, noiseReason, ruleEffect } from "./registry.ts";
import type { Registry } from "./registry.ts";
import type { Rec } from "./analyze.ts";

const registry = (over: Partial<Registry> = {}): Registry => ({
  schema: 1,
  repo: "org/a",
  rules: [{ id: "dark", kind: "eval-script", where: "bun run eval", covers: ["defined only in _?dark"], shipped: "2026-03-01" }],
  noise: [{ pattern: "geist", reason: "approved deviation" }],
  ...over,
});

let counter = 0;
const rec = (issues: string[], ts: string, repo = "org/a"): Rec => {
  counter++;
  return { review_id: `r${counter}`, repo, ts, issues, source: "pi-subagent", reviewer_kind: "claim-check", session_id: `s${counter}`, loop: 1 } as unknown as Rec;
};

test("coveredBy matches covers patterns case-insensitively", () => {
  assert.deepEqual(coveredBy("Token DEFINED ONLY IN dark theme", "org/a", [registry()]), ["dark"]);
  assert.deepEqual(coveredBy("unrelated", "org/a", [registry()]), []);
});

test("repo-scoped registry does not apply to other repos but generic does", () => {
  const text = "token defined only in dark";
  assert.deepEqual(coveredBy(text, "org/b", [registry()]), []);
  assert.deepEqual(coveredBy(text, "org/b", [registry({ repo: "*" })]), ["dark"]);
});

test("noiseReason returns the reason or null and respects repo scope", () => {
  assert.equal(noiseReason("Geist font is narrower", "org/a", [registry()]), "approved deviation");
  assert.equal(noiseReason("Geist font is narrower", "org/b", [registry()]), null);
  assert.equal(noiseReason("padding is 4px", "org/a", [registry()]), null);
});

test("loadRegistries reads files and keeps the path", () => {
  const dir = mkdtempSync(join(tmpdir(), "reg-"));
  const file = join(dir, "r.json");
  writeFileSync(file, JSON.stringify(registry()));
  const [loaded] = loadRegistries([file]);
  assert.equal(loaded.repo, "org/a");
  assert.equal(loaded.path, file);
});

test("loadRegistries rejects a wrong schema and a bad rule kind", () => {
  const dir = mkdtempSync(join(tmpdir(), "reg-"));
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify({ ...registry(), schema: 2 }));
  assert.throws(() => loadRegistries([bad]), /schema/);
  writeFileSync(bad, JSON.stringify(registry({ rules: [{ id: "x", kind: "nope" as never, where: "w", covers: [], shipped: "2026-01-01" }] })));
  assert.throws(() => loadRegistries([bad]), /kind/);
});

const rule = registry().rules[0];
const hit = "token defined only in dark";
const periods = (before: number, after: number, hitsBefore: number, hitsAfter: number) => [
  ...Array.from({ length: before }, (_, i) => rec(i < hitsBefore ? [hit, "other"] : ["other"], "2026-02-01T00:00:00Z")),
  ...Array.from({ length: after }, (_, i) => rec(i < hitsAfter ? [hit, "other"] : ["other"], "2026-03-02T00:00:00Z")),
  rec([hit], "2026-03-02T00:00:00Z", "org/b"),
];

test("ruleEffect says working when share halves with 5+ reviews after", () => {
  const effect = ruleEffect(periods(10, 10, 8, 1), rule, "org/a");
  assert.equal(effect.verdict, "working");
  assert.equal(effect.before.matched, 8);
  assert.equal(effect.before.reviews, 10);
  assert.equal(effect.before.total, 18);
  assert.equal(effect.after.matched, 1);
  assert.equal(effect.before.share, 8 / 18);
  assert.equal(effect.after.share, 1 / 11);
});

test("ruleEffect says not working when share does not fall", () => {
  assert.equal(ruleEffect(periods(10, 10, 3, 4), rule, "org/a").verdict, "not working");
});

test("ruleEffect says too early with fewer than 5 reviews after", () => {
  assert.equal(ruleEffect(periods(10, 4, 8, 0), rule, "org/a").verdict, "too early (4 reviews after)");
});

test("ruleEffect counts a review shipped on the shipped date as after", () => {
  const effect = ruleEffect([rec([hit], "2026-03-01T00:00:00Z")], rule, "org/a");
  assert.equal(effect.after.reviews, 1);
  assert.equal(effect.before.reviews, 0);
});

test("ruleEffect on repo * uses every repo", () => {
  assert.equal(ruleEffect(periods(0, 5, 0, 5), rule, "*").after.reviews, 6);
});

test("shipped registry files are valid", () => {
  for (const file of ["targets.json", "registries/betterskills-frontend.json"]) {
    const loaded = loadRegistries([join(import.meta.dirname, file)])[0];
    assert.equal(loaded.schema, 1);
  }
  const bs = JSON.parse(readFileSync(join(import.meta.dirname, "registries/betterskills-frontend.json"), "utf8")) as Registry;
  const cases: [string, boolean][] = [
    ["Token --bg-card is defined only in _dark.sass", true],
    ["Heading uses Geist, so the glyph width differs", true],
    ["The learn card has no section title above it", true],
    ["Header shows 12 courses but the design has no count", true],
    ["Fixture data differs from the design mock", true],
    ["Week strip highlights the wrong date", true],
    ["Description text wraps to a third line", true],
    ["Padding is 12px but design shows 16px", false],
  ];
  for (const [text, noisy] of cases) {
    const isNoisy = noiseReason(text, "cfinity/betterskills-frontend", [bs]) !== null || coveredBy(text, "cfinity/betterskills-frontend", [bs]).length > 0;
    assert.equal(isNoisy, noisy, text);
  }
});

test("ruleEffect boundaries: shipped instant, five reviews, exact half", () => {
  const exact = ruleEffect([rec([hit], "2026-03-01")], rule, "org/a");
  assert.equal(exact.after.reviews, 1);
  assert.equal(exact.before.share, 0);
  const five = Array.from({ length: 5 }, () => rec(["other"], "2026-03-02T00:00:00Z"));
  assert.equal(ruleEffect(five, rule, "org/a").verdict, "not working");
  const half = [
    rec([hit, "x", "y", "z"], "2026-02-01T00:00:00Z"),
    ...Array.from({ length: 5 }, (_, i) => rec(i === 0 ? [hit, "o", "o", "o"] : ["o"], "2026-03-02T00:00:00Z")),
  ];
  const effect = ruleEffect(half, rule, "org/a");
  assert.equal(effect.after.share, 0.5 * effect.before.share);
  assert.equal(effect.verdict, "not working");
});

test("coveredBy ignores markdown code and emphasis marks in the issue text", () => {
  assert.deepEqual(coveredBy("`--neutral-gray-5` is defined only in `_dark.sass:79`.", "org/a", [registry()]), ["dark"]);
  assert.deepEqual(coveredBy("It is **defined only in** _dark.", "org/a", [registry()]), ["dark"]);
});

test("the betterskills dark-only-tokens rule covers the real reviewer phrasings", () => {
  const registries = loadRegistries([join(import.meta.dirname, "registries", "betterskills-frontend.json")]);
  const repo = "cfinity/betterskills-frontend";
  const phrasings = [
    "`--neutral-gray-5` is defined only in `_dark.sass:79`. Nothing in `_light.sass` or `_compat-dropped.sass` defines it.",
    "`--neutral-gray-5` is defined only in `_dark.sass:79`. It is not defined in `_light.sass`.",
    "`_light.sass` has no `--cont-action`. Only `_dark.sass:31` defines it.",
    "The late-addition tokens are missing from `_light.sass`.",
    "Fix: add `--neutral-gray-5: #0E110D` to `_light.sass`.",
    "--surf-cont-primary and --surf-cont-quaternary are missing from light.sass.",
  ];
  for (const text of phrasings) assert.deepEqual(coveredBy(text, repo, registries), ["dark-only-tokens"], text);
  assert.deepEqual(coveredBy("The dark theme card has low contrast.", repo, registries), []);
});
