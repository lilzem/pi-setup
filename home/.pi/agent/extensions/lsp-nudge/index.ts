import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, closeSync, existsSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bashSymbols, findSymbols, grepSymbols } from "./detect.ts";

const REVIEW_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const STATUS_KEY = "lsp-nudge";
const LENS_TOOLS = new Set(["symbol_search", "read_symbol", "read_enclosing", "module_report", "lsp_navigation"]);
const DETECTORS = new Map<string, (input: any) => string[]>([
	["bash", (input) => bashSymbols(String(input?.command))],
	["grep", (input) => grepSymbols(input ?? {})],
	["find", (input) => findSymbols(input ?? {})],
]);

type Options = { logPath: string; reportPath: string; child: boolean; now: () => number };
type LogEntry = { kind: "nudge" | "lens"; tool: string; symbols?: string[] };

function note(symbols: string[]): string {
	const names = symbols.map((s) => `\`${s}\``).join(", ");
	return [
		`\n\n[lsp-nudge] Code symbols in this search: ${names}. pi-lens is cheaper for this:`,
		"`symbol_search` finds the definition, `read_symbol` reads one body,",
		"`lsp_navigation` (activate it with `pi_lens_activate_tools`) lists references. Keep grep for text, logs and data.",
	].join(" ");
}

function firstLogTime(logPath: string): number | undefined {
	if (!existsSync(logPath)) return undefined;
	const fd = openSync(logPath, "r");
	const buffer = Buffer.alloc(512);
	const bytes = readSync(fd, buffer, 0, buffer.length, 0);
	closeSync(fd);
	const match = buffer.toString("utf8", 0, bytes).match(/^\{"ts":"([^"]+)"/);
	const ts = match ? Date.parse(match[1]) : Number.NaN;
	return Number.isFinite(ts) ? ts : undefined;
}

function reviewDueSince(options: Options): string | undefined {
	if (options.child || existsSync(options.reportPath)) return undefined;
	const first = firstLogTime(options.logPath);
	if (first === undefined || options.now() - first < REVIEW_AFTER_MS) return undefined;
	return new Date(first + REVIEW_AFTER_MS).toISOString().slice(0, 10);
}

function reminder(dueSince: string): string {
	return `lsp-nudge: the one-week review is due since ${dueSince}. Run /lsp-nudge-report to create and process the report.`;
}

export function createLspNudge(options: Options) {
	const log = (entry: LogEntry) => {
		const line = { ts: new Date(options.now()).toISOString(), ...entry, child: options.child, pid: process.pid };
		appendFileSync(options.logPath, `${JSON.stringify(line)}\n`);
	};

	return function lspNudgeExtension(pi: ExtensionAPI) {
		let dueSince: string | undefined;
		let reminded = false;

		pi.on("session_start", async (_event, ctx) => {
			dueSince = reviewDueSince(options);
			if (!dueSince || !ctx.hasUI) return;
			ctx.ui.notify(reminder(dueSince), "warning");
			ctx.ui.setStatus(STATUS_KEY, "lsp-nudge review due: /lsp-nudge-report");
		});

		pi.on("before_agent_start", async () => {
			if (!dueSince || reminded) return undefined;
			reminded = true;
			return {
				message: {
					customType: "lsp-nudge-reminder",
					content: `${reminder(dueSince)} Remind the user once, at the end of your reply.`,
					display: false,
				},
			};
		});

		pi.on("tool_result", async (event) => {
			if (LENS_TOOLS.has(event.toolName)) log({ kind: "lens", tool: event.toolName });
			const detect = DETECTORS.get(event.toolName);
			if (!detect) return undefined;
			const symbols = detect(event.input);
			if (symbols.length === 0) return undefined;
			log({ kind: "nudge", tool: event.toolName, symbols });
			return { content: [...event.content, { type: "text" as const, text: note(symbols) }] };
		});
	};
}

export default createLspNudge({
	logPath: join(homedir(), ".pi", "agent", "lsp-nudge-log.jsonl"),
	reportPath: join(homedir(), ".pi", "agent", "lsp-nudge-report.md"),
	child: Boolean(process.env.PI_SUBAGENT_BUDGET),
	now: () => Date.now(),
});
