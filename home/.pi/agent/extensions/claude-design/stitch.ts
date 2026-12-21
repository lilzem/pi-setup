import { readFileSync } from "node:fs";
import type { ExtractedContext } from "./extract.ts";

export interface StyleDiffRow {
	property: string;
	design: string;
	live: string;
}

export function diffContexts(design: ExtractedContext, live: ExtractedContext): {
	sizeDelta: { widthPx: number; heightPx: number };
	styleDiffs: StyleDiffRow[];
} {
	const sizeDelta = {
		widthPx: Math.round((live.box.width - design.box.width) * 10) / 10,
		heightPx: Math.round((live.box.height - design.box.height) * 10) / 10,
	};
	const styleDiffs: StyleDiffRow[] = [];
	const keys = new Set([...Object.keys(design.styles), ...Object.keys(live.styles)]);
	for (const key of keys) {
		const d = design.styles[key] ?? "";
		const l = live.styles[key] ?? "";
		if (d !== l) {
			styleDiffs.push({ property: key, design: d, live: l });
		}
	}
	return { sizeDelta, styleDiffs };
}

function pngSize(buf: Buffer): { width: number; height: number } {
	if (buf.length < 24 || buf.toString("ascii", 1, 4) !== "PNG") throw new Error("Not a PNG buffer");
	return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function stitchSideBySide(
	browser: any,
	designPngPath: string,
	livePngPath: string,
	designLabel: string,
	liveLabel: string,
	outputPath: string
): Promise<{ width: number; height: number }> {
	const designBuf = readFileSync(designPngPath);
	const liveBuf = readFileSync(livePngPath);
	const designB64 = designBuf.toString("base64");
	const liveB64 = liveBuf.toString("base64");
	const designSize = pngSize(designBuf);
	const liveSize = pngSize(liveBuf);

	const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	try {
		await page.setContent(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #111317; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; padding: 16px; display: inline-block; }
  .wrap { display: flex; gap: 16px; align-items: flex-start; }
  .col { display: flex; flex-direction: column; border: 1px solid #2b2f38; border-radius: 8px; overflow: hidden; background: #fff; }
  .col { align-items: flex-start; }
  .hdr { align-self: stretch; padding: 8px 12px; font-size: 13px; font-weight: 600; letter-spacing: 0.02em; color: #f4f5f7; display: flex; justify-content: space-between; gap: 12px; white-space: nowrap; max-width: 100%; overflow: hidden; }
  .hdr span:last-child { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .hdr.design { background: #1b2a17; border-bottom: 2px solid #9be32d; }
  .hdr.live { background: #172336; border-bottom: 2px solid #4da3ff; }
  img { display: block; max-width: none; }
</style>
</head>
<body>
  <div class="wrap" id="wrap">
    <div class="col" style="width: ${designSize.width + 2}px">
      <div class="hdr design"><span>DESIGN</span><span>${escapeHtml(designLabel)}</span></div>
      <img id="img-design" width="${designSize.width}" height="${designSize.height}" src="data:image/png;base64,${designB64}" />
    </div>
    <div class="col" style="width: ${liveSize.width + 2}px">
      <div class="hdr live"><span>LIVE</span><span>${escapeHtml(liveLabel)}</span></div>
      <img id="img-live" width="${liveSize.width}" height="${liveSize.height}" src="data:image/png;base64,${liveB64}" />
    </div>
  </div>
</body>
</html>`);

		await page.evaluate(async () => {
			const imgs = Array.from(document.querySelectorAll("img"));
			await Promise.all(
				imgs.map((img) =>
					img.complete
						? Promise.resolve()
						: new Promise((res) => {
								img.onload = res;
								img.onerror = res;
							})
				)
			);
		});

		const dims = await page.evaluate(() => {
			const r = document.body.getBoundingClientRect();
			return { width: Math.ceil(r.width), height: Math.ceil(r.height) };
		});
		await page.setViewportSize({ width: Math.max(dims.width, 320), height: Math.max(dims.height, 200) });
		await page.locator("body").screenshot({ path: outputPath });
		return dims;
	} finally {
		await context.close();
	}
}
