const GATE_RULES = [
  "== ub-mode auto-gate (ACTIVE) ==",
  "Quality gates run automatically on edits and are HARD-ENFORCED at git commit.",
];

const DISPATCH_TREE = [
  ...GATE_RULES,
  "Use this routing; prefer dispatching the named pi subagent.",
  "",
  "TASK START",
  "- Unfamiliar area, or more than one unknown file -> dispatch `scout` for recon, then `planner` for a plan.",
  "- Clear, local change -> proceed inline with the smallest edit (Laziness Protocol).",
  "",
  "AFTER EDITS (gate notes are appended to your edit results when a function fails)",
  "- crapper flags a function (CRAP >= 10, or CC > 10 when coverage is absent) -> dispatch `worker` to split or test it, then `reviewer` to confirm.",
  "- dryer flags duplication (>= 0.8) -> dispatch `worker` to dedupe so one decision lives in one place.",
  "- Only lint, format, unused-import, or stray-debug noise -> dispatch `cleanup`.",
  "- Behavior unclear or a bug -> reproduce first, dispatch `scout` to trace, then fix the root cause (never a crash-hiding guard).",
  "",
  "BEFORE COMMIT (enforced; the commit is BLOCKED on failure)",
  "- Gates run on changed source files. Resolve every flagged function and duplicate, then commit.",
  "- If a test suite exists -> run `mutator --changed`: cover the uncovered, kill survivors; `cleanup` deletes dead code.",
  "- Commit often in small ordered commits; the message says why and how you proved it.",
  "- Bypass once (rare): include [skip-ub] in the commit message.",
].join("\n");

const CHILD_RULES = [
  ...GATE_RULES,
  "You run as a subagent and cannot delegate. When a gate note flags a function in code you changed, split or test it yourself.",
  "Flags on code you did not change: report them in your final reply and leave them.",
].join("\n");

export type Routing = { systemPrompt: string; crapHint: string; dedupeHint: string };

export function routingFor(env: Record<string, string | undefined>): Routing {
  if (env.PI_SUBAGENT_BUDGET) {
    return { systemPrompt: CHILD_RULES, crapHint: "split or test it yourself", dedupeHint: "dedupe it yourself" };
  }
  return { systemPrompt: DISPATCH_TREE, crapHint: "dispatch `worker` to split/test; then `reviewer`", dedupeHint: "dispatch `worker` to dedupe" };
}
