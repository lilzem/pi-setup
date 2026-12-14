import { BUDGET_ENV } from "./band.ts";

const EDIT_TOOLS = new Set(["edit", "write"]);

type Part = { type: string; text?: string; name?: string; arguments?: { path?: unknown } };
type ChildMessage = { role: string; content?: unknown };

function partsOf(message: ChildMessage): Part[] {
	return message.role === "assistant" && Array.isArray(message.content) ? (message.content as Part[]) : [];
}

function lastAssistantText(messages: readonly ChildMessage[]): string | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const textPart = partsOf(messages[i]).find((part) => part.type === "text" && part.text);
		if (textPart) return textPart.text;
	}
	return undefined;
}

function changedFiles(messages: readonly ChildMessage[]): string[] {
	const paths = messages
		.flatMap(partsOf)
		.filter((part) => part.type === "toolCall" && EDIT_TOOLS.has(String(part.name)))
		.map((part) => part.arguments?.path)
		.filter((p): p is string => typeof p === "string");
	return [...new Set(paths)];
}

export function breachOutput(reason: string, agentName: string, messages: readonly ChildMessage[]): string {
	const text = lastAssistantText(messages);
	const files = changedFiles(messages);
	return [
		`budget exceeded: ${reason} (agent ${agentName})`,
		text ? `Last assistant text before the stop:\n${text}` : "No assistant text before the stop.",
		files.length > 0 ? `Files changed before the stop:\n${files.map((f) => `- ${f}`).join("\n")}` : "No files changed before the stop.",
	].join("\n\n");
}

export function canDelegate(env: Record<string, string | undefined>): boolean {
	return !env[BUDGET_ENV];
}
