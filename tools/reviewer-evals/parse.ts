import { reviewMarker } from "./review-detect.ts";
export type Verdict = "pass" | "fail";

export type ReviewParse = {
  verdict: Verdict;
  verdictRule: string[];
  issues: string[];
  files: string[];
  headSha: string | null;
  baseSha: string | null;
};

type Section = { title: string; lines: string[] };

const HEADING = /^#{1,6}\s+(.*?)\s*$/;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/;
const NONE = /^(none|nothing)( found)?\.?$|^n\/a\.?$|^no (critical )?(issues?|findings?)( found)?\.?$|^[—-]$/i;
const LEADING_NONE = /^(none|nothing|no (critical |major |blocking )?(issues|findings|problems|defects))(\s+(found|confirmed|identified|detected))?(\s+\w+ly)?\s*([.!:;\u2014\u2013-]|$)/i;
const CRITICAL_TITLE = /^(critical|blockers?|blocking|major)\b/i;
const STATUS = /(?:^|[^A-Za-z])(PASS|FAIL|NOT CHECKED)(?![A-Za-z])/;
const SHA_PAIR = /HEAD\s+`?([0-9a-f]{7,40})`?\s+vs\s+base\s+`?([0-9a-f]{7,40})`?/i;

const stripMarkup = (s: string) => s.replace(/[*_`]/g, "").trim();

function splitSections(text: string): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const line of text.split("\n")) {
    const heading = HEADING.exec(line);
    if (heading) {
      current = { title: heading[1], lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return sections;
}

function bullets(section: Section): string[] {
  const found: string[] = [];
  for (const line of section.lines) {
    const match = BULLET.exec(line);
    if (match) found.push(match[1].trim());
  }
  return found;
}

const realBullets = (section: Section) => bullets(section).filter((b) => !NONE.test(stripMarkup(b)));

function claimFailLines(sections: Section[]): string[] {
  const fails: string[] = [];
  for (const section of sections.filter((s) => /^claim check/i.test(s.title))) {
    for (const line of section.lines) {
      const cleaned = stripMarkup(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""));
      if (STATUS.exec(cleaned)?.[1] === "FAIL") fails.push(cleaned);
    }
  }
  return fails;
}

function taskFitRule(sections: Section[]): string | null {
  const section = sections.find((s) => /^task fit/i.test(s.title));
  if (!section) return null;
  const inline = /^task fit\s*[:\-–—]\s*(.+)$/i.exec(section.title);
  const body = section.lines.map((l) => stripMarkup(l.replace(BULLET, "$1"))).find(Boolean) ?? "";
  const value = (inline ? inline[1] : body).toLowerCase();
  if (value.startsWith("partial")) return "task-fit:partial";
  if (/^off[- ]target/.test(value)) return "task-fit:off-target";
  return null;
}

function reviewedFiles(sections: Section[]): string[] {
  const section = sections.find((s) => /^files reviewed/i.test(s.title));
  if (!section) return [];
  return bullets(section).map((b) => /`([^`]+)`/.exec(b)?.[1] ?? b.split(/\s+\(/)[0].trim());
}

const TOP_LEVEL_BULLET = /^(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/;
const SUB_HEADING = /^###\s+(.*?)\s*$/;

const ANY_HEADING_LEVEL = /^(#{1,6})\s+(.*?)\s*$/;

type Body = { word: string; level: number; lines: string[] };

function openBody(heading: RegExpExecArray, active: Body | null): Body | null {
  const level = heading[1].length;
  const word = CRITICAL_TITLE.exec(heading[2])?.[1].toLowerCase();
  if (!word) return null;
  if (level === 2 || (level === 3 && !active)) return { word, level, lines: [] };
  return null;
}

const closes = (heading: RegExpExecArray, active: Body | null) => active !== null && heading[1].length <= active.level;

function criticalBodies(text: string): Body[] {
  const bodies: Body[] = [];
  let active: Body | null = null;
  for (const line of text.split("\n")) {
    const heading = ANY_HEADING_LEVEL.exec(line);
    if (heading && closes(heading, active)) active = null;
    const opened: Body | null = heading ? openBody(heading, active) : null;
    if (opened) {
      bodies.push(opened);
      active = opened;
    } else {
      active?.lines.push(line);
    }
  }
  return bodies;
}

function splitFindings(lines: string[]): string[] {
  const findings: string[] = [];
  let underSubHeading = false;
  let continuing = false;
  for (const line of lines) {
    const sub = SUB_HEADING.exec(line);
    if (sub) {
      findings.push(sub[1]);
      underSubHeading = true;
    } else if (underSubHeading) {
      continue;
    } else if (!line.trim()) {
      continuing = false;
    } else if (TOP_LEVEL_BULLET.test(line)) {
      findings.push(TOP_LEVEL_BULLET.exec(line)![1].trim());
      continuing = true;
    } else if (!continuing) {
      findings.push(line.trim());
      continuing = true;
    }
  }
  return findings;
}

const isNoneStatement = (item: string) => {
  const text = stripMarkup(item);
  return NONE.test(text) || LEADING_NONE.test(text);
};

function leadsWithNone(lines: string[]): boolean {
  if (lines.some((line) => SUB_HEADING.test(line))) return false;
  const first = lines.find((line) => line.trim());
  return first !== undefined && isNoneStatement(first.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""));
}

function criticalFindings(text: string): { rules: string[]; issues: string[] } {
  const rules: string[] = [];
  const issues: string[] = [];
  for (const body of criticalBodies(text)) {
    const items = leadsWithNone(body.lines) ? [] : splitFindings(body.lines).filter((item) => !isNoneStatement(item));
    if (items.length === 0) continue;
    rules.push(`${body.word}:${items.length}`);
    issues.push(...items);
  }
  return { rules, issues };
}

function warningBullets(sections: Section[]): string[] {
  return sections.filter((s) => /^warnings?\b/i.test(s.title)).flatMap(realBullets);
}

export function parseReviewOutput(text: string): ReviewParse {
  const sections = splitSections(text);
  const critical = criticalFindings(text);
  const claimFails = claimFailLines(sections);
  const rules = [...critical.rules];
  if (claimFails.length > 0) rules.push(`claim-fail:${claimFails.length}`);
  const fit = taskFitRule(sections);
  if (fit) rules.push(fit);
  const shas = SHA_PAIR.exec(text);
  return {
    verdict: rules.length > 0 ? "fail" : "pass",
    verdictRule: rules,
    issues: [...critical.issues, ...warningBullets(sections), ...claimFails],
    files: reviewedFiles(sections),
    headSha: shas?.[1] ?? null,
    baseSha: shas?.[2] ?? null,
  };
}

function tableCells(line: string): string[] | null {
  if (!line.trim().startsWith("|")) return null;
  return line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
}

const FAIL_CELL = /^(FAIL\b|F(:|$))/;
const isFailCell = (cell: string) => FAIL_CELL.test(stripMarkup(cell));

function failRows(md: string): string[] {
  const rows: string[] = [];
  for (const line of md.split("\n")) {
    const cells = tableCells(line);
    if (cells && cells.slice(1).some(isFailCell)) rows.push(cells.join(" | "));
  }
  return rows;
}

const FAIL_LIST_TITLE = /^(fail(s|ures?)?|failing)(\s+(list|items|findings))?\b|^findings (that )?(cause|causing) (a )?fail/i;

export function failListItems(md: string): string[] {
  return splitSections(md)
    .filter((s) => FAIL_LIST_TITLE.test(stripMarkup(s.title)))
    .flatMap((s) => s.lines.filter((l) => TOP_LEVEL_BULLET.test(l)).map((l) => TOP_LEVEL_BULLET.exec(l)![1].trim()))
    .filter((item) => !isNoneStatement(item));
}

const LABELLED_ITEM = /^(?:\d+[.)]|[-*+])\s+\*\*([^*]+?):?\*\*:?\s*(.*\S)\s*$/;
const NOT_A_FINDING = /^(pass(ed)?|ignored|noise|approved|matches?|n\/a)\b/i;

export function blindIssues(md: string): string[] {
  const rows = failRows(md);
  if (rows.length > 0) return rows;
  const list = failListItems(md);
  if (list.length > 0) return list;
  return md
    .split("\n")
    .map((line) => LABELLED_ITEM.exec(line))
    .filter((m): m is RegExpExecArray => m !== null && !NOT_A_FINDING.test(m[1].trim()))
    .map((m) => `${m[1].trim()} | FAIL | ${m[2]}`);
}

export function parseBetterskillsReview(
  md: string,
  statusVerdict: Verdict | null,
): { verdict: Verdict; verdictRule: string[]; issues: string[] } {
  const rows = failRows(md);
  const issues = rows.length > 0 ? rows : failListItems(md);
  const verdict = reviewMarker(md);
  if (verdict) {
    return { verdict, verdictRule: [`verdict-line:${verdict}`], issues };
  }
  if (statusVerdict) return { verdict: statusVerdict, verdictRule: [`chain-status:${statusVerdict}`], issues };
  return { verdict: issues.length > 0 ? "fail" : "pass", verdictRule: ["table-rows"], issues };
}

export type DesignEvalCheck = { name?: string; checklist?: string; status?: string; failures?: string[] };
export type DesignEvalCase = { viewport?: number; theme?: string; pass?: boolean; checks?: DesignEvalCheck[] };
export type DesignEvalResult = { name: string; pass: boolean; configFailures?: string[]; cases?: DesignEvalCase[] };

export function parseDesignEvalSummary(results: DesignEvalResult[]): { verdict: Verdict; issues: string[] } {
  const issues: string[] = [];
  const seen = new Set<string>();
  const add = (area: string, text: string) => {
    const line = `${area} | FAIL | ${text}`;
    if (seen.has(line)) return;
    seen.add(line);
    issues.push(line);
  };
  for (const result of results.filter((r) => !r.pass)) {
    const before = issues.length;
    for (const failure of result.configFailures ?? []) add("config", `${result.name}: ${failure}`);
    for (const c of (result.cases ?? []).filter((c) => c.pass === false)) {
      for (const check of (c.checks ?? []).filter((k) => k.status === "fail")) {
        const first = check.failures?.[0] ?? check.name ?? "failed";
        add((check.checklist ?? "eval").toLowerCase(), `${result.name} @${c.viewport ?? "?"} ${c.theme ?? "?"}: ${first}`);
      }
    }
    if (issues.length === before) add("eval", `${result.name} failed`);
  }
  return { verdict: results.some((r) => !r.pass) ? "fail" : "pass", issues };
}

export function parseChainStatus(text: string): Map<string, Verdict> {
  const map = new Map<string, Verdict>();
  for (const line of text.split("\n")) {
    const match = /^\d\d:\d\d:\d\d (\S+) review (\d+) (PASS|FAIL)\s*$/.exec(line);
    if (match) map.set(`${match[1]} ${match[2]}`, match[3].toLowerCase() as Verdict);
  }
  return map;
}

export function repoFromRemote(url: string | null): string | null {
  const parts = (url ?? "").trim().replace(/\.git$/, "").split(/[/:]/).filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join("/") : null;
}

export function firstLine(text: string, max = 120): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.slice(0, max);
}
