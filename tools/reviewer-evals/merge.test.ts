import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeRecords, parseJsonl, serializeJsonl } from "./merge.ts";

const rec = (review_id: string, ts: string, extra: Record<string, unknown> = {}) => ({
  review_id, ts, verdict: "pass", human_label: null, human_note: null, ...extra,
});

test("existing human labels survive and fresh data updates the rest", () => {
  const existing = [rec("a", "2026-01-01", { human_label: "good", human_note: "n", verdict: "fail" })];
  const fresh = [rec("a", "2026-01-01", { verdict: "pass" })];
  const [m] = mergeRecords(existing, fresh);
  assert.equal(m.human_label, "good");
  assert.equal(m.human_note, "n");
  assert.equal(m.verdict, "pass");
});

test("null existing label does not block fresh value", () => {
  const [m] = mergeRecords([rec("a", "1")], [rec("a", "1", { human_label: "x" })]);
  assert.equal(m.human_label, "x");
});

test("records missing from sources are kept; order is ts then id", () => {
  const merged = mergeRecords(
    [rec("z", "2026-01-01"), rec("old", "2025-01-01")],
    [rec("b", "2026-01-01"), rec("a", "2026-01-02"), rec("z", "2026-01-01")],
  );
  assert.deepEqual(merged.map((r) => r.review_id), ["old", "b", "z", "a"]);
});

test("serialize and parse round trip, ignoring blank lines", () => {
  const rows = [rec("a", "1"), rec("b", "2")];
  const text = serializeJsonl(rows);
  assert.ok(text.endsWith("\n"));
  assert.deepEqual(parseJsonl(text + "\n"), rows);
  assert.equal(serializeJsonl([]), "");
});
