import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const USE_EFFECT_RULE =
	"Do not add React useEffect or useSyncExternalStore. Do not use useSyncExternalStore or any other hook, such as useLayoutEffect, useInsertionEffect, useMemo or useState initializers, as a workaround for a mount or side effect.";

const SUBSCRIBE_RULE =
	"Do not call .subscribe() inside a class. Expose an Observable from the class and subscribe through @cfinity/react-compose or observable-hooks.";

const ROUTING =
	"Use the tools the repo already has. First look at how nearby code in the repo does the same thing. " +
	"@cfinity/react-compose: a compose() chain with .withNewEachTime(Service) or .withInstance(Service), .usingObsFromF / .usingPropAsObs / .usingProp, .obsAsProp and .asMember, and .onUnmount('method') for cleanup. " +
	"observable-hooks: useObservable, useObservableState, useSubscription, useLayoutSubscription. " +
	"Repo helpers built on observable-hooks, where they exist: useSubscriptionEffectV2 (side effect with teardown on dependency change) and useSubscriptionOnce (once on mount). " +
	"RxJS pipelines in controllers and services. Plain event handlers for side effects that the user triggers. " +
	"If none of these fits, ask the user before you continue.";

const scriptExtensions = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);

const blockedHooks = ["useEffect", "useSyncExternalStore"];

const hookPatterns = (hook: string) => [
	new RegExp(String.raw`(?<![\w$.])${hook}\s*(?:<[^()]*?>)?\s*\(`, "g"),
	new RegExp(String.raw`(?<![\w$])React\s*\.\s*${hook}(?![\w$])`, "g"),
	new RegExp(String.raw`(?<![\w$])import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{[^}]*(?<![\w$])${hook}(?![\w$])[^}]*\}`, "g"),
];

const patternsByHook = new Map(blockedHooks.map((hook) => [hook, hookPatterns(hook)]));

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

export function countHook(stripped: string, hook: string): number {
	let total = 0;
	for (const pattern of patternsByHook.get(hook) ?? []) total += stripped.match(pattern)?.length ?? 0;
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
			systemPrompt: `${event.systemPrompt}\n\n## useEffect and subscribe\n\n${USE_EFFECT_RULE}\n\n${SUBSCRIBE_RULE}\n\n${ROUTING}`,
		};
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "write" && event.toolName !== "edit") return undefined;

		const filePath = event.input.path as string | undefined;
		if (!filePath) return undefined;
		if (!scriptExtensions.has(path.extname(filePath).toLowerCase())) return undefined;

		const addedHooks = new Set<string>();
		let addsSubscribe = false;

		if (event.toolName === "write") {
			const stripped = stripCode((event.input.content as string | undefined) ?? "");
			for (const hook of blockedHooks) if (countHook(stripped, hook) > 0) addedHooks.add(hook);
			addsSubscribe = subscribeInClass(stripped);
		} else {
			let original: string | undefined | null = null;
			for (const edit of collectEdits(event.input as Record<string, unknown>)) {
				const newStripped = stripCode(edit.newText ?? "");
				const oldStripped = stripCode(edit.oldText ?? "");
				for (const hook of blockedHooks) {
					if (countHook(newStripped, hook) > countHook(oldStripped, hook)) addedHooks.add(hook);
				}
				if (!addsSubscribe && /subscribe/.test(edit.newText ?? "")) {
					if (original === null) original = readFile(filePath, ctx.cwd);
					addsSubscribe = editAddsSubscribeInClass(edit, original);
				}
			}
		}

		const addsHook = addedHooks.size > 0;
		if (!addsHook && !addsSubscribe) return undefined;

		const found = [[...addedHooks].join(" and "), addsSubscribe ? ".subscribe() inside a class" : ""].filter(Boolean).join(" and ");
		const rules = [addsHook ? USE_EFFECT_RULE : "", addsSubscribe ? SUBSCRIBE_RULE : "", ROUTING].filter(Boolean).join(" ");
		if (ctx.hasUI) {
			ctx.ui.notify(`Blocked ${found} in ${path.basename(filePath)}`, "warning");
		}
		return {
			block: true,
			reason: `${rules} Detected ${found} in ${filePath}. Rewrite the code without it and resubmit.`,
		};
	});
}
