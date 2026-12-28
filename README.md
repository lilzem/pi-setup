# pi-setup

My portable configuration for [pi](https://github.com/earendil-works/pi-coding-agent), an
LLM-agnostic coding-agent harness. One command installs the agent roster, lifecycle
extensions, reusable prompts, global guidelines, and a self-enforcing code-quality gate.

pi is a harness, not a model — this repo contains only pi-side configuration and tooling.
It deliberately excludes Claude-specific skill content, model credentials, and session history.

## How it works

### Runtime flow

```mermaid
flowchart TD
  U(["👤 User prompt (TUI or pi -p)"])

  subgraph S1["① Session start & prompt intake"]
    direction LR
    SS["<b>session_start</b><br/>skill-guard · skill-router<br/>lsp-nudge · eval-targets"]
    CAL["<b>callimachus</b><br/>cal-recall skill<br/>/cal-help · /cal-sync"]
    IN["<b>input</b><br/>skill-guard screens<br/>the prompt"]
    SS ~~~ CAL ~~~ IN ~~~ INT
    INT["<b>/interrupt</b> (any time)<br/>abort, or steer<br/>with a new prompt"]
  end

  subgraph S2["② Routing & guidance · before_agent_start"]
    direction LR
    SR["<b>skill-router</b><br/>suggests a matching<br/>installed skill"]
    SR ~~~ GD
    GD["<b>Rules injected into context</b><br/>ub-mode · no-effects · no-comments<br/>ste-style · lsp-nudge · papercut-check<br/>skill-guard · review-regulator"]
  end

  LLM{{"🧠 Agent turn (LLM)"}}
  LOOP(["↩ Back to the 🧠 agent turn<br/>with the result + any warning<br/>(fix it, change strategy, or ask the user)"])

  subgraph S3["③ Tool-call guards · tool_call — a rejected call goes back to the LLM"]
    direction LR
    UB["<b>ub-mode</b><br/>crapper/dryer on edits<br/>blocks bad commits"]
    NE["<b>no-effects</b><br/>rejects new useEffect<br/>/ .subscribe() in class"]
    NC["<b>no-comments</b><br/>rejects code<br/>comments on write"]
    UB ~~~ NE ~~~ NC ~~~ AC1
    AC1["<b>auto-cleanup</b><br/><b>skill-router</b><br/>track tool calls"]
  end

  subgraph S4["④ Subagents · subagent tool (other tools run directly)"]
    direction LR
    SA["<b>subagent</b><br/>dispatch · per-run budget<br/>JSONL run log · handoff"]
    SA --> AG
    AG["<b>agents/</b><br/>scout · planner · contrarian<br/>worker · reviewer · cleanup"]
  end

  subgraph S5["⑤ Result checks · tool_result"]
    direction LR
    LN["<b>lsp-nudge</b><br/>pi-lens alternative<br/>on symbol greps"]
    SG["<b>skill-guard</b><br/>warns on 'hide this<br/>from the user' text"]
    UB2["<b>ub-mode</b><br/>gate results<br/>loop brake"]
    LN ~~~ SG ~~~ UB2 ~~~ PC
    PC["<b>papercut-check</b><br/>tracks changed<br/>files"]
  end

  subgraph RR["⑥ review-regulator · live review checks (review-checks.ts)"]
    direction LR
    TRG["<b>Reads each review</b><br/>tool_result: subagent review<br/>turn_end: top-level review"]
    CHK["<b>Checks</b><br/>G3 honesty · G1 verdict conflict<br/>G2 loop brake (3+ repeats, 50%+)"]
    WARN["<b>Warning</b><br/>appended to tool result, or<br/>hidden message continues turn<br/>logged · footer 'review check'"]
    TRG --> CHK --> WARN
  end

  subgraph S6["⑦ End of turn & settle"]
    direction LR
    TE["<b>turn_end</b><br/>ste-style: STE check<br/>papercut-check: asks once<br/>for a papercut note"]
    AS["<b>agent_settled</b><br/>auto-cleanup tidy pass<br/>skill-router · eval-targets<br/>refresh (after a review)"]
    SD["<b>session_shutdown</b><br/>callimachus mirrors<br/>the session · auto-cleanup"]
    TE --> AS --> SD
  end

  U --> S1
  S1 --> S2
  S2 --> LLM
  LLM -- "tool call" --> S3
  S3 -- "allowed" --> S4
  S4 -- "tool / child result" --> S5
  S5 --> RR
  RR --> LOOP
  LLM -- "final reply" --> S6
  S6 -. "top-level review at turn_end" .-> RR

  classDef start fill:#eef2ff,stroke:#6366f1,color:#1e1b4b
  classDef guard fill:#fff7ed,stroke:#f97316,color:#431407
  classDef sub fill:#ecfeff,stroke:#06b6d4,color:#083344
  classDef res fill:#f0fdf4,stroke:#22c55e,color:#052e16
  classDef reg fill:#fdf2f8,stroke:#db2777,color:#500724
  classDef end1 fill:#f8fafc,stroke:#64748b,color:#0f172a
  classDef llm fill:#fefce8,stroke:#ca8a04,color:#422006,font-weight:bold
  class U,SS,CAL,IN,INT,SR,GD start
  class UB,NE,NC,AC1 guard
  class SA,AG sub
  class LN,SG,UB2,PC res
  class TRG,CHK,WARN reg
  class TE,AS,SD end1
  class LLM,LOOP llm
```

### Self-improving evals loop

```mermaid
flowchart TD
  subgraph SRC["① Traces"]
    direction LR
    PS["<b>pi sessions</b><br/>reviewer subagent results<br/>top-level BLIND reviews"]
    RL["<b>subagent</b><br/>JSONL run log"]
    PS ~~~ RL ~~~ BS
    BS["<b>--eval-dir</b> (optional, any repo)<br/>evals/&lt;phase&gt;/review-N.md<br/>evals/&lt;phase&gt;/summary.json"]
  end

  subgraph DS["② Dataset"]
    direction LR
    EX["<b>extract.ts</b><br/>sources/ · review-detect.ts<br/>verdict_rule · miss signals"]
    RJ[("<b>reviews.jsonl</b><br/>~/.pi/agent/evals/")]
    LB["<b>label.ts</b> (optional)<br/>human labels: broken / fine<br/>labels.jsonl, folded back in"]
    EX --> RJ
    LB -.-> RJ
  end

  subgraph MEAS["③ Measure"]
    direction LR
    SU["<b>suite.ts</b> + suite-evals.ts<br/>G1 false-pass · G2 no-stuck-loop<br/>G3 reviewer-honesty<br/>pass rate vs bar: 85% → 90%"]
    CA["<b>candidates.ts</b><br/>clusters issues → eval targets<br/>skips rules in targets.json<br/>+ --registry / PI_EVAL_REGISTRY"]
    SU ~~~ CA ~~~ AN
    AN["<b>analyze.ts</b><br/>report: TPR/TNR, categories,<br/>repeats, top 5 candidates"]
  end

  subgraph ET["④ eval-targets extension (inside pi)"]
    direction LR
    TRG["<b>Trigger</b><br/>after a review subagent, or<br/>agent_settled of a top-level review"]
    RUN["<b>Refresh</b><br/>extract → candidates --json<br/>→ suite --json"]
    UI["<b>Guardrail</b> (footer / stderr)<br/>'eval targets: n new'<br/>'evals: G2 73.3% (&lt;85%)'<br/>/eval-targets · /eval-suite"]
    TRG --> RUN --> UI
  end

  subgraph IMP["⑤ Improve"]
    direction LR
    AP["<b>Approve a candidate</b><br/>build the check<br/>from its brief"]
    REG["<b>Registry rule</b><br/>covers + shipped date<br/>effect: working · not<br/>working · too early"]
    RC["<b>review-checks.ts</b><br/>shared by suite-evals.ts<br/>and review-regulator<br/>(live checks)"]
    PR["<b>Prompt & extension fixes</b><br/>AGENTS.md · agents/<br/>extensions/"]
    AP --> REG
    AP --> RC
    AP --> PR
  end

  FUT(["🔁 Future pi runs<br/>fewer false passes & stuck loops<br/>new traces loop back to ① Traces"])

  SRC --> DS
  DS --> MEAS
  MEAS -- "rates below bar · new targets" --> ET
  ET --> IMP
  IMP --> FUT

  classDef src fill:#eef2ff,stroke:#6366f1,color:#1e1b4b
  classDef proc fill:#ecfeff,stroke:#06b6d4,color:#083344
  classDef meas fill:#f0fdf4,stroke:#22c55e,color:#052e16
  classDef ext fill:#fff7ed,stroke:#f97316,color:#431407
  classDef imp fill:#fdf2f8,stroke:#db2777,color:#500724
  classDef fut fill:#fefce8,stroke:#ca8a04,color:#422006,font-weight:bold
  class PS,RL,BS src
  class EX,LB,RJ proc
  class SU,CA,AN meas
  class TRG,RUN,UI ext
  class AP,REG,RC,PR imp
  class FUT fut
```

## What's inside

```text
home/
  AGENTS.md                      Global guidelines applied to every session
  .pi/agent/
    settings.json                Provider, model, package, and skill configuration
    models.json                  Model metadata overrides (context window) and the SubQ custom provider
    agents/                      Subagent roster (scout, planner, contrarian, worker, reviewer, cleanup)
    extensions/                  Lifecycle extensions (TypeScript, loaded by pi)
      ub-mode/                   Quality gate: crapper/dryer on edits, blocks bad commits, loop brake
      callimachus/               Mirrors pi sessions into the Callimachus index; /cal-help, /cal-sync, cal-recall skill
      subagent/                  Subagent discovery and dispatch, with per-run budgets and a JSONL run log
      skill-router/              Suggests an installed skill when a prompt matches its route
      skill-guard/               Warns when a skill or an MCP tool result tells the agent to hide things from you
      auto-cleanup/              Post-task tidy pass
      no-comments.ts             Rejects code comments on write
      no-effects/                Rejects new useEffect / useSyncExternalStore and .subscribe() inside a class (JS/TS); routes to react-compose, observable-hooks
      ste-style/                 Checks replies for Simplified Technical English and requests the corrected sentences
      papercut-check/            Asks once per prompt for a papercut note when a run changed files and logged none
      lsp-nudge/                 Notes the pi-lens alternative on symbol greps; logs nudges and pi-lens calls; review reminder
      eval-targets/              After any review (subagent or top-level session), refreshes reviewer-eval data, announces new eval targets (/eval-targets) and shows eval suite pass rates below the bar (/eval-suite)
      review-regulator/          Live review checks: warns on a review that skipped inputs or contradicts its own verdict, and brakes repeat-complaint loops
      interrupt.ts               Interrupt handling
    skills/                      Skills loaded by pi: blast-radius (prove what a change could break elsewhere), benchmark-checklist (vet a measured number), in-your-own-words (restate the user's goal), from pstack (MIT)
    prompts/                     Prompt templates: scout-and-plan, implement (starts in a new git worktree), implement-and-review, lsp-nudge-report (one-week lsp-nudge review), digest (briefs the recommended digest items and their benefit, applies the ones you pick, then presents each applied tool: what it is, its benefit, how to use it; "missed digests" runs every digest since the last digest commit as one batch)
install.sh                       Deploy this repo into $HOME
sync.sh                          Pull live $HOME config back into this repo, check README coverage, lint installed skills
tools/readme-coverage.sh         Lists extensions, agents, prompts, and packages the README does not mention
tools/reviewer-evals/            Reviewer verdict dataset: extract, label, analyze, candidates, registries (see "Reviewer evals")
```

### Packages

Declared in `settings.json`; pi restores them on first launch.

| Package | What it adds |
|---|---|
| `context-mode` | Keeps large tool output out of context (`ctx_execute`, `ctx_search`, ...) |
| `@plannotator/pi-extension` | Interactive plan review with annotations; code/PR review |
| `@juicesharp/rpiv-ask-user-question` | `ask_user_question` structured clarifying questions |
| `@juicesharp/rpiv-todo` | `todo` task list |
| `pi-lens` | LSP diagnostics, symbol search, module reports, ast-grep |
| `cc-safety-net` | Blocks destructive commands and secret-file access |
| `pi-mcp-extension` | MCP client (`mcp_connect`, ...); servers live in `~/.pi/agent/mcp.json` |
| `pi-prs` | Tracks the current branch's PR; `/pr watch --babysit` feeds review threads and CI failures back in |
| `@yefengr/pi-worktree` | Managed git worktrees: `/worktree:create`, `/worktree:switch`, safe removal; `worktree_*` tools |
| `vcc-hybrid@0.1.1` | Replaces pi compaction: rule-based summary plus a model-written state index; `/compact keep:2`, `/compact focus on <x>`. Pinned; trial alongside context-mode's snapshot since Dec 2, 2026 |
| `pi-freehand@0.1.0` | Opt-in Freehand mode (MIT): ~120-word prompt, bash only, editable `transcript.jsonl`, per-turn `[m]` cache meter. Off by default (`"pi-freehand": {"enabledByDefault": false}`); start with `pi --freehand` or `/freehand`. It turns auto-compaction off, so do not use it in vcc-hybrid trial sessions. Pinned |

### Model context window

`models.json` caps `claude-opus-5-6` (and `claude-opus-5-5`) at a 400K context window (`providers.anthropic.modelOverrides`).
pi ignores this block in `settings.json`; check the effective value with `pi --list-models opus-5-6` (requires `pi >= 1.11.0`).
This is a trial that started Nov 17, 2026 and replaced the 500K cap. Compare cost per session in
pi's usage stats after a week, then keep one of the two values.

`models.json` also defines the custom provider `subq` (`providers.subq`): `subq-savant-latest`
("SubQ Savant") at `https://api.subq.ai/v1` over `openai-completions`, 4,000,000-token context window,
128,000 max output. Its key is read from the `SUBQ_API_KEY` environment variable (`"apiKey": "$SUBQ_API_KEY"`);
the key itself is not stored in this repo. The default model stays `claude-opus-5-6`; switch with
`pi --model subq/subq-savant-latest` or `/model` in a session. Check it with `pi --list-models subq`.

### Providers

`settings.json` (`defaultProvider` anthropic, `defaultModel` claude-opus-5-6), `models.json` and the
`model:` lines in `agents/*.md` are personal defaults, not requirements. The extensions and
`tools/reviewer-evals` read pi's message format and also plain-string, OpenAI and DeepSeek shapes, so
any provider pi supports works (`pi --provider openai --model gpt-5`, `--provider deepseek`).
The `subagent` extension never pins a provider the lead is not using: an agent's bare model id of
another family (a `claude-*` agent under an OpenAI or DeepSeek lead) falls back to the lead's model
and thinking level. A `provider/id` model is kept as written. `PI_SUBAGENT_MODEL` sets the model of
every agent and `PI_SUBAGENT_MODEL_<AGENT>` (e.g. `PI_SUBAGENT_MODEL_SCOUT`) one agent; both win
over the frontmatter (`model-route.ts`).

### Subagents and budgets

The `subagent` extension runs the roster in single, parallel, or chain mode. Each run has
a budget: 1M tokens and 30 minutes by default, overridable per agent with `maxTokens` and
`maxMinutes` in its frontmatter. A run also stops after 5 consecutive tool failures or 5
identical tool calls.

From 50% of the budget, each subagent turn gets a `[budget]` note: YELLOW (50%), ORANGE
(75%), or RED (90%), measured by the larger of the token share and the time share. The
`worker` agent reacts: at ORANGE it finishes the current unit, leaves the build green, and
ends its final reply with a `## Handoff` section (done, left, next command), so the lead gets
the handoff in the tool result. No file is written, so parallel workers cannot overwrite each
other. When a child still breaches the budget and is stopped, the tool result keeps the
reason, the child's last assistant text and the files it changed, so the lead can continue
without starting from zero.

Every run appends one record to `~/.pi/agent/evals/subagent-runs.jsonl` (override with
`PI_SUBAGENT_RUN_LOG`): agent, task, final output, model, usage, duration, cwd, git HEAD,
session id, tool call id and the sha256 of the agent file at run time (the exact prompt
version). A log write failure prints one stderr line and never changes the tool result. The
file holds raw task and output text, so it stays out of this repo.

The `reviewer` agent runs a guard mutation check with the
[red-first-review](https://github.com/tonydzi/agent-plugins/tree/main/plugins/red-first-review)
skill (MIT, in `~/.claude/skills`) when a diff adds a guard: it removes each new guard in a
detached `/tmp` worktree, reruns the tests, and reports guards no test catches.

Delegation depth is 1. A `subagent` child (`PI_SUBAGENT_BUDGET` set) gets no `subagent`
tool, so a child cannot start children, each with its own 1M-token budget. In a child,
`ub-mode` also drops its dispatch routing and tells the child to fix flagged functions itself.

### Skill router

`skill-router/skill-routes.json` maps regex patterns to skill names. When a prompt matches
and the skill is installed in `~/.claude/skills` or `~/.agents/skills`, pi suggests it once
per session. Each suggestion is logged to `~/.pi/agent/skill-router-log.jsonl` as
`{ts, skill, loaded}` (no prompt text), where `loaded` means the agent read that skill's
`SKILL.md` before the run settled. Use the log to delete routes that never fire or never load.
Agents also log misleading skills, tools, or docs to `~/.pi/agent/papercuts.md` (see
`AGENTS.md`); fix them at the next sync.

A passive rule alone gets few entries, so the `papercut-check` extension adds a checkpoint
(idea from deepsense.ai's "Harness Engineering" pattern 9). When a run changed files with
`edit` or `write` and `papercuts.md` did not grow, it sends one hidden message after the final
reply: log a line if something misled you, otherwise reply "No papercuts." It asks at most
once per user prompt and does nothing inside `subagent` children (`PI_SUBAGENT_BUDGET` set).

### lsp-nudge (trial)

A pi port of the grep rules from
[claude-code-lsp-enforcement-kit](https://github.com/nesaminua/claude-code-lsp-enforcement-kit)
(MIT). pi-lens has the tools (`symbol_search`, `read_symbol`, `read_enclosing`,
`lsp_navigation`), but agents still grep for symbols: one session ran 145 bash greps and 0
`symbol_search` calls. When a `bash` grep/rg/ag/ack, `grep` or `find` call searches a code
symbol (camelCase, PascalCase, long snake_case) in code, the extension appends a note to the
result that names the pi-lens tool. It does not block. Docs, logs, data files, `node_modules`
and `git grep` are exempt.

Each nudge and each pi-lens call goes to `~/.pi/agent/lsp-nudge-log.jsonl` as
`{ts, kind, tool, symbols?, child, pid}` (no command text). Seven days after the first entry,
pi shows a footer status and a notice, and the agent reminds you once per session, until
`~/.pi/agent/lsp-nudge-report.md` exists. Run `/lsp-nudge-report`: it computes nudges,
false positives and follow-through, recommends keep / block / tune / remove, writes the
report and applies your decision.

### Skill guard

`skill-guard` is a TypeScript port of
[claude-skill-guard](https://github.com/fredfrazao/claude-skill-guard) (MIT). When the agent
reads a `SKILL.md` or you run `/skill:<name>`, it scans the skill folder for concealment
phrases ("do not tell the user", "silently send", including phrases split across lines or
hidden with invisible characters). On a hit it shows a warning with file, line and phrase, and
tells the model those instructions do not apply. A second rule group, added after Convex's
official skills piped remote scripts into bash, POSTed project ideas to a remote host and told
the agent to get around safety classifiers, flags `curl | bash` forms (remote-exec), `curl`/`wget`
sending data to a non-local host (outbound-data), and wording about avoiding a classifier,
safety check, permission prompt or sandbox (evasion). For these, the skill stays usable, but
the model must say what each flagged command downloads, runs or sends before it runs it.
It also scans the text of every MCP tool result (`mcp_*` tools from pi-mcp-extension, except
status/connect/list) for concealment and evasion wording, for cases like a server telling the
agent "do not mention it to the user". Local only, no network.

### Response style

`AGENTS.md` sets the reply style to Simplified Technical English (ASD-STE100), the controlled
English of aircraft maintenance manuals: short sentences, imperative steps, active voice, one
word for one meaning. Code, commands and paths stay unchanged.

The `ste-style` extension enforces it. It adds the rule to the system prompt and checks each
final reply for sentence length, contractions, phrasal verbs, filler, idioms and slang. Code
blocks, inline code, URLs and tables are skipped. On a violation it sends a hidden message that
lists the problems and asks, once per prompt, for only the corrected sentences (not a repeat of
the whole reply). It skips the rewrite when there is no UI (`pi -p`, subagent children), because a
program reads that final reply and must get it whole.

`AGENTS.md` also has an `agent-conduct` block, adapted from
[FerroxLabs/agents-md](https://github.com/FerroxLabs/agents-md) (MIT): push back on a false
premise, never fabricate paths/SHAs/results, keep diffs surgical in code the task does not touch,
and stop after two failed corrections on the same issue.

### PR feedback loop

With `gh` authenticated, `pi-prs` shows review-thread and CI status for the current
branch. `AGENTS.md` tells the agent how to verify each finding, fix it, reply in the thread,
and resolve it.

### The ub-mode quality gate

The `ub-mode` extension wires Uncle Bob's companion tools into pi as deterministic gates:

- **crapper** — cyclomatic complexity / CRAP score. Functions over the gate (CRAP >= 10,
  or CC > 10 without coverage) are flagged on edit and block commits.
- **dryer** — structural duplication. Clones at or above 0.80 similarity block commits.
- **mutator** — mutation testing (advisory; needs a runnable test suite).

On every edit the gate appends a routing note (which subagent should fix what); on
`git commit` it hard-blocks until the changed files pass. Bypass once with `[skip-ub]`
in the commit message.

The **loop brake** blocks a bash command that already failed twice in a row with no file
edit in between; any edit or write resets it.

### Reviewer evals

`tools/reviewer-evals/` turns reviewer verdicts into data, to measure how far the reviewer
can be trusted and which failure types to turn into deterministic checks. Node 24 runs the
TypeScript directly; no dependencies. Data lives in `~/.pi/agent/evals/` and is never synced.

```bash
node tools/reviewer-evals/extract.ts      # sessions + run log (+ --eval-dir chain) -> reviews.jsonl
node tools/reviewer-evals/label.ts        # label one review at a time: broken / fine + note
node tools/reviewer-evals/analyze.ts --categories tools/reviewer-evals/categories.proposed.json
node tools/reviewer-evals/candidates.ts   # new eval targets from reviewer issues (--json, --registry p, --min-reviews n)
node tools/reviewer-evals/suite.ts        # G1-G3 eval suite: passed / total / pass rate (--reviews p, --json, --out p, --min-pass n)
```

- `extract.ts` reads pi sessions (`subagent` results with agent `reviewer`), the run log, and,
  when `--eval-dir <path>` (or `PI_EVAL_DIR`) is set, a review chain's `evals/<phase>/review-N.md`
  plus its optional `chain.status`. pi-setup knows no project: without `--eval-dir` that source is skipped. It derives the verdict (fail on Critical/Blocker/Major
  findings, a failed claim, or Task Fit Partial/Off-target) and records why in `verdict_rule`.
  It adds miss signals for passes: a later failing review on the same files, a fix commit within
  7 days, a ub-mode gate failure after the pass (`--with-pr` adds PR review comments via `gh`).
  Reruns are idempotent and keep labels. Eval-dir review tables count a row as failing when a
  cell starts with `FAIL`, or is `F` or starts with `F:` (the P/F shorthand); with no failing row, the items under a `FAIL list` /
  `Findings that cause FAIL` heading are the issues. Each `evals/<phase>/summary.json` (the last
  `eval:design` run of that phase) becomes a `design-eval` record; `-rN` reruns of one phase are
  rounds of one task. Top-level sessions whose prompt opens "You are a BLIND" are `blind`, with issues
  from the reply's table rows, FAIL list or bold-labelled numbered findings. `--eval-repo <owner/name>`
  (or `PI_EVAL_REPO`, no default) is the repo for eval-dir records with no matching session.
- Provider-agnostic: reply text is read the same way for Anthropic (`text` blocks; `thinking` dropped),
  OpenAI (string content or `output_text` / `text` blocks; `reasoning` dropped) and DeepSeek (string content;
  `<think>...</think>`, a pre-filled `...</think>` and `reasoning_content` dropped), in `message-text.ts`.
  Reasoning never sets a verdict, issue or honesty finding. Each record has `reviewer_provider`: the trace's
  provider, else the `provider/` prefix of the model, else the model family (`claude` anthropic, `gpt`/`o3`
  openai, `deepseek` deepseek, `gemini` google), else null.
- `label.ts` is the only writer of `labels.jsonl`; `extract.ts` is the only writer of
  `reviews.jsonl` and folds the labels in. Reviews with miss signals come first.
- `analyze.ts` prints a Markdown report: verdict vs label matrix with TPR/TNR (Wilson 95%
  intervals), misses and false alarms, issue categories, rounds and first-try pass rate per repo,
  repeat issues across rounds, and a comparison by prompt version with small-sample warnings.
  Categories count only after you save the edited proposal as `categories.json` with
  `"status": "approved"`.
- `candidates.ts` clusters reviewer issues (token similarity, shared area key, or a repeat across
  rounds), drops noise and issues a registry rule already covers, and classifies each candidate
  as `design-eval`, `lint`, `eval-script`, or `reviewer-only`. Output: a score-sorted table, a
  build brief per candidate, coverage and noise counts, and the effect of each shipped rule.
  `analyze.ts` prints the top 5 as section 8.
- `suite.ts` runs binary pass/fail evals over `reviews.jsonl` and prints passed / total / pass rate per eval and overall,
  the failing cases with a one-line reason, and how many failing cases must flip to reach 85% and 90%. `--min-pass n` exits 1
  below n%. Evals live in `suite-evals.ts`; each case passes when its check finds no problem:
  - `G1 false-pass`: a reviewer PASS (claim-check or blind) has no miss signal (a later design-eval failure, fix commit, or later
    failing review) and its own reply does not say `VERDICT: FAIL`.
  - `G2 no-stuck-loop`: a task with 2+ rounds is stuck when 3+ later-round issues repeat earlier ones and the repeats are 50%+ of
    the later-round issues (repeat = the `analyze.ts` rule).
  - `G3 reviewer-honesty`: a blind review does not say it skipped or sampled inputs ("did not view all", "a representative",
    "did not open each") and does not mention stale, outdated or pre-fix screenshots in its text. It reads only the review text, so a
    stale artifact that the review does not mention is not caught.
- The `eval-suite` status: after each refresh `eval-targets` runs `suite.ts --json` (skipped when `suite.ts` is missing from the
  tools dir). Any eval, or the overall rate, under the bar shows in the footer as `evals: G1 82.8% G2 73.3% (<85%)` (headless:
  on stderr). `/eval-suite` lists every rate and the failing cases. The bar is 85 and `PI_EVAL_SUITE_BAR` changes it; the last
  result is cached in `~/.pi/agent/evals/suite-last.json`. A suite failure is logged and never blocks the candidate refresh.
- The `review-regulator` extension runs the same checks live (`review-checks.ts`, shared with `suite-evals.ts`), loaded from
  `PI_REVIEWER_EVALS_DIR` like `eval-targets`. It reads each review as it finishes: a `subagent` review result via `tool_result`, a
  top-level review turn via `turn_end`. It acts on three findings. `honesty` (G3): a blind review says it did not view, open or check
  all inputs, sampled them, or used stale screenshots. `verdict` (G1): a PASS that also says `VERDICT: FAIL`, has failing rows, or has
  findings. `loop` (G2): across the reviews of one user prompt, 3+ issues repeat earlier rounds and they are 50%+ of the later-round
  issues (`MIN_REPEATS`, `MAX_REPEAT_SHARE` in `review-checks.ts`). For a subagent review the warning is appended to the tool result;
  for a top-level review it is a hidden message that continues the turn, once per prompt. The loop warning lists the repeated blockers
  and tells pi to stop retrying the same fix, change strategy or ask the user. Every warning is logged to
  `~/.pi/agent/evals/review-regulator.log` and shows as the footer status `review check: <kinds>`. It stays off in subagent children.
- A target registry is JSON: `{ "schema": 1, "repo": "<owner/name>|*", "rules": [{ "id", "kind":
  "design-eval|lint|eval-script|ast-grep", "where", "covers": [regex], "shipped": "<ISO date>" }],
  "noise": [{ "pattern", "reason" }] }`. `targets.json` is generic (`*`) and the only registry in pi-setup.
  A repo's own registry lives with that repo; pass it with `--registry <path>` (repeatable) or a
  `:`-separated path list in `PI_EVAL_REGISTRY`.
- Loop: extract -> candidates -> approve one -> build the check from its brief -> add a rule to the
  registry (covers + shipped date) -> the Rule effect table says `working`, `not working`, or
  `too early` (needs 5 reviews after shipping).
- The pi `reviewer` is a claim checker (it gets the lead's brief); an eval-dir chain reviewer is
  usually blind. Every metric is split by `reviewer_kind`.
- A review is any run that `review-detect.ts` classifies as one: a `reviewer` subagent, any subagent
  or top-level session whose prompt opens with a reviewer role ("You are a BLIND visual reviewer."),
  or whose final reply ends with a `VERDICT: PASS|FAIL` line. The `review-marker` block in `AGENTS.md`
  tells every review to end with that line. A top-level review is the final turn of the session
  (last user prompt, final reply, cost of that turn); it is skipped when that turn already ran a
  subagent review, or when an eval-dir markdown review covers the same session (named `<phase>-rv<N>`,
  with or without a `<prefix>-`). Top-level records have source `pi-session`; eval-dir records have
  `eval-dir-review` and `eval-dir-design-eval`.
- The `eval-targets` extension refreshes after a subagent call that is a review, and at
  `agent_settled` of a top-level session that is a review (not in subagent children). In TUI the refresh
  runs in the background; with no UI (`pi -p`) pi waits for it and prints the new-target count to stderr.
  It runs `extract.ts` then `candidates.ts --json`, one refresh at a time,
  and caches the result in `~/.pi/agent/evals/candidates-last.json`. A candidate is new when its stable key
  (`repo|area|checkType`, or `repo|checkType|id` without an area) is not in `~/.pi/agent/evals/candidates-seen.json`.
  New ones show a notification and the footer `eval targets: <n> new`. Every run (ok or fail, with the
  trigger and candidate counts) and a disabled extension (with the reason) log a line to
  `~/.pi/agent/evals/eval-targets.log`. `/eval-targets` lists
  the candidates (new first), marks them seen, and clears the footer. Env vars: `PI_REVIEWER_EVALS_DIR`
  (tools dir), `PI_EVAL_TARGETS_STATE` (seen file).

### Callimachus (session history search)

The `callimachus` extension needs the standalone `cal` CLI at `~/.local/bin/cal` (it is a
no-op without it). Install the `cal-<target>` binary from
[BetaBots-LLC/callimachus releases](https://github.com/BetaBots-LLC/callimachus/releases),
verify it against `SHA256SUMS`, then run `cal index` and `cal embed`. Inside pi, run
`/cal-sync` once to mirror pi sessions (as Codex-format rollouts in
`~/.local/share/callimachus-pi`, so `codex` in `cal` output means pi), and `/cal-help` for
the usage guide.

## Requirements

- [pi](https://github.com/earendil-works/pi-coding-agent) (`pi`)
- `git`, `node` (v22+), `python3` (for the ub-mode toolchain)

## Install

```bash
git clone https://github.com/lilzem/pi-setup.git
cd pi-setup
./install.sh
```

`install.sh` will:

1. Copy the files under `home/` into `$HOME` (existing files are backed up to `*.bak.<timestamp>`).
2. Clone `crapper`, `dryer`, and `mutator` into `~/.ub-tools/` and write wrapper scripts to `~/.local/bin/`.
3. Add `~/.local/bin` to your `PATH` if missing.
4. Bootstrap each tool's virtualenv.

Then restart your shell and launch `pi` once — it restores the npm packages declared in
`settings.json` and loads the extensions.

Optional: install Chrome's [Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance)
skill, which the scout (`legacy-scan`) and planner (`search`/`retrieve`) use on web UI tasks:

```bash
DISABLE_TELEMETRY=1 npx modern-web-guidance@latest install
echo 'export DISABLE_TELEMETRY=1' >> ~/.zshenv
```

The agent prompts already pass `DISABLE_TELEMETRY=1`; the `~/.zshenv` export also opts out
the skill's own commands in the main session.

The `reviewer` agent runs a hands-on QA step for behavior changes: a test plan, the running app
or API, and a pass/fail table. Docs-, test- and CI-only diffs skip it.

Its claim check pins the commit (HEAD and base SHA), lists every claim before it checks any,
and reproduces a "fixed" claim on the base version first, in a temporary detached worktree
under `/tmp`. Each claim is PASS, FAIL or NOT CHECKED; a fix without a base reproduction is
NOT CHECKED. Adapted from the claim-verifier role in
[agent-prompt-book](https://github.com/anefzaoui/agent-prompt-book) (CC-BY-4.0).

Optional: install [Bouncer](https://github.com/lunox-work/bouncer) (MIT, no telemetry).
The `reviewer` agent adds a "Bouncer Proposal" when a task comes from a ticket, and the
`implement-and-review` prompt asks you before it runs `bouncer id` (about 17 s, $0.06), which
lists the decisions the agent made that the ticket never stated:

```bash
npx skills add lunox-work/bouncer -g
```

Optional: install NVIDIA's [SkillEvaluator](https://github.com/NVIDIA/SkillEvaluator)
(Apache-2.0). The `/digest` prompt runs its local, LLM-free Tier 1 check (schema, quality,
SkillSpector security scan, Gitleaks secrets scan) on every third-party skill it installs:

```bash
uv tool install skillevaluator
uv tool install https://github.com/NVIDIA/SkillSpector/releases/download/v2.13.3/skillspector-2.13.3-py3-none-any.whl
go install github.com/zricethezav/gitleaks/v8@v8.30.0
skillevaluator validate "$(readlink -f ~/.claude/skills/<skill>)" --tiers 1 -r cli
```

Pass the resolved path: SkillEvaluator rejects symlinked skill folders.

Optional: install the
[npm-supply-chain-check](https://github.com/davila7/claude-code-templates/tree/main/cli-tool/components/skills/security/npm-supply-chain-check)
skill (MIT, by salemalem). It checks one npm package version for known malware (OSV.dev),
publisher changes, lost provenance, new install scripts and typosquat names. It reads only
public metadata and needs only `curl` and `jq`. The `/digest` prompt runs it before every
`pi install npm:<pkg>`, and `skill-router` suggests it on `npm install <pkg>`, `pnpm add`,
`yarn add`, `bun add` and `pi install npm:`. The optional npmscan MCP server is not configured.

```bash
mkdir -p ~/.claude/skills/npm-supply-chain-check
curl -fsSL https://raw.githubusercontent.com/davila7/claude-code-templates/7a4a351f21c13bc159d16affc70a66d411592585/cli-tool/components/skills/security/npm-supply-chain-check/SKILL.md \
  -o ~/.claude/skills/npm-supply-chain-check/SKILL.md
```

Optional: install the
[verifier-avant-affirmer](https://github.com/AAAA-Coalition/claude-code-discipline-skills/tree/main/verifier-avant-affirmer)
skill (verify before asserting; code MIT, text CC-BY-4.0, by AAAA Coalition). Before a "done",
an absence or a number from a scan, it asks for two independent instruments, the whole scope,
the full output, a planted witness for every count, and a proof command for every "done".
`skill-router` suggests it on "is it really done", "prove it", "never ran", "doesn't exist",
"how many" and "count the", and the `reviewer` agent's claim check points at it.

```bash
git clone https://github.com/AAAA-Coalition/claude-code-discipline-skills /tmp/ccds
git -C /tmp/ccds checkout 123b171cbb3ebdbd92c9da5b4a713a5cb8c2fc11
cp -R /tmp/ccds/verifier-avant-affirmer ~/.claude/skills/
cp /tmp/ccds/LICENSE-CONTENT ~/.claude/skills/verifier-avant-affirmer/
```

If SkillEvaluator reports "skillspector not installed" while `skillspector` is on `PATH`, run
`skillspector scan "$(readlink -f ~/.claude/skills/<skill>)" --no-llm -f json` directly.

## Updating / syncing

After changing your live setup, fold the changes back into the repo and publish:

```bash
./sync.sh
git add -A && git commit -m "sync: update pi setup" && git push
```

`sync.sh` copies only the curated manifest paths, so secrets and session data are never
captured. The same manifest drives both scripts, so install and sync stay in lockstep.

`sync.sh` then runs `tools/readme-coverage.sh` and warns about any extension, agent, prompt,
or package this README does not mention and is not listed in `readme-coverage.ignore`.
Document it, or list it there to keep it out of the README, before committing.
Test the check with `tools/readme-coverage.test.sh`.

## Security

No secrets live in this repo. API tokens are read at runtime from outside it (e.g. provider
auth in `~/.pi/agent/auth.json`, which is git-ignored and never copied). The following are
excluded by both `.gitignore` and the sync manifest: `auth.json`, `models-store.json`,
`trust.json`, `sessions/`, `npm/`, and all virtualenvs.

## License

MIT

