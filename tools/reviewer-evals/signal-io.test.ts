import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandRunner, fetchPrComments, gitCommits, parseGitLog, parsePrComments, readDesignSummary } from "./signal-io.ts";

const sha1 = "a".repeat(40);
const sha2 = "b".repeat(40);

test("parseGitLog reads header lines followed by file names", () => {
  const text = [
    `${sha1}\t2026-03-02T10:00:00+00:00\tfix: a thing\tand tab`,
    "src/a.ts",
    "src/b.ts",
    "",
    `${sha2}\t2026-03-03T10:00:00+00:00\tchore: empty`,
    "",
  ].join("\n");
  assert.deepEqual(parseGitLog(text), [
    { sha: sha1, ts: "2026-03-02T10:00:00+00:00", subject: "fix: a thing\tand tab", files: ["src/a.ts", "src/b.ts"] },
    { sha: sha2, ts: "2026-03-03T10:00:00+00:00", subject: "chore: empty", files: [] },
  ]);
});

test("gitCommits runs git log with the window and tolerates failure", () => {
  const calls: string[][] = [];
  const dir = mkdtempSync(join(tmpdir(), "sig-"));
  const run = (args: string[]) => (calls.push(args), `${sha1}\t2026-03-02T10:00:00+00:00\tfix: x\nsrc/a.ts\n`);
  const commits = gitCommits(run, dir, "2026-03-01T00:00:00Z", "2026-03-08T00:00:00Z");
  assert.equal(commits.length, 1);
  assert.deepEqual(calls[0], [
    "-C", dir, "log", "--since=2026-03-01T00:00:00Z", "--until=2026-03-08T00:00:00Z", "--format=%H%x09%cI%x09%s", "--name-only",
  ]);
  const ranged: string[][] = [];
  gitCommits((args) => (ranged.push(args), ""), dir, "s", "u", "abc1234");
  assert.deepEqual(ranged[0], [
    "-C", dir, "log", "abc1234..", "--since=s", "--until=u", "--format=%H%x09%cI%x09%s", "--name-only",
  ]);
  assert.deepEqual(gitCommits(() => null, dir, "a", "b"), []);
  assert.deepEqual(gitCommits(run, join(dir, "missing"), "a", "b"), []);
});

test("parsePrComments reads one JSON object per line and skips junk", () => {
  const text = `{"id":1,"path":"src/a.ts","created_at":"2026-03-02T00:00:00Z","html_url":"u"}\nnot json\n{"id":2}\n`;
  assert.deepEqual(parsePrComments(text), [{ id: 1, path: "src/a.ts", created_at: "2026-03-02T00:00:00Z", html_url: "u" }]);
});

test("fetchPrComments queries gh for github remotes only", () => {
  const calls: string[][] = [];
  const gh = (args: string[]) => (calls.push(args), `{"id":1,"path":"p","created_at":"t","html_url":"u"}\n`);
  const github = () => "git@github.com:acme/app.git";
  assert.equal(fetchPrComments(gh, github, "/w", "acme/app", "2026-03-01T00:00:00Z").length, 1);
  assert.deepEqual(calls[0].slice(0, 6), ["api", "repos/acme/app/pulls/comments", "--paginate", "-X", "GET", "-f"]);
  assert.ok(calls[0].includes("since=2026-03-01T00:00:00Z"));
  assert.deepEqual(fetchPrComments(gh, () => "git@gitlab.com:acme/app.git", "/w", "acme/app", "s"), []);
  assert.deepEqual(fetchPrComments(gh, () => null, "/w", "acme/app", "s"), []);
  assert.deepEqual(fetchPrComments(() => null, github, "/w", "acme/app", "s"), []);
  assert.equal(calls.length, 1);
});

test("readDesignSummary reads summary.json and tolerates missing or broken files", () => {
  const root = mkdtempSync(join(tmpdir(), "sig-hand-"));
  mkdirSync(join(root, "evals", "E1"), { recursive: true });
  writeFileSync(join(root, "evals", "E1", "summary.json"), JSON.stringify({ generatedAt: "t", pass: false, results: [{ name: "n", pass: false, extra: 1 }, { name: "m", pass: true }] }));
  mkdirSync(join(root, "evals", "E2"), { recursive: true });
  writeFileSync(join(root, "evals", "E2", "summary.json"), "{broken");
  assert.deepEqual(readDesignSummary(root, "E1"), { generatedAt: "t", results: [{ name: "n", pass: false }, { name: "m", pass: true }] });
  assert.equal(readDesignSummary(root, "E2"), null);
  assert.equal(readDesignSummary(root, "E9"), null);
});

test("commandRunner returns stdout and null on failure", () => {
  assert.equal(commandRunner("node")(["-e", "process.stdout.write('hi')"]), "hi");
  assert.equal(commandRunner("node")(["-e", "process.exit(3)"]), null);
  assert.equal(commandRunner("no-such-binary-xyz")([]), null);
});

test("parseGitLog ignores file lines before the first header", () => {
  assert.deepEqual(parseGitLog(`stray.ts\n${sha1}\t2026-03-02T10:00:00+00:00\tfix: x\n`).map((c) => c.files), [[]]);
});

test("parsePrComments requires numeric id, string path and string created_at", () => {
  const rows = [
    { id: "3", path: "p", created_at: "t" },
    { id: 3, path: 4, created_at: "t" },
    { id: 3, path: "p", created_at: 5 },
    { id: 3, path: "p", created_at: "t" },
  ];
  assert.deepEqual(parsePrComments(rows.map((r) => JSON.stringify(r)).join("\n")), [{ id: 3, path: "p", created_at: "t", html_url: "" }]);
});
