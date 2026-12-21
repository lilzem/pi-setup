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
	modified: string;
	origin: "dir" | "cache" | "rd-source";
}

export const DEFAULT_CACHE_DIR = "/workspace/claude-design-cache/betterskills";
const RD_SOURCE_DIR = "/workspace/betterskills-research/design-system/product-pages/designs";
const REPO_FALLBACK_DIR = "/workspace/betterskills/betterskills-frontend/docs/design-system/pages/designs";

export function cacheDir(): string {
	return process.env.CLAUDE_DESIGN_CACHE_DIR || DEFAULT_CACHE_DIR;
}

function isDir(p: string): boolean {
	return existsSync(p) && statSync(p).isDirectory();
}

export function resolveDesignDir(cwd: string, explicitDir?: string): string | undefined {
	if (explicitDir) {
		const p = resolve(cwd, explicitDir);
		if (isDir(p)) return p;
	}
	if (process.env.CLAUDE_DESIGN_DIR) {
		const p = resolve(process.env.CLAUDE_DESIGN_DIR);
		if (isDir(p)) return p;
	}
	let cur = resolve(cwd);
	for (let i = 0; i < 6; i++) {
		const candidate = join(cur, "docs", "design-system", "pages", "designs");
		if (isDir(candidate)) return candidate;
		const parent = dirname(cur);
		if (parent === cur) break;
		cur = parent;
	}
	for (const fallback of [REPO_FALLBACK_DIR, cacheDir(), RD_SOURCE_DIR]) {
		if (isDir(fallback)) return fallback;
	}
	return undefined;
}

function parseArtboardMeta(filePath: string, origin: ArtboardInfo["origin"]): ArtboardInfo {
	const filename = basename(filePath);
	const id = filename.replace(/\.html?$/i, "");
	const html = readFileSync(filePath, "utf8");
	const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : id;
	const hasDarkTheme = /\.dark\b|theme=dark|prefers-color-scheme:\s*dark/i.test(html);
	const hasStatesSection = /\bdz-states\b/i.test(html);
	const pagesDir = dirname(dirname(filePath));
	const specCandidates = [join(pagesDir, id + ".md"), join(RD_SOURCE_DIR, "..", "specs", id + ".md")];
	const specPath = specCandidates.find((c) => existsSync(c));
	return {
		id,
		filename,
		path: filePath,
		title,
		specPath,
		hasDarkTheme,
		hasStatesSection,
		modified: statSync(filePath).mtime.toISOString(),
		origin,
	};
}

function readDirArtboards(dir: string, origin: ArtboardInfo["origin"]): ArtboardInfo[] {
	if (!isDir(dir)) return [];
	return readdirSync(dir)
		.filter((name) => /\.html?$/i.test(name) && !name.startsWith("."))
		.map((name) => parseArtboardMeta(join(dir, name), origin));
}

export interface ListResult {
	dir?: string;
	overlays: string[];
	artboards: ArtboardInfo[];
}

/**
 * Lists artboards from the resolved design directory, overlaid with newer copies from the
 * local design cache (filled by claude_design_sync) and BetterSkills R&D's design source.
 * For each file name the newest copy wins, so R&D edits show up before the repo sync lands.
 */
export function listArtboards(cwd: string, explicitDir?: string, query?: string): ListResult {
	const dir = resolveDesignDir(cwd, explicitDir);
	const byName = new Map<string, ArtboardInfo>();
	if (dir) for (const a of readDirArtboards(dir, dir === cacheDir() ? "cache" : "dir")) byName.set(a.filename, a);
	const overlays: string[] = [];
	if (!explicitDir) {
		const candidates: Array<[string, ArtboardInfo["origin"]]> = [
			[cacheDir(), "cache"],
			[RD_SOURCE_DIR, "rd-source"],
		];
		for (const [overlayDir, origin] of candidates) {
			if (!isDir(overlayDir) || overlayDir === dir) continue;
			overlays.push(overlayDir);
			for (const a of readDirArtboards(overlayDir, origin)) {
				const prev = byName.get(a.filename);
				if (!prev || a.modified > prev.modified) byName.set(a.filename, a);
			}
		}
	}
	let artboards = [...byName.values()].sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }));
	if (query && query.trim()) {
		const q = query.trim().toLowerCase();
		artboards = artboards.filter(
			(a) => a.id.toLowerCase().includes(q) || a.title.toLowerCase().includes(q) || a.filename.toLowerCase().includes(q)
		);
	}
	return { dir, overlays, artboards };
}

export interface ResolvedArtboard {
	kind: "file" | "url" | "live";
	source: string;
	label: string;
	slug: string;
	liveUrl?: string;
	artboardHint?: string;
	pageNumber?: string;
}

export function slugify(value: string): string {
	return (
		value
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "")
			.slice(0, 64) || "artboard"
	);
}

export const DEFAULT_LIVE_ARTIFACT_URL = "https://claude.ai/artifact/6aReL6YYeHrzCU39NYu7Lg?sk=Es2oSOrLFaBdCLmYxsk5Lg";

export function liveArtifactUrl(): string {
	return process.env.CLAUDE_DESIGN_ARTIFACT_URL || DEFAULT_LIVE_ARTIFACT_URL;
}

export function isClaudeArtifactUrl(value: string): boolean {
	return /^https?:\/\/(www\.)?claude\.ai\/(code\/)?artifact\//i.test(value.trim());
}

function resolveLocal(name: string, cwd: string, explicitDir?: string): ResolvedArtboard | undefined {
	const { dir, artboards } = listArtboards(cwd, explicitDir);
	if (!dir && artboards.length === 0) return undefined;
	const lower = name.toLowerCase().replace(/\.html?$/i, "");
	const exact = artboards.find((a) => a.id.toLowerCase() === lower || a.filename.toLowerCase() === name.toLowerCase());
	if (exact) return { kind: "file", source: exact.path, label: exact.id + " [" + exact.origin + "]", slug: slugify(exact.id) };
	const partial = artboards.filter((a) => a.id.toLowerCase().includes(lower) || a.title.toLowerCase().includes(lower));
	if (partial.length === 1) {
		return { kind: "file", source: partial[0].path, label: partial[0].id + " [" + partial[0].origin + "]", slug: slugify(partial[0].id) };
	}
	if (partial.length > 1) {
		throw new Error('Ambiguous artboard "' + name + '". Matches: ' + partial.map((a) => a.id).join(", "));
	}
	return undefined;
}

function pageNumberOf(name: string): string | undefined {
	const m = name.match(/^(?:p)?(\d{1,2}[a-z]?)\b/i);
	return m ? m[1].toLowerCase().padStart(2, "0") : undefined;
}

/**
 * Accepted forms:
 *  - local id/slug ("03-chapter-player", "chapter"), local .html path
 *  - "live" or "live:<page>" -> configured live Claude Design artifact (optionally a page like "live:P03" or "live:03-chapter-player")
 *  - "P03" / "P03 - Chapter player" -> live artifact page (falls back to local 03-* file when offline is requested)
 *  - https://claude.ai/artifact/<id>?sk=...[#artboard-<id> | #page=P03]
 */
export function resolveArtboard(artboard: string, cwd: string, explicitDir?: string, preferLive = false): ResolvedArtboard {
	const trimmed = artboard.trim();
	if (isClaudeArtifactUrl(trimmed)) {
		const u = new URL(trimmed);
		const hash = decodeURIComponent(u.hash.replace(/^#/, ""));
		let hint: string | undefined;
		if (hash) hint = hash.replace(/^page=/, "");
		const pageNumber = hint ? pageNumberOf(hint.replace(/^P/i, "P")) : undefined;
		return {
			kind: "live",
			source: trimmed,
			liveUrl: trimmed,
			label: "live artifact " + (u.pathname.split("/").pop() || "") + (hint ? " #" + hint : ""),
			slug: slugify((u.pathname.split("/").pop() || "artifact") + (hint ? "-" + hint : "")),
			artboardHint: hint,
			pageNumber,
		};
	}
	const liveMatch = trimmed.match(/^live(?::\s*(.+))?$/i);
	const pMatch = trimmed.match(/^P(\d{1,2}[a-z]?)\b\s*(?:[-–:]\s*(.*))?$/i);
	if (liveMatch || pMatch || preferLive) {
		const hint = liveMatch ? liveMatch[1]?.trim() : trimmed;
		const base = liveArtifactUrl();
		let pageNumber: string | undefined;
		if (hint) {
			pageNumber = pageNumberOf(hint);
			if (!pageNumber) {
				const local = resolveLocal(hint, cwd, explicitDir);
				if (local) pageNumber = pageNumberOf(basename(local.source));
			}
		}
		return {
			kind: "live",
			source: base,
			liveUrl: base,
			label: "live artifact" + (hint ? " / " + hint : ""),
			slug: slugify("live-" + (hint || "artifact")),
			artboardHint: hint,
			pageNumber,
		};
	}
	const directPath = resolve(cwd, trimmed);
	if (existsSync(directPath) && statSync(directPath).isFile()) {
		const id = basename(directPath).replace(/\.html?$/i, "");
		return { kind: "file", source: directPath, label: id, slug: slugify(id) };
	}
	const local = resolveLocal(trimmed, cwd, explicitDir);
	if (local) return local;
	const { dir, artboards } = listArtboards(cwd, explicitDir);
	throw new Error(
		'Artboard "' + artboard + '" not found' + (dir ? " in " + dir : "") + ". Available: " + artboards.map((a) => a.id).join(", ")
	);
}
