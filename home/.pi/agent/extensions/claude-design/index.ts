import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StringEnum, Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { listArtboards, resolveArtboard, slugify } from "./artboards.ts";
import {
	claudeStorageStatePath,
	closeBrowser,
	getBrowser,
	loadArtboard,
	loadLiveArtboard,
	locateTarget,
	resolveViewport,
	withPage,
	type LoadInfo,
} from "./browser.ts";
import type { ResolvedArtboard } from "./artboards.ts";
import { cacheDir } from "./artboards.ts";
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";

async function openDesign(
	cwd: string,
	resolved: ResolvedArtboard,
	viewport: ReturnType<typeof resolveViewport>,
	theme: "light" | "dark",
	hideChrome: boolean,
	selector: string | undefined,
	fn: (frame: any, page: any, info: LoadInfo) => Promise<any>
): Promise<any> {
	if (resolved.kind === "live") {
		return withPage(
			{ cwd, viewport, theme, mode: "live", storageStatePath: claudeStorageStatePath() },
			async (page) => {
				const { frame, info } = await loadLiveArtboard(page, resolved, theme, hideChrome, selector);
				return fn(frame, page, info);
			}
		);
	}
	return withPage({ cwd, viewport, theme }, async (page) => {
		const frame = await loadArtboard(page, resolved, theme, hideChrome, selector);
		return fn(frame, page, { loadedFrom: "local-file", url: resolved.source, notes: [] });
	});
}

function sourceLine(info: LoadInfo): string {
	return (
		"Source: " +
		(info.loadedFrom === "live-claude-artifact" ? "LIVE claude.ai artifact" : "local HTML file") +
		" — " +
		info.url +
		(info.pageSelected ? " | page: " + info.pageSelected : "") +
		(info.notes.length ? " | " + info.notes.join("; ") : "")
	);
}
import { extractElementContext } from "./extract.ts";
import { diffContexts, stitchSideBySide } from "./stitch.ts";

const SHOTS_DIR = "/tmp/claude-design-shots";

function makeShotPath(prefix: string, explicitPath?: string): string {
	const out = explicitPath || join(SHOTS_DIR, `${prefix}-${Date.now()}.png`);
	mkdirSync(dirname(out), { recursive: true });
	return out;
}

const ViewportEnum = StringEnum(["desktop", "mobile"] as const, {
	description: "Viewport preset: desktop (1440x900) or mobile (390x844). Defaults to desktop.",
});

const ThemeEnum = StringEnum(["light", "dark"] as const, {
	description: "Theme mode: light or dark. Defaults to light.",
});

export default function claudeDesignExtension(pi: ExtensionAPI): void {
	pi.on("session_shutdown", async () => {
		await closeBrowser();
	});

	pi.registerTool({
		name: "claude_design_list_artboards",
		label: "Claude Design: List Artboards",
		description:
			"List available Claude Design HTML artboards (id/slug, title, path, matching spec path, dark-theme and states support).",
		parameters: Type.Object({
			dir: Type.Optional(Type.String({ description: "Optional explicit directory containing Claude Design HTML artboards." })),
			query: Type.Optional(Type.String({ description: "Optional case-insensitive filter on artboard id, filename, or title." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const { dir, overlays, artboards } = listArtboards(ctx.cwd, params.dir, params.query);
			if (!dir) {
				return {
					content: [
						{
							type: "text",
							text: "No Claude Design directory found. Pass dir or set CLAUDE_DESIGN_DIR.",
						},
					],
					details: { dir: null, count: 0 },
				};
			}
			const lines = [
				`Design directory: ${dir}`,
				overlays.length ? `Overlays (newest copy per file wins): ${overlays.join(", ")}` : "",
				`Live Claude Design artifact: use artboard "live", "live:P03" or the https://claude.ai/artifact/... URL (never silently replaced by local HTML). Claude session: ${claudeStorageStatePath() ?? "none saved"}`,
				`Artboards (${artboards.length}):`,
				...artboards.map(
					(a) =>
						`- ${a.id} — ${a.title} [${a.origin}, modified ${a.modified}]${a.hasDarkTheme ? " [light/dark]" : ""}${a.hasStatesSection ? " [states]" : ""}${a.specPath ? ` (spec: ${a.specPath})` : ""}`
				),
			].filter(Boolean);
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { dir, count: artboards.length, artboards },
			};
		},
	});

	pi.registerTool({
		name: "claude_design_get_context",
		label: "Claude Design: Get Context",
		description:
			"Render a Claude Design artboard in headless Chromium and extract exact DOM HTML, bounding box, computed CSS properties, and CSS custom property tokens for the page or a specific element.",
		parameters: Type.Object({
			artboard: Type.String({ description: "Artboard id/slug (e.g. '03-chapter-player'), local HTML path, or https://claude.ai/artifact/... URL." }),
			selector: Type.Optional(Type.String({ description: "CSS selector for a specific component/element inside the artboard." })),
			text: Type.Optional(Type.String({ description: "Visible text substring to locate an element when selector is not known." })),
			viewport: Type.Optional(ViewportEnum),
			width: Type.Optional(Type.Number({ description: "Custom viewport width in px." })),
			height: Type.Optional(Type.Number({ description: "Custom viewport height in px." })),
			theme: Type.Optional(ThemeEnum),
			hideDesignChrome: Type.Optional(
				Type.Boolean({ description: "Hide .dz-bar, .dz-note, and .dz-states spec chrome (default true unless selector targets them)." })
			),
			maxHtmlChars: Type.Optional(Type.Number({ description: "Max characters of DOM HTML to return (default 4000)." })),
			dir: Type.Optional(Type.String({ description: "Optional explicit artboards directory." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const resolved = resolveArtboard(params.artboard, ctx.cwd, params.dir);
			const viewport = resolveViewport(params.viewport, params.width, params.height);
			const theme = params.theme ?? "light";
			const hideChrome = params.hideDesignChrome ?? true;

			const { extracted, info } = await openDesign(ctx.cwd, resolved, viewport, theme, hideChrome, params.selector, async (frame, _page, loadInfo) => {
				const locator = await locateTarget(frame, params.selector, params.text);
				return { extracted: await extractElementContext(frame, locator, params.maxHtmlChars ?? 4000), info: loadInfo };
			});

			const payload = {
				artboard: resolved.label,
				loadedFrom: info.loadedFrom,
				source: info.url,
				sourceNote: sourceLine(info),
				viewport: { width: viewport.width, height: viewport.height },
				theme,
				element: {
					tag: extracted.tag,
					id: extracted.id,
					classes: extracted.classes,
					textPreview: extracted.textPreview,
					box: extracted.box,
				},
				styles: extracted.styles,
				tokens: extracted.tokens,
				html: extracted.html,
				htmlTruncated: extracted.htmlTruncated,
			};

			return {
				content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
				details: payload,
			};
		},
	});

	pi.registerTool({
		name: "claude_design_screenshot",
		label: "Claude Design: Screenshot",
		description:
			"Render a Claude Design artboard (or element crop) to a crisp PNG and return both the file path and an inline image so you can inspect it directly.",
		parameters: Type.Object({
			artboard: Type.String({ description: "Artboard id/slug (e.g. '03-chapter-player'), local HTML path, or https://claude.ai/artifact/... URL." }),
			selector: Type.Optional(Type.String({ description: "Optional CSS selector to crop to a specific component." })),
			text: Type.Optional(Type.String({ description: "Optional visible text substring to locate and crop an element." })),
			viewport: Type.Optional(ViewportEnum),
			width: Type.Optional(Type.Number({ description: "Custom viewport width in px." })),
			height: Type.Optional(Type.Number({ description: "Custom viewport height in px." })),
			fullPage: Type.Optional(Type.Boolean({ description: "Capture full scrollable page height (default false)." })),
			theme: Type.Optional(ThemeEnum),
			hideDesignChrome: Type.Optional(
				Type.Boolean({ description: "Hide .dz-bar, .dz-note, and .dz-states spec chrome (default true unless selector targets them)." })
			),
			outputPath: Type.Optional(Type.String({ description: "Optional PNG output path (defaults to /tmp/claude-design-shots/...)." })),
			dir: Type.Optional(Type.String({ description: "Optional explicit artboards directory." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const resolved = resolveArtboard(params.artboard, ctx.cwd, params.dir);
			const viewport = resolveViewport(params.viewport, params.width, params.height);
			const theme = params.theme ?? "light";
			const hideChrome = params.hideDesignChrome ?? true;
			const outPath = makeShotPath(`${resolved.slug}-${viewport.label}-${theme}`, params.outputPath);

			const { box, info } = await openDesign(ctx.cwd, resolved, viewport, theme, hideChrome, params.selector, async (frame, page, loadInfo) => {
				const locator = await locateTarget(frame, params.selector, params.text);
				if (locator) {
					await locator.scrollIntoViewIfNeeded().catch(() => {});
					await locator.screenshot({ path: outPath });
					return { box: await locator.boundingBox(), info: loadInfo };
				}
				if (loadInfo.loadedFrom === "live-claude-artifact" && frame !== page.mainFrame() && !params.fullPage) {
					const el = await frame.frameElement().catch(() => null);
					if (el) {
						await el.screenshot({ path: outPath });
						return { box: await el.boundingBox(), info: loadInfo };
					}
				}
				await page.screenshot({ path: outPath, fullPage: params.fullPage ?? false });
				return { box: { x: 0, y: 0, width: viewport.width, height: viewport.height }, info: loadInfo };
			});

			const b64 = readFileSync(outPath).toString("base64");
			const summary = [
				`Artboard: ${resolved.label}`,
				sourceLine(info),
				`Viewport: ${viewport.width}x${viewport.height} (${viewport.label}) | Theme: ${theme}`,
				params.selector ? `Selector: ${params.selector}` : params.text ? `Text: ${params.text}` : `Mode: ${params.fullPage ? "fullPage" : "viewport"}`,
				box ? `Box: ${Math.round(box.width)}x${Math.round(box.height)}px` : "",
				`Saved PNG: ${outPath}`,
			]
				.filter(Boolean)
				.join("\n");

			return {
				content: [
					{ type: "text", text: summary },
					{ type: "image", data: b64, mimeType: "image/png" },
				],
				details: { path: outPath, artboard: resolved.label, viewport, theme, box },
			};
		},
	});

	pi.registerTool({
		name: "claude_design_diff_live",
		label: "Claude Design: Diff Live",
		description:
			"Capture a Claude Design artboard and a live URL side-by-side at the exact same viewport, stitch them into a labeled DESIGN | LIVE PNG, compute dimension and computed-style diffs, and return the side-by-side image inline.",
		parameters: Type.Object({
			artboard: Type.String({ description: "Artboard id/slug (e.g. '03-chapter-player'), local HTML path, or https://claude.ai/artifact/... URL." }),
			liveUrl: Type.String({ description: "Live dev or staging URL to compare against (e.g. http://localhost:3460/...)." }),
			designSelector: Type.Optional(Type.String({ description: "Optional CSS selector on the design artboard." })),
			liveSelector: Type.Optional(Type.String({ description: "Optional CSS selector on the live page." })),
			viewport: Type.Optional(ViewportEnum),
			width: Type.Optional(Type.Number({ description: "Custom viewport width in px." })),
			height: Type.Optional(Type.Number({ description: "Custom viewport height in px." })),
			fullPage: Type.Optional(Type.Boolean({ description: "Capture full page when no selectors are given (default false)." })),
			theme: Type.Optional(ThemeEnum),
			storageStatePath: Type.Optional(Type.String({ description: "Optional Playwright storageState JSON path for signed-in live routes." })),
			waitForSelector: Type.Optional(Type.String({ description: "Optional CSS selector to wait for on the live page before capturing." })),
			hideDesignChrome: Type.Optional(Type.Boolean({ description: "Hide .dz-bar, .dz-note, .dz-states on the design artboard (default true)." })),
			outputPath: Type.Optional(Type.String({ description: "Optional output path for the stitched side-by-side PNG." })),
			dir: Type.Optional(Type.String({ description: "Optional explicit artboards directory." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const resolved = resolveArtboard(params.artboard, ctx.cwd, params.dir);
			const viewport = resolveViewport(params.viewport, params.width, params.height);
			const theme = params.theme ?? "light";
			const hideChrome = params.hideDesignChrome ?? true;
			const ts = Date.now();
			const designPath = makeShotPath(`diff-${resolved.slug}-${viewport.label}-design-${ts}`);
			const livePath = makeShotPath(`diff-${resolved.slug}-${viewport.label}-live-${ts}`);
			const sideBySidePath = makeShotPath(`diff-${resolved.slug}-${viewport.label}-sbs-${ts}`, params.outputPath);

			const { designCtx, designInfo } = await openDesign(ctx.cwd, resolved, viewport, theme, hideChrome, params.designSelector, async (frame, page, loadInfo) => {
				const locator = await locateTarget(frame, params.designSelector);
				if (locator) {
					await locator.scrollIntoViewIfNeeded().catch(() => {});
					await locator.screenshot({ path: designPath });
				} else if (loadInfo.loadedFrom === "live-claude-artifact" && frame !== page.mainFrame() && !params.fullPage) {
					const el = await frame.frameElement().catch(() => null);
					if (el) await el.screenshot({ path: designPath });
					else await page.screenshot({ path: designPath });
				} else {
					await page.screenshot({ path: designPath, fullPage: params.fullPage ?? false });
				}
				return { designCtx: await extractElementContext(frame, locator, 1200), designInfo: loadInfo };
			});

			const liveCtx = await withPage(
				{ cwd: ctx.cwd, viewport, theme, storageStatePath: params.storageStatePath },
				async (page) => {
					await page.goto(params.liveUrl, { waitUntil: "networkidle", timeout: 45_000 }).catch(async () => {
						await page.goto(params.liveUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
					});
					if (params.waitForSelector) {
						await page.waitForSelector(params.waitForSelector, { timeout: 20_000 });
					}
					await page.evaluate(() => (document as any).fonts?.ready).catch(() => {});
					await page.waitForTimeout(500);

					const locator = await locateTarget(page.mainFrame(), params.liveSelector);
					if (locator) {
						await locator.scrollIntoViewIfNeeded().catch(() => {});
						await locator.screenshot({ path: livePath });
					} else {
						await page.screenshot({ path: livePath, fullPage: params.fullPage ?? false });
					}
					return extractElementContext(page.mainFrame(), locator, 1200);
				}
			);

			const browser = await getBrowser(ctx.cwd);
			const stitched = await stitchSideBySide(
				browser,
				designPath,
				livePath,
				`${resolved.label} (${viewport.width}x${viewport.height}, ${theme})`,
				params.liveUrl,
				sideBySidePath
			);

			const { sizeDelta, styleDiffs } = diffContexts(designCtx, liveCtx);
			const b64 = readFileSync(sideBySidePath).toString("base64");

			const lines = [
				sourceLine(designInfo),
				`Side-by-side PNG: ${sideBySidePath} (${stitched.width}x${stitched.height}px)`,
				`Design PNG: ${designPath}`,
				`Live PNG: ${livePath}`,
				`Viewport: ${viewport.width}x${viewport.height} (${viewport.label}) | Theme: ${theme}`,
				`Size delta (live - design): width ${sizeDelta.widthPx >= 0 ? "+" : ""}${sizeDelta.widthPx}px, height ${sizeDelta.heightPx >= 0 ? "+" : ""}${sizeDelta.heightPx}px`,
				styleDiffs.length > 0
					? `Computed style differences (${styleDiffs.length}):\n` +
						styleDiffs.map((d) => `  - ${d.property}: design="${d.design}" vs live="${d.live}"`).join("\n")
					: "Computed styles matched on all tracked properties.",
			];

			return {
				content: [
					{ type: "text", text: lines.join("\n") },
					{ type: "image", data: b64, mimeType: "image/png" },
				],
				details: {
					sideBySidePath,
					designPath,
					livePath,
					stitched,
					sizeDelta,
					styleDiffs,
				},
			};
		},
	});

	pi.registerTool({
		name: "claude_design_sync",
		label: "Claude Design: Sync",
		description:
			"Refresh the local design cache. source='live' opens the live claude.ai artifact in signed-in Chrome and saves each design page's HTML into the cache; it fails loudly (no local substitution) if claude.ai shows the sign-in page or a Cloudflare check. source='rd-local' copies BetterSkills R&D's local design source (/workspace/betterskills-research/design-system/product-pages/designs) into the cache and says clearly that this is NOT the live artifact.",
		parameters: Type.Object({
			source: StringEnum(["live", "rd-local"] as const, { description: "live = fetch from claude.ai artifact (needs signed-in session). rd-local = copy R&D's local design files." }),
			artifactUrl: Type.Optional(Type.String({ description: "Live artifact URL (default: BetterSkills artifact)." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const dest = cacheDir();
			mkdirSync(dest, { recursive: true });
			if (params.source === "rd-local") {
				const src = "/workspace/betterskills-research/design-system/product-pages/designs";
				if (!existsSync(src)) throw new Error("R&D design source not found: " + src);
				const files = readdirSync(src).filter((f) => /\.html?$/i.test(f));
				const copied: string[] = [];
				for (const f of files) {
					const from = join(src, f);
					const to = join(dest, f);
					if (!existsSync(to) || statSync(from).mtimeMs > statSync(to).mtimeMs) {
						copyFileSync(from, to);
						copied.push(f);
					}
				}
				const text = [
					"NOT LIVE: copied from BetterSkills R&D local design source " + src + " into " + dest + ".",
					"Updated files (" + copied.length + "): " + (copied.join(", ") || "none (cache already current)"),
				].join("\n");
				return { content: [{ type: "text", text }], details: { live: false, source: src, dest, copied } };
			}
			const resolved = resolveArtboard(params.artifactUrl || "live", ctx.cwd);
			const viewport = resolveViewport("desktop");
			const result = await openDesign(ctx.cwd, resolved, viewport, "light", false, undefined, async (frame, _page, info) => {
				const html = await frame.content();
				return { html, info };
			});
			const out = join(dest, "_live-artifact-snapshot.html");
			const { writeFileSync } = await import("node:fs");
			writeFileSync(out, result.html);
			const text = [sourceLine(result.info), "Saved live artifact HTML snapshot: " + out + " (" + result.html.length + " chars)"].join("\n");
			return { content: [{ type: "text", text }], details: { live: true, out, info: result.info } };
		},
	});
}
