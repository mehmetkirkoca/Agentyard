// Files recently opened through Quick Open (Ctrl+P), per project, most recent first.
// Pure, so the store shape is testable without electron-store.

import * as path from "path";
import {fileKey} from "./fuzzy-match";
import {QuickOpenFile} from "./types";

export const MAX_RECENT_FILES = 20;

/** projectId -> recent files */
export type RecentStore = Record<string, QuickOpenFile[]>;

const isFile = (v: unknown): v is QuickOpenFile =>
  typeof v === "object" && v !== null
  && typeof (v as QuickOpenFile).root === "string" && typeof (v as QuickOpenFile).rel === "string";

export function parseStoredRecent(raw: unknown): RecentStore {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const store: RecentStore = {};
  for (const [projectId, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    store[projectId] = list.filter(isFile).map(({root, rel}) => ({root, rel}));
  }
  return store;
}

export function addRecent(list: QuickOpenFile[], file: QuickOpenFile): QuickOpenFile[] {
  const key = fileKey(file);
  return [file, ...list.filter(f => fileKey(f) !== key)].slice(0, MAX_RECENT_FILES);
}

/** Absolute folders holding the root's recent files, newest first; the scan visits these first. */
export function priorityDirs(list: QuickOpenFile[], root: string): string[] {
  const dirs = list.filter(f => f.root === root).map(f => path.dirname(path.join(root, f.rel)));
  return [...new Set(dirs)];
}

export function removeRecent(list: QuickOpenFile[], file: QuickOpenFile): QuickOpenFile[] {
  const key = fileKey(file);
  return list.filter(f => fileKey(f) !== key);
}
