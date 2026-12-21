export interface ExtractedContext {
	tag: string;
	id: string;
	classes: string[];
	textPreview: string;
	box: { x: number; y: number; width: number; height: number };
	styles: Record<string, string>;
	tokens: Record<string, string>;
	html: string;
	htmlTruncated: boolean;
}

const STYLE_KEYS = [
	"fontFamily",
	"fontSize",
	"fontWeight",
	"lineHeight",
	"color",
	"backgroundColor",
	"border",
	"borderRadius",
	"padding",
	"margin",
	"gap",
	"boxShadow",
	"width",
	"height",
	"display",
	"alignItems",
	"justifyContent",
];

export async function extractElementContext(
	frame: any,
	locator: any | null,
	maxHtmlChars = 4000
): Promise<ExtractedContext> {
	const handle = locator
		? await locator.elementHandle({ timeout: 10_000 })
		: await frame.evaluateHandle(() => document.querySelector("main") || document.body);

	if (!handle) {
		throw new Error("Could not resolve target DOM element.");
	}

	try {
		return await frame.evaluate(
			({ el, styleKeys, maxChars }: { el: Element; styleKeys: string[]; maxChars: number }) => {
				const cs = getComputedStyle(el);
				const styles: Record<string, string> = {};
				for (const k of styleKeys) {
					styles[k] = (cs as any)[k] || "";
				}

				const rect = el.getBoundingClientRect();
				const box = {
					x: Math.round(rect.x * 10) / 10,
					y: Math.round(rect.y * 10) / 10,
					width: Math.round(rect.width * 10) / 10,
					height: Math.round(rect.height * 10) / 10,
				};

				const usedVars = new Set<string>();
				const rootCs = getComputedStyle(document.documentElement);
				const collectVars = (cssText: string) => {
					const matches = cssText.match(/var\((--[a-zA-Z0-9_-]+)/g);
					if (matches) {
						for (const m of matches) usedVars.add(m.slice(4));
					}
				};

				for (const sheet of Array.from(document.styleSheets)) {
					let rules: CSSRuleList;
					try {
						rules = sheet.cssRules;
					} catch {
						continue;
					}
					for (const rule of Array.from(rules)) {
						if (rule instanceof CSSStyleRule) {
							try {
								if (el.matches(rule.selectorText)) {
									collectVars(rule.style.cssText);
								}
							} catch {
								// ignore unsupported selector
							}
						}
					}
				}
				const inlineStyle = el.getAttribute("style");
				if (inlineStyle) collectVars(inlineStyle);

				const tokens: Record<string, string> = {};
				for (const v of Array.from(usedVars).sort()) {
					const val = cs.getPropertyValue(v).trim() || rootCs.getPropertyValue(v).trim();
					if (val) tokens[v] = val;
				}
				if (Object.keys(tokens).length === 0) {
					const keyPrefixes = ["--surface-", "--text-", "--outline-", "--cont-", "--font-", "--radius-"];
					for (const sheet of Array.from(document.styleSheets)) {
						let rules: CSSRuleList;
						try {
							rules = sheet.cssRules;
						} catch {
							continue;
						}
						for (const rule of Array.from(rules)) {
							if (rule instanceof CSSStyleRule && (rule.selectorText === ":root" || rule.selectorText === ".dark")) {
								for (const prop of Array.from(rule.style)) {
									if (keyPrefixes.some((p) => prop.startsWith(p))) {
										const val = rootCs.getPropertyValue(prop).trim();
										if (val) tokens[prop] = val;
									}
								}
							}
						}
						if (Object.keys(tokens).length >= 30) break;
					}
				}

				const clone = el.cloneNode(true) as Element;
				clone.querySelectorAll("script, style, svg defs").forEach((n) => n.remove());
				const rawHtml = clone.outerHTML.replace(/\s{2,}/g, " ").trim();
				const htmlTruncated = rawHtml.length > maxChars;
				const html = htmlTruncated ? rawHtml.slice(0, maxChars) + " ...[truncated]" : rawHtml;

				const textPreview = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200);
				return {
					tag: el.tagName.toLowerCase(),
					id: el.id || "",
					classes: Array.from(el.classList),
					textPreview,
					box,
					styles,
					tokens,
					html,
					htmlTruncated,
				};
			},
			{ el: handle, styleKeys: STYLE_KEYS, maxChars: maxHtmlChars }
		);
	} finally {
		await handle.dispose();
	}
}
