import { describe, it } from "node:test";
import assert from "node:assert";
import {
  loadRoutes,
  loadRoutesFromFile,
  matchSkills,
  type SkillRoute,
} from "./router.ts";

describe("loadRoutes", () => {
  it("parses valid JSON and compiles regexes", () => {
    const json = JSON.stringify([
      { skill: "test-skill", patterns: ["\\btest\\b", "hello"] },
    ]);
    const routes = loadRoutes(json);
    assert.strictEqual(routes.length, 1);
    assert.strictEqual(routes[0].skill, "test-skill");
    assert.strictEqual(routes[0].regexes.length, 2);
  });

  it("returns empty array for invalid JSON", () => {
    const routes = loadRoutes("{not valid json");
    assert.deepStrictEqual(routes, []);
  });

  it("skips routes with invalid regex patterns", () => {
    const json = JSON.stringify([
      { skill: "good", patterns: ["\\bvalid\\b"] },
      { skill: "bad", patterns: ["(unclosed"] },
      { skill: "also-good", patterns: ["ok"] },
    ]);
    const routes = loadRoutes(json);
    assert.strictEqual(routes.length, 2);
    assert.strictEqual(routes[0].skill, "good");
    assert.strictEqual(routes[1].skill, "also-good");
  });

  it("returns empty array for malformed route objects", () => {
    const json = JSON.stringify([
      { skill: "no-patterns" },
      { patterns: ["test"] },
      "not an object",
    ]);
    const routes = loadRoutes(json);
    assert.deepStrictEqual(routes, []);
  });
});

describe("matchSkills", () => {
  const routes: SkillRoute[] = [
    {
      skill: "github",
      regexes: [/\bPR\s*#?\d+/i, /github\.com\/[^\s]+\/(pull|issues)\/\d+/i],
    },
    {
      skill: "youtrack",
      regexes: [/\b[A-Z]{2,10}-\d+\b/, /youtrack/i],
    },
    {
      skill: "css-skill",
      regexes: [/\bcss\b/i, /\bhtml\b/i],
    },
  ];

  it("matches case-insensitively", () => {
    const matched = matchSkills("Check PR #123 please", routes);
    assert.deepStrictEqual(matched, ["github"]);
  });

  it("matches multiple skills", () => {
    const matched = matchSkills(
      "See DEV-456 and also PR #789 for CSS changes",
      routes,
    );
    assert.deepStrictEqual(matched.sort(), ["css-skill", "github", "youtrack"].sort());
  });

  it("returns empty array for no matches", () => {
    const matched = matchSkills("No special keywords here", routes);
    assert.deepStrictEqual(matched, []);
  });

  it("matches each skill at most once", () => {
    const matched = matchSkills("CSS and HTML and more CSS", routes);
    assert.deepStrictEqual(matched, ["css-skill"]);
  });

  it("skips prompts starting with slash", () => {
    const matched = matchSkills("/test PR #123", routes);
    assert.deepStrictEqual(matched, []);
  });

  it("handles empty routes array", () => {
    const matched = matchSkills("Any prompt", []);
    assert.deepStrictEqual(matched, []);
  });

  it("handles empty prompt", () => {
    const matched = matchSkills("", routes);
    assert.deepStrictEqual(matched, []);
  });
});

describe("shipped skill-routes.json", () => {
  const routes = loadRoutesFromFile(new URL("./skill-routes.json", import.meta.url).pathname);

  it("routes uppercase issue ids to youtrack", () => {
    assert.deepStrictEqual(matchSkills("look at DEV-4659", routes), ["youtrack"]);
  });

  it("ignores lowercase or standard ids that look like issue ids", () => {
    for (const prompt of ["convert to utf-8", "parse ISO-8601 dates", "target es-2020", "fix CVE-2024 and SHA-256"]) {
      assert.deepStrictEqual(matchSkills(prompt, routes), [], prompt);
    }
  });

  it("does not treat plain copying as copywriting", () => {
    assert.deepStrictEqual(matchSkills("copy the file into dist", routes), []);
    assert.deepStrictEqual(matchSkills("rewrite the microcopy on the button", routes), ["plain-copy"]);
  });

  it("routes npm package installs to npm-supply-chain-check", () => {
    for (const prompt of [
      "npm install left-pad",
      "npm i -D vitest",
      "pnpm add zod",
      "yarn add react",
      "bun add hono",
      "pi install npm:pi-lens",
      "is event-stream safe to install?",
      "check this package for supply chain risk",
    ]) {
      assert.deepStrictEqual(matchSkills(prompt, routes), ["npm-supply-chain-check"], prompt);
    }
  });

  it("routes done, absence and count claims to verifier-avant-affirmer", () => {
    for (const prompt of [
      "is it really done?",
      "are they actually finished",
      "prove it is done",
      "the cron job never ran",
      "that file doesn't exist on prod",
      "the agent did not reply",
      "how many duplicates are in the index?",
      "count the files that leak a token",
    ]) {
      assert.deepStrictEqual(matchSkills(prompt, routes), ["verifier-avant-affirmer"], prompt);
    }
  });

  it("does not route ordinary done or count wording to verifier-avant-affirmer", () => {
    for (const prompt of ["when you are done, commit", "add a word count to the editor", "create the file if it does not exist yet"]) {
      assert.deepStrictEqual(matchSkills(prompt, routes), [], prompt);
    }
  });

  it("does not route plain dependency installs or non-npm pi sources", () => {
    for (const prompt of ["run npm install", "npm ci", "pi install git:github.com/x/y", "install the app"]) {
      assert.deepStrictEqual(matchSkills(prompt, routes), [], prompt);
    }
  });
});
