// Quick Open (Ctrl+P) file list: a recursive walk of one project directory with Node's fs only.
// .gitignore is not read; dependency and build folders are skipped by name instead.

import * as fs from "fs";
import * as path from "path";

export const IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git", "node_modules", "dist", "build", "out", "vendor", ".next", ".nuxt", ".cache", "coverage",
  "__pycache__", ".venv", "venv", ".idea", ".vscode", ".superpowers", "target",
]);

export const MAX_FILES_PER_ROOT = 20000;
const DEFAULT_BATCH_SIZE = 500;

export interface ScanResult {
  /** Relative to the root, "/" separated */
  files: string[];
  truncated: boolean;
}

export interface ScanOptions {
  /** Absolute folders under the root walked first (with their subtrees), e.g. those of recent files */
  priorityDirs?: string[];
  maxFiles?: number;
  batchSize?: number;
  onBatch?: (rels: string[]) => void;
}

// A priority dir counts only when it is under the root and no part of its path is skipped by name
function usablePriorityDir(root: string, dir: string): boolean {
  const rel = path.relative(root, dir);
  if (rel === "") return true;
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  return !rel.split(path.sep).some(part => IGNORED_DIRS.has(part));
}

// lstat for priority dirs (a symlink is never followed); stat for the root, which the user chose
async function isDir(dir: string, followLink: boolean): Promise<boolean> {
  try {
    return (await (followLink ? fs.promises.stat(dir) : fs.promises.lstat(dir))).isDirectory();
  } catch {
    return false;
  }
}

export async function scanRoot(root: string, opts: ScanOptions): Promise<ScanResult> {
  const maxFiles = opts.maxFiles ?? MAX_FILES_PER_ROOT;
  const batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;
  const files: string[] = [];
  const visited = new Set<string>();
  let pending: string[] = [];
  let truncated = false;

  const flush = () => {
    if (pending.length > 0) opts.onBatch?.(pending);
    pending = [];
  };

  // Depth first, so a priority folder's whole subtree is listed before the next start point
  const walk = async (start: string) => {
    const stack = [start];
    while (stack.length > 0 && !truncated) {
      const dir = stack.pop()!;
      if (visited.has(dir)) continue;
      visited.add(dir);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, {withFileTypes: true});
      } catch {
        continue; // unreadable or gone: skip the folder, keep scanning
      }
      const subdirs: string[] = [];
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) subdirs.push(full);
        } else if (entry.isFile()) {
          if (files.length >= maxFiles) {
            truncated = true;
            break;
          }
          const rel = path.relative(root, full).split(path.sep).join("/");
          files.push(rel);
          pending.push(rel);
          if (pending.length >= batchSize) flush();
        }
      }
      // Reversed so the stack pops them in directory order
      stack.push(...subdirs.reverse());
    }
  };

  for (const dir of opts.priorityDirs ?? []) {
    if (truncated) break;
    if (usablePriorityDir(root, dir) && await isDir(dir, false)) await walk(path.resolve(dir));
  }
  if (!truncated && await isDir(root, true)) await walk(path.resolve(root));
  flush();
  return {files, truncated};
}
