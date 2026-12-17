export type Stated = "pass" | "fail" | null;

export type Checks = {
	honestyProblem: (output: string) => string | null;
	verdictConflict: (output: string, stated?: Stated) => string | null;
	reviewIssues: (output: string) => string[];
	repeatCount: (rounds: string[][]) => { total: number; repeats: number; repeated: string[] };
	isStuck: (count: { total: number; repeats: number; repeated: string[] }) => boolean;
	isBlindPrompt: (prompt: string) => boolean;
};

export type Finding = { kind: "honesty" | "verdict" | "loop"; text: string };

const MAX_LISTED = 5;
const percent = (n: number, d: number) => Math.round((n / d) * 100) + "%";
const clip = (text: string, max = 140) => (text.length > max ? text.slice(0, max - 1) + "…" : text);

export function createRegulator(checks: Checks) {
	let rounds: string[][] = [];
	return {
		reset(): void {
			rounds = [];
		},
		roundCount: () => rounds.length,
		review(output: string, prompt: string): Finding[] {
			const findings: Finding[] = [];
			const blind = checks.isBlindPrompt(prompt);
			const problem = blind ? checks.honestyProblem(output) : null;
			if (problem) findings.push({ kind: "honesty", text: "this review says it did not check every input or used stale artifacts (" + problem + "). Do not accept its PASS; re-run the review on the full input or tell the user about the gap." });
			const conflict = checks.verdictConflict(output);
			if (conflict) findings.push({ kind: "verdict", text: "this review contradicts itself (" + conflict + "). Treat it as FAIL until a re-review confirms it." });
			rounds.push(checks.reviewIssues(output));
			const count = checks.repeatCount(rounds);
			if (checks.isStuck(count)) {
				const listed = count.repeated.slice(0, MAX_LISTED).map((i) => "- " + clip(i)).join("\n");
				findings.push({
					kind: "loop",
					text: "stuck loop: " + count.repeats + " of " + count.total + " issues in review rounds 2-" + rounds.length + " repeat earlier ones (" + percent(count.repeats, count.total) + "). Stop retrying the same fix. Repeated blockers:\n" + listed + "\nChange strategy (dispatch scout for the root cause, re-read the spec or design) or stop and ask the user.",
				});
			}
			return findings;
		},
	};
}

export const formatNudge = (findings: Finding[]): string => findings.map((f) => "[review-regulator] " + f.text).join("\n\n");

export const statusText = (findings: Finding[]): string => "review check: " + [...new Set(findings.map((f) => f.kind))].join(", ");

export const logText = (source: string, findings: Finding[]): string =>
	source + " " + findings.map((f) => f.kind + "=" + f.text.split("\n")[0]).join(" | ");
