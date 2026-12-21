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

export async function getBrowser(cwd: string): Promise<any> {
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
	if (browser) {
		try {
			await browser.close();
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
}

export async function withPage<T>(
	opts: OpenPageOptions,
	fn: (page: any, context: any) => Promise<T>
): Promise<T> {
	const browser = await getBrowser(opts.cwd);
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

function selectorTargetsChrome(selector?: string): boolean {
	if (!selector) return false;
	return /\.(dz-bar|dz-note|dz-states|dz-state|st-frame|phone)\b/i.test(selector);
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
			? `${pathToFileURL(artboard.source).href}?theme=${theme}`
			: artboard.source;

	await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 }).catch(async () => {
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
	});
	await page.evaluate(() => (document as any).fonts?.ready).catch(() => {});
	await page.waitForTimeout(300);

	let targetFrame = page.mainFrame();
	if (artboard.kind === "url") {
		const artifactFrame = page
			.frames()
			.find((f: any) => /claudeusercontent\.com|artifact/i.test(f.url()) && f !== page.mainFrame());
		if (artifactFrame) {
			targetFrame = artifactFrame;
			await targetFrame.waitForLoadState("domcontentloaded").catch(() => {});
			await page.waitForTimeout(400);
		}
	}

	if (theme === "dark") {
		await targetFrame.evaluate(() => document.documentElement.classList.add("dark")).catch(() => {});
	} else {
		await targetFrame.evaluate(() => document.documentElement.classList.remove("dark")).catch(() => {});
	}

	if (hideDesignChrome && !selectorTargetsChrome(selector)) {
		await targetFrame
			.addStyleTag({
				content: ".dz-bar, .dz-note, .dz-states { display: none !important; }",
			})
			.catch(() => {});
		await page.waitForTimeout(100);
	}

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
