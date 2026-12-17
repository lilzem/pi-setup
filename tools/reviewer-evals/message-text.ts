// Final reply text of a chat message, the same for every provider pi can talk to.
//
// - Anthropic: content is an array of { type: "text", text } and { type: "thinking", thinking } blocks.
// - OpenAI: content is a plain string, or an array of { type: "output_text" | "text", text } and
//   { type: "reasoning", ... } blocks (Responses API).
// - DeepSeek: content is a plain string that can carry the reasoning inline as <think>...</think>;
//   the reasoning can also come in a separate reasoning_content field.
//
// Reasoning is never part of the reply: thinking, reasoning and reasoning_content are dropped and
// <think> blocks are stripped, so a verdict, a failing row or a "did not view every" phrase that
// only appears in the model's private reasoning never counts, and never hides the real VERDICT line.

const TEXT_TYPES = new Set(["text", "output_text"]);
const THINK_PAIR = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const THINK_CLOSE = /<\/(?:think|thinking|reasoning)>/gi;
const THINK_OPEN = /<(?:think|thinking|reasoning)>/i;

export function stripReasoning(text: string): string {
  if (!/<\/?(?:think|thinking|reasoning)>/i.test(text)) return text;
  let out = text.replace(THINK_PAIR, "");
  // A template that pre-fills the opening tag leaves only "</think>": the text before it is reasoning.
  const closes = [...out.matchAll(THINK_CLOSE)];
  const lastClose = closes.at(-1);
  if (lastClose?.index !== undefined) out = out.slice(lastClose.index + lastClose[0].length);
  // An opening tag with no close (a cut-off reply): everything after it is reasoning.
  const open = THINK_OPEN.exec(out);
  if (open) out = out.slice(0, open.index);
  return out.replace(/^\s*\n/, "");
}

type Block = { type?: unknown; text?: unknown };

const blockText = (block: unknown): string => {
  if (typeof block === "string") return block;
  if (typeof block !== "object" || block === null) return "";
  const { type, text } = block as Block;
  return typeof type === "string" && TEXT_TYPES.has(type) && typeof text === "string" ? text : "";
};

export function contentText(content: unknown): string {
  if (typeof content === "string") return stripReasoning(content);
  if (!Array.isArray(content)) return "";
  return stripReasoning(content.map(blockText).join(""));
}

// Provider of a model: the explicit provider when the trace has one, else the "provider/" prefix of
// the model id, else the family a bare model id belongs to. null when it cannot be told.
const FAMILIES: [RegExp, string][] = [
  [/^claude\b/i, "anthropic"],
  [/^(?:gpt|chatgpt|o\d|codex)\b/i, "openai"],
  [/^deepseek\b/i, "deepseek"],
  [/^gemini\b/i, "google"],
];

export function providerOf(model: string | null | undefined, explicit?: string | null): string | null {
  if (explicit) return explicit;
  if (!model) return null;
  const slash = model.indexOf("/");
  if (slash > 0) return model.slice(0, slash);
  return FAMILIES.find(([pattern]) => pattern.test(model))?.[1] ?? null;
}
