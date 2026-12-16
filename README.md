# Agentyard

Agentyard is a desktop app (Electron + TypeScript) for running and organizing many Claude Code and Gemini sessions side by side. Sessions are grouped into projects that can span several working directories, every conversation is kept in one central transcript store, and the terminals can be arranged in a split-pane layout so several agents stay visible at once.

![Agentyard tour: hover cards, workspaces, prompt history, directory picker and side shell](docs/media/tour.gif)

> **Fork of FleetCode.** Agentyard is a fork of [FleetCode](https://github.com/built-by-as/FleetCode) by built-by-as (Amrit Subramanian), based on FleetCode v1.0.1-beta.8 (commit 1cb4afd). Many thanks to the original author; the original project is linked here for reference.

## Features

![Four agents side by side in a 2x2 split, with the project sidebar and status dots](docs/media/01-overview.png)

### Sessions and projects

- **Projects with multiple working directories**: a project owns one or more directories; each session runs in one chosen directory, and directories already used by another session are locked in the picker.
- **Others (standalone sessions)**: sessions that do not belong to any project, shown in their own section.
- **Multiple Coding Agents**: run Claude Code, Gemini CLI, or Codex in your project workspaces and worktrees.
- **Central transcript store**: conversations live in `~/.agentyard/sessions/`; the session directory's `~/.claude/projects` folder contains a symlink to them, so a session can switch directories without losing its history. Existing Claude Code conversations found in `~/.claude/projects` are imported continuously.
- **Usage limits**: the LIMITS panel at the foot of the sidebar shows Claude's 5-hour and weekly limits as Claude Code's status line reports them (Pro and Max plans). The status line is set through `--settings`; a status line of your own keeps working.
- **Status dots via hooks**: running, waiting for approval, done, closed, and open elsewhere, with a per-project "n waiting" counter. The hook settings are passed to `claude` via `--settings`; the global `~/.claude/settings.json` is never modified.
- **Waiting notice**: when a session starts waiting for an approval or an answer while you are not looking at it, a card in the app, a desktop notification, or both (Settings → Waiting Notifications) say so; each stays until you close it, and a click opens the session.
- **Hover card**: hovering a session in the sidebar shows its last summary, last prompt, activity time and directory, without opening it.
- **Fork**: start a new session as a copy of an existing conversation.
- **Favorites**: star a session from its menu; it is listed at the top of its group and never moves to "Older".

| Project with several directories | Session hover card |
|---|---|
| ![Edit Project dialog listing three directories](docs/media/06-project-dirs.png) | ![Hover card with the last summary and last prompt of a session](docs/media/02-hover-card.png) |

### Panes and workspaces

- **Split-pane tree**: drop a session on a pane edge to split it; the 2x2 layout can move its splits linked or independently.
- **Workspaces**: tabs above the panes keep separate pane layouts, each with its own sessions.
- **Per-pane breadcrumb and directory picker**: `project › session › dir ▾ ⎇ branch` above every terminal.
- **Prompt history**: the pane's top line shows the current prompt; its list jumps to any earlier prompt or forks the conversation right before it.
- **Side shell**: a plain terminal under the agent, in the session's directory.
- **Attachments**: add files from a dialog, paste an image from the clipboard, or drag and drop files into a pane.
- **Voice toggle**: sends Claude's `/voice` command to the session.

| Prompt history | Directory picker |
|---|---|
| ![Prompt history list of a session](docs/media/03-prompt-history.png) | ![Directory picker showing which directories are in use](docs/media/04-directory-picker.png) |

![Side shell under the agent running git log](docs/media/05-side-shell.png)

### Interface

- **Notes**: `Ctrl+Shift+N` opens free-form notes, listed most recent first and saved automatically.
- **Learn**: `Ctrl+Shift+L` opens the learning space: concept notes under `~/.agentyard/learn/` grouped by topic, a Markdown preview, a reading list, and an assistant that knows the notes and the session you came from.
- **Quick Open**: `Ctrl+P` searches the files of the active session's project (all its directories) and shows the chosen file read-only; recently opened files come first, and dependency folders such as `node_modules` and `vendor` are skipped.
- **New session shortcut**: `Ctrl+N` opens the New Session dialog for the active session's project.
- **Per-group search** in the sidebar.
- **Resizable, hideable sidebar.**
- **VS Code Dark+ styled UI.**
- Git worktree sessions, terminal settings and MCP server management inherited from FleetCode.

| New session | Terminal settings |
|---|---|
| ![New Session Configuration dialog](docs/media/07-new-session.png) | ![Terminal Settings dialog](docs/media/08-settings.png) |

![Notes modal with a release checklist](docs/media/09-notes.png)

## Prerequisites

- Node.js 18+
- Git
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude` on your `PATH`) and/or Gemini CLI (`gemini` on your `PATH`)

## Development

```bash
npm install
npx @electron/rebuild -f -w node-pty   # rebuild the native terminal module for Electron
npm start                               # build and run
```

Other scripts:

```bash
npm test           # jest
npm run build      # CSS + TypeScript into dist/
npm run dist       # packaged build via electron-builder
```

On Linux, Electron refuses to start when `chrome-sandbox` is not owned by root with mode 4755, and `npm ci` or an Electron update resets it. `./start-agentyard.sh` checks this on every start: it offers to fix the file with `sudo`, and uses `--no-sandbox` with a warning only when the file stays unfixed. To fix it by hand:

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

## Data locations

- `~/.agentyard/` holds the app's own data:
  - `sessions/`: central transcript store (symlinked from `~/.claude/projects/<dir>/`)
  - `status/`: per-session hook status
  - `hooks/`: per-session hook settings
- `~/.config/agentyard/` (Electron userData; `~/.config/Agentyard/` for a packaged build): settings, projects and sessions (`config.json`) and UI state.
- `~/agentyard-scratch/`: working folder of the Others (standalone) sessions, created on first use.
  - `attachments/`: pasted clipboard images (kept in a non-hidden directory so Snap-confined agents like Antigravity CLI can read them).

Process detection for the "open elsewhere" state is Linux-only and reads `/proc`.

### Migrating from FleetCode

**Close FleetCode before the first launch of Agentyard.** On first launch Agentyard migrates FleetCode's data once:

1. Settings are copied from FleetCode's userData folder: `~/.config/fleetcode` → `~/.config/agentyard` when run from source, `~/.config/FleetCode` → `~/.config/Agentyard` for packaged builds. Only `config.json`, `Local Storage`, `Session Storage` and `Preferences` are copied; the old folder is kept as a backup. A failed copy is retried on the next launch.
2. `~/.fleetcode` is moved to `~/.agentyard`, and `~/.fleetcode` is left behind as a symlink to it, so every existing link keeps working.
3. The Others folder `~/fleetcode-scratch` is moved to `~/agentyard-scratch` (again with a symlink left at the old path), its Claude project folder under `~/.claude/projects` is renamed to match, and the stored paths in `config.json` are updated.
4. The transcript links under `~/.claude/projects` that point into `~/.fleetcode/` are retargeted to `~/.agentyard/`, one at a time and atomically. Real files are never touched.

Nothing is deleted or overwritten. If both the old and the new folder already exist as real folders, that step is skipped and a warning is shown in the sidebar.

> **Note:** When Agentyard is launched from inside a Claude Code session, it strips the nested-session environment variables before starting `claude`, otherwise transcripts are not written.

## Troubleshooting

### macOS: "App can't be opened because it is from an unidentified developer"

```bash
xattr -cr /path/to/Agentyard.app
```

### Claude Code works in the wrong directory

Disable "Auto connect to IDE" (`claude config`, set `autoConnectToIde` to `false`) so Claude Code stays in the session's directory or worktree.

## License

ISC. See [LICENSE](LICENSE). Copyright (c) 2025 built-by-as (Amrit Subramanian), Copyright (c) 2026 Mehmet Kirkoca.
