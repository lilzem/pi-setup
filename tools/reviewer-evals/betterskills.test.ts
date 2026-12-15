import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBetterskillsReviews } from "./sources/betterskills.ts";

test("reads review-N files per phase with chain status fallback and ignores other files", () => {
  const root = mkdtempSync(join(tmpdir(), "bs-"));
  mkdirSync(join(root, "evals", "E1"), { recursive: true });
  writeFileSync(join(root, "evals", "E1", "review-2.md"), "| a | pass | x |\n");
  writeFileSync(join(root, "evals", "E1", "manifest.md"), "x");
  writeFileSync(join(root, "chain.status"), "10:00:00 E1-rv2 review 2 FAIL\n");
  const reviews = readBetterskillsReviews(root);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].phase, "E1");
  assert.equal(reviews[0].n, 2);
  assert.equal(reviews[0].statusVerdict, "fail");
  assert.match(reviews[0].fallbackTs, /^\d{4}-\d\d-\d\dT/);
});

test("no evals dir gives no reviews", () => {
  assert.deepEqual(readBetterskillsReviews(mkdtempSync(join(tmpdir(), "bs-"))), []);
});
