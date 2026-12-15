export type RunLogEntry = {
  sessionId: string;
  toolCallId: string;
  index: number;
  agentSha256: string | null;
  gitHead: string | null;
  durationMs: number | null;
  ts: string | null;
  output: string;
  cwd: string | null;
  task: string;
  model: string | null;
  costUsd: number | null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

export const runLogKey = (e: Pick<RunLogEntry, "sessionId" | "toolCallId" | "index">) =>
  `${e.sessionId}|${e.toolCallId}|${e.index}`;

function toEntry(raw: Record<string, unknown>): RunLogEntry | null {
  if (raw.agent !== "reviewer" || !str(raw.sessionId) || !str(raw.toolCallId)) return null;
  const usage = raw.usage as { cost?: unknown } | undefined;
  return {
    sessionId: raw.sessionId as string,
    toolCallId: raw.toolCallId as string,
    index: num(raw.index) ?? 0,
    agentSha256: str(raw.agentSha256),
    gitHead: str(raw.gitHead),
    durationMs: num(raw.durationMs),
    ts: str(raw.ts),
    output: str(raw.output) ?? "",
    cwd: str(raw.cwd),
    task: str(raw.task) ?? "",
    model: str(raw.model),
    costUsd: num(usage?.cost),
  };
}

export type RunLogScan = { entries: RunLogEntry[]; unparsable: number };

export function parseRunLog(text: string): RunLogScan {
  const entries: RunLogEntry[] = [];
  let unparsable = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = toEntry(JSON.parse(line));
      if (entry) entries.push(entry);
    } catch {
      unparsable += 1;
    }
  }
  return { entries, unparsable };
}
