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
  totalCostUsd: number | null;
  reviews: PiReview[];
};

type Item = { type?: string; text?: string; name?: string; arguments?: Record<string, unknown> };
type Message = {
  role?: string;
  content?: unknown;
  model?: string;
  toolName?: string;
  toolCallId?: string;
  details?: { results?: Array<Record<string, unknown>> };
  usage?: { cost?: { total?: number } };
};
type Entry = { type?: string; id?: string; cwd?: string; timestamp?: string; name?: string; message?: Message };

const EDIT_TOOLS = new Set(["edit", "write"]);

const items = (content: unknown): Item[] => (Array.isArray(content) ? (content as Item[]) : []);

const textOf = (content: unknown): string =>
  items(content)
    .filter((i) => i.type === "text" && typeof i.text === "string")
    .map((i) => i.text)
    .join("");

function lastAssistantText(messages: unknown): string {
  const list = Array.isArray(messages) ? (messages as Message[]) : [];
  const last = [...list].reverse().find((m) => m.role === "assistant");
  return last ? textOf(last.content) : "";
}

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
  const cost = message.usage?.cost?.total;
  if (typeof cost === "number") scan.totalCostUsd = (scan.totalCostUsd ?? 0) + cost;
}

export function scanSession(text: string): SessionScan {
  const scan = emptyScan();
  let loop = 0;
  let open: PiReview[] = [];
  for (const entry of parseEntries(text)) {
    applyMeta(scan, entry);
    const message = entry.message;
    if (entry.type !== "message" || !message) continue;
    if (message.role === "user") loop = 0;
    noteMessage(scan, message);
    const found = reviewsIn(message, scan, entry.timestamp ?? "", loop);
    if (found.length === 0) {
      for (const review of open) review.after?.push(...afterEventsOf(message));
      continue;
    }
    loop += found.length;
    scan.reviews.push(...found);
    open = found;
  }
  return scan;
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
    costUsd: typeof cost === "number" ? cost : null,
    after: [],
  };
}

function reviewsIn(message: Message, scan: SessionScan, ts: string, loopBefore: number): PiReview[] {
  const results = message.details?.results;
  if (message.role !== "toolResult" || message.toolName !== "subagent" || !Array.isArray(results)) return [];
  const found: PiReview[] = [];
  results.forEach((result, index) => {
    if (result.agent !== "reviewer") return;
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
  message.details.results.some((r) => r.agent === "reviewer");

export function sessionEvents(text: string): SessionEvent[] {
  return parseEntries(text)
    .filter((e) => e.type === "message" && e.message?.role === "toolResult")
    .map((e) => ({
      ts: e.timestamp ?? "",
      text: textOf(e.message?.content),
      reviewer: isReviewerResult(e.message as Message),
    }));
}
