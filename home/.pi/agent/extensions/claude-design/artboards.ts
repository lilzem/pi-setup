import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export interface ArtboardInfo {
	id: string;
	filename: string;
	path: string;
	title: string;
	specPath?: string;
	hasDarkTheme: boolean;
	hasStatesSection: boolean;
}

const KNOWN_FALLBACK_DIRS = [
	"/workspace/betterskills/betterskills-frontend/docs/design-system/pages/designs",
];

export function resolveDesignDir(cwd: string, explicitDir?: string): string | undefined {
	if (explicitDir) {
		const p = resolve(cwd, explicitDir);
		if (existsSync(p) && statSync(p).isDirectory()) return p;
	}
	if (process.env.CLAUDE_DESIGN_DIR) {
		const p = resolve(process.env.CLAUDE_DESIGN_DIR);
		if (existsSync(p) && statSync(p).isDirectory()) return p;
	}
	let cur = resolve(cwd);
	for (let i = 0; i < 6; i++) {
		const candidate = join(cur, "docs", "design-system", "pages", "designs");
		if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate;
		const parent = dirname(cur);
		if (parent === cur) break;
		cur = parent;
	}
	for (const fallback of KNOWN_FALLBACK_DIRS) {
		if (existsSync(fallback) && statSync(fallback).isDirectory()) return fallback;
	}
	return undefined;
}

function parseArtboardMeta(filePath: string): ArtboardInfo {
	const filename = basename(filePath);
	const id = filename.replace(/\.html?$/i, "");
	const html = readFileSync(filePath, "utf8");
	const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : id;
	const hasDarkTheme = /\.dark\b|theme=dark|prefers-color-scheme:\s*dark/i.test(html);
	const hasStatesSection = /\bdz-states\b/i.test(html);

	const pagesDir = dirname(dirname(filePath));
	const specCandidate = join(pagesDir, `${id}.md`);
	const specPath = existsSync(specCandidate) ? specCandidate : undefined;

	return { id, filename, path: filePath, title, specPath, hasDarkTheme, hasStatesSection };
}

export function listArtboards(cwd: string, explicitDir?: string, query?: string): { dir?: string; artboards: ArtboardInfo[] } {
	const dir = resolveDesignDir(cwd, explicitDir);
	if (!dir) return { dir: undefined, artboards: [] };
	const entries = readdirSync(dir)
		.filter((name) => /\.html?$/i.test(name))
		.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

	let artboards = entries.map((name) => parseArtboardMeta(join(dir, name)));
	if (query && query.trim()) {
		const q = query.trim().toLowerCase();
		artboards = artboards.filter(
			(a) => a.id.toLowerCase().includes(q) || a.title.toLowerCase().includes(q) || a.filename.toLowerCase().includes(q)
		);
	}
	return { dir, artboards };
}

export interface ResolvedArtboard {
	kind: "file" | "url";
	source: string;
	label: string;
	slug: string;
}

export function slugify(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 64) || "artboard";
}

export function resolveArtboard(artboard: string, cwd: string, explicitDir?: string): ResolvedArtboard {
	const trimmed = artboard.trim();
	if (/^https?:\/\//i.test(trimmed)) {
		return { kind: "url", source: trimmed, label: trimmed, slug: slugify(trimmed.split("/").pop() || "artifact") };
	}
	const directPath = resolve(cwd, trimmed);
	if (existsSync(directPath) && statSync(directPath).isFile()) {
		const id = basename(directPath).replace(/\.html?$/i, "");
		return { kind: "file", source: directPath, label: id, slug: slugify(id) };
	}
	const { dir, artboards } = listArtboards(cwd, explicitDir);
	if (!dir) {
		throw new Error(`Could not find a Claude Design directory from "${cwd}". Pass an explicit file path, URL, or set CLAUDE_DESIGN_DIR.`);
	}
	const lower = trimmed.toLowerCase().replace(/\.html?$/i, "");
	const exact = artboards.find((a) => a.id.toLowerCase() === lower || a.filename.toLowerCase() === trimmed.toLowerCase());
	if (exact) {
		return { kind: "file", source: exact.path, label: exact.id, slug: slugify(exact.id) };
	}
	const partial = artboards.filter((a) => a.id.toLowerCase().includes(lower) || a.title.toLowerCase().includes(lower));
	if (partial.length === 1) {
		return { kind: "file", source: partial[0].path, label: partial[0].id, slug: slugify(partial[0].id) };
	}
	if (partial.length > 1) {
		throw new Error(
			`Ambiguous artboard "${artboard}". Matches: ${partial.map((a) => a.id).join(", ")}`
		);
	}
	throw new Error(
		`Artboard "${artboard}" not found in ${dir}. Available: ${artboards.map((a) => a.id).join(", ")}`
	);
}
