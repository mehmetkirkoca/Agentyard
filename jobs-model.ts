import {slugify} from "./learn-model";
import {SessionStatus} from "./types";

export interface JobItem { text: string; done: boolean; line: number }
export type JobPriority = "high" | "medium" | "low";
export interface ParsedJob { title: string; created?: string; sessions: string[]; items: JobItem[]; notes: string; priority: JobPriority | null }
export type JobLabel = "Needs approval" | "Done" | "Running" | "Unseen" | "Paused";

const MAX_TITLE_LENGTH = 200;
const MAX_ITEM_LENGTH = 500;
const MAX_TOGGLE_TEXT_LENGTH = 10_000;
const ITEM_RE = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/;
export const JOB_PRIORITIES: readonly JobPriority[] = ["high", "medium", "low"];

const eolOf = (content: string): string => (content.includes("\r\n") ? "\r\n" : "\n");
const splitLines = (content: string): string[] => content.split(/\r?\n/);

// Index of the closing "---" line when the content starts with a frontmatter block, else -1.
function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.replace(/^﻿/, "").trimEnd() !== "---") return -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trimEnd() === "---") return i;
  }
  return -1;
}

// Index of the first "## " heading after the frontmatter, or lines.length when there is none.
function notesStart(lines: string[], from: number): number {
  for (let i = from; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) return i;
  }
  return lines.length;
}

// YAML-style values may be quoted by hand or by an agent: one surrounding pair of ' or " is dropped.
function unquote(value: string): string {
  const m = /^(["'])([\s\S]*)\1$/.exec(value);
  return m ? m[2] : value;
}

// Case-insensitive on read; anything else (absent, empty, unknown) is no priority.
function parsePriority(value: string | undefined): JobPriority | null {
  const v = (value ?? "").trim().toLowerCase();
  return (JOB_PRIORITIES as readonly string[]).includes(v) ? v as JobPriority : null;
}

function parseList(value: string): string[] {
  const m = /^\[([^\]]*)\]/.exec(value.trim());
  if (!m) return [];
  return m[1].split(",").map(s => unquote(s.trim()).trim()).filter(Boolean);
}

// Text under the first exact "## Notes" heading up to the next "## " heading (or the end), trimmed.
function parseNotes(lines: string[], from: number): string {
  const start = lines.findIndex((line, i) => i >= from && line === "## Notes");
  if (start < 0) return "";
  const end = notesStart(lines, start + 1);
  return lines.slice(start + 1, end).join("\n").trim();
}

export function parseJob(content: string, fallbackTitle: string): ParsedJob {
  const lines = splitLines(content);
  const fmEnd = frontmatterEnd(lines);
  const fm: Record<string, string> = {};
  for (let i = 1; i < fmEnd; i++) {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(lines[i]);
    if (m) fm[m[1]] = unquote(m[2].trim());
  }
  const bodyStart = fmEnd + 1;
  const end = notesStart(lines, bodyStart);
  let heading: string | undefined;
  for (let i = bodyStart; i < lines.length; i++) {
    const m = /^#\s+(.+)$/.exec(lines[i]);
    if (m) { heading = m[1].trim(); break; }
  }
  const items: JobItem[] = [];
  for (let i = bodyStart; i < end; i++) {
    const m = ITEM_RE.exec(lines[i]);
    if (m) items.push({text: m[2].trim(), done: m[1] !== " ", line: i});
  }
  return {
    title: fm.title || heading || fallbackTitle,
    created: fm.created || undefined,
    sessions: parseList(fm.sessions ?? ""),
    items,
    notes: parseNotes(lines, bodyStart),
    priority: parsePriority(fm.priority),
  };
}

export function jobProgress(items: JobItem[]): {done: number; total: number; pct: number} {
  const total = items.length;
  const done = items.filter(i => i.done).length;
  return {done, total, pct: total === 0 ? 0 : Math.round((done / total) * 100)};
}

export function jobLabel(items: JobItem[], statuses: (SessionStatus | undefined)[]): JobLabel {
  if (statuses.includes(SessionStatus.WAITING)) return "Needs approval";
  if (items.length > 0 && items.every(i => i.done)) return "Done";
  if (statuses.includes(SessionStatus.RUNNING)) return "Running";
  if (statuses.includes(SessionStatus.DONE)) return "Unseen";
  return "Paused";
}

// `line` is where the item was when the user saw it: preferred while it still holds that text, so
// ticking one of two items with the same text flips the right one; otherwise the text is searched.
// Returns null when no item has that text; the content unchanged when it is already in the target state.
export function setItemDone(content: string, text: string, done: boolean, line?: number): string | null {
  const lines = splitLines(content);
  const parsed = parseJob(content, "");
  const wanted = text.trim();
  const atLine = parsed.items.find(i => i.line === line && i.text === wanted);
  if (atLine && atLine.done === done) return content;
  const matches = parsed.items.filter(i => i.text === wanted);
  if (matches.length === 0) return null;
  const target = atLine ?? matches.find(i => i.done !== done);
  if (!target) return content;
  lines[target.line] = lines[target.line].replace(/\[[ xX]\]/, done ? "[x]" : "[ ]");
  return lines.join(eolOf(content));
}

export function addItem(content: string, text: string): string {
  const eol = eolOf(content);
  const lines = splitLines(content);
  const newLine = `- [ ] ${text}`;
  const {items} = parseJob(content, "");
  if (items.length > 0) {
    lines.splice(items[items.length - 1].line + 1, 0, newLine);
    return lines.join(eol);
  }
  const fmEnd = frontmatterEnd(lines);
  const heading = notesStart(lines, fmEnd + 1);
  if (heading < lines.length) {
    // Keep a blank line between the new item and the heading when the heading was preceded by one.
    const blankBefore = heading > 0 && lines[heading - 1].trim() === "";
    lines.splice(heading, 0, newLine, ...(blankBefore ? [""] : []));
    return lines.join(eol);
  }
  if (lines[lines.length - 1] === "" && lines.length > 1) lines.splice(lines.length - 1, 0, newLine);
  else lines.push(newLine);
  return lines.join(eol);
}

// The item on `line` when it is a checklist item (before the notes) whose text is `text`, else null.
function itemAt(content: string, line: number, text: string): JobItem | null {
  return parseJob(content, "").items.find(i => i.line === line && i.text === text.trim()) ?? null;
}

// Changes the text of the item the user saw at `line`; marker, indentation, state and every other
// line stay as they are. Null when that line no longer holds that item.
export function editItem(content: string, line: number, oldText: string, newText: string): string | null {
  const text = assertEditedItemText(newText);
  if (!itemAt(content, line, oldText)) return null;
  const lines = splitLines(content);
  const prefix = /^\s*[-*]\s+\[[ xX]\]\s+/.exec(lines[line])![0];
  lines[line] = prefix + text;
  return lines.join(eolOf(content));
}

// Removes the item the user saw at `line`. Null when that line no longer holds that item.
export function removeItem(content: string, line: number, text: string): string | null {
  if (!itemAt(content, line, text)) return null;
  const lines = splitLines(content);
  lines.splice(line, 1);
  return lines.join(eolOf(content));
}

export function setSessions(content: string, sessions: string[]): string {
  const eol = eolOf(content);
  const line = `sessions: [${sessions.join(", ")}]`;
  const lines = splitLines(content);
  const fmEnd = frontmatterEnd(lines);
  if (fmEnd < 0) return ["---", line, "---"].join(eol) + eol + content;
  for (let i = 1; i < fmEnd; i++) {
    if (/^sessions\s*:/.test(lines[i])) {
      lines[i] = line;
      return lines.join(eol);
    }
  }
  lines.splice(fmEnd, 0, line);
  return lines.join(eol);
}

// Like setSessions: the first priority line is replaced (null removes it) and any duplicates are
// dropped; a file without frontmatter gets a new block after its BOM, if it has one.
export function setPriority(content: string, priority: JobPriority | null): string {
  const eol = eolOf(content);
  const lines = splitLines(content);
  const fmEnd = frontmatterEnd(lines);
  const line = priority === null ? null : `priority: ${priority}`;
  if (fmEnd < 0) {
    if (line === null) return content;
    const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
    return bom + ["---", line, "---"].join(eol) + eol + content.slice(bom.length);
  }
  const found = lines.slice(1, fmEnd).map((l, i) => (/^priority\s*:/.test(l) ? i + 1 : -1)).filter(i => i >= 0);
  if (found.length === 0) {
    if (line === null) return content;
    lines.splice(fmEnd, 0, line);
    return lines.join(eol);
  }
  const [first, ...duplicates] = found;
  const drop = new Set(line === null ? found : duplicates);
  if (line !== null) lines[first] = line;
  return lines.filter((_, i) => !drop.has(i)).join(eol);
}

// A title YAML would misread (":", "#", a leading quote, edge spaces) gets one pair of double quotes,
// the one pair parseJob's unquote drops again; anything inside is kept as is.
function yamlTitle(title: string): string {
  return /[:#]|^["']|^\s|\s$/.test(title) ? `"${title}"` : title;
}

// Sets the frontmatter title (inserting the line, or a frontmatter block after any BOM, when missing)
// and the first H1 when it read the old title. Every other byte stays as it is.
export function setTitle(content: string, title: string): string {
  const next = assertEditedTitle(title);
  const eol = eolOf(content);
  const lines = splitLines(content);
  // Without the BOM, so a BOM-led "# Title" first line still counts as the old title
  const oldTitle = parseJob(content.replace(/^\uFEFF/, ""), "").title;
  const line = `title: ${yamlTitle(next)}`;
  let fmEnd = frontmatterEnd(lines);
  let bom = "";
  if (fmEnd < 0) {
    if (lines[0]?.startsWith("\uFEFF")) {
      bom = "\uFEFF";
      lines[0] = lines[0].slice(1);
    }
    lines.unshift("---", line, "---");
    fmEnd = 2;
  } else {
    const at = lines.slice(1, fmEnd).findIndex(l => /^title\s*:/.test(l));
    if (at >= 0) lines[at + 1] = line;
    else {
      lines.splice(1, 0, line);
      fmEnd++;
    }
  }
  for (let i = fmEnd + 1; i < lines.length; i++) {
    const m = /^(#\s+)(.+)$/.exec(lines[i]);
    if (!m) continue;
    if (m[2].trim() === oldTitle) lines[i] = m[1] + next;
    break;
  }
  return bom + lines.join(eol);
}

export function jobTemplate(title: string, created: string): string {
  return ["---", `title: ${title}`, `created: ${created}`, "sessions: []", "---", `# ${title}`, "", "## Notes", ""].join("\n");
}

export function jobSlug(title: string): string {
  return slugify(title) || "job";
}

export type JobSortKey = "job" | "priority" | "progress" | "sessions";
export interface JobSort { key: JobSortKey; dir: "asc" | "desc" }
export interface JobSortFields { title: string; priority: JobPriority | null; pct: number; urgency: number }
const JOB_SORT_KEYS: readonly JobSortKey[] = ["job", "priority", "progress", "sessions"];
const PRIORITY_RANK: Record<JobPriority, number> = {high: 0, medium: 1, low: 2};

// The precedence jobLabel uses for sessions: 0 needs approval, 1 running, 2 unseen, 3 anything else.
export function sessionUrgency(statuses: (SessionStatus | undefined)[]): number {
  if (statuses.includes(SessionStatus.WAITING)) return 0;
  if (statuses.includes(SessionStatus.RUNNING)) return 1;
  if (statuses.includes(SessionStatus.DONE)) return 2;
  return 3;
}

function compareJobs(a: JobSortFields, b: JobSortFields, key: JobSortKey): number {
  if (key === "job") return a.title.localeCompare(b.title, "tr");
  if (key === "priority") return (a.priority ? PRIORITY_RANK[a.priority] : 3) - (b.priority ? PRIORITY_RANK[b.priority] : 3); // both set or both none here
  if (key === "progress") return a.pct - b.pct;
  return a.urgency - b.urgency;
}

// A sorted copy; the sort is stable, so ties keep the order they came in (the manual order).
// Jobs without a priority stay last in both directions of a Priority sort.
export function sortJobs<T extends JobSortFields>(items: T[], sort: JobSort | null): T[] {
  if (!sort) return [...items];
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    if (sort.key === "priority" && (a.priority === null) !== (b.priority === null)) return a.priority === null ? 1 : -1;
    return sign * compareJobs(a, b, sort.key);
  });
}

// A header click: ascending, then descending, then back to the manual order.
export function nextJobSort(current: JobSort | null, key: JobSortKey): JobSort | null {
  if (!current || current.key !== key) return {key, dir: "asc"};
  return current.dir === "asc" ? {key, dir: "desc"} : null;
}

export function parseJobSort(raw: string | null): JobSort | null {
  try {
    const v: unknown = JSON.parse(raw ?? "null");
    if (!v || typeof v !== "object") return null;
    const {key, dir} = v as {key?: unknown; dir?: unknown};
    if (!(JOB_SORT_KEYS as readonly unknown[]).includes(key) || (dir !== "asc" && dir !== "desc")) return null;
    return {key: key as JobSortKey, dir};
  } catch {
    return null;
  }
}

export type JobSessionChip = "waiting" | "running" | "unseen" | "paused";
export type JobStatusChip = JobSessionChip | "none";
export type JobPriorityChip = JobPriority | "none";
export interface JobFilterChips { priority: JobPriorityChip[]; status: JobStatusChip[] }
export interface JobFilters extends JobFilterChips { text: string }
// sessionStates: one chip per linked session that Agentyard still has (an unknown id counts as none)
export interface JobFilterFields {
  title: string;
  items: {text: string}[];
  notes: string;
  priority: JobPriority | null;
  sessionStates: JobSessionChip[];
}
const PRIORITY_CHIPS: readonly JobPriorityChip[] = ["high", "medium", "low", "none"];
const STATUS_CHIPS: readonly JobStatusChip[] = ["waiting", "running", "unseen", "paused", "none"];

// The row-label words for one session: Needs approval, Running, Unseen (finished, not looked at yet),
// and Paused for any other session Agentyard has (idle, closed, open elsewhere).
export function sessionChip(status: SessionStatus | undefined): JobSessionChip {
  if (status === SessionStatus.WAITING) return "waiting";
  if (status === SessionStatus.RUNNING) return "running";
  if (status === SessionStatus.DONE) return "unseen";
  return "paused";
}

// Turkish lowering (İ → i, I → ı), then ı folded into i, so I / ı / İ / i all find each other and an
// English "ISSUE" still matches "issue".
function searchFold(text: string): string {
  return text.toLocaleLowerCase("tr").replace(/ı/g, "i");
}

export function jobSearchTerms(text: string): string[] {
  return searchFold(text).split(/\s+/).filter(Boolean);
}

export function jobFiltersActive(filters: JobFilters): boolean {
  return jobSearchTerms(filters.text).length > 0 || filters.priority.length > 0 || filters.status.length > 0;
}

// AND across the text, the priority chips and the status chips; OR within each chip group.
export function jobMatchesFilters(job: JobFilterFields, filters: JobFilters): boolean {
  const terms = jobSearchTerms(filters.text);
  if (terms.length > 0) {
    const haystack = searchFold([job.title, ...job.items.map(item => item.text), job.notes].join("\n"));
    if (!terms.every(term => haystack.includes(term))) return false;
  }
  if (filters.priority.length > 0 && !filters.priority.includes(job.priority ?? "none")) return false;
  if (filters.status.length > 0) {
    const matches = filters.status.some(chip => chip === "none" ? job.sessionStates.length === 0 : job.sessionStates.includes(chip));
    if (!matches) return false;
  }
  return true;
}

// A dropdown button's label: "Priority: Any", the chosen names, or "Status: 2 selected" past `max`.
export function jobFilterSummary(prefix: string, labels: string[], max = 24): string {
  if (labels.length === 0) return `${prefix}: Any`;
  const names = `${prefix}: ${labels.join(", ")}`;
  return labels.length > 1 && names.length > max ? `${prefix}: ${labels.length} selected` : names;
}

export function parseJobFilters(raw: string | null): JobFilterChips {
  const pick = <T extends string>(value: unknown, known: readonly T[]): T[] =>
    Array.isArray(value) ? known.filter(chip => value.includes(chip)) : [];
  try {
    const v: unknown = JSON.parse(raw ?? "null");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {priority: [], status: []};
    const {priority, status} = v as {priority?: unknown; status?: unknown};
    return {priority: pick(priority, PRIORITY_CHIPS), status: pick(status, STATUS_CHIPS)};
  } catch {
    return {priority: [], status: []};
  }
}

// New slugs first (in their given order), then the stored order minus slugs that no longer exist.
export function mergeOrder(stored: string[], slugs: string[]): string[] {
  const known = new Set(stored);
  const present = new Set(slugs);
  const fresh = slugs.filter(s => !known.has(s));
  return [...fresh, ...stored.filter(s => present.has(s))];
}

// Moving down puts `from` after `to`, moving up puts it before; an unknown id or from === to is a no-op.
export function moveInOrder(order: string[], from: string, to: string): string[] {
  const fromIdx = order.indexOf(from);
  const toIdx = order.indexOf(to);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return order;
  const rest = order.filter(s => s !== from);
  rest.splice(rest.indexOf(to) + (fromIdx < toIdx ? 1 : 0), 0, from);
  return rest;
}

export function linkNotice(title: string, filePath: string): string {
  const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ");
  return `This session is now linked to the Agentyard job "${oneLine(title)}" (${oneLine(filePath)}). Use the agentyard-jobs skill: keep that job's checklist up to date as you work.`;
}

function assertLine(v: unknown, label: string, max: number): string {
  if (typeof v !== "string") throw new Error(`${label} must be a string`);
  const s = v.trim();
  if (!s) throw new Error(`${label} must not be empty`);
  if (s.length > max) throw new Error(`${label} must be at most ${max} characters`);
  if (/[\r\n]/.test(s)) throw new Error(`${label} must be a single line`);
  return s;
}

export const assertJobTitle = (v: unknown): string => assertLine(v, "Job title", MAX_TITLE_LENGTH);
export const assertItemText = (v: unknown): string => assertLine(v, "Item text", MAX_ITEM_LENGTH);
// Toggling names an item that already exists, possibly written by an agent: no add-time rules, only a bound.
// An edited item follows the add-time rules and may hold no control characters (tabs included).
export function assertEditedItemText(v: unknown): string {
  const s = assertItemText(v);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error("Item text must not contain control characters");
  return s;
}

// A title typed in the editor: the create-time rules plus no control characters (tabs included).
export function assertEditedTitle(v: unknown): string {
  const s = assertJobTitle(v);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error("Job title must not contain control characters");
  return s;
}

export function assertPriority(v: unknown): JobPriority | null {
  if (v === null) return null;
  if (typeof v === "string" && (JOB_PRIORITIES as readonly string[]).includes(v)) return v as JobPriority;
  throw new Error("Priority must be high, medium, low or null");
}
export function assertToggleText(v: unknown): string {
  if (typeof v !== "string") throw new Error("Item text must be a string");
  if (v.length > MAX_TOGGLE_TEXT_LENGTH) throw new Error(`Item text must be at most ${MAX_TOGGLE_TEXT_LENGTH} characters`);
  return v;
}
