import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { buildRunRecord, type RunRecord, type RunUsage } from "./run-log.ts";

const execFileAsync = promisify(execFile);

export interface RunLogMeta {
	sessionId?: string;
	toolCallId?: string;
	mode: "single" | "parallel" | "chain";
	index: number;
}

export interface LoggedResult {
	agent: string;
	agentSource: string;
	task: string;
	exitCode: number;
	usage: RunUsage;
	model?: string;
	stopReason?: string;
	errorMessage?: string;
	messages: unknown[];
}

export async function readGitHead(cwd: string): Promise<string | undefined> {
	try {
		const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd, timeout: 2000, encoding: "utf8" });
		return stdout.trim();
	} catch {
		return undefined;
	}
}

export async function readAgentSha(filePath: string | undefined): Promise<string | undefined> {
	if (!filePath) return undefined;
	try {
		return createHash("sha256")
			.update(await readFile(filePath))
			.digest("hex");
	} catch {
		return undefined;
	}
}

export interface RunAndLogOptions<R extends LoggedResult> {
	meta: RunLogMeta;
	cwd: string;
	agentFile?: string;
	agentSha256?: string;
	gitHead?: string;
	run: () => Promise<R>;
	finalOutput: (result: R) => string;
	append: (record: RunRecord) => void;
}

export async function runAndLog<R extends LoggedResult>(options: RunAndLogOptions<R>): Promise<R> {
	const startedAt = new Date();
	const result = await options.run();
	try {
		options.append(
			buildRunRecord({
				...options.meta,
				runId: randomUUID(),
				startedAt,
				endedAt: new Date(),
				agent: result.agent,
				agentSource: result.agentSource,
				agentFile: options.agentFile,
				agentSha256: options.agentSha256,
				model: result.model,
				cwd: options.cwd,
				gitHead: options.gitHead,
				task: result.task,
				output: options.finalOutput(result),
				exitCode: result.exitCode,
				stopReason: result.stopReason,
				errorMessage: result.errorMessage,
				usage: result.usage,
			}),
		);
	} catch (error) {
		console.error(`subagent run log: ${error instanceof Error ? error.message : String(error)}`);
	}
	return result;
}
