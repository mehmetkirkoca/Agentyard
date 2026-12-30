import * as fs from "fs";
import * as path from "path";

/**
 * Agentyard's own Claude Code plugin (claude-plugin/advance) is copied out of the app to a folder
 * Claude can read: a packaged app keeps it inside app.asar. Files that already match are not rewritten.
 * Returns the copy's folder, for `claude --plugin-dir`.
 */
export function installClaudePlugin(from: string, to: string): string {
  for (const entry of fs.readdirSync(from, {withFileTypes: true})) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      installClaudePlugin(source, target);
      continue;
    }
    const data = fs.readFileSync(source);
    const current = fs.existsSync(target) ? fs.readFileSync(target) : undefined;
    if (current && current.equals(data)) continue;
    fs.mkdirSync(to, {recursive: true});
    fs.writeFileSync(target, data);
  }
  return to;
}
