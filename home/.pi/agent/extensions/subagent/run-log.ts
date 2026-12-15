import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface RunUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	contextTokens: number;
	turns: number;
}

export interface RunRecordInput {
	runId: string;
	startedAt: Date;
	endedAt: Date;
	sessionId?: string;
	toolCallId?: string;
	mode: "single" | "parallel" | "chain";
	index: number;
	agent: string;
	agentSource?: string;
	agentFile?: string;
	agentSha256?: string;
	model?: string;
	cwd: string;
	gitHead?: string;
	task: string;
	output: string;
	exitCode: number;
	stopReason?: string;
	errorMessage?: string;
	usage: RunUsage;
}

export interface RunRecord {
	schema: 1;
	runId: string;
	startedAt: string;
	ts: string;
	durationMs: number;
	sessionId: string | null;
	toolCallId: string | null;
	mode: "single" | "parallel" | "chain";
	index: number;
	agent: string;
	agentSource: string | null;
	agentFile: string | null;
	agentSha256: string | null;
	model: string | null;
	cwd: string;
	gitHead: string | null;
	task: string;
	output: string;
	exitCode: number;
	stopReason: string | null;
	errorMessage: string | null;
	usage: RunUsage;
}

export const DEFAULT_RUN_LOG = path.join(os.homedir(), ".pi", "agent", "evals", "subagent-runs.jsonl");

export function runLogPath(env: NodeJS.ProcessEnv = process.env): string {
	return env.PI_SUBAGENT_RUN_LOG || DEFAULT_RUN_LOG;
}

export function buildRunRecord(input: RunRecordInput): RunRecord {
	return {
		schema: 1,
		runId: input.runId,
		startedAt: input.startedAt.toISOString(),
		ts: input.endedAt.toISOString(),
		durationMs: input.endedAt.getTime() - input.startedAt.getTime(),
		sessionId: input.sessionId ?? null,
		toolCallId: input.toolCallId ?? null,
		mode: input.mode,
		index: input.index,
		agent: input.agent,
		agentSource: input.agentSource ?? null,
		agentFile: input.agentFile ?? null,
		agentSha256: input.agentSha256 ?? null,
		model: input.model ?? null,
		cwd: input.cwd,
		gitHead: input.gitHead ?? null,
		task: input.task,
		output: input.output,
		exitCode: input.exitCode,
		stopReason: input.stopReason ?? null,
		errorMessage: input.errorMessage ?? null,
		usage: input.usage,
	};
}

export function appendRunRecord(record: RunRecord, file: string) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}
