import { budgetedTokens, DEFAULT_MAX_MINUTES, DEFAULT_MAX_TOKENS, type BudgetLimits } from "./budget.ts";

export const BUDGET_ENV = "PI_SUBAGENT_BUDGET";

interface RunBudget {
  maxTokens: number;
  maxMinutes: number;
  startMs: number;
}

interface ContextMessage {
  role: string;
  usage?: { input?: number; output?: number; cacheWrite?: number };
}

const HANDOFF = "End it with a `## Handoff` section: what is done, what is left, and the next command to run.";

const BANDS = [
  { name: "RED", from: 0.9, advice: `Stop new work. Leave the build green and send your final reply now. ${HANDOFF}` },
  { name: "ORANGE", from: 0.75, advice: `Finish the current unit only, leave the build green, then send your final reply. ${HANDOFF}` },
  { name: "YELLOW", from: 0.5, advice: "Prefer the smallest path to a finished, verifiable unit." },
] as const;

export function budgetEnvFor(limits: BudgetLimits, startMs: number): string {
  const budget: RunBudget = {
    maxTokens: limits.maxTokens ?? DEFAULT_MAX_TOKENS,
    maxMinutes: limits.maxMinutes ?? DEFAULT_MAX_MINUTES,
    startMs,
  };
  return JSON.stringify(budget);
}

function parseRunBudget(raw: string | undefined): RunBudget | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    const valid = [value?.maxTokens, value?.maxMinutes, value?.startMs].every((n) => Number.isFinite(n));
    return valid ? value : null;
  } catch {
    return null;
  }
}

function tokensUsed(messages: readonly ContextMessage[]): number {
  return messages.reduce((sum, m) => {
    if (m.role !== "assistant" || !m.usage) return sum;
    return sum + budgetedTokens({ input: m.usage.input || 0, output: m.usage.output || 0, cacheWrite: m.usage.cacheWrite || 0 });
  }, 0);
}

function budgetNote(budget: RunBudget, tokens: number, nowMs: number): string | null {
  const minutes = Math.floor((nowMs - budget.startMs) / 60_000);
  const share = Math.max(tokens / budget.maxTokens, minutes / budget.maxMinutes);
  const band = BANDS.find((b) => share >= b.from);
  if (!band) return null;
  const percent = Math.round(share * 100);
  return `[budget] ${band.name}: ${percent}% used (${tokens}/${budget.maxTokens} tokens, ${minutes}/${budget.maxMinutes} min). ${band.advice}`;
}

export function withBudgetNote<M extends ContextMessage>(messages: M[], rawBudget: string | undefined, nowMs: number): (M | ContextMessage)[] | null {
  const budget = parseRunBudget(rawBudget);
  if (!budget) return null;
  const note = budgetNote(budget, tokensUsed(messages), nowMs);
  if (!note) return null;
  return [...messages, { role: "user", content: [{ type: "text", text: note }], timestamp: nowMs }];
}
