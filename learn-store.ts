// File-based Learn store (~/.agentyard/learn/<topic>/<concept>.md plus a reading list),
// with strict path validation. Synchronous fs, like the Skills store.

import * as fs from "fs";
import * as path from "path";
import {
  assertConceptTitle,
  assertLearnContent,
  assertTopicName,
  conceptTemplate,
  LearnStatus,
  MAX_LEARN_LENGTH,
  parseConcept,
  slugify,
} from "./learn-model";

export const READING_LIST_FILE = "reading-list.md";
export const INSTRUCTIONS_FILE = "assistant-instructions.md";

export interface LearnConceptSummary {
  rel: string;
  slug: string;
  title: string;
  status: LearnStatus;
  mtimeMs: number;
}

export interface LearnTopic {
  name: string;
  concepts: LearnConceptSummary[];
}

function fail(action: string, target: string, err: unknown): never {
  const reason = err instanceof Error ? err.message : String(err);
  throw new Error(`Could not ${action} "${target}": ${reason}`);
}

function isUnder(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

let tmpCounter = 0;

// Writes next to the target, so a reader never sees a half-written file.
// Default: rename over the target. exclusive: link the temp file in place, which never
// replaces an existing target; returns false (and writes nothing) when the target exists.
export function writeAtomic(file: string, content: string, exclusive = false): boolean {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${++tmpCounter}.tmp`);
  try {
    fs.writeFileSync(tmp, content, "utf8");
    if (exclusive) fs.linkSync(tmp, file);
    else fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    if (exclusive && (err as NodeJS.ErrnoException).code === "EEXIST") return false;
    return fail("write", file, err);
  } finally {
    try { fs.rmSync(tmp, {force: true}); } catch { /* best effort */ }
  }
}

export function ensureLearnDir(dir: string, instructions: string): void {
  try {
    fs.mkdirSync(dir, {recursive: true});
  } catch (err) {
    fail("create", dir, err);
  }
  const defaults: Array<[string, string]> = [[READING_LIST_FILE, "# Reading list\n\n"], [INSTRUCTIONS_FILE, instructions]];
  for (const [name, content] of defaults) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) continue;
    writeAtomic(file, content, true); // a file that appeared meanwhile is left alone
  }
}

export function resolveLearnPath(dir: string, rel: unknown): string {
  if (typeof rel !== "string" || !rel) throw new Error("Learn path must be a non-empty string");
  if (rel.includes("\0") || rel.includes("\\")) throw new Error("Learn path contains an invalid character");
  if (rel.startsWith("/") || path.isAbsolute(rel)) throw new Error("Learn path must be relative");
  const parts = rel.split("/");
  if (parts.length > 2) throw new Error("Learn path must be at most <topic>/<file>.md");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.startsWith(".")) throw new Error("Learn path contains an invalid segment");
  }
  const file = parts[parts.length - 1];
  if (!file.toLowerCase().endsWith(".md") || file.length <= 3) throw new Error("Learn path must point to a .md file");
  if (parts.length === 1) {
    if (file !== READING_LIST_FILE) throw new Error(`Only ${READING_LIST_FILE} is allowed at the Learn root`);
  } else if (assertTopicName(parts[0]) !== parts[0]) {
    throw new Error("Topic name must not have surrounding whitespace");
  }

  const target = path.join(dir, ...parts);
  let root: string | undefined;
  try {
    root = fs.realpathSync(dir);
  } catch {
    return target; // root not created yet: lexical validation only
  }
  const toCheck = parts.length === 2 ? [path.join(dir, parts[0]), target] : [target];
  for (const p of toCheck) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(p);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      fail("inspect", rel, err);
    }
    if (stat.isSymbolicLink()) throw new Error("Learn path must not go through a symbolic link");
    let real: string;
    try {
      real = fs.realpathSync(p);
    } catch (err) {
      fail("resolve", rel, err);
    }
    if (!isUnder(root, real)) throw new Error("Learn path escapes the Learn folder");
  }
  return target;
}

// The list is refreshed on every change, so only the head of each note is read: the frontmatter and
// the first heading are at the top. A file longer than the head loses its cut-off last line, so a
// heading split at the boundary is not shown half; with no heading in the head the slug is the title.
export const SUMMARY_HEAD_BYTES = 8192;

function readHead(file: string): string {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(SUMMARY_HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, SUMMARY_HEAD_BYTES, 0);
    const text = buf.subarray(0, n).toString("utf8");
    if (n < SUMMARY_HEAD_BYTES) return text;
    const lastNewline = text.lastIndexOf("\n");
    return lastNewline < 0 ? "" : text.slice(0, lastNewline);
  } finally {
    fs.closeSync(fd);
  }
}

function summarize(dir: string, topic: string, name: string): LearnConceptSummary {
  const rel = `${topic}/${name}`;
  const slug = name.slice(0, -3);
  const file = path.join(dir, topic, name);
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch { /* listed with 0 */ }
  try {
    const parsed = parseConcept(readHead(file));
    return {rel, slug, title: parsed.title ?? slug, status: parsed.meta.status, mtimeMs};
  } catch {
    return {rel, slug, title: slug, status: "new", mtimeMs};
  }
}

function readEntries(p: string): fs.Dirent[] {
  try {
    return fs.readdirSync(p, {withFileTypes: true});
  } catch {
    return [];
  }
}

// Plain (non-symlink) topic folders and .md files only; dotfiles (incl. temp files) are skipped.
function topicNames(dir: string): string[] {
  return readEntries(dir).filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => e.name);
}

function conceptFiles(dir: string, topic: string): string[] {
  return readEntries(path.join(dir, topic))
    .filter(e => e.isFile() && !e.name.startsWith(".") && e.name.toLowerCase().endsWith(".md"))
    .map(e => e.name);
}

export function listLearn(dir: string): LearnTopic[] {
  return topicNames(dir)
    .sort((a, b) => a.localeCompare(b, "tr"))
    .map(name => ({
      name,
      concepts: conceptFiles(dir, name)
        .map(f => summarize(dir, name, f))
        .sort((a, b) => a.title.localeCompare(b.title, "tr")),
    }));
}

// A file over the save limit is refused: it could be shown but never saved back. A UTF-8 character
// takes at most 4 bytes, so a larger file is refused without reading it.
export function readLearnFile(dir: string, rel: unknown): {content: string; mtimeMs: number} {
  const file = resolveLearnPath(dir, rel);
  const tooLarge = () => new Error(`"${String(rel)}" is larger than the ${MAX_LEARN_LENGTH.toLocaleString("en-US")} character limit and cannot be opened here`);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    fail("read", String(rel), err);
  }
  if (stat.size > MAX_LEARN_LENGTH * 4) throw tooLarge();
  let content: string;
  try {
    content = fs.readFileSync(file, "utf8");
  } catch (err) {
    fail("read", String(rel), err);
  }
  if (content.length > MAX_LEARN_LENGTH) throw tooLarge();
  // The mtime is taken before the read: a write in between makes the next save a conflict, never a silent overwrite
  return {content, mtimeMs: stat.mtimeMs};
}

export type LearnSaveResult = {ok: true; mtimeMs: number} | {ok: false; conflict: true; mtimeMs: number | null};

// Compare-and-swap when expectedMtimeMs is a number: a different current mtime (or a missing file,
// reported as mtimeMs null) writes nothing, so a concurrent writer's content is never overwritten.
export function saveLearnFile(dir: string, rel: unknown, content: unknown, expectedMtimeMs?: number | null): LearnSaveResult {
  const file = resolveLearnPath(dir, rel);
  const text = assertLearnContent(content);
  const expected = typeof expectedMtimeMs === "number" ? expectedMtimeMs : null;
  let current: number | null = null;
  try {
    current = fs.statSync(file).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") fail("inspect", String(rel), err);
  }
  if (expected !== null && current !== expected) return {ok: false, conflict: true, mtimeMs: current};
  if (current === null) {
    if (rel !== READING_LIST_FILE) throw new Error(`"${String(rel)}" does not exist; create concepts with createConcept`);
    try { fs.mkdirSync(dir, {recursive: true}); } catch (err) { fail("create", dir, err); }
  }
  writeAtomic(file, text);
  try {
    return {ok: true, mtimeMs: fs.statSync(file).mtimeMs};
  } catch (err) {
    fail("inspect", String(rel), err);
  }
}

export function createConcept(
  dir: string,
  topic: unknown,
  title: unknown,
  created: string,
  source?: {session?: string; project?: string},
): {rel: string} {
  const topicName = assertTopicName(topic);
  const conceptTitle = assertConceptTitle(title);
  const slug = slugify(conceptTitle);
  if (!slug) throw new Error("Concept title must contain letters or digits");
  const rel = `${topicName}/${slug}.md`;
  const file = resolveLearnPath(dir, rel);
  const exists = () => new Error(`A concept named "${slug}" already exists in this topic`);
  if (fs.existsSync(file)) throw exists();
  try {
    fs.mkdirSync(path.dirname(file), {recursive: true});
  } catch (err) {
    fail("create", topicName, err);
  }
  resolveLearnPath(dir, rel); // re-check now that the folder exists (symlink race)
  const template = conceptTemplate({title: conceptTitle, created, session: source?.session, project: source?.project});
  if (!writeAtomic(file, template, true)) throw exists();
  return {rel};
}

export function deleteConcept(dir: string, rel: unknown): void {
  const file = resolveLearnPath(dir, rel);
  if (!String(rel).includes("/")) throw new Error(`"${String(rel)}" cannot be deleted`);
  try {
    fs.unlinkSync(file);
  } catch (err) {
    fail("delete", String(rel), err);
  }
  const topicDir = path.dirname(file);
  try {
    if (fs.readdirSync(topicDir).length === 0) fs.rmdirSync(topicDir);
  } catch { /* leaving an empty folder is harmless */ }
}

// Digest of rel + mtime + size of every listed file (incl. the root files), for the watcher's polling.
export function learnSignature(dir: string): string {
  const parts: string[] = [];
  const add = (rel: string, p: string) => {
    try {
      const s = fs.statSync(p);
      parts.push(`${rel}:${s.mtimeMs}:${s.size}`);
    } catch { /* vanished while scanning */ }
  };
  for (const name of [READING_LIST_FILE, INSTRUCTIONS_FILE]) add(name, path.join(dir, name));
  for (const topic of topicNames(dir).sort()) {
    parts.push(`${topic}/`);
    for (const f of conceptFiles(dir, topic).sort()) add(`${topic}/${f}`, path.join(dir, topic, f));
  }
  return parts.join("|");
}
