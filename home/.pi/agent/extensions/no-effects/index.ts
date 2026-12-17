import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const USE_EFFECT_RULE =
	"Do not add React useEffect. In existing ported Bucksly/Codefinity code use useSubscriptionEffectV2 / @cfinity/react-compose patterns instead, or ask the user before adding useEffect.";

const SUBSCRIBE_RULE =
	"Do not call .subscribe() inside a class. Use the @cfinity/react-compose / useSubscriptionEffectV2 patterns instead, or ask the user before adding it.";

const scriptExtensions = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);

const useEffectPatterns = [
	/(?<![\w$])useEffect\s*(?:<[^()]*?>)?\s*\(/g,
	/(?<![\w$])React\s*\.\s*useEffect(?![\w$])/g,
	/(?<![\w$])import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{[^}]*(?<![\w$])useEffect(?![\w$])[^}]*\}/g,
];

const subscribePattern = /\.\s*subscribe\s*\(/g;
const classPattern = /(?<![\w$.])class(?![\w$])/g;
const quotes = new Set(['"', "'", "`"]);

export function stripCode(text: string): string {
	let out = "";
	let i = 0;
	const blank = (s: string) => s.replace(/[^\n]/g, " ");
	while (i < text.length) {
		const ch = text[i];
		const next = text[i + 1];
		if (ch === "/" && next === "/") {
			const end = text.indexOf("\n", i);
			const stop = end === -1 ? text.length : end;
			out += blank(text.slice(i, stop));
			i = stop;
		} else if (ch === "/" && next === "*") {
			const end = text.indexOf("*/", i + 2);
			const stop = end === -1 ? text.length : end + 2;
			out += blank(text.slice(i, stop));
			i = stop;
		} else if (quotes.has(ch)) {
			let j = i + 1;
			while (j < text.length && text[j] !== ch) {
				if (text[j] === "\\") j++;
				else if (ch !== "`" && text[j] === "\n") break;
				j++;
			}
			const stop = Math.min(j + 1, text.length);
			out += ch + blank(text.slice(i + 1, stop)).slice(0, stop - i - 2) + (stop - i >= 2 ? text[stop - 1] : "");
			i = stop;
		} else {
			out += ch;
			i++;
		}
	}
	return out;
}

export function countUseEffect(stripped: string): number {
	let total = 0;
	for (const pattern of useEffectPatterns) total += stripped.match(pattern)?.length ?? 0;
	return total;
}

export function classBodyRanges(stripped: string): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	for (const match of stripped.matchAll(classPattern)) {
		const open = stripped.indexOf("{", match.index);
		if (open === -1) continue;
		let depth = 0;
		let close = stripped.length;
		for (let k = open; k < stripped.length; k++) {
			if (stripped[k] === "{") depth++;
			else if (stripped[k] === "}") {
				depth--;
				if (depth === 0) {
					close = k;
					break;
				}
			}
		}
		ranges.push([open, close]);
	}
	return ranges;
}

function subscribeOffsets(stripped: string): number[] {
	return [...stripped.matchAll(subscribePattern)].map((m) => m.index);
}

function hasClass(stripped: string): boolean {
	return new RegExp(classPattern.source).test(stripped);
}

export function subscribeInClass(stripped: string, from = 0, to = stripped.length): boolean {
	const ranges = classBodyRanges(stripped);
	return subscribeOffsets(stripped).some(
		(offset) => offset >= from && offset < to && ranges.some(([open, close]) => offset > open && offset < close),
	);
}

type Edit = { oldText?: string; newText?: string };

function collectEdits(input: Record<string, unknown>): Edit[] {
	const edits = Array.isArray(input.edits) ? [...(input.edits as Edit[])] : [];
	if (typeof input.newText === "string") edits.push({ oldText: input.oldText as string | undefined, newText: input.newText });
	return edits;
}

function readFile(filePath: string, cwd: string | undefined): string | undefined {
	try {
		return fs.readFileSync(path.resolve(cwd ?? process.cwd(), filePath), "utf8");
	} catch {
		return undefined;
	}
}

export function editAddsSubscribeInClass(edit: Edit, original: string | undefined): boolean {
	const newText = edit.newText ?? "";
	const oldText = edit.oldText ?? "";
	const newStripped = stripCode(newText);
	if (subscribeOffsets(newStripped).length <= subscribeOffsets(stripCode(oldText)).length) return false;
	if (subscribeInClass(newStripped)) return true;
	if (original === undefined) return hasClass(newStripped);
	const at = oldText ? original.indexOf(oldText) : -1;
	if (at === -1) return hasClass(stripCode(original)) || hasClass(newStripped);
	const after = original.slice(0, at) + newText + original.slice(at + oldText.length);
	return subscribeInClass(stripCode(after), at, at + newText.length);
}

export default function noEffectsExtension(pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event) => {
		return {
			systemPrompt: `${event.systemPrompt}\n\n## useEffect and subscribe\n\n${USE_EFFECT_RULE}\n\n${SUBSCRIBE_RULE}`,
		};
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "write" && event.toolName !== "edit") return undefined;

		const filePath = event.input.path as string | undefined;
		if (!filePath) return undefined;
		if (!scriptExtensions.has(path.extname(filePath).toLowerCase())) return undefined;

		let addsUseEffect = false;
		let addsSubscribe = false;

		if (event.toolName === "write") {
			const stripped = stripCode((event.input.content as string | undefined) ?? "");
			addsUseEffect = countUseEffect(stripped) > 0;
			addsSubscribe = subscribeInClass(stripped);
		} else {
			let original: string | undefined | null = null;
			for (const edit of collectEdits(event.input as Record<string, unknown>)) {
				if (countUseEffect(stripCode(edit.newText ?? "")) > countUseEffect(stripCode(edit.oldText ?? ""))) {
					addsUseEffect = true;
				}
				if (!addsSubscribe && /subscribe/.test(edit.newText ?? "")) {
					if (original === null) original = readFile(filePath, ctx.cwd);
					addsSubscribe = editAddsSubscribeInClass(edit, original);
				}
			}
		}

		if (!addsUseEffect && !addsSubscribe) return undefined;

		const found = [addsUseEffect ? "useEffect" : "", addsSubscribe ? ".subscribe() inside a class" : ""].filter(Boolean).join(" and ");
		const rules = [addsUseEffect ? USE_EFFECT_RULE : "", addsSubscribe ? SUBSCRIBE_RULE : ""].filter(Boolean).join(" ");
		if (ctx.hasUI) {
			ctx.ui.notify(`Blocked ${found} in ${path.basename(filePath)}`, "warning");
		}
		return {
			block: true,
			reason: `${rules} Detected ${found} in ${filePath}. Rewrite the code without it and resubmit.`,
		};
	});
}
