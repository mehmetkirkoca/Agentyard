// Quick Open (Ctrl+P) matching: the query's characters must appear in order in the relative path.
// Pure, so the ranking is testable without the DOM.

import {QuickOpenFile} from "./types";

export const MAX_RESULTS = 50;

const SEPARATORS = new Set([".", "-", "_", "/"]);

/** Higher is better; null when the query is not a subsequence of rel. Case-insensitive. */
export function fuzzyScore(query: string, rel: string): number | null {
  const q = query.toLowerCase();
  const text = rel.toLowerCase();
  const nameStart = text.lastIndexOf("/") + 1;
  let score = 0;
  let last = -2;
  let pos = 0;
  for (const ch of q) {
    const i = text.indexOf(ch, pos);
    if (i === -1) return null;
    score += 1;
    if (i === last + 1) score += 5;
    if (i >= nameStart) score += 10;
    if (i === nameStart || SEPARATORS.has(text[i - 1])) score += 3;
    last = i;
    pos = i + 1;
  }
  return score;
}

export function fileKey(f: QuickOpenFile): string {
  return `${f.root}\u0000${f.rel}`;
}

/** Best matches first: score, then recently opened, then shorter path, then alphabetical. */
export function rankFiles(query: string, files: QuickOpenFile[], recentKeys: string[], limit = MAX_RESULTS): QuickOpenFile[] {
  const q = query.trim();
  if (!q) return [];
  const recent = new Set(recentKeys);
  const scored: {file: QuickOpenFile; score: number; recent: boolean}[] = [];
  for (const file of files) {
    const score = fuzzyScore(q, file.rel);
    if (score !== null) scored.push({file, score, recent: recent.has(fileKey(file))});
  }
  scored.sort((a, b) =>
    b.score - a.score
    || Number(b.recent) - Number(a.recent)
    || a.file.rel.length - b.file.rel.length
    || a.file.rel.localeCompare(b.file.rel));
  return scored.slice(0, limit).map(s => s.file);
}

/** first, then the files of rest not already in it; keyed lookup so 20,000-file lists stay fast */
export function mergeFiles(first: QuickOpenFile[], rest: QuickOpenFile[]): QuickOpenFile[] {
  const seen = new Set(first.map(fileKey));
  const merged = [...first];
  for (const file of rest) {
    const key = fileKey(file);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(file);
    }
  }
  return merged;
}
