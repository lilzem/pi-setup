import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StringEnum, Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { listArtboards, resolveArtboard, slugify } from "./artboards.ts";
import { closeBrowser, getBrowser, loadArtboard, locateTarget, resolveViewport, withPage } from "./browser.ts";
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
			const { dir, artboards } = listArtboards(ctx.cwd, params.dir, params.query);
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
				`Artboards (${artboards.length}):`,
				...artboards.map(
					(a) =>
						`- ${a.id} — ${a.title}${a.hasDarkTheme ? " [light/dark]" : ""}${a.hasStatesSection ? " [states]" : ""}${a.specPath ? ` (spec: ${a.specPath})` : ""}`
				),
			];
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

			const extracted = await withPage({ cwd: ctx.cwd, viewport, theme }, async (page) => {
				const frame = await loadArtboard(page, resolved, theme, hideChrome, params.selector);
				const locator = await locateTarget(frame, params.selector, params.text);
				return extractElementContext(frame, locator, params.maxHtmlChars ?? 4000);
			});

			const payload = {
				artboard: resolved.label,
				source: resolved.source,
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

			const box = await withPage({ cwd: ctx.cwd, viewport, theme }, async (page) => {
				const frame = await loadArtboard(page, resolved, theme, hideChrome, params.selector);
				const locator = await locateTarget(frame, params.selector, params.text);
				if (locator) {
					await locator.scrollIntoViewIfNeeded().catch(() => {});
					await locator.screenshot({ path: outPath });
					return await locator.boundingBox();
				}
				await page.screenshot({ path: outPath, fullPage: params.fullPage ?? false });
				return { x: 0, y: 0, width: viewport.width, height: viewport.height };
			});

			const b64 = readFileSync(outPath).toString("base64");
			const summary = [
				`Artboard: ${resolved.label} (${resolved.source})`,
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

			const designCtx = await withPage({ cwd: ctx.cwd, viewport, theme }, async (page) => {
				const frame = await loadArtboard(page, resolved, theme, hideChrome, params.designSelector);
				const locator = await locateTarget(frame, params.designSelector);
				if (locator) {
					await locator.scrollIntoViewIfNeeded().catch(() => {});
					await locator.screenshot({ path: designPath });
				} else {
					await page.screenshot({ path: designPath, fullPage: params.fullPage ?? false });
				}
				return extractElementContext(frame, locator, 1200);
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
}
