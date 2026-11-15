// Quick Open (Ctrl+P) viewer: reads one file under a project directory, read-only.
// The real path must stay inside the root, so neither ".." nor a symlink can reach other files.

import * as fs from "fs";
import * as path from "path";

export const MAX_VIEW_BYTES = 1024 * 1024;
export const BINARY_SNIFF_BYTES = 8192;

export type FileView =
  | {kind: "text"; content: string}
  | {kind: "too-large"; size: number}
  | {kind: "binary"}
  | {kind: "error"; message: string};

export async function readViewableFile(root: string, rel: string): Promise<FileView> {
  try {
    const realRoot = await fs.promises.realpath(root);
    const real = await fs.promises.realpath(path.join(root, rel));
    if (!real.startsWith(realRoot + path.sep)) return {kind: "error", message: "Dosya proje dizininin dışında"};
    const stat = await fs.promises.stat(real);
    if (!stat.isFile()) return {kind: "error", message: "Bu bir dosya değil"};
    if (stat.size > MAX_VIEW_BYTES) return {kind: "too-large", size: stat.size};
    const data = await fs.promises.readFile(real);
    if (data.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return {kind: "binary"};
    return {kind: "text", content: data.toString("utf8")};
  } catch (error) {
    return {kind: "error", message: error instanceof Error ? error.message : String(error)};
  }
}
