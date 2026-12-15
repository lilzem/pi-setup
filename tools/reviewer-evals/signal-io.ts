import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Commit, DesignSummary, PrComment } from "./signals.ts";

export type Runner = (args: string[]) => string | null;

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export const commandRunner =
  (binary: string): Runner =>
  (args) => {
    try {
      return execFileSync(binary, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: MAX_OUTPUT_BYTES });
    } catch {
      return null;
    }
  };

const HEADER = /^[0-9a-f]{40}\t/;

export function parseGitLog(text: string): Commit[] {
  const commits: Commit[] = [];
  for (const line of text.split("\n")) {
    if (HEADER.test(line)) {
      const [sha, ts, ...subject] = line.split("\t");
      commits.push({ sha, ts, subject: subject.join("\t"), files: [] });
    } else if (line.trim() && commits.length > 0) {
      commits[commits.length - 1].files.push(line.trim());
    }
  }
  return commits;
}

export function gitCommits(run: Runner, cwd: string, since: string, until: string, head: string | null = null): Commit[] {
  if (!cwd || !existsSync(cwd)) return [];
  const range = head ? [`${head}..`] : [];
  const out = run(["-C", cwd, "log", ...range, `--since=${since}`, `--until=${until}`, "--format=%H%x09%cI%x09%s", "--name-only"]);
  return out ? parseGitLog(out) : [];
}

export function parsePrComments(text: string): PrComment[] {
  const comments: PrComment[] = [];
  for (const line of text.split("\n")) {
    try {
      const c = JSON.parse(line) as Partial<PrComment>;
      if (typeof c.id === "number" && typeof c.path === "string" && typeof c.created_at === "string") {
        comments.push({ id: c.id, path: c.path, created_at: c.created_at, html_url: c.html_url ?? "" });
      }
    } catch {
      continue;
    }
  }
  return comments;
}

export function fetchPrComments(
  gh: Runner,
  remoteUrl: (cwd: string) => string | null,
  cwd: string,
  repo: string,
  since: string,
): PrComment[] {
  if (!remoteUrl(cwd)?.includes("github.com")) return [];
  const out = gh([
    "api", `repos/${repo}/pulls/comments`, "--paginate", "-X", "GET", "-f", `since=${since}`,
    "--jq", ".[] | {id, path, created_at, html_url}",
  ]);
  return out ? parsePrComments(out) : [];
}

export function readDesignSummary(handoffs: string, phase: string): DesignSummary | null {
  const path = join(handoffs, "evals", phase, "summary.json");
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { generatedAt?: string; results?: Array<{ name: string; pass: boolean }> };
    if (typeof raw.generatedAt !== "string" || !Array.isArray(raw.results)) return null;
    return { generatedAt: raw.generatedAt, results: raw.results.map((r) => ({ name: r.name, pass: r.pass })) };
  } catch {
    return null;
  }
}
