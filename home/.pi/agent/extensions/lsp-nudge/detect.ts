const ZERO_WIDTH = /[\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/g;
const SEARCH_TOOL = /\b(grep|rg|ag|ack)\b/i;
const GIT_GREP = /\bgit\s+grep\b/i;
const EXEMPT_PATH = /(?:^|[\s\\/])(?:supabase[\\/]migrations|\.task|\.claude|node_modules|knowledge-vault)(?:[\\/]|$)/i;
const NONCODE_INCLUDE = /--include=?\S*\.(sql|md|json|jsonl|yaml|yml|txt|env|sh|css|scss|log)\b/i;
const NONCODE_TARGET = /\.(sql|md|json|jsonl|yaml|yml|txt|env|sh|css|scss|log|toml|xml)\b/i;
const CODE_TARGETS = [
	/\bsrc[\\/]|\bapp[\\/]|components[\\/]|lib[\\/]|hooks[\\/]|utils[\\/]|services[\\/]|actions[\\/]/i,
	/\.tsx?\b|\.jsx?\b/i,
	/-t\s+(ts|tsx|js|jsx|typescript|javascript)\b/i,
	/--type[= ](ts|tsx|js|jsx|typescript)\b/i,
	/\bxargs\b.*\b(grep|rg|ag|ack)\b/i,
	/-exec\s+(grep|rg|ag|ack)\b/i,
];
const PATTERN_FORMS = [
	/\b(?:grep|rg|ag|ack)\s+(?:-\S+\s+)*"([^"]+)"/i,
	/\b(?:grep|rg|ag|ack)\s+(?:-\S+\s+)*'([^']+)'/i,
	/\b(?:grep|rg|ag|ack)\s+(?:(?:-\w+\s+(?:[a-z]+\s+)?)*?)([A-Z][a-zA-Z]\w+)/,
];
const NOT_SYMBOLS = [
	/^(TODO|FIXME|HACK|XXX|NOTE)/i,
	/^console\b/,
	/^import\b/,
	/^export\b/,
	/^http/i,
	/^\d/,
	/^[A-Z_]{3,}$/,
	/^[a-z]{1,8}$/,
	/^[a-z]+-[a-z]+/,
];
const REGEX_META = /[&?+[\]{}()\\^$*]/;
const GREP_EXEMPT_PATH = /knowledge-vault|\.task[\\/]|\.claude[\\/]|node_modules|logs?[\\/]|docs?[\\/]|supabase[\\/]migrations/i;
const GREP_NONCODE_GLOB = /\.(md|txt|log|json|jsonl|jsonc|yaml|yml|env|csv|toml|xml|sql|sh|css|scss)/i;
const GLOB_SEPARATORS = /[*?{},.[\]\\/]/;

function isSymbol(part: string): boolean {
	if (NOT_SYMBOLS.some((rx) => rx.test(part))) return false;
	const camel = /^[a-z][a-zA-Z0-9]{3,}$/.test(part) && /[A-Z]/.test(part);
	const pascal = /^[A-Z][a-zA-Z][a-zA-Z0-9]{2,}$/.test(part);
	const snake = /^[a-z]+(_[a-z]+){2,}$/.test(part) && part.length >= 9;
	return camel || pascal || snake;
}

function uniqueSymbols(parts: string[]): string[] {
	return [...new Set(parts.map((p) => p.trim()).filter(isSymbol))];
}

function isCodeSearch(cmd: string): boolean {
	return SEARCH_TOOL.test(cmd) && !GIT_GREP.test(cmd) && !EXEMPT_PATH.test(cmd) && !NONCODE_INCLUDE.test(cmd);
}

function extractPattern(cmd: string): string | undefined {
	for (const form of PATTERN_FORMS) {
		const match = cmd.match(form);
		if (match) return match[1];
	}
	return undefined;
}

function targetsOnlyNonCode(cmd: string): boolean {
	return NONCODE_TARGET.test(cmd) && !CODE_TARGETS.some((rx) => rx.test(cmd));
}

export function bashSymbols(command: string): string[] {
	const cmd = command.trim().replace(ZERO_WIDTH, "").replace(/\\"/g, '"');
	if (!isCodeSearch(cmd)) return [];
	const pattern = extractPattern(cmd);
	if (!pattern || targetsOnlyNonCode(cmd)) return [];
	return uniqueSymbols(pattern.split(/\\?\||\./).map((p) => p.replace(/[*+?^${}()[\]\\]/g, "")));
}

export function grepSymbols({ pattern = "", path = "", glob = "" }: { pattern?: unknown; path?: unknown; glob?: unknown }): string[] {
	if (GREP_EXEMPT_PATH.test(String(path)) || GREP_NONCODE_GLOB.test(String(glob))) return [];
	const parts = String(pattern)
		.replace(ZERO_WIDTH, "")
		.split("|")
		.filter((p) => !REGEX_META.test(p))
		.flatMap((p) => p.split("."));
	return uniqueSymbols(parts);
}

export function findSymbols({ pattern = "" }: { pattern?: unknown }): string[] {
	return uniqueSymbols(String(pattern).replace(ZERO_WIDTH, "").split(GLOB_SEPARATORS));
}
