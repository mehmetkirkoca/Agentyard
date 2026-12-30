import * as fs from "fs";
import * as path from "path";
import {quotePath} from "./attach-utils";

/**
 * Env vars set by a parent Claude Code process. When inherited by a nested
 * claude they silently disable transcript writing, so they are stripped.
 */
export const INHERITED_CLAUDE_ENV_KEYS: readonly string[] = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "npm_config_prefix",
  "NPM_CONFIG_PREFIX",
];

export function buildPtyEnv(base: NodeJS.ProcessEnv, appSessionId: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {...base};
  for (const key of INHERITED_CLAUDE_ENV_KEYS) {
    delete env[key];
  }
  env.AGENTYARD_SESSION_ID = appSessionId;
  return env;
}

/**
 * Hook command: append one JSON line holding only the fields the status logic
 * reads (event name, session id, notification type). Full payloads (tool input
 * and output) are never stored. Uses grep and paste from the login shell.
 */
export function buildHookCommand(statusFile: string): string {
  const fields = `grep -oE '"(hook_event_name|session_id|notification_type)" *: *"[^"]*"' | paste -sd, -`;
  return `printf '{%s}\\n' "$(${fields})" >> '${statusFile}'`;
}

// Claude's wheel speed in fullscreen (xterm's own sensitivity does not reach it: there every wheel
// event goes to Claude as one report). 0 = Default: Claude's or the user's own value stays.
export function claudeScrollEnv(level: unknown): NodeJS.ProcessEnv {
  const valid = typeof level === "number" && Number.isInteger(level) && level >= 1 && level <= 20;
  return valid ? {CLAUDE_CODE_SCROLL_SPEED: String(level)} : {};
}

/**
 * Claude Code runs this as its status line and passes its status JSON on stdin. The latest JSON
 * carrying the account's usage limits (`rate_limits`) is kept in `limitsFile` for the sidebar; the
 * user's own status line, its command in the file named by the first argument, still gets the JSON
 * and prints what it prints. Without one it prints nothing, as Claude shows without a status line.
 */
export function buildStatusLineScript(limitsFile: string): string {
  return `#!/bin/sh
# Agentyard: Claude Code's status line (statusLine in the session's --settings file).
f=${quotePath(limitsFile)}
input=$(cat)
case "$input" in
  *'"rate_limits"'*)
    mkdir -p "$(dirname "$f")" && printf '%s\n' "$input" > "$f.$$.tmp" && mv -f "$f.$$.tmp" "$f" ;;
esac
if [ -n "$1" ] && [ -s "$1" ]; then
  if command -v bash >/dev/null 2>&1; then
    printf '%s\n' "$input" | bash -c "$(cat "$1")"
  else
    printf '%s\n' "$input" | sh -c "$(cat "$1")"
  fi
fi
exit 0
`;
}

/** The statusLine command: run through sh, so the script needs no exec bit. */
export function buildStatusLineCommand(scriptPath: string, nextFile?: string): string {
  return `sh ${quotePath(scriptPath)}${nextFile ? ` ${quotePath(nextFile)}` : ""}`;
}

// Reads one job file; prints a notice when the frontmatter's sessions: line lists this session's id
const JOB_CONTEXT_AWK = String.raw`
{ sub(/\r$/, "") }
NR == 1 { sub(/^\357\273\277/, ""); if ($0 != "---") exit; fm = 1; next }
fm && $0 == "---" { fm = 0; if (!linked) exit; next }
fm && /^title[ \t]*:/ { title = $0; sub(/^title[ \t]*:[ \t]*/, "", title); sub(/[ \t]+$/, "", title)
  if (title ~ /^".*"$/ || title ~ /^\047.*\047$/) title = substr(title, 2, length(title) - 2) }
fm && /^sessions[ \t]*:/ { n = split($0, ids, /[^A-Za-z0-9_-]+/)
  for (i = 2; i <= n; i++) if (ids[i] == ENVIRON["AGENTYARD_SESSION_ID"]) linked = 1 }
!fm && title == "" && /^#[ \t]+/ { title = $0; sub(/^#[ \t]+/, "", title) }
END { if (!linked || fm) exit
  if (title == "") { title = FILENAME; sub(/.*\//, "", title); sub(/\.md$/, "", title) }
  printf "This session is linked to the Agentyard job \"%s\". Its checklist is in %s. Keep it up to date as you work, following the agentyard-jobs skill (%s): tick each item when it is finished, add new steps above the first \"## \" heading, never reword the existing items or touch the frontmatter.\n", title, FILENAME, ENVIRON["AGENTYARD_JOBS_SKILL"] }
`.trim();

/**
 * SessionStart hook command: Claude Code adds what it prints to Claude's context, so the agent knows
 * the job its session is linked to after a start, resume, fork, /clear or compaction. The job files
 * are read each time, so a link made later counts from the next start. Prints nothing without a job.
 */
export function buildJobContextCommand(jobsDir: string, skillFile: string): string {
  // Reads the hook's JSON to the end first: exiting before it is written breaks the writer's pipe (EPIPE)
  return `cat >/dev/null; [ -n "$AGENTYARD_SESSION_ID" ] && for f in ${quotePath(jobsDir)}/*.md; do [ -f "$f" ] && ` +
    `AGENTYARD_JOBS_SKILL=${quotePath(skillFile)} awk '${JOB_CONTEXT_AWK}' "$f"; done; exit 0`;
}

export function buildHookSettings(
  statusFile: string,
  opts: {disableFullscreen?: boolean; statusLine?: {command: string; padding?: number}; jobContextCommand?: string} = {},
): object {
  const command = buildHookCommand(statusFile);
  const hooks = [{type: "command", command}];
  return {
    // Overrides "tui": "fullscreen" of the user's settings: the normal screen has scrollback
    ...(opts.disableFullscreen ? {tui: "default"} : {}),
    // Replaces the user's status line; the script hands the JSON on to it (buildStatusLineScript)
    ...(opts.statusLine ? {statusLine: {type: "command", ...opts.statusLine}} : {}),
    hooks: {
      UserPromptSubmit: [{hooks}],
      PostToolUse: [{matcher: "*", hooks}],
      Notification: [{hooks}],
      Stop: [{hooks}],
      ...(opts.jobContextCommand ? {SessionStart: [{hooks: [{type: "command", command: opts.jobContextCommand, timeout: 10}]}]} : {}),
    },
  };
}

export function buildClaudeCommand(opts: {
  sessionUuid: string;
  isNew: boolean;
  /** start sessionUuid as a fork (copy) of this existing conversation */
  forkFrom?: string;
  skipPermissions: boolean;
  mcpConfigPath?: string;
  settingsPath?: string;
  /** Agentyard's own Claude plugin (installClaudePlugin) */
  pluginDir?: string;
}): string {
  const parts = ["claude"];
  if (opts.forkFrom) {
    parts.push(`--resume ${opts.forkFrom} --fork-session --session-id ${opts.sessionUuid}`);
  } else {
    parts.push(opts.isNew ? `--session-id ${opts.sessionUuid}` : `--resume ${opts.sessionUuid}`);
  }
  if (opts.skipPermissions) parts.push("--dangerously-skip-permissions");
  if (opts.mcpConfigPath) parts.push(`--mcp-config ${quotePath(opts.mcpConfigPath)}`);
  if (opts.settingsPath) parts.push(`--settings ${quotePath(opts.settingsPath)}`);
  if (opts.pluginDir) parts.push(`--plugin-dir ${quotePath(opts.pluginDir)}`);
  return parts.join(" ");
}

const isRecord = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The status line Claude Code would run in `dir` without Agentyard: our --settings replaces it, so
 * Agentyard's script hands the JSON on to it. Claude's order: the project's settings.local.json,
 * the project's settings.json, then the user's. Unreadable files, non-command status lines and
 * Agentyard's own script are skipped.
 */
export function findUserStatusLine(dir: string, home: string, ownScript: string): {command: string; padding?: number} | undefined {
  const files = [
    path.join(dir, ".claude", "settings.local.json"),
    path.join(dir, ".claude", "settings.json"),
    path.join(home, ".claude", "settings.json"),
  ];
  for (const file of files) {
    let settings: unknown;
    try {
      settings = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const line = isRecord(settings) ? settings.statusLine : undefined;
    if (!isRecord(line) || line.type !== "command" || typeof line.command !== "string") continue;
    const command = line.command.trim();
    if (!command || command.includes(ownScript)) continue;
    return typeof line.padding === "number" ? {command, padding: line.padding} : {command};
  }
  return undefined;
}
