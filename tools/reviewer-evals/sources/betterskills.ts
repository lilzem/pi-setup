import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseChainStatus } from "../parse.ts";
import type { Verdict } from "../parse.ts";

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
