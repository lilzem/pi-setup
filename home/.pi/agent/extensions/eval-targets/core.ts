export type CheckType = "design-eval" | "lint" | "eval-script" | "reviewer-only";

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
	brief: string;
};

export type Seen = Record<string, string>;

const CHECK_TYPES: readonly string[] = ["design-eval", "lint", "eval-script", "reviewer-only"];

export function candidateKey(c: Candidate): string {
	const repo = c.repos.join(",");
	return c.area === null ? `${repo}|${c.checkType}|${c.id}` : `${repo}|${c.area}|${c.checkType}`;
}

export const newCandidates = (candidates: Candidate[], seen: Seen): Candidate[] =>
	candidates.filter((c) => !(candidateKey(c) in seen));

export function markSeen(seen: Seen, candidates: Candidate[], now: string): Seen {
	const next: Seen = { ...seen };
	for (const c of candidates) next[candidateKey(c)] ??= now;
	return next;
}

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");

const STRING_FIELDS = ["id", "evidence", "brief"];
const NUMBER_FIELDS = ["members", "reviews", "repeats", "score"];
const STRING_ARRAY_FIELDS = ["repos", "examples", "reviewIds"];

const hasFieldTypes = (value: any): boolean =>
	STRING_FIELDS.every((k) => typeof value[k] === "string") &&
	NUMBER_FIELDS.every((k) => typeof value[k] === "number") &&
	STRING_ARRAY_FIELDS.every((k) => isStringArray(value[k]));

function isCandidate(value: any): value is Candidate {
	if (typeof value !== "object" || value === null || !hasFieldTypes(value)) return false;
	return value.repos.length > 0 && (value.area === null || typeof value.area === "string") && CHECK_TYPES.includes(value.checkType);
}

export function parseCandidatesJson(text: string): Candidate[] {
	let data: any;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error("candidates.ts printed invalid JSON");
	}
	if (!Array.isArray(data?.candidates)) throw new Error("candidates JSON has no candidates array");
	data.candidates.forEach((c: unknown, i: number) => {
		if (!isCandidate(c)) throw new Error(`candidate ${i} is malformed`);
	});
	return data.candidates;
}

export function createSingleFlight(job: () => Promise<void>): () => Promise<void> {
	let current: Promise<void> | undefined;
	let rerun = false;
	return () => {
		if (current) {
			rerun = true;
			return current;
		}
		current = (async () => {
			try {
				do {
					rerun = false;
					await job();
				} while (rerun);
			} finally {
				current = undefined;
			}
		})();
		return current;
	};
}

export type ReviewResultCheck = (result: Record<string, unknown>) => boolean;

export function isReviewerCall(event: any, isReviewResult: ReviewResultCheck): boolean {
	if (event?.toolName !== "subagent" || event.isError) return false;
	const results = event.result?.details?.results;
	return Array.isArray(results) && results.some((r) => typeof r === "object" && r !== null && isReviewResult(r));
}

function describe(c: Candidate, isNew: boolean): string {
	const head = `${isNew ? "NEW " : ""}${c.id} area: ${c.area ?? "-"}`;
	const stats = `repo: ${c.repos.join(", ")} | reviews: ${c.reviews} | repeats: ${c.repeats} | score: ${c.score} | checkType: ${c.checkType}`;
	return [head, stats, c.brief].join("\n");
}

export function formatCandidates(candidates: Candidate[], seen: Seen): string {
	if (candidates.length === 0) return "No eval target candidates.";
	const fresh = new Set(newCandidates(candidates, seen));
	const ordered = [...candidates.filter((c) => fresh.has(c)), ...candidates.filter((c) => !fresh.has(c))];
	return ordered.map((c) => describe(c, fresh.has(c))).join("\n\n");
}

export const DEFAULT_BAR = 85;

export type SuiteEval = { id: string; name: string; passed: number; total: number; pass_rate: number | null; failing: { id: string; label: string; reason: string }[] };
export type Suite = { overall: { passed: number; total: number; pass_rate: number | null }; evals: SuiteEval[] };

const isRate = (v: unknown): v is number | null => v === null || (typeof v === "number" && v >= 0 && v <= 1);

function isSuiteEval(value: any): value is SuiteEval {
	return (
		typeof value === "object" && value !== null && typeof value.id === "string" && typeof value.name === "string" &&
		typeof value.passed === "number" && typeof value.total === "number" && isRate(value.pass_rate) &&
		Array.isArray(value.failing) && value.failing.every((f: any) => typeof f?.id === "string" && typeof f?.label === "string" && typeof f?.reason === "string")
	);
}

export function parseSuiteJson(text: string): Suite {
	let data: any;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error("suite.ts printed invalid JSON");
	}
	const overall = data?.overall;
	if (typeof overall?.passed !== "number" || typeof overall?.total !== "number" || !isRate(overall?.pass_rate)) throw new Error("suite JSON has no overall rate");
	if (!Array.isArray(data.evals) || !data.evals.every(isSuiteEval)) throw new Error("suite JSON has a malformed eval");
	return { overall, evals: data.evals };
}

const pct = (rate: number | null) => (rate === null ? "n/a" : (Math.round(rate * 1000) / 10).toFixed(1) + "%");

export function belowBar(suite: Suite, bar: number): { id: string; pass_rate: number }[] {
	const rows = [...suite.evals, { id: "all", total: suite.overall.total, pass_rate: suite.overall.pass_rate }];
	return rows.filter((r): r is { id: string; total: number; pass_rate: number } => r.total > 0 && r.pass_rate !== null && r.pass_rate * 100 < bar);
}

export function formatSuiteStatus(suite: Suite, bar: number): string | undefined {
	const below = belowBar(suite, bar);
	return below.length === 0 ? undefined : "evals: " + below.map((r) => r.id + " " + pct(r.pass_rate)).join(" ") + " (<" + bar + "%)";
}

export function formatSuite(suite: Suite, bar: number): string {
	const line = (id: string, name: string, s: { passed: number; total: number; pass_rate: number | null }) => id + " " + name + ": " + s.passed + "/" + s.total + " = " + pct(s.pass_rate) + (s.total > 0 && s.pass_rate !== null && s.pass_rate * 100 < bar ? " (below " + bar + "%)" : "");
	const lines = [line("all", "overall", suite.overall), ...suite.evals.map((e) => line(e.id, e.name, e))];
	const failing = suite.evals.flatMap((e) => e.failing.map((f) => "- " + e.id + " " + f.id + " | " + f.label + " | " + f.reason));
	return [...lines, ...(failing.length > 0 ? ["", "Failing cases:", ...failing] : [])].join("\n");
}
