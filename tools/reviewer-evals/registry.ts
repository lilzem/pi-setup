import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Rec } from "./analyze.ts";

export const RULE_KINDS = ["design-eval", "lint", "eval-script", "ast-grep"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export type Rule = { id: string; kind: RuleKind; where: string; covers: string[]; shipped: string };
export type Noise = { pattern: string; reason: string };
export type Registry = { schema: 1; repo: string; rules: Rule[]; noise: Noise[]; path?: string };
export type Verdict = "working" | "not working" | `too early (${number} reviews after)`;
export type Period = { matched: number; reviews: number; total: number; share: number };
export type Effect = { before: Period; after: Period; verdict: Verdict };

const MIN_REVIEWS_AFTER = 5;
const HALVED = 0.5;
const here = import.meta.dirname;

export const GENERIC_REGISTRY = join(here, "targets.json");
export const REGISTRY_DIR = join(here, "registries");

const plain = (text: string) => text.replace(/[`*]/g, "");
const matches = (patterns: string[], text: string) => patterns.some((p) => new RegExp(p, "i").test(plain(text)));
const applies = (registry: Registry, repo: string) => registry.repo === "*" || registry.repo === repo;

function validate(registry: Registry, path: string): Registry {
  if (registry.schema !== 1) throw new Error(`${path}: unsupported schema ${registry.schema}`);
  for (const rule of registry.rules) {
    if (!RULE_KINDS.includes(rule.kind)) throw new Error(`${path}: rule ${rule.id} has invalid kind ${rule.kind}`);
  }
  return { ...registry, path };
}

export const loadRegistries = (paths: string[]): Registry[] =>
  paths.map((path) => validate(JSON.parse(readFileSync(path, "utf8")) as Registry, path));

export function registryPaths(extra: string[]): string[] {
  if (extra.length > 0) return [GENERIC_REGISTRY, ...extra];
  const files = existsSync(REGISTRY_DIR) ? readdirSync(REGISTRY_DIR).filter((f) => f.endsWith(".json")).sort() : [];
  return [GENERIC_REGISTRY, ...files.map((f) => join(REGISTRY_DIR, f))];
}

export const coveredBy = (issue: string, repo: string, registries: Registry[]): string[] =>
  registries.filter((r) => applies(r, repo)).flatMap((r) => r.rules.filter((rule) => matches(rule.covers, issue)).map((rule) => rule.id));

export function noiseReason(issue: string, repo: string, registries: Registry[]): string | null {
  for (const registry of registries.filter((r) => applies(r, repo)))
    for (const noise of registry.noise) if (matches([noise.pattern], issue)) return noise.reason;
  return null;
}

const periodOf = (records: Rec[], rule: Rule): Period => {
  const issues = records.flatMap((r) => r.issues);
  const matched = issues.filter((text) => matches(rule.covers, text)).length;
  return { matched, reviews: records.length, total: issues.length, share: issues.length === 0 ? 0 : matched / issues.length };
};

function verdictOf(before: Period, after: Period): Verdict {
  if (after.reviews < MIN_REVIEWS_AFTER) return `too early (${after.reviews} reviews after)`;
  return after.share < HALVED * before.share ? "working" : "not working";
}

export function ruleEffect(records: Rec[], rule: Rule, repo: string): Effect {
  const mine = records.filter((r) => repo === "*" || r.repo === repo);
  const before = periodOf(mine.filter((r) => r.ts < rule.shipped), rule);
  const after = periodOf(mine.filter((r) => r.ts >= rule.shipped), rule);
  return { before, after, verdict: verdictOf(before, after) };
}
