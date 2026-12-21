import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ResolvedArtboard } from "./artboards.ts";

export interface ViewportSpec {
	width: number;
	height: number;
	label: string;
}

export function resolveViewport(viewport?: string, width?: number, height?: number): ViewportSpec {
	if (width && height) {
		return { width, height, label: `${width}x${height}` };
	}
	if (viewport === "mobile") {
		return { width: width ?? 390, height: height ?? 844, label: "mobile" };
	}
	return { width: width ?? 1440, height: height ?? 900, label: "desktop" };
}

function loadPlaywright(cwd: string): any {
	const searchBases = [
		join(cwd, "package.json"),
		"/workspace/betterskills/betterskills-frontend/package.json",
		"/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/package.json",
		import.meta.url,
	];
	for (const base of searchBases) {
		try {
			const req = createRequire(base);
			for (const pkg of ["playwright-core", "playwright"]) {
				try {
					return req(pkg);
				} catch {
					// try next
				}
			}
		} catch {
			// try next base
		}
	}
	throw new Error("Could not load playwright-core or playwright. Install playwright-core or run inside a project with playwright.");
}

function findChromiumExecutable(pw: any): string | undefined {
	if (process.env.CLAUDE_DESIGN_CHROMIUM_PATH && existsSync(process.env.CLAUDE_DESIGN_CHROMIUM_PATH)) {
		return process.env.CLAUDE_DESIGN_CHROMIUM_PATH;
	}
	const roots = [
		process.env.PLAYWRIGHT_BROWSERS_PATH,
		"/workspace/betterskills/ms-playwright",
		join(process.env.HOME || "/home/box", ".cache", "ms-playwright"),
	].filter((r): r is string => Boolean(r && existsSync(r)));

	for (const root of roots) {
		const dirs = readdirSync(root)
			.filter((d) => d.startsWith("chromium-"))
			.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
		for (const d of dirs) {
			const chrome = join(root, d, "chrome-linux64", "chrome");
			if (existsSync(chrome)) return chrome;
			const linuxChrome = join(root, d, "chrome-linux", "chrome");
			if (existsSync(linuxChrome)) return linuxChrome;
		}
	}
	try {
		const fallback = pw.chromium.executablePath();
		if (fallback && existsSync(fallback)) return fallback;
	} catch {
		// ignore
	}
	return undefined;
}

let sharedBrowser: any = null;
let sharedBrowserPromise: Promise<any> | null = null;
let sharedLiveBrowser: any = null;
let sharedLiveBrowserPromise: Promise<any> | null = null;

export type BrowserMode = "headless" | "live";

function findGoogleChrome(): string | undefined {
	for (const p of [process.env.CLAUDE_DESIGN_CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"]) {
		if (p && existsSync(p)) return p;
	}
	return undefined;
}

/**
 * "live" launches installed Google Chrome headed on the box display (DISPLAY, default :5).
 * claude.ai puts Cloudflare's "verify you are human" check in front of headless Chromium and of
 * Playwright's bundled Chromium more often; installed Chrome headed passed it in our checks.
 */
export async function getBrowser(cwd: string, mode: BrowserMode = "headless"): Promise<any> {
	if (mode === "live") {
		if (sharedLiveBrowser && sharedLiveBrowser.isConnected()) return sharedLiveBrowser;
		if (sharedLiveBrowserPromise) return sharedLiveBrowserPromise;
		sharedLiveBrowserPromise = (async () => {
			const pw = loadPlaywright(cwd);
			const executablePath = findGoogleChrome() ?? findChromiumExecutable(pw);
			const headless = process.env.CLAUDE_DESIGN_LIVE_HEADLESS === "1" || !process.env.DISPLAY && !existsSync("/tmp/.X11-unix/X5");
			const browser = await pw.chromium.launch({
				headless,
				executablePath,
				env: { ...process.env, DISPLAY: process.env.DISPLAY || ":5" },
				args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
			});
			sharedLiveBrowser = browser;
			browser.on("disconnected", () => {
				if (sharedLiveBrowser === browser) sharedLiveBrowser = null;
			});
			return browser;
		})();
		try {
			return await sharedLiveBrowserPromise;
		} finally {
			sharedLiveBrowserPromise = null;
		}
	}
	if (sharedBrowser && sharedBrowser.isConnected()) return sharedBrowser;
	if (sharedBrowserPromise) return sharedBrowserPromise;

	sharedBrowserPromise = (async () => {
		const pw = loadPlaywright(cwd);
		const executablePath = findChromiumExecutable(pw);
		const browser = await pw.chromium.launch({
			headless: true,
			executablePath,
			args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
		});
		sharedBrowser = browser;
		browser.on("disconnected", () => {
			if (sharedBrowser === browser) sharedBrowser = null;
		});
		return browser;
	})();

	try {
		return await sharedBrowserPromise;
	} finally {
		sharedBrowserPromise = null;
	}
}

export async function closeBrowser(): Promise<void> {
	const browser = sharedBrowser;
	sharedBrowser = null;
	const live = sharedLiveBrowser;
	sharedLiveBrowser = null;
	for (const b of [browser, live]) {
		if (!b) continue;
		try {
			await b.close();
		} catch {
			// ignore
		}
	}
}

const FONT_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export interface OpenPageOptions {
	cwd: string;
	viewport: ViewportSpec;
	theme?: "light" | "dark";
	storageStatePath?: string;
	mode?: BrowserMode;
}

export const CLAUDE_STATE_CANDIDATES = [
	process.env.CLAUDE_DESIGN_STORAGE_STATE,
	"/workspace/claude-design-live/claude-storage-state.json",
	join(process.env.HOME || "/home/box", ".pi", "agent", "claude-design-storage-state.json"),
].filter((p): p is string => Boolean(p));

export function claudeStorageStatePath(): string | undefined {
	return CLAUDE_STATE_CANDIDATES.find((p) => existsSync(p));
}

export async function withPage<T>(
	opts: OpenPageOptions,
	fn: (page: any, context: any) => Promise<T>
): Promise<T> {
	const browser = await getBrowser(opts.cwd, opts.mode ?? "headless");
	const contextOpts: Record<string, unknown> = {
		viewport: { width: opts.viewport.width, height: opts.viewport.height },
		deviceScaleFactor: 1,
		colorScheme: opts.theme === "dark" ? "dark" : "light",
		userAgent: FONT_UA,
	};
	if (opts.storageStatePath && existsSync(opts.storageStatePath)) {
		contextOpts.storageState = opts.storageStatePath;
	}
	const context = await browser.newContext(contextOpts);
	const page = await context.newPage();
	try {
		return await fn(page, context);
	} finally {
		await context.close();
	}
}

export interface LoadInfo {
	loadedFrom: "local-file" | "live-claude-artifact";
	url: string;
	pageSelected?: string;
	notes: string[];
}

function selectorTargetsChrome(selector?: string): boolean {
	if (!selector) return false;
	return /\.(dz-bar|dz-note|dz-states|dz-state|st-frame|phone)\b/i.test(selector);
}

async function applyThemeAndChrome(frame: any, page: any, theme: "light" | "dark", hideDesignChrome: boolean, selector?: string) {
	if (theme === "dark") {
		await frame.evaluate(() => document.documentElement.classList.add("dark")).catch(() => {});
	} else {
		await frame.evaluate(() => document.documentElement.classList.remove("dark")).catch(() => {});
	}
	if (hideDesignChrome && !selectorTargetsChrome(selector)) {
		await frame
			.addStyleTag({ content: ".dz-bar, .dz-note, .dz-states { display: none !important; }" })
			.catch(() => {});
		await page.waitForTimeout(100);
	}
}

/** Hide claude.ai viewer UI that paints over the design: the "Duplicate this artifact" coach mark and the "Ask Claude" pill. */
async function dismissViewerOverlays(page: any, notes: string[]) {
	const hidden: string[] = [];
	const got = page.getByRole("button", { name: "Got it" }).first();
	if (await got.count().catch(() => 0)) {
		await got.click({ timeout: 3000 }).catch(() => {});
		await page.waitForTimeout(400);
	}
	for (const f of page.frames()) {
		if (/\/project\//.test(f.url())) continue;
		const n = await f
			.evaluate(() => {
				let count = 0;
				for (const el of Array.from(document.querySelectorAll<HTMLElement>(".cds-coach-mark, .cds-popup-room"))) {
					if (/Duplicate this artifact|Make a copy/.test(el.innerText || "")) {
						el.style.setProperty("display", "none", "important");
						count++;
					}
				}
				for (const span of Array.from(document.querySelectorAll<HTMLElement>("span, button"))) {
					if ((span.innerText || "").trim() !== "Ask Claude") continue;
					let node: HTMLElement | null = span;
					let target: HTMLElement = span;
					while (node && node !== document.body) {
						const pos = getComputedStyle(node).position;
						if (pos === "fixed" || pos === "absolute" || pos === "sticky") target = node;
						node = node.parentElement;
					}
					if ((target.innerText || "").trim().length > 40) target = span;
					target.style.setProperty("display", "none", "important");
					count++;
				}
				return count;
			})
			.catch(() => 0);
		if (n) hidden.push(new URL(f.url() || "about:blank").host + ":" + n);
	}
	await page.waitForTimeout(200);
	notes.push("viewer overlays hidden (Duplicate coach mark / Ask Claude pill): " + (hidden.length ? hidden.join(", ") : "none found"));
}

export class LiveArtifactError extends Error {}

async function diagnoseGate(page: any): Promise<string | undefined> {
	const text = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
	if (/verify you are human|Performing security verification/i.test(text)) {
		return "Cloudflare \"verify you are human\" check blocked the page";
	}
	if (/Sign in to view this page/i.test(text)) {
		return "claude.ai shows \"Sign in to view this page\" (HTTP 401 on /api/frame): the share link needs a signed-in Claude session";
	}
	return undefined;
}

/**
 * Loads a live claude.ai artifact in installed Google Chrome (headed) with the saved Claude
 * storageState, if one exists. Never falls back to local HTML: if the live page is gated it throws.
 */
async function findDesignFrame(page: any, pageNumber?: string): Promise<{ frame: any; name: string } | undefined> {
	for (let t = 0; t < 15; t++) {
		const candidates: Array<{ frame: any; name: string }> = [];
		for (const f of page.frames()) {
			const m = f.url().match(/\/project\/([^/?#]+)/);
			if (!m) continue;
			const name = decodeURIComponent(m[1]).replace(/\.html?$/i, "");
			const len = await f.evaluate(() => document.body?.innerHTML.length || 0).catch(() => 0);
			if (len > 2000) candidates.push({ frame: f, name });
		}
		if (candidates.length) {
			if (pageNumber) {
				const want = candidates.find((c) => c.name.toLowerCase().startsWith("p" + pageNumber));
				if (want) return want;
			}
			return candidates[0];
		}
		await page.waitForTimeout(1000);
	}
	return undefined;
}

export async function loadLiveArtboard(
	page: any,
	artboard: ResolvedArtboard,
	theme: "light" | "dark",
	hideDesignChrome: boolean,
	selector?: string
): Promise<{ frame: any; info: LoadInfo }> {
	const url = artboard.liveUrl || artboard.source;
	const notes: string[] = [];
	const state = claudeStorageStatePath();
	notes.push(state ? "Claude session: " + state : "Claude session: none saved");
	await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch((e: any) => notes.push("goto: " + String(e.message).split("\n")[0]));
	let frame: any = null;
	for (let t = 0; t < 20; t++) {
		await page.waitForTimeout(1000);
		const gate = await diagnoseGate(page);
		if (gate) {
			throw new LiveArtifactError(
				"LIVE CLAUDE ARTIFACT NOT LOADED: " + gate + ". URL: " + url + ". " + notes.join("; ") +
					". No local HTML was substituted. A signed-in Claude session (Playwright storageState) is required."
			);
		}
		frame = page.frames().find((f: any) => /claudeusercontent\.com/i.test(f.url()) && !/_warmup/.test(f.url()));
		if (frame) {
			const len = await frame.evaluate(() => document.body?.innerHTML.length || 0).catch(() => 0);
			if (len > 2000) break;
		}
	}
	if (!frame) {
		const gate = await diagnoseGate(page);
		throw new LiveArtifactError(
			"LIVE CLAUDE ARTIFACT NOT LOADED: artifact frame did not appear" + (gate ? " (" + gate + ")" : "") + ". URL: " + url + ". " + notes.join("; ") + ". No local HTML was substituted."
		);
	}
	await frame.waitForLoadState("domcontentloaded").catch(() => {});
	await page.waitForTimeout(800);

	let pageSelected: string | undefined;
	const hint = artboard.artboardHint;
	if (hint && /^artboard-/i.test(hint)) {
		const anchor = await page.evaluate(() => document.documentElement.getAttribute("data-page-anchor") || "").catch(() => "");
		if (anchor === hint) notes.push("hash " + hint + " is the artifact page anchor (data-page-anchor)");
	}
	const design = await findDesignFrame(page, artboard.pageNumber);
	if (design) {
		frame = design.frame;
		pageSelected = design.name;
		notes.push("design page frame: " + design.name);
	} else {
		notes.push("no /project/ design page frame found; using the artifact viewer frame");
	}
	if (artboard.pageNumber && design && !design.name.toLowerCase().startsWith("p" + artboard.pageNumber)) {
		notes.push("requested page " + artboard.pageNumber + " but the open page is " + design.name);
	} else if (artboard.pageNumber && !design) {
		pageSelected = await selectArtifactPage(frame, artboard.pageNumber, artboard.artboardHint, notes);
	}
	await applyThemeAndChrome(frame, page, theme, hideDesignChrome, selector);
	await dismissViewerOverlays(page, notes);
	return { frame, info: { loadedFrom: "live-claude-artifact", url, pageSelected, notes } };
}

async function selectArtifactPage(frame: any, pageNumber: string, hint: string | undefined, notes: string[]): Promise<string | undefined> {
	const n = pageNumber.replace(/^0/, "");
	const patterns = ["P" + pageNumber, "P" + n.padStart(2, "0")];
	for (const p of patterns) {
		const link = frame.getByText(new RegExp("^\\s*" + p + "\\b", "i")).first();
		if (await link.count()) {
			await link.click({ timeout: 5000 }).catch(() => {});
			await frame.waitForTimeout(800);
			return p;
		}
	}
	notes.push("could not find a page entry for " + (hint || pageNumber) + " in the artifact navigation");
	return undefined;
}

export async function loadArtboard(
	page: any,
	artboard: ResolvedArtboard,
	theme: "light" | "dark",
	hideDesignChrome: boolean,
	selector?: string
): Promise<any> {
	const url =
		artboard.kind === "file"
			? pathToFileURL(artboard.source).href + "?theme=" + theme
			: artboard.source;

	await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 }).catch(async () => {
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
	});
	await page.evaluate(() => (document as any).fonts?.ready).catch(() => {});
	await page.waitForTimeout(300);

	let targetFrame = page.mainFrame();
	if (artboard.kind !== "file") {
		const artifactFrame = page
			.frames()
			.find((f: any) => /claudeusercontent\.com/i.test(f.url()) && f !== page.mainFrame());
		if (artifactFrame) targetFrame = artifactFrame;
	}
	await applyThemeAndChrome(targetFrame, page, theme, hideDesignChrome, selector);
	return targetFrame;
}

export async function locateTarget(frame: any, selector?: string, text?: string): Promise<any> {
	if (selector) {
		const loc = frame.locator(selector).first();
		const count = await loc.count();
		if (count === 0) throw new Error(`Selector "${selector}" matched 0 elements.`);
		return loc;
	}
	if (text) {
		const loc = frame.getByText(text, { exact: false }).first();
		const count = await loc.count();
		if (count === 0) throw new Error(`Text "${text}" matched 0 elements.`);
		return loc;
	}
	return null;
}
