---
description: Create and process the one-week lsp-nudge report, decide keep / block / tune / remove, sync ~/pi-setup
---
Create and process the lsp-nudge review. The log is `~/.pi/agent/lsp-nudge-log.jsonl`. Each line is `{ts, kind: "nudge"|"lens", tool, symbols?, child, pid}`. A "nudge" is a grep/rg/find call on a code symbol that got the pi-lens note. A "lens" is a call to `symbol_search`, `read_symbol`, `read_enclosing`, `module_report` or `lsp_navigation`.

## 1. Compute the numbers
Use `ctx_execute` (python) on the log and print only these figures:
- Period: first and last `ts`, days covered, number of processes (`pid`), main vs child.
- Nudges: total, per day, per tool (`bash`/`grep`/`find`), main vs child.
- Top 15 nudged symbols with counts.
- Lens calls: total, per tool, main vs child.
- Follow-through: the share of nudges where the same `pid` made a lens call within its next 3 log entries and within 5 minutes. Give main and child separately.
- Baseline: lens calls per process before the first nudge of that process vs after it.
Plant a witness before you trust a count: copy the log to `/tmp`, append one known nudge plus a lens call 1 minute later with a new `pid`, and confirm the script counts it as followed. Run the final numbers on the real log.

## 2. Check the false positives
From the top symbols, mark each one as a real code symbol or a false positive (a word, a product name, a log key). Give the false-positive share.

## 3. Brief
Reply with a short brief and end the turn:
- The figures from step 1 and step 2, with the scope stated (which days, which sessions).
- What the numbers do not prove: the log has no token counts, so a saving is an estimate.
- A recommendation, one of:
  - **Keep warn mode**: follow-through is useful and false positives are low.
  - **Block**: follow-through is high and false positives are below 10%. In the `tool_call` event, return `{ block: true, reason: <note> }` for nudged calls.
  - **Tune**: false positives are high. Add the false-positive patterns to `NOT_SYMBOLS` in `detect.ts`, then review again in one week.
  - **Remove**: follow-through is near 0 and the note is noise.

## 4. Decide and apply
After I reply, call `ask_user_question` once with the four options, your recommendation first and marked "(Recommended)". Then:
1. Write the report to `~/.pi/agent/lsp-nudge-report.md`: date, figures, false positives, decision and reason. This file stops the review reminder.
2. Apply the decision in `~/.pi/agent/extensions/lsp-nudge/` with a failing test first (ub-mode). For "Tune", delete the report file after you write it, and move the log to `~/.pi/agent/lsp-nudge-log.<date>.jsonl`, so a new one-week period starts and the reminder comes back. For "Remove", move the extension folder out of `~/.pi/agent/extensions`.
3. Update the lsp-nudge section of `~/pi-setup/README.md`, run `~/pi-setup/sync.sh`, then commit with the figures as proof, and push.
4. Tell me to run `/reload`.
