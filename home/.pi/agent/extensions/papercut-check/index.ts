import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const EDIT_TOOLS = new Set(["edit", "write"]);

type Options = { papercutsPath: string; inSubagent: boolean };
type RunState = { filesChanged: boolean; asked: boolean; sizeAtStart: number };
type ToolResultEvent = { toolName: string; isError: boolean };
type TurnEndEvent = { outcome: string; toolResults: unknown[]; entries: unknown[] };

function question(papercutsPath: string): string {
	return [
		"Papercut check: this run changed files and logged no papercut.",
		`If a skill, tool, flag, or doc misled you in this run, append one line to ${papercutsPath}:`,
		"`YYYY-MM-DD | item | what misled you | what was true`.",
		"If nothing misled you, reply only: No papercuts.",
	].join("\n");
}

function sizeOf(path: string): number {
	return existsSync(path) ? statSync(path).size : 0;
}

function isSuccessfulEdit(event: ToolResultEvent): boolean {
	return EDIT_TOOLS.has(event.toolName) && !event.isError;
}

function isFinalReply(event: TurnEndEvent): boolean {
	return event.outcome === "completed" && event.toolResults.length === 0;
}

function shouldAsk(state: RunState, event: TurnEndEvent, papercutsPath: string): boolean {
	return !state.asked && state.filesChanged && isFinalReply(event) && sizeOf(papercutsPath) <= state.sizeAtStart;
}

function freshState(papercutsPath: string): RunState {
	return { filesChanged: false, asked: false, sizeAtStart: sizeOf(papercutsPath) };
}

function register(pi: ExtensionAPI, papercutsPath: string) {
	let state = freshState(papercutsPath);

	pi.on("before_agent_start", async (event) => {
		if (event.messageType === "user") state = freshState(papercutsPath);
		return undefined;
	});

	pi.on("tool_result", async (event) => {
		if (isSuccessfulEdit(event)) state.filesChanged = true;
		return undefined;
	});

	pi.on("turn_end", async (event, ctx) => {
		if (!shouldAsk(state, event, papercutsPath)) return undefined;
		state.asked = true;
		if (ctx.hasUI) ctx.ui.notify("Papercut check: asking for a papercut note", "info");
		return {
			entries: [
				...event.entries,
				{ type: "custom_message", customType: "papercut-check", content: question(papercutsPath), display: false },
			],
			continue: true,
		};
	});
}

export function createPapercutCheck({ papercutsPath, inSubagent }: Options) {
	return function papercutCheckExtension(pi: ExtensionAPI) {
		if (!inSubagent) register(pi, papercutsPath);
	};
}

export default createPapercutCheck({
	papercutsPath: join(homedir(), ".pi", "agent", "papercuts.md"),
	inSubagent: Boolean(process.env.PI_SUBAGENT_BUDGET),
});
