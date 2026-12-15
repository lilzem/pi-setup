import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
	createSingleFlight,
	formatCandidates,
	isReviewerCall,
	markSeen,
	newCandidates,
	parseCandidatesJson,
	type Candidate,
	type Seen,
} from "./core.ts";

const STATUS_KEY = "eval-targets";
const EXTRACT_TIMEOUT_MS = 120_000;
const CANDIDATES_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

type Exec = (file: string, args: string[], timeoutMs: number) => Promise<string>;
type Options = {
	toolsDir: string;
	statePath: string;
	lastPath: string;
	logPath: string;
	child: boolean;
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

function readLast(path: string): Candidate[] | undefined {
	try {
		return parseCandidatesJson(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

type State = { cached?: Candidate[]; failed: boolean; notified: Set<string> };

const FAILED_STATUS = "eval targets: refresh failed";

function announce(state: State, options: Options, ctx: any, notify: boolean): void {
	if (state.failed) {
		ctx.ui.setStatus(STATUS_KEY, FAILED_STATUS);
		return;
	}
	const fresh = newCandidates(state.cached ?? [], readSeen(options.statePath));
	ctx.ui.setStatus(STATUS_KEY, fresh.length > 0 ? `eval targets: ${fresh.length} new` : undefined);
	const unannounced = fresh.filter((c) => !state.notified.has(c.id));
	fresh.forEach((c) => state.notified.add(c.id));
	if (notify && ctx.hasUI && unannounced.length > 0) ctx.ui.notify(`${fresh.length} new eval target(s): run /eval-targets`, "info");
}

function logFailure(options: Options, error: unknown): void {
	mkdirSync(dirname(options.logPath), { recursive: true });
	const message = error instanceof Error ? error.message : String(error);
	appendFileSync(options.logPath, `${new Date(options.now()).toISOString()} ${message.replace(/\s+/g, " ")}\n`);
}

const refreshJob = (state: State, options: Options) => async () => {
	await options.exec("node", [join(options.toolsDir, "extract.ts")], EXTRACT_TIMEOUT_MS);
	const out = await options.exec("node", [join(options.toolsDir, "candidates.ts"), "--json"], CANDIDATES_TIMEOUT_MS);
	state.cached = parseCandidatesJson(out);
	writeAtomic(options.lastPath, out);
};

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

export function createEvalTargets(options: Options) {
	return function evalTargetsExtension(pi: ExtensionAPI) {
		if (options.child || !existsSync(options.toolsDir)) return;

		const state: State = { failed: false, notified: new Set<string>() };
		const flight = createSingleFlight(refreshJob(state, options));

		const refresh = async (ctx: any, notify: boolean) => {
			try {
				await flight();
				state.failed = false;
				announce(state, options, ctx, notify);
			} catch (error) {
				state.failed = true;
				logFailure(options, error);
				ctx.ui.setStatus(STATUS_KEY, FAILED_STATUS);
			}
		};

		pi.on("session_start", async (_event, ctx) => {
			state.cached = readLast(options.lastPath);
			if (state.cached) announce(state, options, ctx, false);
		});

		pi.on("tool_execution_end", async (event, ctx) => {
			if (isReviewerCall(event)) refresh(ctx, true).catch((error) => console.error(`eval-targets: ${error}`));
		});

		pi.registerCommand("eval-targets", {
			description: "Show reviewer eval target candidates and mark them as seen",
			handler: async (_args, ctx) => {
				if (!state.cached) await refresh(ctx, false);
				showCandidates(state, options, ctx);
			},
		});
	};
}

const evalsDir = join(homedir(), ".pi", "agent", "evals");

export default createEvalTargets({
	toolsDir: process.env.PI_REVIEWER_EVALS_DIR ?? join(homedir(), "pi-setup", "tools", "reviewer-evals"),
	statePath: process.env.PI_EVAL_TARGETS_STATE ?? join(evalsDir, "candidates-seen.json"),
	lastPath: join(evalsDir, "candidates-last.json"),
	logPath: join(evalsDir, "eval-targets.log"),
	child: Boolean(process.env.PI_SUBAGENT_BUDGET),
	now: () => Date.now(),
	exec: nodeExec,
});
