import * as fs from "fs";
import * as path from "path";
import {gunzipSync, gzipSync} from "zlib";
import {encodeProjectDir} from "./claude-paths";
import {JobPriority, parseJob} from "./jobs-model";
import {mapEntry, ShareContent} from "./share-review";
import {cleanTranscript, parseJsonl, SharedEntry} from "./share-transcript";

/** The file a job is shared in: gzipped JSON. */
export interface SharePackage {
  format: "agentyard-job";
  version: number;
  job: {title: string; priority: JobPriority | null; body: string};
  /** the folders the sessions ran in; whoever imports picks one of their own for each */
  folders: {name: string; branch: string}[];
  sessions: {name: string; folder: number; entries: SharedEntry[]}[];
}

export interface ShareSource {
  name: string;
  sessionUuid: string;
  transcriptFile: string;
  includeHistory: boolean;
  /** where the session ran; repoDir is the main repository when that is a worktree */
  dir: string;
  repoDir?: string;
  branch: string;
}

const VERSION = 1;
const MAX_UNPACKED = 300 * 1024 * 1024;
const PROJECT = "{{AGENTYARD_PROJECT_DIR}}";
const JOB_FILE = "{{AGENTYARD_JOB_FILE}}";
const TRANSCRIPT = "{{AGENTYARD_TRANSCRIPT}}";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Whole paths only: /x/app must not match inside /x/app2, /x/app-old or /x/app.bak
const pathPattern = (p: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(p)}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])`, "gu");

/** Replaces the paths of this computer: the ones the conversation needs by placeholders, the home folder by ~. */
function pathHider(jobFile: string, home: string, source?: ShareSource): (s: string) => string {
  const rules: [RegExp, string][] = [[pathPattern(jobFile), JOB_FILE]];
  if (source) {
    // A compaction summary names the conversation's file under ~/.claude/projects
    rules.push([new RegExp(`/[^\\s"'\`]*/${escapeRegExp(source.sessionUuid)}\\.jsonl`, "g"), TRANSCRIPT]);
    const dirs = [source.dir, ...(source.repoDir ? [source.repoDir] : [])].sort((a, b) => b.length - a.length);
    for (const dir of dirs) rules.push([pathPattern(dir), PROJECT]);
  }
  rules.push([pathPattern(home), "~"], [new RegExp(escapeRegExp(encodeProjectDir(home)), "g"), "-home-user"]);
  return s => rules.reduce((text, [pattern, to]) => text.replace(pattern, () => to), s);
}

/** Puts the paths of the importing computer back in. */
export function restorePaths(s: string, to: {projectDir?: string; jobFile: string; transcript?: string}): string {
  return s.split(JOB_FILE).join(to.jobFile)
    .split(PROJECT).join(to.projectDir ?? PROJECT)
    .split(TRANSCRIPT).join(to.transcript ?? TRANSCRIPT);
}

/** Reads what would be shared. This is what Claude reviews and packShare writes; the files stay as they are. */
export function readShare(jobFile: string, sources: ShareSource[], includeNotes: boolean, home: string): ShareContent {
  const job = fs.readFileSync(jobFile, "utf8");
  const hide = pathHider(jobFile, home);
  let body = job.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  if (!includeNotes) body = body.split(/^## /m)[0];
  const content: ShareContent = {
    texts: {title: hide(parseJob(job, path.basename(jobFile, ".md")).title), body: hide(body)},
    sessions: {},
  };
  sources.forEach((source, i) => {
    const hideHere = pathHider(jobFile, home, source);
    const entries = cleanTranscript(parseJsonl(fs.readFileSync(source.transcriptFile, "utf8")), source.includeHistory);
    content.sessions[i] = entries.map(e => mapEntry(e, hideHere));
    content.texts[`name.${i}`] = hideHere(source.name);
    content.texts[`folder.${i}`] = path.basename(source.dir);
    content.texts[`branch.${i}`] = source.branch;
  });
  return content;
}

/** The file's bytes, from content that went through the review and hide(). */
export function packShare(content: ShareContent, jobFile: string, sources: ShareSource[]): Buffer {
  const {texts, sessions} = content;
  const dirs = [...new Set(sources.map(s => s.dir))];
  const pkg: SharePackage = {
    format: "agentyard-job",
    version: VERSION,
    job: {title: texts.title, priority: parseJob(fs.readFileSync(jobFile, "utf8"), "").priority, body: texts.body},
    folders: dirs.map(dir => {
      const i = sources.findIndex(s => s.dir === dir);
      return {name: texts[`folder.${i}`], branch: texts[`branch.${i}`]};
    }),
    sessions: sources.map((s, i) => ({name: texts[`name.${i}`], folder: dirs.indexOf(s.dir), entries: sessions[i]})),
  };
  return gzipSync(JSON.stringify(pkg));
}

/** Reads a received file. It is not trusted: only the known fields are taken over. */
export function unpackShare(data: Buffer): SharePackage {
  let raw: any;
  try {
    raw = JSON.parse(gunzipSync(data, {maxOutputLength: MAX_UNPACKED}).toString("utf8"));
  } catch {
    throw new Error("This is not a valid Agentyard job file, or it is too large.");
  }
  if (raw?.format !== "agentyard-job") throw new Error("This is not a valid Agentyard job file.");
  if (raw.version > VERSION) throw new Error("This file was made by a newer Agentyard.");
  const line = (v: unknown) => String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
  const folders = list(raw.folders).map(f => ({name: line(f?.name), branch: line(f?.branch)}));
  return {
    format: "agentyard-job",
    version: VERSION,
    job: {
      title: line(raw.job?.title) || "Shared job",
      priority: ["high", "medium", "low"].includes(raw.job?.priority) ? raw.job.priority : null,
      body: String(raw.job?.body ?? ""),
    },
    folders,
    sessions: list(raw.sessions).filter(s => folders[s?.folder]).map(s => ({
      name: line(s.name) || "Shared session",
      folder: s.folder,
      entries: cleanTranscript(list(s.entries).filter(e => e && typeof e === "object"), true),
    })).filter(s => s.entries.length > 0),
  };
}

/** The conversation as a file Claude Code resumes in the new folder. */
export function transcriptFor(entries: SharedEntry[], to: {sessionUuid: string; projectDir: string; jobFile: string; transcript: string}): string {
  return entries.map(e => JSON.stringify({
    ...mapEntry(e, s => restorePaths(s, to)),
    sessionId: to.sessionUuid,
    cwd: to.projectDir,
    isSidechain: false,
    userType: "external",
  })).join("\n") + "\n";
}
