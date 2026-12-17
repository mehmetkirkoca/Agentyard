// File-based Jobs store (~/.agentyard/jobs/<slug>.md). Synchronous fs, like the Learn store.
// Every change re-reads the file at call time, so an outside edit is never overwritten with stale content.

import * as fs from "fs";
import * as path from "path";
import {
  addItem,
  assertEditedItemText,
  assertEditedTitle,
  assertItemText,
  assertJobTitle,
  assertPriority,
  assertToggleText,
  editItem,
  jobSlug,
  jobTemplate,
  ParsedJob,
  parseJob,
  removeItem,
  setItemDone,
  setPriority,
  setSessions,
  setTitle,
} from "./jobs-model";
import {writeAtomic} from "./learn-store";

export interface JobSummary extends ParsedJob { slug: string; file: string; mtimeMs: number }

const MAX_JOB_ID_LENGTH = 120;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function fail(action: string, target: string, err: unknown): never {
  const reason = err instanceof Error ? err.message : String(err);
  throw new Error(`Could not ${action} "${target}": ${reason}`);
}

function isUnder(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

// A job id is the file name without ".md". createJob writes slugs, but hand-made files keep their own
// names (upper case, '_', Turkish letters...), so any plain file name is accepted.
function jobIdProblem(id: unknown): string | null {
  if (typeof id !== "string") return "must be a string";
  if (id.length < 1 || id.length > MAX_JOB_ID_LENGTH) return `must be 1-${MAX_JOB_ID_LENGTH} characters`;
  if (/[/\\]/.test(id)) return "must not contain '/' or '\\'";
  if (/[\u0000-\u001f\u007f]/.test(id)) return "must not contain control characters";
  if (id.startsWith(".")) return "must not start with '.'";
  return null;
}

function assertSlug(slug: unknown): string {
  const problem = jobIdProblem(slug);
  if (problem) throw new Error(`Job id ${problem}`);
  return slug as string;
}

function assertSessionId(id: unknown): string {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id)) throw new Error("Session id must be 1-128 letters, digits, '_' or '-'");
  return id;
}

function jobFile(dir: string, slug: unknown): string {
  const file = path.join(dir, `${assertSlug(slug)}.md`);
  if (!isUnder(dir, file)) throw new Error("Job path escapes the jobs folder");
  return file;
}

function readFile(file: string, slug: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    return fail("read", slug, err);
  }
}

function summarize(dir: string, slug: string): JobSummary {
  const file = path.join(dir, `${slug}.md`);
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch { /* listed with 0 */ }
  let content = "";
  try { content = fs.readFileSync(file, "utf8"); } catch { /* unreadable: shown by slug, empty */ }
  return {...parseJob(content, slug), slug, file, mtimeMs};
}

function jobSlugs(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch {
    return [];
  }
  return entries
    .filter(e => e.isFile() && !e.name.startsWith(".") && e.name.endsWith(".md") && e.name.length > 3)
    .map(e => e.name.slice(0, -3))
    .filter(id => jobIdProblem(id) === null && isUnder(dir, path.join(dir, `${id}.md`)))
    .sort();
}

export function ensureJobsDir(dir: string): void {
  try {
    fs.mkdirSync(dir, {recursive: true});
  } catch (err) {
    fail("create", dir, err);
  }
}

export function listJobs(dir: string): JobSummary[] {
  return jobSlugs(dir).map(slug => summarize(dir, slug));
}

export function createJob(dir: string, title: unknown, created: string): JobSummary {
  const jobTitle = assertJobTitle(title);
  ensureJobsDir(dir);
  const base = jobSlug(jobTitle).slice(0, 76).replace(/-+$/, "") || "job";
  const content = jobTemplate(jobTitle, created);
  for (let n = 1; n < 1000; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (writeAtomic(jobFile(dir, slug), content, true)) return summarize(dir, slug);
  }
  throw new Error(`Could not create "${jobTitle}": too many jobs with the same name`);
}

export function toggleJobItem(
  dir: string, slug: unknown, text: unknown, done: unknown, line?: unknown,
): {ok: true} | {ok: false; reload: true} {
  const itemText = assertToggleText(text);
  if (typeof done !== "boolean") throw new Error("done must be a boolean");
  if (line !== undefined && line !== null && !(Number.isInteger(line) && (line as number) >= 0)) {
    throw new Error("line must be a non-negative integer");
  }
  const file = jobFile(dir, slug);
  const content = readFile(file, String(slug));
  const next = setItemDone(content, itemText, done, typeof line === "number" ? line : undefined);
  if (next === null) return {ok: false, reload: true};
  if (next !== content) writeAtomic(file, next);
  return {ok: true};
}

export function addJobItem(dir: string, slug: unknown, text: unknown): void {
  const itemText = assertItemText(text);
  const file = jobFile(dir, slug);
  writeAtomic(file, addItem(readFile(file, String(slug)), itemText));
}

const ITEM_CHANGED = "The item changed on disk; refresh and try again.";

function assertItemLine(line: unknown): number {
  if (!(Number.isInteger(line) && (line as number) >= 0)) throw new Error("line must be a non-negative integer");
  return line as number;
}

// Both act on the item the user saw (line + text) in the file as it is now, so an outside change is refused.
export function editJobItem(dir: string, slug: unknown, line: unknown, oldText: unknown, newText: unknown): void {
  const text = assertEditedItemText(newText);
  const old = assertToggleText(oldText);
  const at = assertItemLine(line);
  const file = jobFile(dir, slug);
  const content = readFile(file, String(slug));
  const next = editItem(content, at, old, text);
  if (next === null) throw new Error(ITEM_CHANGED);
  if (next !== content) writeAtomic(file, next);
}

export function removeJobItem(dir: string, slug: unknown, line: unknown, text: unknown): void {
  const old = assertToggleText(text);
  const at = assertItemLine(line);
  const file = jobFile(dir, slug);
  const next = removeItem(readFile(file, String(slug)), at, old);
  if (next === null) throw new Error(ITEM_CHANGED);
  writeAtomic(file, next);
}

// Permanent: unlinks that one file (lstat, so a folder or a missing file is refused, never recursed into).
export function deleteJob(dir: string, slug: unknown): void {
  const file = jobFile(dir, slug);
  const id = String(slug);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch (err) {
    return fail("delete", id, err);
  }
  if (!stat.isFile()) fail("delete", id, new Error("the job path is not a file"));
  try {
    fs.unlinkSync(file);
  } catch (err) {
    fail("delete", id, err);
  }
}

// The title lives in the file; the file name (the job id) stays, so links and the order keep working.
export function setJobTitle(dir: string, slug: unknown, title: unknown): void {
  const value = assertEditedTitle(title);
  const file = jobFile(dir, slug);
  const content = readFile(file, String(slug));
  const next = setTitle(content, value);
  if (next !== content) writeAtomic(file, next);
}

export function setJobPriority(dir: string, slug: unknown, priority: unknown): void {
  const value = assertPriority(priority);
  const file = jobFile(dir, slug);
  const content = readFile(file, String(slug));
  const next = setPriority(content, value);
  if (next !== content) writeAtomic(file, next);
}

// A session belongs to at most one job: linking removes it from every other job first.
export function linkSession(dir: string, slug: unknown, sessionId: string): JobSummary {
  const id = assertSessionId(sessionId);
  const target = assertSlug(slug);
  const file = jobFile(dir, target);
  const content = readFile(file, target);
  const sessions = parseJob(content, target).sessions;
  // Target first: a failure while cleaning up the other jobs leaves the session in two jobs, never in none.
  if (!sessions.includes(id)) writeAtomic(file, setSessions(content, [...sessions, id]));
  unlinkSession(dir, id, target);
  return summarize(dir, target);
}

export function unlinkSession(dir: string, sessionId: string, exceptSlug?: string): void {
  const id = assertSessionId(sessionId);
  for (const slug of jobSlugs(dir)) {
    if (slug === exceptSlug) continue;
    const file = path.join(dir, `${slug}.md`);
    let content: string;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch {
      continue; // vanished or unreadable since the directory scan, like listJobs
    }
    const sessions = parseJob(content, slug).sessions;
    if (!sessions.includes(id)) continue;
    writeAtomic(file, setSessions(content, sessions.filter(s => s !== id)));
  }
}

export function jobOfSession(dir: string, sessionId: string): JobSummary | null {
  const id = assertSessionId(sessionId);
  return listJobs(dir).find(j => j.sessions.includes(id)) ?? null;
}

// Digest of slug + mtime + size of every job file, for the watcher's polling.
export function jobsSignature(dir: string): string {
  const parts: string[] = [];
  for (const slug of jobSlugs(dir)) {
    try {
      const s = fs.statSync(path.join(dir, `${slug}.md`));
      parts.push(`${slug}:${s.mtimeMs}:${s.size}`);
    } catch { /* vanished while scanning */ }
  }
  return parts.join("|");
}
