const MARKER_LINE = /^[ \t]*[*`_]*VERDICT:[ \t]*[*`_]*[ \t]*(PASS|FAIL)[ \t]*[*`_]*[ \t]*$/gim;

const WORK_QUALIFIER = "code|ui|ux|design|pr|pull request|diff|patch|changes?|work";
const ROLE_PATTERNS = [
  new RegExp(
    `^(?:you are|act as) (?:a|an|the) (?:[\\w-]+ ){0,3}reviewer(?=[.!?]*$|\\s+(?:for|of|on)\\b.*\\b(?:${WORK_QUALIFIER})\\b)`,
    "i",
  ),
  /^use the agent (?:named|called) [`"']?reviewer\b/i,
];
const MAX_PREAMBLE_WORDS = 3;

const openingSentences = (prompt: string): string[] => {
  const [first = "", second] = prompt.trim().split(/(?<=[.!?])\s+|\n+/);
  const preamble = second !== undefined && first.split(/\s+/).length <= MAX_PREAMBLE_WORDS;
  return preamble ? [first, second] : [first];
};

export type Marker = "pass" | "fail";

export function reviewMarker(text: string): Marker | null {
  const matches = [...text.matchAll(MARKER_LINE)];
  const last = matches.at(-1);
  return last ? (last[1].toLowerCase() as Marker) : null;
}

const INLINE_VERDICT = /\bverdict\s*(?:is|was|:)?\s*[*`_]*(?:VERDICT:\s*)?[*`_]*(PASS|FAIL)\b/i;

// A reviewer that states its verdict in prose ("The verdict is FAIL") instead of ending with a VERDICT line.
export function inlineVerdict(text: string): Marker | null {
  const hit = INLINE_VERDICT.exec(text);
  return hit ? (hit[1].toLowerCase() as Marker) : null;
}

export const hasReviewerRole = (prompt: string): boolean => openingSentences(prompt).some((sentence) => ROLE_PATTERNS.some((p) => p.test(sentence)));

export const isReview = (input: { prompt: string; output: string; agent?: string }): boolean =>
  input.agent === "reviewer" || reviewMarker(input.output) !== null || hasReviewerRole(input.prompt);

type Item = { type?: string; text?: string };
export type Message = { role: string; content?: unknown };

const items = (content: unknown): Item[] => (Array.isArray(content) ? (content as Item[]) : []);

export const textOf = (content: unknown): string =>
  items(content)
    .filter((i) => i.type === "text" && typeof i.text === "string")
    .map((i) => i.text)
    .join("");

export function lastAssistantText(messages: unknown): string {
  const last = [...messagesOf(messages)].reverse().find((m) => m.role === "assistant");
  return last ? textOf(last.content) : "";
}

export const isReviewResult = (result: Record<string, unknown>): boolean =>
  isReview({
    prompt: typeof result.task === "string" ? result.task : "",
    output: lastAssistantText(result.messages),
    agent: typeof result.agent === "string" ? result.agent : undefined,
  });

const isMessage = (m: unknown): m is Message =>
  typeof m === "object" && m !== null && typeof (m as Message).role === "string";

const messagesOf = (messages: unknown): Message[] => (Array.isArray(messages) ? messages.filter(isMessage) : []);

type FinalTurn = { prompt: string; output: string };

function finalTurn(messages: unknown): FinalTurn | null {
  const list = messagesOf(messages);
  const replyIndex = list.findLastIndex((m) => m.role === "assistant" && textOf(m.content));
  if (replyIndex < 0) return null;
  const promptIndex = list.slice(0, replyIndex).findLastIndex((m) => m.role === "user");
  if (promptIndex < 0) return null;
  return { prompt: textOf(list[promptIndex].content), output: textOf(list[replyIndex].content) };
}

export function isReviewConversation(messages: unknown): boolean {
  const turn = finalTurn(messages);
  return turn !== null && isReview({ prompt: turn.prompt, output: turn.output });
}
