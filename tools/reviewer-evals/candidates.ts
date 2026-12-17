import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { groupTasks, isRepeat, jaccard } from "./analyze.ts";
import type { Rec } from "./analyze.ts";
import { parseJsonl } from "./merge.ts";
import { coveredBy, loadRegistries, noiseReason, registryPaths, ruleEffect } from "./registry.ts";
import type { Effect, Registry, Rule } from "./registry.ts";

export type CheckType = "design-eval" | "lint" | "eval-script" | "reviewer-only";
export type Options = { similarity?: number; minReviews?: number };
export type Member = { text: string; source: string; repo: string; reviewId: string; cost: number; repeat: boolean; area: string | null };
export type Cluster = { members: Member[] };
export type Candidate = {
  id: string;
  repos: string[];
  area: string | null;
  members: number;
  reviews: number;
  repeats: number;
  score: number;
  examples: string[];
  reviewIds: string[];
  checkType: CheckType;
  evidence: string;
};
export type Found = { candidates: Candidate[]; covered: Record<string, number>; noise: Record<string, number> };

const DEFAULT_SIMILARITY = 0.5;
const DEFAULT_MIN_REVIEWS = 3;
const EXAMPLES = 3;
const EXAMPLE_LENGTH = 160;
const COST_WEIGHT = 10;

const MEASUREMENT = /\d+(\.\d+)?\s?px|rgb\(|#[0-9a-f]{3,8}\b|\b(390|1440)\b|font-size|line-height|letter-spacing|baseline|centr|align/i;
const CODE_CONSTRUCT = /constructor|subscribe|shareReplay|useEffect|import|export|transform:|var\(--|any\b|as unknown/i;
const STRUCTURE = /token|duplicat|written twice|--[a-z]+-[a-z-]+/i;
const REFERENCE = /([\w./@-]+\.\w+:\d+)/;
const PROPERTY =
  /(?<![\w-])(font-size|font-weight|line-height|letter-spacing|border-radius|box-shadow|background-color|border|contrast|padding|margin|height|width|gap)(?![\w-])/i;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const round1 = (n: number) => Math.round(n * 10) / 10;
const bump = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};
const sortedUnique = (values: string[]) => [...new Set(values)].sort();

export function areaKey(text: string, source: string): string | null {
  if (source === "betterskills-chain" || source === "betterskills-design-eval") return text.split("|")[0].trim().toLowerCase() || null;
  const property = text.match(PROPERTY)?.[1].toLowerCase();
  if (!property) return null;
  const reference = text.match(REFERENCE)?.[1];
  const component = reference ? basename(reference.replace(/:\d+$/, "")).replace(/\.\w+$/, "").toLowerCase() : null;
  return component ? `${property}|${component}` : property;
}

function repeatKeys(records: Rec[]): Set<string> {
  const keys = new Set<string>();
  for (const task of groupTasks(records)) {
    const seen: string[] = [];
    task.rounds.forEach((round, index) => {
      if (index > 0) round.issues.forEach((issue, i) => isRepeat(issue, seen) && keys.add(`${round.review_id}#${i}`));
      seen.push(...round.issues);
    });
  }
  return keys;
}

const byTime = (a: Rec, b: Rec) => a.ts.localeCompare(b.ts) || a.review_id.localeCompare(b.review_id);

function members(records: Rec[], registries: Registry[], repeats: Set<string>, found: Found): Member[] {
  const kept: Member[] = [];
  for (const r of [...records].sort(byTime)) {
    const repo = r.repo ?? "(none)";
    r.issues.forEach((text, i) => {
      const noise = noiseReason(text, repo, registries);
      const rules = noise === null ? coveredBy(text, repo, registries) : [];
      if (noise !== null) bump(found.noise, noise);
      for (const id of new Set(rules)) bump(found.covered, id);
      if (noise === null && rules.length === 0)
        kept.push({ text, source: r.source, repo, reviewId: r.review_id, cost: r.cost_usd ?? 0, repeat: repeats.has(`${r.review_id}#${i}`), area: areaKey(text, r.source) });
    });
  }
  return kept;
}

const CHECKLIST_SOURCES = new Set(["betterskills-chain", "betterskills-design-eval"]);
const checklistArea = (m: Member) => (CHECKLIST_SOURCES.has(m.source) ? m.area : null);
const otherChecklistRow = (a: Member, b: Member) => {
  const [x, y] = [checklistArea(a), checklistArea(b)];
  return x !== null && y !== null && x !== y;
};

function cluster(items: Member[], similarity: number): Cluster[] {
  const clusters: Cluster[] = [];
  for (const item of items) {
    const home = clusters.find(
      (c) =>
        (jaccard(item.text, c.members[0].text) >= similarity && !otherChecklistRow(item, c.members[0])) ||
        (item.area !== null && c.members.some((m) => m.area === item.area)),
    );
    if (home) home.members.push(item);
    else clusters.push({ members: [item] });
  }
  return clusters;
}

const share = (matched: number, total: number) => `${matched}/${total} (${Math.round((matched / total) * 100)}%)`;
const majority = (count: number, total: number) => count * 2 > total;

export function classify(cluster: { members: { text: string; source: string }[] }): { checkType: CheckType; evidence: string } {
  const total = cluster.members.length;
  const count = (test: (m: { text: string; source: string }) => boolean) => cluster.members.filter(test).length;
  const rules: [CheckType, string, (m: { text: string; source: string }) => boolean][] = [
    ["design-eval", "measurement or betterskills-chain", (m) => MEASUREMENT.test(m.text) || m.source === "betterskills-chain" || m.source === "betterskills-design-eval"],
    ["eval-script", "tokens, duplication or structure", (m) => STRUCTURE.test(m.text)],
    ["lint", "path:line plus code construct", (m) => REFERENCE.test(m.text) && CODE_CONSTRUCT.test(m.text)],
  ];
  for (const [checkType, label, test] of rules) {
    const n = count(test);
    if (majority(n, total)) return { checkType, evidence: `${label}: ${share(n, total)}` };
  }
  return { checkType: "reviewer-only", evidence: `no pattern reaches a majority of ${total} members` };
}

function toCandidate(c: Cluster): Candidate {
  const texts = c.members.map((m) => m.text);
  const reviewIds = sortedUnique(c.members.map((m) => m.reviewId));
  const costs = new Map(c.members.map((m) => [m.reviewId, m.cost]));
  const repeats = c.members.filter((m) => m.repeat).length;
  const cost = [...costs.values()].reduce((a, b) => a + b, 0);
  return {
    id: sha([...texts].sort().join("\n")).slice(0, 10),
    repos: sortedUnique(c.members.map((m) => m.repo)),
    area: c.members.find((m) => m.area !== null)?.area ?? null,
    members: c.members.length,
    reviews: reviewIds.length,
    repeats,
    score: round1(reviewIds.length + 2 * repeats + cost * COST_WEIGHT),
    examples: texts.slice(0, EXAMPLES).map((t) => t.slice(0, EXAMPLE_LENGTH)),
    reviewIds,
    ...classify(c),
  };
}

export function findCandidates(records: Rec[], registries: Registry[], opts: Options): Found {
  const found: Found = { candidates: [], covered: {}, noise: {} };
  const items = members(records, registries, repeatKeys(records), found);
  const minReviews = opts.minReviews ?? DEFAULT_MIN_REVIEWS;
  found.candidates = cluster(items, opts.similarity ?? DEFAULT_SIMILARITY)
    .map(toCandidate)
    .filter((c) => c.reviews >= minReviews || c.repeats > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return found;
}

export type RuleReport = { registry: string; repo: string; rule: Rule; effect: Effect };

export const ruleReports = (records: Rec[], registries: Registry[]): RuleReport[] =>
  registries.flatMap((r) => r.rules.map((rule) => ({ registry: r.path ?? "(memory)", repo: r.repo, rule, effect: ruleEffect(records, rule, r.repo) })));

const cell = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
const table = (header: string[], rows: string[][]) =>
  [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const entries = (counts: Record<string, number>) => Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

export function registryFor(repo: string, registries: Registry[]): string {
  const own = registries.find((r) => r.repo === repo && r.path);
  return own?.path ?? `tools/reviewer-evals/registries/${basename(repo)}.json`;
}

export function brief(c: Candidate, registries: Registry[]): string {
  const repo = c.repos.join(", ");
  const examples = c.examples.map((e) => `"${cell(e)}"`).join("; ");
  return `Build a ${c.checkType} check for ${c.area ?? "the recurring issue"} in ${repo}. Evidence: ${c.members} issues in ${c.reviews} reviews (${c.reviewIds.join(", ")}). Examples: ${examples}. Prove it fails on the reviewed commit and passes after the fix; add the rule to ${registryFor(c.repos[0], registries)} with covers patterns and shipped date.`;
}

const candidateSection = (found: Found, registries: Registry[]): string => {
  const rows = found.candidates.map((c) => [c.id, c.repos.join(", "), c.area ?? "-", String(c.reviews), String(c.repeats), String(c.score), c.checkType]);
  const details = found.candidates.flatMap((c) => [
    "",
    `### ${c.id}`,
    "",
    `Evidence for ${c.checkType}: ${c.evidence}`,
    "",
    ...c.examples.map((e) => `- ${cell(e)}`),
    "",
    `> ${brief(c, registries)}`,
  ]);
  return ["## Candidates", "", found.candidates.length === 0 ? "None." : table(["id", "repo", "area", "reviews", "repeats", "score", "checkType"], rows), ...details].join("\n");
};

const countSection = (title: string, header: string, counts: Record<string, number>) =>
  [`## ${title}`, "", entries(counts).length === 0 ? "None." : table([header, "issues"], entries(counts).map(([k, n]) => [cell(k), String(n)]))].join("\n");

const effectSection = (reports: RuleReport[]): string => {
  const rows = reports.map(({ repo, rule, effect: e }) => [
    rule.id,
    repo,
    rule.shipped,
    `${e.before.matched}/${e.before.total} in ${e.before.reviews} (${pct(e.before.share)})`,
    `${e.after.matched}/${e.after.total} in ${e.after.reviews} (${pct(e.after.share)})`,
    e.verdict,
  ]);
  return ["## Rule effect", "", rows.length === 0 ? "None." : table(["rule", "repo", "shipped", "before", "after", "verdict"], rows)].join("\n");
};

export const render = (found: Found, reports: RuleReport[], registries: Registry[]): string =>
  [
    "# Reviewer eval target candidates",
    candidateSection(found, registries),
    countSection("Covered by registry", "rule", found.covered),
    countSection("Noise suppressed", "reason", found.noise),
    effectSection(reports),
  ].join("\n\n") + "\n";

export function main(argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      reviews: { type: "string", default: join(homedir(), ".pi/agent/evals/reviews.jsonl") },
      registry: { type: "string", multiple: true, default: [] },
      "min-reviews": { type: "string" },
      similarity: { type: "string" },
      json: { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const records = parseJsonl<Rec>(readFileSync(values.reviews, "utf8"));
  const registries = loadRegistries(registryPaths(values.registry));
  const found = findCandidates(records, registries, {
    minReviews: values["min-reviews"] === undefined ? undefined : Number(values["min-reviews"]),
    similarity: values.similarity === undefined ? undefined : Number(values.similarity),
  });
  const reports = ruleReports(records, registries);
  const withBriefs = { ...found, candidates: found.candidates.map((c) => ({ ...c, brief: brief(c, registries) })) };
  const text = values.json ? `${JSON.stringify({ ...withBriefs, rules: reports }, null, 2)}\n` : render(found, reports, registries);
  if (values.out) writeFileSync(values.out, text);
  else process.stdout.write(text);
}

if (import.meta.main) main(process.argv.slice(2));
