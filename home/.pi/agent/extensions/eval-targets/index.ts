import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
	createSingleFlight,
	DEFAULT_BAR,
	formatSuite,
	formatSuiteStatus,
	formatCandidates,
	isReviewerCall,
	markSeen,
	newCandidates,
	parseCandidatesJson,
	parseSuiteJson,
	type Candidate,
	type Seen,
	type Suite,
} from "./core.ts";

const STATUS_KEY = "eval-targets";
const SUITE_STATUS_KEY = "eval-suite";
const SUITE_TIMEOUT_MS = 60_000;
const EXTRACT_TIMEOUT_MS = 120_000;
const CANDIDATES_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

type Exec = (file: string, args: string[], timeoutMs: number) => Promise<string>;
type Options = {
	toolsDir: string;
	statePath: string;
	lastPath: string;
	suitePath: string;
	bar: number;
	logPath: string;
	child: boolean;
	stderr: (text: string) => void;
	now: () => number;
	exec: Exec;
};

const run = promisify(execFile);

export const nodeExec: Exec = async (file, args, timeoutMs) => {
	const { stdout } = await run(file, args, { timeout: timeoutMs, maxBuffer: MAX_BUFFER });
	return stdout;
};

function writeAtomic(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, text);
	renameSync(temp, path);
}

function readSeen(path: string): Seen {
	try {
		const data = JSON.parse(readFileSync(path, "utf8"));
		return typeof data === "object" && data !== null && !Array.isArray(data) ? data : {};
	} catch {
		return {};
	}
}

function readSuite(path: string): Suite | undefined {
	try {
		return parseSuiteJson(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

function readLast(path: string): Candidate[] | undefined {
	try {
		return parseCandidatesJson(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

type Detector = {
	isReviewResult: (result: Record<string, unknown>) => boolean;
	isReviewConversation: (messages: unknown) => boolean;
};

type Trigger = "subagent" | "session-end" | "command";

type State = { cached?: Candidate[]; suite?: Suite; suiteRan: boolean; failed: boolean; notified: Set<string> };

const FAILED_STATUS = "eval targets: refresh failed";

const setStatus = (ctx: any, text: string | undefined, key = STATUS_KEY): void => {
	if (ctx.hasUI) ctx.ui.setStatus(key, text);
};

function announce(state: State, options: Options, ctx: any, notify: boolean): void {
	if (state.failed) {
		setStatus(ctx, FAILED_STATUS);
		return;
	}
	const fresh = newCandidates(state.cached ?? [], readSeen(options.statePath));
	setStatus(ctx, fresh.length > 0 ? `eval targets: ${fresh.length} new` : undefined);
	const unannounced = fresh.filter((c) => !state.notified.has(c.id));
	fresh.forEach((c) => state.notified.add(c.id));
	if (notify && ctx.hasUI && unannounced.length > 0) ctx.ui.notify(`${fresh.length} new eval target(s): run /eval-targets`, "info");
}

function announceSuite(state: State, options: Options, ctx: any): void {
	setStatus(ctx, state.suite ? formatSuiteStatus(state.suite, options.bar) : undefined, SUITE_STATUS_KEY);
}

function logLine(options: Options, text: string): void {
	mkdirSync(dirname(options.logPath), { recursive: true });
	appendFileSync(options.logPath, `${new Date(options.now()).toISOString()} ${text.replace(/\s+/g, " ")}\n`);
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const refreshJob = (state: State, options: Options) => async () => {
	await options.exec("node", [join(options.toolsDir, "extract.ts")], EXTRACT_TIMEOUT_MS);
	const out = await options.exec("node", [join(options.toolsDir, "candidates.ts"), "--json"], CANDIDATES_TIMEOUT_MS);
	state.cached = parseCandidatesJson(out);
	writeAtomic(options.lastPath, out);
	await suiteJob(state, options);
};

async function suiteJob(state: State, options: Options): Promise<void> {
	state.suiteRan = false;
	if (!existsSync(join(options.toolsDir, "suite.ts"))) return;
	try {
		const out = await options.exec("node", [join(options.toolsDir, "suite.ts"), "--json"], SUITE_TIMEOUT_MS);
		state.suite = parseSuiteJson(out);
		state.suiteRan = true;
		writeAtomic(options.suitePath, out);
	} catch (error) {
		logLine(options, `suite fail ${errorText(error)}`);
	}
}

function showCandidates(state: State, options: Options, ctx: any): void {
	if (!state.cached) {
		ctx.ui.notify("eval targets: refresh failed, see ~/.pi/agent/evals/eval-targets.log", "error");
		return;
	}
	const seen = readSeen(options.statePath);
	ctx.ui.notify(formatCandidates(state.cached, seen), "info");
	writeAtomic(options.statePath, `${JSON.stringify(markSeen(seen, state.cached, new Date(options.now()).toISOString()), null, 2)}\n`);
	ctx.ui.setStatus(STATUS_KEY, undefined);
}

function disabledReason(options: Options): string | null {
	if (options.child) return "subagent child";
	return existsSync(options.toolsDir) ? null : "tools dir missing";
}

function reportHeadless(options: Options, ctx: any, fresh: number, suiteStatus: string | undefined): void {
	if (ctx.hasUI) return;
	if (fresh > 0) options.stderr(`eval-targets: ${fresh} new eval target(s), see ~/.pi/agent/evals/candidates-last.json\n`);
	if (suiteStatus) options.stderr(`eval-targets: ${suiteStatus}\n`);
}

function makeRefresh(state: State, options: Options) {
	const flight = createSingleFlight(refreshJob(state, options));
	return async (ctx: any, notify: boolean, trigger: Trigger) => {
		try {
			await flight();
			state.failed = false;
			const fresh = newCandidates(state.cached ?? [], readSeen(options.statePath)).length;
			const suiteNote = state.suiteRan && state.suite ? ` suite=${Math.round((state.suite.overall.pass_rate ?? 0) * 1000) / 10}% below=${formatSuiteStatus(state.suite, options.bar) ? "yes" : "no"}` : "";
			logLine(options, `${trigger} ok candidates=${state.cached?.length ?? 0} new=${fresh}${suiteNote}`);
			announce(state, options, ctx, notify);
			announceSuite(state, options, ctx);
			reportHeadless(options, ctx, fresh, state.suite ? formatSuiteStatus(state.suite, options.bar) : undefined);
		} catch (error) {
			state.failed = true;
			logLine(options, `${trigger} fail ${errorText(error)}`);
			setStatus(ctx, FAILED_STATUS);
		}
	};
}

function makeClassify(options: Options) {
	let detector: Detector | undefined;
	let loadFailed = false;
	const load = async (): Promise<Detector> => {
		if (detector) return detector;
		try {
			detector = await import(pathToFileURL(join(options.toolsDir, "review-detect.ts")).href);
			return detector!;
		} catch (error) {
			if (!loadFailed) logLine(options, `detector load fail ${errorText(error)}`);
			loadFailed = true;
			throw error;
		}
	};
	return async <T>(check: (d: Detector) => T, fallback: T): Promise<T> => {
		const loaded = await load().catch(() => undefined);
		if (!loaded) return fallback;
		try {
			return check(loaded);
		} catch (error) {
			logLine(options, `detector fail ${errorText(error)}`);
			return fallback;
		}
	};
}

export function createEvalTargets(options: Options) {
	return function evalTargetsExtension(pi: ExtensionAPI) {
		const reason = disabledReason(options);
		if (reason) {
			logLine(options, `disabled: ${reason}`);
			return;
		}

		const state: State = { failed: false, suiteRan: false, notified: new Set<string>() };
		const refresh = makeRefresh(state, options);
		const classify = makeClassify(options);

		pi.on("session_start", async (_event, ctx) => {
			state.cached = readLast(options.lastPath);
			if (state.cached) announce(state, options, ctx, false);
			state.suite = readSuite(options.suitePath);
			if (state.suite) announceSuite(state, options, ctx);
		});

		pi.on("tool_execution_end", async (event, ctx) => {
			if (await classify((d) => isReviewerCall(event, d.isReviewResult), false)) {
				refresh(ctx, true, "subagent").catch((error) => console.error(`eval-targets: ${error}`));
			}
		});

		pi.on("agent_settled", async (event, ctx) => {
			if (event.aborted) return;
			const messages = ctx.sessionManager.getBranch().filter((e: any) => e.type === "message").map((e: any) => e.message);
			if (!(await classify((d) => d.isReviewConversation(messages), false))) return;
			const running = refresh(ctx, true, "session-end");
			if (!ctx.hasUI) await running;
		});

		pi.registerCommand("eval-targets", {
			description: "Show reviewer eval target candidates and mark them as seen",
			handler: async (_args, ctx) => {
				if (!state.cached) await refresh(ctx, false, "command");
				showCandidates(state, options, ctx);
			},
		});
		pi.registerCommand("eval-suite", {
			description: "Show the G1-G3 eval suite pass rates and failing cases",
			handler: async (_args, ctx) => {
				if (!state.suite) await refresh(ctx, false, "command");
				ctx.ui.notify(state.suite ? formatSuite(state.suite, options.bar) : "eval suite: not available, see ~/.pi/agent/evals/eval-targets.log", state.suite ? "info" : "error");
			},
		});
	};
}

const evalsDir = join(homedir(), ".pi", "agent", "evals");

export default createEvalTargets({
	toolsDir: process.env.PI_REVIEWER_EVALS_DIR ?? join(homedir(), "pi-setup", "tools", "reviewer-evals"),
	statePath: process.env.PI_EVAL_TARGETS_STATE ?? join(evalsDir, "candidates-seen.json"),
	lastPath: join(evalsDir, "candidates-last.json"),
	suitePath: join(evalsDir, "suite-last.json"),
	bar: Number(process.env.PI_EVAL_SUITE_BAR ?? DEFAULT_BAR),
	logPath: join(evalsDir, "eval-targets.log"),
	child: Boolean(process.env.PI_SUBAGENT_BUDGET),
	stderr: (text) => process.stderr.write(text),
	now: () => Date.now(),
	exec: nodeExec,
});
