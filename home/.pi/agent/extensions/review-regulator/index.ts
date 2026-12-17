import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRegulator, formatNudge, logText, statusText, type Checks, type Finding } from "./core.ts";

const STATUS_KEY = "review-regulator";

type Detector = {
	isReviewResult: (result: Record<string, unknown>) => boolean;
	isReviewConversation: (messages: unknown) => boolean;
	lastAssistantText: (messages: unknown) => string;
	textOf: (content: unknown) => string;
};

type Options = {
	toolsDir: string;
	logPath: string;
	child: boolean;
	now: () => number;
};

type Loaded = { detector: Detector; checks: Checks };

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function logLine(options: Options, text: string): void {
	mkdirSync(dirname(options.logPath), { recursive: true });
	appendFileSync(options.logPath, new Date(options.now()).toISOString() + " " + text.replace(/\s+/g, " ") + "\n");
}

function makeLoader(options: Options) {
	let loaded: Loaded | undefined;
	let failed = false;
	return async (): Promise<Loaded | undefined> => {
		if (loaded) return loaded;
		try {
			const detector = await import(pathToFileURL(join(options.toolsDir, "review-detect.ts")).href);
			const checks = await import(pathToFileURL(join(options.toolsDir, "review-checks.ts")).href);
			loaded = { detector, checks };
			return loaded;
		} catch (error) {
			if (!failed) logLine(options, "load fail " + errorText(error));
			failed = true;
			return undefined;
		}
	};
}

const setStatus = (ctx: any, text: string | undefined): void => {
	if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, text);
};

const messagesOf = (ctx: any): unknown[] =>
	ctx.sessionManager.getBranch().filter((e: any) => e.type === "message").map((e: any) => e.message);

function lastUserPrompt(detector: Detector, messages: unknown[]): string {
	const last = [...messages].reverse().find((m: any) => m?.role === "user") as any;
	return last ? detector.textOf(last.content) : "";
}

const isFinalReply = (event: any): boolean => event.outcome === "completed" && (event.toolResults ?? []).length === 0;

export function createReviewRegulator(options: Options) {
	return function reviewRegulatorExtension(pi: ExtensionAPI) {
		if (options.child) return;
		if (!existsSync(options.toolsDir)) {
			logLine(options, "disabled: tools dir missing");
			return;
		}
		const load = makeLoader(options);
		let regulator: ReturnType<typeof createRegulator> | undefined;
		let sessionNudged = false;

		const regulatorFor = (checks: Checks) => (regulator ??= createRegulator(checks));

		const report = (ctx: any, source: string, findings: Finding[]): void => {
			logLine(options, logText(source, findings));
			setStatus(ctx, statusText(findings));
			if (ctx.hasUI) ctx.ui.notify("review-regulator: " + findings.map((f) => f.kind).join(", "), "warning");
		};

		pi.on("before_agent_start", async (event, ctx) => {
			if (event.messageType !== "user") return undefined;
			regulator?.reset();
			sessionNudged = false;
			setStatus(ctx, undefined);
			return undefined;
		});

		pi.on("tool_result", async (event: any, ctx) => {
			if (event.toolName !== "subagent" || event.isError) return undefined;
			const results = event.details?.results;
			if (!Array.isArray(results)) return undefined;
			const loaded = await load();
			if (!loaded) return undefined;
			const reg = regulatorFor(loaded.checks);
			const findings: Finding[] = [];
			try {
				for (const result of results) {
					if (typeof result !== "object" || result === null || !loaded.detector.isReviewResult(result)) continue;
					const output = loaded.detector.lastAssistantText(result.messages);
					findings.push(...reg.review(output, typeof result.task === "string" ? result.task : ""));
				}
			} catch (error) {
				logLine(options, "check fail " + errorText(error));
				return undefined;
			}
			if (findings.length === 0) return undefined;
			report(ctx, "subagent", findings);
			return { content: [...event.content, { type: "text" as const, text: "\n\n" + formatNudge(findings) }] };
		});

		pi.on("turn_end", async (event: any, ctx) => {
			if (sessionNudged || !isFinalReply(event)) return undefined;
			const loaded = await load();
			if (!loaded) return undefined;
			const messages = messagesOf(ctx);
			let findings: Finding[];
			try {
				if (!loaded.detector.isReviewConversation(messages)) return undefined;
				findings = regulatorFor(loaded.checks).review(loaded.detector.lastAssistantText(messages), lastUserPrompt(loaded.detector, messages));
			} catch (error) {
				logLine(options, "check fail " + errorText(error));
				return undefined;
			}
			if (findings.length === 0) return undefined;
			sessionNudged = true;
			report(ctx, "session", findings);
			return {
				entries: [...(event.entries ?? []), { type: "custom_message", customType: "review-regulator", content: formatNudge(findings), display: false }],
				continue: true,
			};
		});
	};
}

const evalsDir = join(homedir(), ".pi", "agent", "evals");

export default createReviewRegulator({
	toolsDir: process.env.PI_REVIEWER_EVALS_DIR ?? join(homedir(), "pi-setup", "tools", "reviewer-evals"),
	logPath: join(evalsDir, "review-regulator.log"),
	child: Boolean(process.env.PI_SUBAGENT_BUDGET),
	now: () => Date.now(),
});
