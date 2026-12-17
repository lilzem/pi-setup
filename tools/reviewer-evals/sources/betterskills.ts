import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseChainStatus } from "../parse.ts";
import type { DesignEvalResult, Verdict } from "../parse.ts";

export type BetterskillsReview = {
  phase: string;
  n: number;
  md: string;
  statusVerdict: Verdict | null;
  fallbackTs: string;
};

const REVIEW_FILE = /^review-(\d+)\.md$/;

const subdirs = (dir: string) =>
  readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

export function readBetterskillsReviews(handoffs: string): BetterskillsReview[] {
  const evals = join(handoffs, "evals");
  if (!existsSync(evals)) return [];
  const statusPath = join(handoffs, "chain.status");
  const status = parseChainStatus(existsSync(statusPath) ? readFileSync(statusPath, "utf8") : "");
  const reviews: BetterskillsReview[] = [];
  for (const phase of subdirs(evals)) {
    for (const file of readdirSync(join(evals, phase)).sort()) {
      const match = REVIEW_FILE.exec(file);
      if (!match) continue;
      const path = join(evals, phase, file);
      const n = Number(match[1]);
      reviews.push({
        phase,
        n,
        md: readFileSync(path, "utf8"),
        statusVerdict: status.get(`${phase}-rv${n} ${n}`) ?? null,
        fallbackTs: statSync(path).mtime.toISOString(),
      });
    }
  }
  return reviews;
}

export type DesignEvalRun = { phase: string; generatedAt: string; command: string | null; results: DesignEvalResult[] };

export function readDesignEvalRuns(handoffs: string): DesignEvalRun[] {
  const evals = join(handoffs, "evals");
  if (!existsSync(evals)) return [];
  const runs: DesignEvalRun[] = [];
  for (const phase of subdirs(evals)) {
    const path = join(evals, phase, "summary.json");
    if (!existsSync(path)) continue;
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as { generatedAt?: unknown; command?: unknown; results?: unknown };
      if (!Array.isArray(raw.results)) continue;
      runs.push({
        phase,
        generatedAt: typeof raw.generatedAt === "string" ? raw.generatedAt : statSync(path).mtime.toISOString(),
        command: typeof raw.command === "string" ? raw.command : null,
        results: raw.results as DesignEvalResult[],
      });
    } catch {
      continue;
    }
  }
  return runs;
}
