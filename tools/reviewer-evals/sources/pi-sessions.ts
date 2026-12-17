import { isReview, isReviewResult, lastAssistantText, textOf } from "../review-detect.ts";

export const TOP_LEVEL_CALL_ID = "session";

export type AfterEvent = { kind: "user" } | { kind: "edit"; path: string } | { kind: "activity" };

export type PiReview = {
  sessionId: string;
  cwd: string;
  toolCallId: string;
  index: number;
  ts: string;
  task: string;
  output: string;
  model: string | null;
  provider?: string | null;
  costUsd: number | null;
  loop: number | null;
  after: AfterEvent[] | null;
};

export type SessionScan = {
  id: string;
  cwd: string;
  name: string | null;
  startedAt: string | null;
  firstUserText: string | null;
  firstModel: string | null;
  firstProvider?: string | null;
  totalCostUsd: number | null;
  reviews: PiReview[];
};

type Item = { type?: string; text?: string; name?: string; arguments?: Record<string, unknown> };
type Message = {
  role?: string;
  content?: unknown;
  model?: string;
  provider?: string;
  toolName?: string;
  toolCallId?: string;
  details?: { results?: Array<Record<string, unknown>> };
  usage?: { cost?: { total?: number } };
};
type Entry = { type?: string; id?: string; cwd?: string; timestamp?: string; name?: string; message?: Message };

const EDIT_TOOLS = new Set(["edit", "write"]);

const items = (content: unknown): Item[] => (Array.isArray(content) ? (content as Item[]) : []);

function afterEventsOf(message: Message): AfterEvent[] {
  if (message.role === "user") return [{ kind: "user" }];
  if (message.role !== "assistant") return [];
  return items(message.content)
    .filter((i) => i.type === "toolCall")
    .map((call): AfterEvent => {
      const path = call.arguments?.path ?? call.arguments?.file_path;
      return EDIT_TOOLS.has(call.name ?? "") && typeof path === "string"
        ? { kind: "edit", path }
        : { kind: "activity" };
    });
}

function parseEntries(text: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  return entries;
}

const emptyScan = (): SessionScan => ({
  id: "", cwd: "", name: null, startedAt: null, firstUserText: null, firstModel: null, totalCostUsd: null, reviews: [],
});

function applyMeta(scan: SessionScan, entry: Entry): void {
  if (entry.type === "session") {
    scan.id = entry.id ?? "";
    scan.cwd = entry.cwd ?? "";
    scan.startedAt = entry.timestamp ?? null;
  } else if (entry.type === "session_info" && entry.name) {
    scan.name = entry.name;
  }
}

function noteMessage(scan: SessionScan, message: Message): void {
  if (message.role === "user") scan.firstUserText ??= textOf(message.content);
  if (message.role !== "assistant") return;
  scan.firstModel ??= message.model ?? null;
  scan.firstProvider ??= message.provider ?? null;
  const cost = message.usage?.cost?.total;
  if (typeof cost === "number") scan.totalCostUsd = (scan.totalCostUsd ?? 0) + cost;
}

export function scanSession(text: string): SessionScan {
  const scan = emptyScan();
  let loop = 0;
  let open: PiReview[] = [];
  let turn: Turn = newTurn("");
  let final: FinalReply | null = null;
  for (const entry of parseEntries(text)) {
    applyMeta(scan, entry);
    const message = entry.message;
    if (entry.type !== "message" || !message) continue;
    if (message.role === "user") {
      loop = 0;
      turn = newTurn(textOf(message.content));
    }
    noteMessage(scan, message);
    noteCost(turn, message);
    final = noteFinal(final, message, entry.timestamp ?? "", turn);
    const found = reviewsIn(message, scan, entry.timestamp ?? "", loop);
    loop += found.length;
    if (found.length > 0) turn.reviewed = true;
    open = trackReviews(scan, message, found, open);
  }
  addTopLevelReview(scan, final);
  return scan;
}

function trackReviews(scan: SessionScan, message: Message, found: PiReview[], open: PiReview[]): PiReview[] {
  if (found.length === 0) {
    for (const review of open) review.after?.push(...afterEventsOf(message));
    return open;
  }
  scan.reviews.push(...found);
  return found;
}

function addTopLevelReview(scan: SessionScan, final: FinalReply | null): void {
  const topLevel = topLevelReview(scan, final);
  if (topLevel) scan.reviews.push(topLevel);
}

type Turn = { prompt: string; costUsd: number | null; reviewed: boolean };
type FinalReply = { text: string; ts: string; turn: Turn };

const newTurn = (prompt: string): Turn => ({ prompt, costUsd: null, reviewed: false });

function noteCost(turn: Turn, message: Message): void {
  const cost = message.usage?.cost?.total;
  if (message.role === "assistant" && typeof cost === "number") turn.costUsd = (turn.costUsd ?? 0) + cost;
}

function noteFinal(final: FinalReply | null, message: Message, ts: string, turn: Turn): FinalReply | null {
  const text = message.role === "assistant" ? textOf(message.content) : "";
  return text ? { text, ts, turn } : final;
}

function topLevelReview(scan: SessionScan, final: FinalReply | null): PiReview | null {
  if (!final || final.turn.reviewed || !isReview({ prompt: final.turn.prompt, output: final.text })) return null;
  return {
    sessionId: scan.id,
    cwd: scan.cwd,
    toolCallId: TOP_LEVEL_CALL_ID,
    index: 0,
    ts: final.ts,
    task: final.turn.prompt,
    output: final.text,
    model: scan.firstModel,
    provider: scan.firstProvider ?? null,
    costUsd: final.turn.costUsd,
    loop: null,
    after: null,
  };
}

function reviewFrom(
  result: Record<string, unknown>,
  at: { sessionId: string; cwd: string; toolCallId: string; index: number; ts: string; loop: number },
): PiReview | null {
  const output = lastAssistantText(result.messages);
  if (!output) return null;
  const cost = (result.usage as { cost?: unknown } | undefined)?.cost;
  return {
    ...at,
    task: typeof result.task === "string" ? result.task : "",
    output,
    model: typeof result.model === "string" ? result.model : null,
    provider: typeof result.provider === "string" ? result.provider : null,
    costUsd: typeof cost === "number" ? cost : null,
    after: [],
  };
}

function reviewsIn(message: Message, scan: SessionScan, ts: string, loopBefore: number): PiReview[] {
  const results = message.details?.results;
  if (message.role !== "toolResult" || message.toolName !== "subagent" || !Array.isArray(results)) return [];
  const found: PiReview[] = [];
  results.forEach((result, index) => {
    if (!isReviewResult(result)) return;
    const review = reviewFrom(result, {
      sessionId: scan.id,
      cwd: scan.cwd,
      toolCallId: message.toolCallId ?? "",
      index,
      ts,
      loop: loopBefore + found.length + 1,
    });
    if (review) found.push(review);
  });
  return found;
}

export type SessionEvent = { ts: string; text: string; reviewer: boolean };

const isReviewerResult = (message: Message): boolean =>
  message.toolName === "subagent" &&
  Array.isArray(message.details?.results) &&
  message.details.results.some(isReviewResult);

export function sessionEvents(text: string): SessionEvent[] {
  return parseEntries(text)
    .filter((e) => e.type === "message" && e.message?.role === "toolResult")
    .map((e) => ({
      ts: e.timestamp ?? "",
      text: textOf(e.message?.content),
      reviewer: isReviewerResult(e.message as Message),
    }));
}
