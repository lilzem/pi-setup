export type Keyed = { review_id: string; ts: string | null; human_label?: unknown; human_note?: unknown };

const HUMAN_FIELDS = ["human_label", "human_note"] as const;

function carryHuman<T extends Keyed>(fresh: T, existing: T | undefined): T {
  if (!existing) return fresh;
  const merged = { ...fresh };
  for (const field of HUMAN_FIELDS) {
    if (existing[field] !== null && existing[field] !== undefined) merged[field] = existing[field];
  }
  return merged;
}

const order = (a: Keyed, b: Keyed) => {
  const byTs = (a.ts ?? "").localeCompare(b.ts ?? "");
  return byTs !== 0 ? byTs : a.review_id.localeCompare(b.review_id);
};

export function mergeRecords<T extends Keyed>(existing: T[], fresh: T[]): T[] {
  const byId = new Map(existing.map((r) => [r.review_id, r]));
  for (const record of fresh) byId.set(record.review_id, carryHuman(record, byId.get(record.review_id)));
  return [...byId.values()].sort(order);
}

export function parseJsonl<T = Keyed>(text: string): T[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

export const serializeJsonl = (rows: object[]): string => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
