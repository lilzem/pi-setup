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
