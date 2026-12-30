import {FitAddon} from "@xterm/addon-fit";
import {SearchAddon} from "@xterm/addon-search";
import {Terminal} from "xterm";
import {buildPathPaste} from "./attach-paste";
import {pasteFromClipboard, sanitizePaste} from "./clipboard-paste";
import {escapeHtml} from "./html-utils";
import {Note, noteTitle} from "./notes-model";
import {LEARN_STATUSES, LearnStatus, parseConcept, setConceptStatus, STATUS_LABEL, STATUS_MARK, toggleCheckbox} from "./learn-model";
// Types only: erased by esbuild, so none of learn-store's fs code reaches the renderer bundle
import type {LearnSaveResult, LearnTopic} from "./learn-store";
import {jobFilterSummary, jobFiltersActive, jobLabel, jobMatchesFilters, jobProgress, mergeOrder, moveInOrder, nextJobSort, parseJobFilters, parseJobSort, sessionChip, sessionUrgency, sortJobs} from "./jobs-model";
import type {JobFilterChips, JobFilters, JobItem, JobPriority, JobPriorityChip, JobSessionChip, JobSort, JobSortKey, JobStatusChip} from "./jobs-model";
import type {JobSummary} from "./jobs-store";
import {learnPreviewMode, renderLearnMarkdown} from "./learn-preview";
import {fileKey, mergeFiles, rankFiles} from "./fuzzy-match";
import {mcpServerDetailsHtml} from "./mcp-utils";
import {findImageTags, PastedImage} from "./transcript-images";
import {FileView, PersistedSession, Project, QuickOpenFile, SessionConfig, SessionRuntime, SessionStatus, SessionType} from "./types";
import {isStandaloneProject, STANDALONE_PROJECT_ID, STANDALONE_PROJECT_NAME} from "./project-constants";
import {buildSidebar, buildStandaloneGroup, SidebarGroup, filterSidebarGroup, formatAge, moveProjectInOrder} from "./sidebar-model";
import {isClaudeSessionReady, isCopyKey, resyncViewport, TERMINAL_FULL_RESET} from "./terminal-utils";
import {findCountLabel, isFindKey} from "./terminal-find";
import {needsWaitingNotice, parseWaitingNoticeMode, WaitingNoticeMode, waitingNoticeTargets} from "./session-status";
import {formatAgo, formatResetIn, LimitWindow, STALE_AFTER_MS, ToolLimits, windowView} from "./usage-limits";
import {CUSTOM_EDITOR_ID, DEFAULT_EDITOR_ID, EDITOR_PRESETS, editorName, NO_EDITOR_ID} from "./editor-presets";
import {currentPromptIndex, GEMINI_PROMPT_GLYPH, hasJumpToBottom, PROMPT_GLYPH, seekStep} from "./sticky-prompt";
import {AGY_MODES, AgyMode, AgyModelFamily, agyEffortsFor, agyModelCommand, parseAgyFooter} from "./antigravity-screen";
import {buildLevel6Prompt, buildSkillifyPrompt, EFFORT_LEVELS, GeminiApprovalMode, geminiModeKey, GEMINI_MODEL_CHOICES, GEMINI_PERMISSION_MODES, MODEL_CHOICES, modelLabel, parseGeminiApprovalMode, parsePermissionMode, PERMISSION_MODES, PermissionMode, skillifyTargetDir, SlashCommand} from "./prompt-choices";
import {
  applyTemplate,
  assignSession,
  canAssign,
  canSplit,
  clampShellRatio,
  closePane,
  isRepeatClick,
  createPaneState,
  crossHandle,
  dropZone,
  ensureInTabOrder,
  focusedSession,
  focusPane,
  is2x2,
  LAYOUTS,
  LayoutKind,
  LeafNode,
  leaves,
  MAX_PANES,
  movePane,
  moveTab,
  paneRects,
  paneOfSession,
  paneSession,
  PaneState,
  parsePaneState,
  setLinkedSplits,
  setRatio,
  shellRatioAt,
  showSession,
  Side,
  splitPane,
  splitterSpecs,
  swapPanes,
  tabInsertBefore,
  templateOf,
  togglePanePin,
  visibleSessions,
} from "./pane-layout";
import {
  activeWorkspace,
  addWorkspace,
  createWorkspaceState,
  DEFAULT_WORKSPACE_ID,
  deleteWorkspace,
  forgetSession,
  moveSessionTo,
  nextWorkspaceName,
  parseWorkspaceState,
  pruneWorkspaces,
  removeSessionFromWorkspaces,
  renameWorkspace,
  reorderWorkspace,
  setSidebarFilter,
  showsInSidebar,
  switchWorkspace,
  waitingByWorkspace,
  withActivePanes,
  WorkspaceState,
  workspaceOf,
} from "./workspace-model";
import {baseName, samePath} from "./renderer-path";

interface Session {
  id: string;
  terminal: Terminal | null;
  fitAddon: FitAddon | null;
  element: HTMLDivElement | null;
  name: string;
  config: SessionConfig;
  worktreePath?: string;
  hasActivePty: boolean;
  status?: SessionStatus;
  meta: PersistedSession;
}

interface McpServer {
  name: string;
  connected?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  type?: "stdio" | "sse";
}

interface TerminalSettings {
  fontFamily: string;
  fontSize: number;
  theme: string; // Theme preset name
  cursorBlink: boolean;
  worktreeDir: string;
  editor: string; // EDITOR_PRESETS id, "custom" or "none" (no button)
  editorCommand: string; // custom editor: program and arguments, {dir} = the session's directory
  scrollSpeed: number; // mouse wheel level, 0 = Default
  disableClaudeFullscreen: boolean; // Claude on the normal screen (real scrollback and scrollbar)
  waitingNotice: WaitingNoticeMode; // a session waiting for you: card in the app, desktop notification, or both
}

interface ThemeColors {
  background: string;
  foreground: string;
  cursor?: string;
  cursorAccent?: string;
  selection?: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
}

// Theme presets
const THEME_PRESETS: Record<string, ThemeColors> = {
  "vscode-dark": {
    background: "#1e1e1e",
    foreground: "#cccccc",
    cursor: "#aeafad",
    selection: "#264f78",
    black: "#000000",
    red: "#cd3131",
    green: "#0dbc79",
    yellow: "#e5e510",
    blue: "#2472c8",
    magenta: "#bc3fbc",
    cyan: "#11a8cd",
    white: "#e5e5e5",
    brightBlack: "#666666",
    brightRed: "#f14c4c",
    brightGreen: "#23d18b",
    brightYellow: "#f5f543",
    brightBlue: "#3b8eea",
    brightMagenta: "#d670d6",
    brightCyan: "#29b8db",
    brightWhite: "#e5e5e5",
  },
  "macos-light": {
    background: "#ffffff",
    foreground: "#000000",
    cursor: "#000000",
    selection: "#b4d5fe",
    black: "#000000",
    red: "#c23621",
    green: "#25bc24",
    yellow: "#adad27",
    blue: "#492ee1",
    magenta: "#d338d3",
    cyan: "#33bbc8",
    white: "#cbcccd",
    brightBlack: "#818383",
    brightRed: "#fc391f",
    brightGreen: "#31e722",
    brightYellow: "#eaec23",
    brightBlue: "#5833ff",
    brightMagenta: "#f935f8",
    brightCyan: "#14f0f0",
    brightWhite: "#e9ebeb",
  },
  "macos-dark": {
    background: "#000000",
    foreground: "#ffffff",
    cursor: "#ffffff",
    selection: "#4d4d4d",
    black: "#000000",
    red: "#c23621",
    green: "#25bc24",
    yellow: "#adad27",
    blue: "#492ee1",
    magenta: "#d338d3",
    cyan: "#33bbc8",
    white: "#cbcccd",
    brightBlack: "#818383",
    brightRed: "#fc391f",
    brightGreen: "#31e722",
    brightYellow: "#eaec23",
    brightBlue: "#5833ff",
    brightMagenta: "#f935f8",
    brightCyan: "#14f0f0",
    brightWhite: "#e9ebeb",
  },
  "solarized-dark": {
    background: "#002b36",
    foreground: "#839496",
    cursor: "#839496",
    selection: "#073642",
    black: "#073642",
    red: "#dc322f",
    green: "#859900",
    yellow: "#b58900",
    blue: "#268bd2",
    magenta: "#d33682",
    cyan: "#2aa198",
    white: "#eee8d5",
    brightBlack: "#002b36",
    brightRed: "#cb4b16",
    brightGreen: "#586e75",
    brightYellow: "#657b83",
    brightBlue: "#839496",
    brightMagenta: "#6c71c4",
    brightCyan: "#93a1a1",
    brightWhite: "#fdf6e3",
  },
  "dracula": {
    background: "#282a36",
    foreground: "#f8f8f2",
    cursor: "#f8f8f2",
    selection: "#44475a",
    black: "#21222c",
    red: "#ff5555",
    green: "#50fa7b",
    yellow: "#f1fa8c",
    blue: "#bd93f9",
    magenta: "#ff79c6",
    cyan: "#8be9fd",
    white: "#f8f8f2",
    brightBlack: "#6272a4",
    brightRed: "#ff6e6e",
    brightGreen: "#69ff94",
    brightYellow: "#ffffa5",
    brightBlue: "#d6acff",
    brightMagenta: "#ff92df",
    brightCyan: "#a4ffff",
    brightWhite: "#ffffff",
  },
  "one-dark": {
    background: "#282c34",
    foreground: "#abb2bf",
    cursor: "#528bff",
    selection: "#3e4451",
    black: "#282c34",
    red: "#e06c75",
    green: "#98c379",
    yellow: "#e5c07b",
    blue: "#61afef",
    magenta: "#c678dd",
    cyan: "#56b6c2",
    white: "#abb2bf",
    brightBlack: "#5c6370",
    brightRed: "#e06c75",
    brightGreen: "#98c379",
    brightYellow: "#e5c07b",
    brightBlue: "#61afef",
    brightMagenta: "#c678dd",
    brightCyan: "#56b6c2",
    brightWhite: "#ffffff",
  },
  "github-dark": {
    background: "#0d1117",
    foreground: "#c9d1d9",
    cursor: "#58a6ff",
    selection: "#163c61",
    black: "#484f58",
    red: "#ff7b72",
    green: "#3fb950",
    yellow: "#d29922",
    blue: "#58a6ff",
    magenta: "#bc8cff",
    cyan: "#39c5cf",
    white: "#b1bac4",
    brightBlack: "#6e7681",
    brightRed: "#ffa198",
    brightGreen: "#56d364",
    brightYellow: "#e3b341",
    brightBlue: "#79c0ff",
    brightMagenta: "#d2a8ff",
    brightCyan: "#56d4dd",
    brightWhite: "#f0f6fc",
  },
};

// Detect system theme
function getSystemTheme(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

// Default settings - macOS Terminal matching system theme
const DEFAULT_SETTINGS: TerminalSettings = {
  fontFamily: "Menlo, Monaco, 'Courier New', monospace",
  fontSize: 11,
  theme: "vscode-dark",
  cursorBlink: false,
  worktreeDir: "", // filled from the home dir at startup (see loadHomeWorktreeDir)
  editor: DEFAULT_EDITOR_ID,
  editorCommand: "",
  scrollSpeed: 0,
  disableClaudeFullscreen: false,
  waitingNotice: "in-app",
};

const sessions = new Map<string, Session>();
let activeSessionId: string | null = null;
let sessionModalId: string | null = null;
let imagePreviewSessionId: string | null = null;
let projects: Project[] = [];
let runtime: Record<string, SessionRuntime> = {};
let syncWarnings: string[] = [];
// Accordion flags that survive restarts: every change is written to localStorage (per viewer)
class PersistedFlags extends Map<string, boolean> {
  constructor(private readonly storageKey: string) {
    super();
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      if (saved && typeof saved === "object") {
        for (const [k, v] of Object.entries(saved)) if (typeof v === "boolean") super.set(k, v);
      }
    } catch (error) {
      console.error(`Error restoring ${storageKey}:`, error);
    }
  }

  set(key: string, value: boolean): this {
    super.set(key, value);
    // storageKey is unset while the base constructor runs; nothing to save then
    if (!this.storageKey) return this;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(Object.fromEntries(this)));
    } catch (error) {
      console.error(`Error saving ${this.storageKey}:`, error);
    }
    return this;
  }
}

const collapsedProjects = new PersistedFlags("collapsedGroups"); // true = collapsed (default expanded)
const olderExpanded = new PersistedFlags("olderExpanded"); // true = expanded (default collapsed)
const archiveExpanded = new PersistedFlags("archiveExpanded"); // true = expanded (default collapsed)
const OTHER_PROJECT_ID = "__other__";

// Project order in the PROJECTS section (drag & drop), remembered per viewer; OTHERS is a
// separate section and always stays below.
const PROJECT_ORDER_KEY = "projectOrder";
const PROJECT_DRAG_MIME = "application/x-agentyard-project";

function loadProjectOrder(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROJECT_ORDER_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch (error) {
    console.error("Error restoring project order:", error);
    return [];
  }
}

function saveProjectOrder(order: string[]) {
  try {
    localStorage.setItem(PROJECT_ORDER_KEY, JSON.stringify(order));
  } catch (error) {
    console.error("Error saving project order:", error);
  }
}

function clearProjectDropMarkers() {
  document.querySelectorAll(".project-header.drop-before, .project-header.drop-after")
    .forEach(el => el.classList.remove("drop-before", "drop-after"));
}

// Make a project header draggable and a drop target for reordering projects
function wireProjectReorder(header: HTMLElement, pid: string, orderedIds: string[]) {
  header.draggable = true;
  header.addEventListener("dragstart", (e) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(PROJECT_DRAG_MIME, pid);
    e.dataTransfer.effectAllowed = "move";
  });
  header.addEventListener("dragend", clearProjectDropMarkers);
  header.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes(PROJECT_DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = header.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    clearProjectDropMarkers();
    header.classList.add(after ? "drop-after" : "drop-before");
  });
  header.addEventListener("dragleave", (e) => {
    if (!header.contains(e.relatedTarget as Node | null)) header.classList.remove("drop-before", "drop-after");
  });
  header.addEventListener("drop", (e) => {
    const moved = e.dataTransfer?.getData(PROJECT_DRAG_MIME);
    const after = header.classList.contains("drop-after");
    clearProjectDropMarkers();
    if (!moved) return;
    e.preventDefault();
    e.stopPropagation();
    saveProjectOrder(moveProjectInOrder(orderedIds, moved, pid, after));
    renderSidebar();
  });
}
let mcpServers: McpServer[] = [];
let mcpPollerActive = false;
let terminalSettings: TerminalSettings = { ...DEFAULT_SETTINGS };

// Read only, to migrate the pre-workspace layout into the Default workspace
const PANE_STATE_KEY = "paneLayout";
const WORKSPACES_KEY = "workspaces";
const SESSION_DRAG_MIME = "application/x-agentyard-session";
const PANE_DRAG_MIME = "application/x-agentyard-pane";
const WORKSPACE_DRAG_MIME = "application/x-agentyard-workspace";
// Source of truth for workspaces; paneState is the active workspace's working copy
let workspaceState: WorkspaceState = loadWorkspaceState();
let paneState: PaneState = activeWorkspace(workspaceState).panes;

// Track activity timers for each session
const activityTimers = new Map<string, NodeJS.Timeout>();

async function loadAndPopulateBranches(
  directory: string,
  selectedBranch?: string
): Promise<void> {
  const branches = await window.agentyard.invoke("get-branches", directory);
  existingBranches = branches;
  parentBranchSelect.innerHTML = "";

  if (branches.length === 0) {
    parentBranchSelect.innerHTML = '<option value="">No git repository found</option>';
  } else {
    branches.forEach((branch: string) => {
      const option = document.createElement("option");
      option.value = branch;
      option.textContent = branch;
      if (branch === selectedBranch) {
        option.selected = true;
      }
      parentBranchSelect.appendChild(option);
    });
  }
}

// Pane prompt line: the prompt whose answer is at the top of the terminal, tracked from the screen
interface StickyPromptController {
  term: Terminal;
  prompts(): string[];
  currentIndex(): number | null;
  refreshPrompts(): void;
  /** Scroll until the prompt at `target` sits on the top rows */
  scrollToPrompt(target: number): Promise<void>;
}
const stickyPrompts = new Map<string, StickyPromptController>();
const STICKY_RESCAN_DELAY_MS = 100;
const SEEK_MAX_STEPS = 400;
const SEEK_STEP_TIMEOUT_MS = 150;

function createStickyPrompt(sessionId: string, term: Terminal): StickyPromptController {
  let prompts: string[] = [];
  let index: number | null = null;
  let rescanTimer: NodeJS.Timeout | null = null;

  let seekToken = 0;
  // Each CLI echoes prompts with its own glyph
  const glyph = () => {
    const agent = sessions.get(sessionId)?.config.codingAgent;
    return agent === "gemini" ? GEMINI_PROMPT_GLYPH : agent === "antigravity" ? AGY_PROMPT_GLYPH : PROMPT_GLYPH;
  };

  // Only the visible rows: fullscreen Claude Code scrolls its own view, so the screen is all there is
  const visibleLines = () => {
    const buffer = term.buffer.active;
    const lines: string[] = [];
    for (let i = buffer.viewportY; i < buffer.viewportY + term.rows; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
    }
    return lines;
  };

  const isScrolledUp = (lines: string[]) => {
    const buffer = term.buffer.active;
    return buffer.viewportY < buffer.baseY || hasJumpToBottom(lines);
  };

  const rescan = () => {
    rescanTimer = null;
    const lines = visibleLines();
    const next = currentPromptIndex(lines, prompts, isScrolledUp(lines), index, glyph());
    if (next === index) return;
    index = next;
    renderPanePromptOf(sessionId);
  };
  const scheduleRescan = () => {
    if (!rescanTimer) rescanTimer = setTimeout(rescan, STICKY_RESCAN_DELAY_MS);
  };

  term.onWriteParsed(scheduleRescan);
  term.onScroll(scheduleRescan);
  term.onRender(scheduleRescan); // user scrolling repaints even where onScroll stays silent

  // One wheel notch: fullscreen Claude Code tracks the mouse and scrolls its own view, so the
  // notch goes to the PTY as an SGR wheel report, as xterm sends it; otherwise xterm scrolls itself
  const scrollOneStep = (direction: "up" | "down"): Promise<void> => {
    if (term.modes.mouseTrackingMode === "none") {
      term.scrollLines(direction === "up" ? -1 : 1);
      return Promise.resolve();
    }
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        parsed.dispose();
        resolve();
      };
      const timer = setTimeout(done, SEEK_STEP_TIMEOUT_MS);
      const parsed = term.onWriteParsed(done);
      const button = direction === "up" ? 64 : 65;
      window.agentyard.send("session-input", sessionId, `\x1b[<${button};1;${Math.ceil(term.rows / 2)}M`);
    });
  };

  const controller: StickyPromptController = {
    term,
    prompts: () => prompts,
    currentIndex: () => index,
    refreshPrompts() {
      window.agentyard.invoke("get-session-prompts", sessionId)
        .then((next: string[]) => {
          prompts = next; // only ever grows, so the current index stays valid
          renderPanePromptOf(sessionId); // the list button follows the prompt count
          scheduleRescan();
        })
        .catch(error => console.error(`Failed to load prompts of session ${sessionId}:`, error));
    },
    async scrollToPrompt(target: number) {
      const token = ++seekToken; // a newer request cancels this one
      // In fullscreen the top row is Claude Code's sticky header, which echoes a prompt of its own
      const skipRows = term.buffer.active.type === "alternate" ? 1 : 0;
      let current = index;
      let last: "up" | "down" | null = null;
      for (let step = 0; step < SEEK_MAX_STEPS && token === seekToken; step++) {
        const lines = visibleLines();
        const scrolledUp = isScrolledUp(lines);
        current = currentPromptIndex(lines, prompts, scrolledUp, current, glyph());
        const next = seekStep(lines, prompts, target, skipRows, scrolledUp, current, glyph());
        // A turn means the target was passed without being recognised: stop next to it
        if (next === "done" || (last !== null && next !== last)) break;
        last = next;
        await scrollOneStep(next);
      }
      scheduleRescan();
    },
  };
  controller.refreshPrompts();
  return controller;
}

// Fill a pane's prompt line from the session it shows; the line stays even when empty, so the
// terminal height never changes
function renderPanePrompt(pane: HTMLElement, sessionId: string | undefined): void {
  const line = pane.querySelector(".pane-prompt") as HTMLElement | null;
  if (!line) return;
  const sticky = sessionId ? stickyPrompts.get(sessionId) : undefined;
  const current = sticky?.currentIndex() ?? null;
  const prompt = sticky && current !== null ? sticky.prompts()[current] ?? null : null;
  (line.querySelector(".pane-prompt-text") as HTMLElement).textContent = prompt ? prompt.replace(/\s+/g, " ").trim() : "";
  line.classList.toggle("empty", !prompt);
  (line.querySelector(".pane-prompt-text") as HTMLElement).title = prompt ?? "";
  (line.querySelector(".pane-prompt-list") as HTMLButtonElement).disabled = !sticky || sticky.prompts().length === 0;
}

// Prompt list under a pane's prompt line, in conversation order; picking one scrolls to it
let promptPickerCloser: (() => void) | null = null;
let promptPickerLeafId: number | null = null;

function openPromptPicker(leafId: number, anchor: HTMLElement): void {
  promptPickerCloser?.();
  const sessionId = paneSession(paneState, leafId);
  const sticky = sessionId ? stickyPrompts.get(sessionId) : undefined;
  if (!sticky) return;
  const prompts = sticky.prompts();
  if (prompts.length === 0) return;
  const current = sticky.currentIndex();

  // Forking right before a prompt rewrites a Claude transcript; other agents have no such fork
  const session = sessionId ? sessions.get(sessionId) : undefined;
  const canForkAt = !!session && isLocalClaude(session.config);

  const popover = document.createElement("div");
  popover.className = "prompt-picker";
  popover.innerHTML = prompts.map((prompt, idx) => {
    const oneLine = escapeHtml(prompt.replace(/\s+/g, " ").trim());
    // The first prompt has nothing before it to fork from
    const fork = canForkAt && idx > 0
      ? `<span class="prompt-picker-fork" data-idx="${idx}" title="Fork the conversation right before this prompt">Fork</span>`
      : "";
    return `<button class="prompt-picker-row${idx === current ? " current" : ""}" data-idx="${idx}" title="${escapeHtml(prompt)}">
      <span class="prompt-picker-number">${idx + 1}</span><span class="prompt-picker-text">${oneLine}</span>${fork}</button>`;
  }).join("");

  const position = () => {
    const rect = anchor.getBoundingClientRect();
    popover.style.top = `${rect.bottom + 2}px`;
    popover.style.right = `${Math.max(4, window.innerWidth - rect.right)}px`;
  };
  position();
  document.body.appendChild(popover);
  popover.querySelector(".prompt-picker-row.current")?.scrollIntoView({block: "nearest"});
  window.addEventListener("resize", position);

  const onDocClick = (e: MouseEvent) => {
    if (!popover.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  function close() {
    popover.remove();
    document.removeEventListener("click", onDocClick, true);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", position);
    if (promptPickerCloser === close) {
      promptPickerCloser = null;
      promptPickerLeafId = null;
    }
  }
  promptPickerCloser = close;
  promptPickerLeafId = leafId;
  document.addEventListener("click", onDocClick, true);
  document.addEventListener("keydown", onKey);

  popover.querySelectorAll<HTMLButtonElement>(".prompt-picker-row").forEach(row => {
    row.addEventListener("click", (e) => {
      close();
      const idx = Number(row.dataset.idx);
      if ((e.target as HTMLElement).closest(".prompt-picker-fork")) {
        window.agentyard.send("fork-session-at", sessionId, idx, prompts[idx]);
      } else {
        scrollPaneToPrompt(sticky, idx);
      }
    });
  });
}

function scrollPaneToPrompt(sticky: StickyPromptController, target: number): void {
  sticky.scrollToPrompt(target)
    .catch(error => console.error(`Failed to scroll to prompt ${target + 1}:`, error))
    .finally(() => sticky.term.focus());
}

function renderPanePromptOf(sessionId: string): void {
  const leafId = paneOfSession(paneState, sessionId);
  const pane = leafId === null ? undefined : paneElements.get(leafId);
  if (pane) renderPanePrompt(pane, sessionId);
}

// ---- Side shell: a plain shell under a session's agent terminal, inside the pane showing it ----
// It belongs to the session (moves with it between panes and workspaces), keeps running while
// hidden, and dies with the session. Not restored after a restart.
interface SideShell {
  terminal: Terminal;
  fitAddon: FitAddon;
  panel: HTMLDivElement;
  host: HTMLDivElement;
  visible: boolean;
}

const sideShells = new Map<string, SideShell>();
const SHELL_RATIO_KEY = "sideShellRatio";
let shellRatio = loadShellRatio();

function loadShellRatio(): number {
  try {
    return clampShellRatio(Number(localStorage.getItem(SHELL_RATIO_KEY) ?? NaN));
  } catch {
    return clampShellRatio(undefined);
  }
}

function saveShellRatio() {
  try {
    localStorage.setItem(SHELL_RATIO_KEY, String(shellRatio));
  } catch (error) {
    console.error("Error saving the side shell height:", error);
  }
}

// xterm's default OSC 8 handler calls window.open, which the window denies (window-security.ts):
// the link is confirmed here and main opens it in the default browser. The text shown can differ
// from the target, so the confirm names the real URL.
const terminalLinkHandler = {
  activate(_event: MouseEvent, uri: string) {
    if (!confirm(`Open this link in your browser?\n\n${uri}`)) return;
    window.agentyard.invoke("open-external-link", uri).catch((error: unknown) => {
      showToast(error instanceof Error ? error.message : String(error), "error");
    });
  },
};

function terminalOptions() {
  return {
    cursorBlink: terminalSettings.cursorBlink,
    fontSize: terminalSettings.fontSize,
    fontFamily: terminalSettings.fontFamily,
    theme: THEME_PRESETS[terminalSettings.theme] || THEME_PRESETS["macos-dark"],
    scrollSensitivity: terminalSettings.scrollSpeed || 1,
    linkHandler: terminalLinkHandler,
  };
}

// The breadcrumb's >_ needs a running session with a directory
function canOpenSideShell(session: Session): boolean {
  return session.hasActivePty && !!(session.worktreePath || session.config.projectDir);
}

// xterm has no copy of its own: a selection goes to the clipboard as soon as it is made, and copy
// keys put it there instead of reaching the program (Ctrl+C without a selection still interrupts).
// A right click pastes the clipboard (bracketed when the program asks for it).
function attachClipboard(term: Terminal, element: HTMLElement) {
  // Otherwise (macOS default) the right click selects a word, which copy-on-select puts on the
  // clipboard before the paste reads it
  term.options.rightClickSelectsWord = false;
  element.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    void pasteFromClipboard(
      () => window.agentyard.invoke("clipboard-read-text") as Promise<string>,
      (text) => term.paste(text),
      (message) => showToast(`Paste failed: ${message}`, "error"),
    );
    term.focus();
  });
  // xterm's own paste (Ctrl+Shift+V, the menu) does not clean the text either, so it is taken first
  element.addEventListener("paste", (e) => {
    if (!e.clipboardData || !term.element?.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    term.paste(sanitizePaste(e.clipboardData.getData("text/plain")));
  }, {capture: true});
  term.onSelectionChange(() => {
    if (!term.hasSelection() || findSelecting) return;
    window.agentyard.invoke("clipboard-write-text", term.getSelection())
      .catch((error) => console.error("Copying the terminal selection failed:", error));
  });
  term.attachCustomKeyEventHandler((e) => {
    if (!isCopyKey(e, term.hasSelection())) return true;
    window.agentyard.invoke("clipboard-write-text", term.getSelection())
      .catch((error) => showToast(`Copy failed: ${error instanceof Error ? error.message : String(error)}`, "error"));
    term.clearSelection();
    e.preventDefault();
    return false;
  });
}

function createSideShell(sessionId: string): SideShell {
  const terminal = new Terminal(terminalOptions());
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  const panel = document.createElement("div");
  panel.className = "side-shell";
  const handle = document.createElement("div");
  handle.className = "side-shell-handle";
  handle.title = "Drag to resize";
  const host = document.createElement("div");
  host.className = "side-shell-host";
  panel.append(handle, host);
  attachClipboard(terminal, host);
  handle.addEventListener("mousedown", (e) => startShellResize(e, panel));
  terminal.onData((data) => window.agentyard.send("side-shell-input", sessionId, data));
  return {terminal, fitAddon, panel, host, visible: true};
}

async function toggleSideShell(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;
  const existing = sideShells.get(sessionId);
  if (existing) {
    existing.visible = !existing.visible;
    afterSideShellChange();
    if (existing.visible) existing.terminal.focus();
    else session.terminal?.focus();
    return;
  }
  if (!canOpenSideShell(session)) return;
  const shell = createSideShell(sessionId);
  sideShells.set(sessionId, shell);
  afterSideShellChange();
  const dims = shell.fitAddon.proposeDimensions();
  try {
    const result = await window.agentyard.invoke("side-shell-start", sessionId, dims?.cols ?? 80, dims?.rows ?? 12) as
      {ok: boolean; error?: string};
    if (!result.ok) {
      disposeSideShell(sessionId);
      showToast(result.error ?? "Could not start a shell", "error");
      return;
    }
    shell.terminal.focus();
  } catch (error) {
    disposeSideShell(sessionId);
    showToast(`side-shell-start failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

// Session closed or deleted, or the shell exited: main kills/has killed the process
function disposeSideShell(sessionId: string) {
  const shell = sideShells.get(sessionId);
  if (!shell) return;
  sideShells.delete(sessionId);
  shell.panel.remove();
  shell.terminal.dispose();
  afterSideShellChange();
}

function afterSideShellChange() {
  renderPanes();
  renderPaneBreadcrumbs();
  window.dispatchEvent(new Event("resize"));
}

// Place each shown session's visible shell panel into its pane; others leave the DOM (state kept)
function renderSideShells(shown: Set<string>) {
  sideShells.forEach((shell, id) => {
    if ((!shell.visible || !shown.has(id)) && shell.panel.isConnected) shell.panel.remove();
  });
  paneElements.forEach((pane, leafId) => {
    const id = paneSession(paneState, leafId);
    const shell = id ? sideShells.get(id) : undefined;
    const open = !!shell && shell.visible && !!sessions.get(id!)?.element;
    pane.classList.toggle("shell-open", open);
    pane.style.setProperty("--shell-ratio", String(shellRatio));
    if (!open || !shell) return;
    const moved = shell.panel.parentElement !== pane;
    if (moved) pane.appendChild(shell.panel);
    // First time on screen: open now so xterm measures a real cell size
    if (!shell.terminal.element) shell.terminal.open(shell.host);
    else if (moved) resyncViewport(shell.terminal);
  });
}

function refitSideShells() {
  sideShells.forEach((shell, id) => {
    if (!shell.panel.isConnected || !shell.terminal.element) return;
    const dims = shell.fitAddon.proposeDimensions();
    if (!dims) return;
    shell.fitAddon.fit();
    window.agentyard.send("side-shell-resize", id, dims.cols, dims.rows);
  });
}

// Splitter on the panel's top edge: one height for every pane, remembered across restarts
function startShellResize(e: MouseEvent, panel: HTMLElement) {
  const pane = panel.parentElement;
  if (!pane) return;
  e.preventDefault();
  e.stopPropagation();
  const onMove = (ev: MouseEvent) => {
    const rect = pane.getBoundingClientRect();
    shellRatio = shellRatioAt(rect.top, rect.height, ev.clientY);
    paneElements.forEach(p => p.style.setProperty("--shell-ratio", String(shellRatio)));
    refitVisibleTerminals();
  };
  const onUp = () => {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
    document.body.classList.remove("shell-resizing");
    saveShellRatio();
  };
  document.body.classList.add("shell-resizing");
  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", onUp);
}

window.agentyard.on("side-shell-output", (sessionId: string, data: string) => {
  sideShells.get(sessionId)?.terminal.write(data);
});

// `exit` in the shell closes the panel; >_ starts a fresh one
window.agentyard.on("side-shell-exit", (sessionId: string) => {
  const hadFocus = sideShells.get(sessionId)?.panel.contains(document.activeElement);
  disposeSideShell(sessionId);
  if (hadFocus) sessions.get(sessionId)?.terminal?.focus();
});

function createTerminalUI(sessionId: string) {
  const themeColors = THEME_PRESETS[terminalSettings.theme] || THEME_PRESETS["macos-dark"];

  const term = new Terminal({
    cursorBlink: terminalSettings.cursorBlink,
    fontSize: terminalSettings.fontSize,
    fontFamily: terminalSettings.fontFamily,
    theme: themeColors,
    scrollSensitivity: terminalSettings.scrollSpeed || 1,
    linkHandler: terminalLinkHandler,
    // SearchAddon highlights matches with registerDecoration, still a proposed API in xterm 5.3
    allowProposedApi: true,
  });

  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const searchAddon = new SearchAddon();
  term.loadAddon(searchAddon);
  terminalFinds.set(sessionId, {addon: searchAddon, bar: null});

  const sessionElement = document.createElement("div");
  sessionElement.className = "session-wrapper";
  sessionElement.id = `session-${sessionId}`;
  attachClipboard(term, sessionElement);

  const container = document.getElementById("session-container");
  if (container) {
    container.appendChild(sessionElement);
  }

  // term.open() waits until renderPanes shows the element: opened inside the hidden
  // container, xterm measures a 0px cell, so the first fit is skipped and the PTY
  // keeps its 80x30 spawn size while the terminal shows 80x24.

  stickyPrompts.set(sessionId, createStickyPrompt(sessionId, term));
  if (sessions.get(sessionId)?.config.codingAgent === "claude") registerImageLinks(sessionId, term);

  term.onData((data) => {
    window.agentyard.send("session-input", sessionId, data);
  });

  // Listen for bell character to mark unread activity
  term.onBell(() => {
    if (!isShownInPane(sessionId)) {
      markSessionAsUnread(sessionId);
    }
  });

  return { terminal: term, fitAddon, element: sessionElement };
}

// Find in terminal (Ctrl+Shift+F): every session terminal carries a SearchAddon; its find bar is
// built on first use, over the top right of the terminal
interface TerminalFind {
  addon: SearchAddon;
  bar: HTMLElement | null;
}
const terminalFinds = new Map<string, TerminalFind>();
// A match is shown as a selection, which copy-on-select would otherwise put on the clipboard
let findSelecting = false;
const FIND_DECORATIONS = {
  matchBackground: "#623315",
  activeMatchBackground: "#515c6a",
  activeMatchBorder: "#d18616",
  matchOverviewRuler: "#d18616",
  activeMatchColorOverviewRuler: "#a0a0a0",
};

function runFind(find: TerminalFind, query: string, backwards: boolean, incremental = false) {
  const caseSensitive = find.bar?.querySelector(".terminal-find-case")?.classList.contains("active") ?? false;
  findSelecting = true;
  try {
    if (!query) {
      find.addon.clearDecorations();
      setFindCount(find, query, -1, 0);
      return;
    }
    const options = {caseSensitive, incremental, decorations: FIND_DECORATIONS};
    const found = backwards ? find.addon.findPrevious(query, options) : find.addon.findNext(query, options);
    if (!found) setFindCount(find, query, -1, 0);
  } catch (error) {
    console.error("Terminal find failed:", error);
  } finally {
    findSelecting = false;
  }
}

function setFindCount(find: TerminalFind, query: string, resultIndex: number, resultCount: number) {
  const count = find.bar?.querySelector(".terminal-find-count");
  if (count) count.textContent = findCountLabel(query, resultIndex, resultCount);
}

function buildTerminalFindBar(sessionId: string, find: TerminalFind): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "terminal-find hidden";
  bar.innerHTML = `
    <input class="terminal-find-input" type="text" placeholder="Find" spellcheck="false" aria-label="Find in terminal">
    <button class="terminal-find-case" title="Match Case" aria-label="Match Case">Aa</button>
    <span class="terminal-find-count"></span>
    <button class="terminal-find-prev" title="Previous Match (Shift+Enter)" aria-label="Previous Match">&#8593;</button>
    <button class="terminal-find-next" title="Next Match (Enter)" aria-label="Next Match">&#8595;</button>
    <button class="terminal-find-close" title="Close (Escape)" aria-label="Close">&#215;</button>`;
  const input = bar.querySelector<HTMLInputElement>(".terminal-find-input")!;
  input.addEventListener("input", () => runFind(find, input.value, false, true));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runFind(find, input.value, e.shiftKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeTerminalFind(sessionId);
    }
  });
  bar.querySelector(".terminal-find-case")?.addEventListener("click", (e) => {
    (e.currentTarget as HTMLElement).classList.toggle("active");
    runFind(find, input.value, false);
    input.focus();
  });
  bar.querySelector(".terminal-find-prev")?.addEventListener("click", () => { runFind(find, input.value, true); input.focus(); });
  bar.querySelector(".terminal-find-next")?.addEventListener("click", () => { runFind(find, input.value, false); input.focus(); });
  bar.querySelector(".terminal-find-close")?.addEventListener("click", () => closeTerminalFind(sessionId));
  find.addon.onDidChangeResults(({resultIndex, resultCount}) => setFindCount(find, input.value, resultIndex, resultCount));
  return bar;
}

function openTerminalFind(sessionId: string) {
  const find = terminalFinds.get(sessionId);
  const element = sessions.get(sessionId)?.element;
  if (!find || !element) return;
  if (!find.bar) find.bar = buildTerminalFindBar(sessionId, find);
  if (find.bar.parentElement !== element) element.appendChild(find.bar);
  find.bar.classList.remove("hidden");
  const input = find.bar.querySelector<HTMLInputElement>(".terminal-find-input")!;
  // Text selected in the terminal becomes the query, as in VS Code
  const selection = sessions.get(sessionId)?.terminal?.getSelection() ?? "";
  if (selection && !selection.includes("\n")) input.value = selection;
  input.focus();
  input.select();
  if (input.value) runFind(find, input.value, false, true);
}

function closeTerminalFind(sessionId: string) {
  const find = terminalFinds.get(sessionId);
  if (!find?.bar) return;
  find.bar.classList.add("hidden");
  find.addon.clearDecorations();
  sessions.get(sessionId)?.terminal?.focus();
}

function disposeTerminalFind(sessionId: string) {
  terminalFinds.get(sessionId)?.bar?.remove();
  terminalFinds.delete(sessionId);
}

// Capture phase, so Ctrl+Shift+F works while a terminal has focus
window.addEventListener("keydown", (e) => {
  if (isFindKey(e)) {
    e.preventDefault();
    e.stopPropagation();
    if (isOtherModalOpen("")) return;
    if (activeSessionId) openTerminalFind(activeSessionId);
  }
}, true);

// [Image #N] in a Claude terminal opens a preview when clicked
function registerImageLinks(sessionId: string, term: Terminal) {
  term.registerLinkProvider({
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1);
      if (!line) return callback(undefined);
      // A wide character fills two cells, so a text index is not always its column
      let text = "";
      const columns: number[] = [];
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x);
        if (!cell || cell.getWidth() === 0) continue;
        const chars = cell.getChars() || " ";
        text += chars;
        for (let i = 0; i < chars.length; i++) columns.push(x);
      }
      callback(findImageTags(text).map(tag => ({
        text: text.slice(tag.start, tag.end),
        range: {start: {x: columns[tag.start] + 1, y}, end: {x: columns[tag.end - 1] + 1, y}},
        activate: () => { void openImagePreview(sessionId, tag.id); },
      })));
    },
  });
}

async function openImagePreview(sessionId: string, imageId: number) {
  try {
    const result = await window.agentyard.invoke("get-session-image", sessionId, imageId) as
      { ok: true; image: PastedImage } | { ok: false; error: string };
    if (!result.ok) {
      showToast(result.error, "warning");
      return;
    }
    const img = document.getElementById("image-preview") as HTMLImageElement | null;
    if (!img) return;
    img.src = `data:${result.image.mediaType};base64,${result.image.data}`;
    img.alt = `Image #${imageId}`;
    const title = document.getElementById("image-preview-title");
    if (title) title.textContent = `Image #${imageId}`;
    imagePreviewSessionId = sessionId;
    document.getElementById("image-preview-modal")?.classList.remove("hidden");
  } catch (error) {
    showToast(`get-session-image failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

function closeImagePreview() {
  if (imagePreviewSessionId === null) return;
  sessions.get(imagePreviewSessionId)?.terminal?.focus();
  imagePreviewSessionId = null;
  document.getElementById("image-preview-modal")?.classList.add("hidden");
  document.getElementById("image-preview")?.removeAttribute("src");
}

document.getElementById("image-preview-close")?.addEventListener("click", closeImagePreview);
document.getElementById("image-preview-modal")?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) closeImagePreview();
});
// Capture phase: the terminal keeps the focus, and this Escape is not meant for its agent
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || imagePreviewSessionId === null) return;
  e.preventDefault();
  e.stopPropagation();
  closeImagePreview();
}, true);

// Notes modal (Ctrl+Shift+N): free-form notes kept by main in electron-store. Edits are saved
// after a short pause; switching notes or closing the modal flushes a pending save first.
const NOTES_SELECTED_KEY = "notesSelectedId";
const NOTE_SAVE_DELAY_MS = 400;
let notes: Note[] = [];
let selectedNoteId: string | null = null;
let noteSaveTimer: ReturnType<typeof setTimeout> | null = null;
let notesReturnFocus: HTMLElement | null = null;

const notesModal = () => document.getElementById("notes-modal");
const isNotesOpen = () => notesModal()?.classList.contains("hidden") === false;
const noteDate = (ms: number) => new Date(ms).toLocaleString("en-GB", {dateStyle: "short", timeStyle: "short"});

function rememberSelectedNote(id: string | null) {
  selectedNoteId = id;
  try {
    if (id) localStorage.setItem(NOTES_SELECTED_KEY, id);
    else localStorage.removeItem(NOTES_SELECTED_KEY);
  } catch (error) {
    console.error("Error saving selected note:", error);
  }
}

function renderNotesList() {
  const list = document.getElementById("notes-list");
  if (!list) return;
  list.replaceChildren(...notes.map(note => {
    const item = document.createElement("button");
    item.className = "notes-item" + (note.id === selectedNoteId ? " active" : "");
    const title = document.createElement("div");
    title.className = "notes-item-title";
    title.textContent = noteTitle(note.content);
    const date = document.createElement("div");
    date.className = "notes-item-date";
    date.textContent = noteDate(note.updatedAt);
    item.append(title, date);
    item.addEventListener("click", () => { void selectNote(note.id); });
    return item;
  }));
}

// loadContent=false after a save: the user may have typed on while it ran, so keep the textarea
function renderNoteEditor(loadContent = true) {
  const note = notes.find(n => n.id === selectedNoteId);
  const textarea = document.getElementById("notes-textarea") as HTMLTextAreaElement | null;
  document.getElementById("notes-empty")?.classList.toggle("hidden", !!note);
  document.getElementById("notes-editor-toolbar")?.classList.toggle("hidden", !note);
  textarea?.classList.toggle("hidden", !note);
  if (!note || !textarea) return;
  if (loadContent && textarea.value !== note.content) textarea.value = note.content;
  const updated = document.getElementById("notes-updated");
  if (updated) updated.textContent = `Last edited: ${noteDate(note.updatedAt)}`;
}

async function flushNoteSave(): Promise<void> {
  if (noteSaveTimer === null) return;
  clearTimeout(noteSaveTimer);
  noteSaveTimer = null;
  const id = selectedNoteId;
  const textarea = document.getElementById("notes-textarea") as HTMLTextAreaElement | null;
  if (!id || !textarea) return;
  try {
    const saved = await window.agentyard.invoke("save-note", id, textarea.value) as Note;
    notes = [saved, ...notes.filter(n => n.id !== saved.id)];
    renderNotesList();
    if (selectedNoteId === saved.id) renderNoteEditor(false);
  } catch (error) {
    showToast(`save-note failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function selectNote(id: string | null) {
  if (id === selectedNoteId) return;
  await flushNoteSave();
  rememberSelectedNote(id);
  renderNotesList();
  renderNoteEditor();
  (document.getElementById("notes-textarea") as HTMLTextAreaElement | null)?.focus();
}

async function openNotes() {
  notesReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  try {
    notes = await window.agentyard.invoke("get-notes") as Note[];
  } catch (error) {
    showToast(`get-notes failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    return;
  }
  let remembered: string | null = null;
  try {
    remembered = localStorage.getItem(NOTES_SELECTED_KEY);
  } catch (error) {
    console.error("Error restoring selected note:", error);
  }
  const initial = notes.find(n => n.id === remembered)?.id ?? notes[0]?.id ?? null;
  rememberSelectedNote(initial);
  notesModal()?.classList.remove("hidden");
  renderNotesList();
  renderNoteEditor();
  (document.getElementById(initial ? "notes-textarea" : "notes-new") as HTMLElement | null)?.focus();
}

async function closeNotes() {
  if (!isNotesOpen()) return;
  await flushNoteSave();
  notesModal()?.classList.add("hidden");
  notesReturnFocus?.focus();
  notesReturnFocus = null;
}

document.getElementById("notes-new")?.addEventListener("click", async () => {
  await flushNoteSave();
  try {
    const created = await window.agentyard.invoke("create-note") as Note;
    notes = [created, ...notes];
    rememberSelectedNote(created.id);
    renderNotesList();
    renderNoteEditor();
    (document.getElementById("notes-textarea") as HTMLTextAreaElement | null)?.focus();
  } catch (error) {
    showToast(`create-note failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
});

document.getElementById("notes-delete")?.addEventListener("click", async () => {
  const note = notes.find(n => n.id === selectedNoteId);
  if (!note || !confirm(`Delete the note "${noteTitle(note.content)}"?`)) return;
  if (noteSaveTimer !== null) {
    clearTimeout(noteSaveTimer);
    noteSaveTimer = null;
  }
  try {
    await window.agentyard.invoke("delete-note", note.id);
    notes = notes.filter(n => n.id !== note.id);
    rememberSelectedNote(notes[0]?.id ?? null);
    renderNotesList();
    renderNoteEditor();
  } catch (error) {
    showToast(`delete-note failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
});

document.getElementById("notes-textarea")?.addEventListener("input", () => {
  if (noteSaveTimer !== null) clearTimeout(noteSaveTimer);
  noteSaveTimer = setTimeout(() => {
    // flushNoteSave returns early on a null timer, so keep it set until the flush runs
    void flushNoteSave();
  }, NOTE_SAVE_DELAY_MS);
});

document.getElementById("notes-close")?.addEventListener("click", () => { void closeNotes(); });
notesModal()?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) void closeNotes();
});
// Capture phase, so the shortcut works while a terminal has focus
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyN") {
    e.preventDefault();
    e.stopPropagation();
    // Quick Open's overlay comes later in the DOM, so notes would open under it
    if (document.getElementById("quick-open-modal")?.classList.contains("hidden") === false) return;
    if (isJobsOpen()) return;
    if (isLearnOpen()) return;
    void (isNotesOpen() ? closeNotes() : openNotes());
  } else if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyS") {
    e.preventDefault();
    e.stopPropagation();
    if (isJobsOpen()) return;
    if (isLearnOpen()) return;
    void (isSkillsOpen() ? closeSkillsModal() : openSkillsModal());
  } else if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyL") {
    e.preventDefault();
    e.stopPropagation();
    // Learn would open under (or over) any other dialog, and a second press while opening is ignored
    if (isOtherModalOpen("learn-modal") || learnOpening) return;
    void (isLearnOpen() ? closeLearn() : openLearn());
  } else if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyO") {
    e.preventDefault();
    e.stopPropagation();
    // Jobs would open under (or over) any other dialog, and a second press while opening is ignored
    if (isOtherModalOpen("jobs-modal") || jobsOpening) return;
    if (isJobsOpen()) closeJobs();
    else void openJobs();
  } else if (e.key === "Escape" && isLearnOpen()) {
    // Esc belongs to the assistant terminal while it has focus
    if (document.activeElement?.closest("#learn-assistant-host")) return;
    e.preventDefault();
    e.stopPropagation();
    if (!document.getElementById("learn-new-form")?.classList.contains("hidden")) hideLearnNewForm();
    else void closeLearn();
  } else if (e.key === "Escape" && isShareOpen()) {
    e.preventDefault();
    e.stopPropagation();
    closeShare();
  } else if (e.key === "Escape" && isJobsOpen()) {
    e.preventDefault();
    e.stopPropagation();
    // An open inline input or delete confirmation is cancelled first; the next Esc closes the modal
    const itemInput = document.getElementById("jobs-item-input") as HTMLInputElement | null;
    const searchInput = document.getElementById("jobs-search") as HTMLInputElement | null;
    if (jobsFilterMenu) closeJobsFilterMenu(true);
    else if (jobsItemEdit) cancelJobsItemEdit();
    else if (jobsItemConfirm) hideJobsItemConfirm();
    else if (jobsTitleEditSlug) cancelJobsTitleEdit();
    else if (!document.getElementById("jobs-delete-confirm")?.classList.contains("hidden")) hideJobsDeleteConfirm();
    else if (searchInput && document.activeElement === searchInput) {
      if (searchInput.value) clearJobsSearch();
      else document.getElementById("jobs-list")?.focus();
    }
    else if (!document.getElementById("jobs-new-title")?.classList.contains("hidden")) hideJobsNewTitle();
    else if (itemInput && document.activeElement === itemInput) {
      itemInput.value = "";
      document.getElementById("jobs-list")?.focus();
    } else closeJobs();
  } else if (e.key === "Escape" && isNotesOpen()) {
    e.preventDefault();
    e.stopPropagation();
    void closeNotes();
  } else if (e.key === "Escape" && isSkillsOpen()) {
    e.preventDefault();
    e.stopPropagation();
    closeSkillsModal();
  }
}, true);

// Learn modal (Ctrl+Shift+L): concept notes kept as files by main (~/.agentyard/learn), plus an
// assistant column: a terminal bound to the one Claude Code assistant main runs in that folder (see
// "Learn assistant panel" below). `learnContent` is the last content known to be on disk and
// `learnDiskMtime` its mtime; the textarea holds the local text, so "pending local change" means
// textarea.value !== learnContent. While `learnConflict` is set (the file changed on disk under a
// pending local change) nothing is saved or switched until the user picks Reload or Keep mine.
const LEARN_SELECTED_KEY = "learnSelectedRel";
const LEARN_READING_REL = "reading-list.md";
const LEARN_SAVE_DELAY_MS = 400;
const LEARN_CONFLICT_MESSAGE = "Resolve the file conflict first: Reload or Keep mine";

type LearnTab = "concepts" | "reading";
type LearnMode = "preview" | "edit";

let learnTopics: LearnTopic[] = [];
let learnTab: LearnTab = "concepts";
let learnMode: LearnMode = "preview";
let learnSelectedRel: string | null = null;
let learnContent = "";
let learnDiskMtime = 0; // 0: the file does not exist on disk yet
let learnConflict = false;
let learnSaveTimer: ReturnType<typeof setTimeout> | null = null;
let learnSaveInFlight: Promise<boolean> | null = null;
let learnOpening = false;
let learnReturnFocus: HTMLElement | null = null;

const learnModal = () => document.getElementById("learn-modal");
const learnTextarea = () => document.getElementById("learn-textarea") as HTMLTextAreaElement | null;
function isLearnOpen(): boolean {
  return learnModal()?.classList.contains("hidden") === false;
}

function learnError(channel: string, error: unknown) {
  showToast(`${channel} failed: ${error instanceof Error ? error.message : String(error)}`, "error");
}

// True (with a toast) while the conflict bar is up: callers must then change nothing.
function learnConflictBlocks(): boolean {
  if (!learnConflict) return false;
  showToast(LEARN_CONFLICT_MESSAGE, "warning");
  renderLearnEditorArea(); // puts a refused status change back
  return true;
}

// The file changed on disk under a pending local change: stop autosave until the user decides.
function raiseLearnConflict() {
  learnConflict = true;
  if (learnSaveTimer !== null) {
    clearTimeout(learnSaveTimer);
    learnSaveTimer = null;
  }
  renderLearnEditorArea();
}

function rememberLearnSelected(rel: string | null) {
  learnSelectedRel = rel;
  if (rel === LEARN_READING_REL) return;
  try {
    if (rel) localStorage.setItem(LEARN_SELECTED_KEY, rel);
    else localStorage.removeItem(LEARN_SELECTED_KEY);
  } catch (error) {
    console.error("Error saving selected Learn concept:", error);
  }
}

function learnConceptExists(rel: string | null): boolean {
  return rel !== null && learnTopics.some(t => t.concepts.some(c => c.rel === rel));
}

async function refreshLearnList(): Promise<void> {
  try {
    const result = await window.agentyard.invoke("learn-list") as {topics: LearnTopic[]};
    learnTopics = result.topics;
  } catch (error) {
    learnError("learn-list", error);
    return;
  }
  renderLearnList();
}

function renderLearnList() {
  const list = document.getElementById("learn-list");
  if (!list) return;
  const topicOptions = document.getElementById("learn-topics");
  topicOptions?.replaceChildren(...learnTopics.map(t => {
    const option = document.createElement("option");
    option.value = t.name;
    return option;
  }));
  const rows: HTMLElement[] = [];
  for (const topic of learnTopics) {
    const heading = document.createElement("div");
    heading.className = "learn-topic";
    heading.textContent = topic.name;
    rows.push(heading);
    for (const concept of topic.concepts) {
      const item = document.createElement("button");
      item.className = "notes-item" + (learnTab === "concepts" && concept.rel === learnSelectedRel ? " active" : "");
      const title = document.createElement("div");
      title.className = "notes-item-title";
      title.textContent = `${STATUS_MARK[concept.status]} ${concept.title}`;
      item.append(title);
      item.addEventListener("click", () => { void selectLearnConcept(concept.rel); });
      rows.push(item);
    }
  }
  const hadFocus = list.contains(document.activeElement);
  list.replaceChildren(...rows);
  if (hadFocus) (list.querySelector(".notes-item.active") as HTMLElement | null)?.focus();
}

// Keeps keystrokes inside the modal: the open file's editor or preview, else the list.
function focusLearnPrimary() {
  if (!isLearnOpen() || document.activeElement?.closest("#learn-new-form, #learn-assistant")) return;
  const target = learnSelectedRel === null
    ? document.getElementById("learn-new")
    : document.getElementById(learnMode === "edit" ? "learn-textarea" : "learn-preview");
  target?.focus();
}

function renderLearnEditorArea() {
  const hasFile = learnSelectedRel !== null;
  const isReading = learnSelectedRel === LEARN_READING_REL;
  const textarea = learnTextarea();
  const preview = document.getElementById("learn-preview");
  const edit = learnMode === "edit";
  const empty = document.getElementById("learn-empty");
  if (empty) {
    empty.textContent = learnTopics.some(t => t.concepts.length > 0)
      ? "Select a concept"
      : "No concepts yet. Add one with + or ask the assistant.";
    empty.classList.toggle("hidden", hasFile);
  }
  document.getElementById("learn-toolbar")?.classList.toggle("hidden", !hasFile);
  document.getElementById("learn-status")?.classList.toggle("hidden", isReading);
  document.getElementById("learn-delete")?.classList.toggle("hidden", isReading);
  document.getElementById("learn-conflict")?.classList.toggle("hidden", !learnConflict);
  textarea?.classList.toggle("hidden", !hasFile || !edit);
  preview?.classList.toggle("hidden", !hasFile || edit);
  document.getElementById("learn-mode-preview")?.classList.toggle("active", !edit);
  document.getElementById("learn-mode-edit")?.classList.toggle("active", edit);
  document.getElementById("learn-tab-concepts")?.classList.toggle("active", learnTab === "concepts");
  document.getElementById("learn-tab-reading")?.classList.toggle("active", learnTab === "reading");
  if (!hasFile || !textarea) return;
  const parsed = parseConcept(textarea.value);
  const status = document.getElementById("learn-status") as HTMLSelectElement | null;
  if (status) status.value = parsed.meta.status;
  const meta = document.getElementById("learn-meta");
  if (meta) {
    meta.textContent = isReading ? "" : [
      parsed.meta.created && `Created ${parsed.meta.created}`,
      parsed.meta.session && `Session: ${parsed.meta.session}`,
      parsed.meta.project && `Project: ${parsed.meta.project}`,
      parsed.meta.related.length > 0 && `Related: ${parsed.meta.related.join(", ")}`,
    ].filter(Boolean).join(" · ");
  }
  if (preview && !edit) {
    renderLearnPreview(preview, learnSelectedRel, parsed.body);
  }
}

// The last body drawn into the preview: an unchanged body of the same file is not redrawn, so a
// refresh that changed nothing keeps selection, scroll and focus.
let learnPreviewRel: string | null = null;
let learnPreviewBody: string | null = null;

function renderLearnPreview(preview: HTMLElement, rel: string | null, body: string) {
  if (rel === learnPreviewRel && body === learnPreviewBody) return;
  learnPreviewRel = rel;
  learnPreviewBody = body;
  const scrollTop = preview.scrollTop;
  if (learnPreviewMode(body) === "plain") {
    const notice = document.createElement("div");
    notice.className = "notes-updated";
    notice.textContent = "Note is too large to preview, shown as plain text";
    const text = document.createElement("pre");
    text.textContent = body;
    preview.replaceChildren(notice, text);
  } else {
    preview.innerHTML = renderLearnMarkdown(body);
  }
  preview.scrollTop = scrollTop;
}

// One listener for the rendered note: links go through the confirmed external-link flow, task
// checkboxes write the toggled line to the file. The checkbox is never left toggled by the click
// itself: the preview is redrawn from the text on disk, so a refused or failed save shows no tick.
// A save conflict with no other local edit shows what is on disk now (the toggle is dropped);
// any other failure restores the pre-click text. A click while a toggle saves is ignored.
let learnToggleBusy = false;

async function toggleLearnTask(index: number) {
  const textarea = learnTextarea();
  if (!textarea || learnToggleBusy || learnConflictBlocks()) return;
  const before = textarea.value;
  const next = toggleCheckbox(before, index);
  if (next === before) {
    renderLearnEditorArea();
    return;
  }
  learnToggleBusy = true;
  try {
    const clean = before === learnContent;
    const saved = await saveLearnContent(next);
    if (!saved && learnConflict && clean) {
      await reloadLearnFromDisk();
    } else {
      if (!saved && textarea.value === next) textarea.value = before; // saveLearnContent had put the toggle in the textarea
      renderLearnEditorArea();
    }
  } finally {
    learnToggleBusy = false;
  }
  // The redraw replaced the checkbox the user clicked: keep keyboard focus on its successor
  const preview = document.getElementById("learn-preview");
  const again = preview?.querySelector(`input[data-task-index="${index}"]`) as HTMLElement | null;
  if (isLearnOpen() && learnMode === "preview") (again ?? preview)?.focus();
}

document.getElementById("learn-preview")?.addEventListener("click", (e) => {
  const target = e.target instanceof Element ? e.target : null;
  const box = target?.closest("input[data-task-index]");
  if (box) {
    e.preventDefault();
    void toggleLearnTask(Number(box.getAttribute("data-task-index")));
    return;
  }
  const link = target?.closest("a[href]");
  if (!link) return;
  e.preventDefault();
  const href = link.getAttribute("href") ?? "";
  let protocol = "";
  try {
    protocol = new URL(href).protocol;
  } catch {
    return; // relative or malformed: nothing to open
  }
  if (protocol === "http:" || protocol === "https:") terminalLinkHandler.activate(e, href);
});

// Reads a file from disk; null when it no longer exists. A missing reading list is just empty.
async function readLearnDisk(rel: string): Promise<{content: string; mtimeMs: number} | null> {
  try {
    return await window.agentyard.invoke("learn-read", rel) as {content: string; mtimeMs: number};
  } catch (error) {
    if (String(error instanceof Error ? error.message : error).includes("ENOENT")) {
      return rel === LEARN_READING_REL ? {content: "", mtimeMs: 0} : null;
    }
    throw error;
  }
}

// Loads the selected file into the textarea; clears the selection when it cannot be read.
async function loadLearnFile(): Promise<void> {
  const rel = learnSelectedRel;
  const textarea = learnTextarea();
  if (!rel || !textarea) {
    learnContent = "";
    learnDiskMtime = 0;
    if (textarea) textarea.value = "";
    renderLearnEditorArea();
    return;
  }
  let disk: {content: string; mtimeMs: number} | null = null;
  try {
    disk = await readLearnDisk(rel);
  } catch (error) {
    learnError("learn-read", error);
  }
  if (learnSelectedRel !== rel) return; // another selection won the race
  if (!disk) {
    rememberLearnSelected(null);
    learnContent = "";
    learnDiskMtime = 0;
    textarea.value = "";
  } else {
    learnContent = disk.content;
    learnDiskMtime = disk.mtimeMs;
    textarea.value = disk.content;
  }
  renderLearnList();
  renderLearnEditorArea();
  focusLearnPrimary();
}

// The remembered concept when it still exists, else the first one, else nothing.
function chooseInitialLearnRel(): string | null {
  let remembered: string | null = null;
  try {
    remembered = localStorage.getItem(LEARN_SELECTED_KEY);
  } catch (error) {
    console.error("Error restoring selected Learn concept:", error);
  }
  if (learnConceptExists(remembered)) return remembered;
  return learnTopics.find(t => t.concepts.length > 0)?.concepts[0].rel ?? null;
}

// Writes `next` to the selected file, compare-and-swap against the mtime we last saw. Saves are
// chained so they reach disk in order. Resolves true only when the text is on disk; a foreign
// change on disk raises the conflict bar and writes nothing.
function saveLearnContent(next: string): Promise<boolean> {
  const rel = learnSelectedRel;
  if (!rel) return Promise.resolve(false);
  const textarea = learnTextarea();
  if (textarea && textarea.value !== next) textarea.value = next;
  if (learnSaveTimer !== null) {
    clearTimeout(learnSaveTimer);
    learnSaveTimer = null;
  }
  const run = async (): Promise<boolean> => {
    let saved: LearnSaveResult;
    try {
      saved = await window.agentyard.invoke("learn-save", rel, next, learnDiskMtime || null) as LearnSaveResult;
    } catch (error) {
      learnError("learn-save", error);
      return false;
    }
    if (learnSelectedRel !== rel) return saved.ok;
    if (!saved.ok) {
      raiseLearnConflict();
      return false;
    }
    learnContent = next;
    learnDiskMtime = saved.mtimeMs;
    renderLearnEditorArea();
    await refreshLearnList();
    return true;
  };
  const chained = (learnSaveInFlight ?? Promise.resolve(true)).then(() => run());
  learnSaveInFlight = chained;
  void chained.then(() => { if (learnSaveInFlight === chained) learnSaveInFlight = null; });
  return chained;
}

// Writes a pending local change. False when it could not be written (conflict or error): the
// text stays in the textarea and callers must not replace it.
async function flushLearnSave(): Promise<boolean> {
  if (learnSaveTimer !== null) {
    clearTimeout(learnSaveTimer);
    learnSaveTimer = null;
  }
  await learnSaveInFlight;
  const textarea = learnTextarea();
  if (!learnSelectedRel || !textarea) return true;
  if (textarea.value === learnContent) return true;
  if (learnConflict) return false;
  return saveLearnContent(textarea.value);
}

async function selectLearnConcept(rel: string | null): Promise<void> {
  if (learnConflictBlocks()) return;
  if (rel === learnSelectedRel && learnTab === (rel === LEARN_READING_REL ? "reading" : "concepts")) return;
  if (!await flushLearnSave()) return;
  learnTab = rel === LEARN_READING_REL ? "reading" : "concepts";
  learnMode = "preview";
  rememberLearnSelected(rel);
  await loadLearnFile();
}

async function setLearnTab(tab: LearnTab): Promise<void> {
  if (learnConflictBlocks()) return;
  if (tab === learnTab) return;
  if (tab === "reading") {
    await selectLearnConcept(LEARN_READING_REL);
  } else {
    await selectLearnConcept(chooseInitialLearnRel());
  }
}

async function setLearnMode(mode: LearnMode): Promise<void> {
  if (learnConflictBlocks()) return;
  if (!await flushLearnSave()) return;
  learnMode = mode;
  renderLearnEditorArea();
  focusLearnPrimary();
}

async function openLearn(): Promise<void> {
  if (learnOpening) return;
  learnOpening = true;
  try {
    learnReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Show first, so a second shortcut press or stray keystroke meets the modal, not the terminal
    learnModal()?.classList.remove("hidden");
    window.agentyard.send("learn-watch", true);
    void startLearnAssistantPanel();
    await refreshLearnList();
    // Unresolved conflicts and text that could not be saved survive closing: keep them as they were
    const textarea = learnTextarea();
    const unsaved = learnSelectedRel !== null && textarea !== null && textarea.value !== learnContent;
    if (learnConflict || (unsaved && !await flushLearnSave())) {
      renderLearnList();
      renderLearnEditorArea();
      focusLearnPrimary();
      return;
    }
    const previous = learnSelectedRel;
    learnTab = "concepts";
    const initial = chooseInitialLearnRel();
    if (initial !== previous) learnMode = "preview";
    rememberLearnSelected(initial);
    await loadLearnFile();
    focusLearnPrimary();
  } finally {
    learnOpening = false;
  }
}

async function closeLearn(): Promise<void> {
  if (!isLearnOpen() || learnOpening) return;
  // A failed flush or an open conflict keeps the text in place for the next open
  await flushLearnSave();
  learnModal()?.classList.add("hidden");
  window.agentyard.send("learn-watch", false);
  hideLearnNewForm();
  learnReturnFocus?.focus();
  learnReturnFocus = null;
}

function hideLearnNewForm() {
  document.getElementById("learn-new-form")?.classList.add("hidden");
}

async function createLearnConcept(): Promise<void> {
  if (learnConflictBlocks()) return;
  const topicInput = document.getElementById("learn-new-topic") as HTMLInputElement | null;
  const titleInput = document.getElementById("learn-new-title") as HTMLInputElement | null;
  const topic = topicInput?.value.trim() ?? "";
  const title = titleInput?.value.trim() ?? "";
  if (!topic || !title) {
    showToast("Enter a topic and a concept title", "warning");
    return;
  }
  if (!await flushLearnSave()) return;
  try {
    const created = await window.agentyard.invoke("learn-create", topic, title, activeSessionId) as {rel: string};
    if (titleInput) titleInput.value = "";
    hideLearnNewForm();
    await refreshLearnList();
    await selectLearnConcept(created.rel);
    if (learnSelectedRel !== created.rel) return;
    learnMode = "edit";
    renderLearnEditorArea();
    learnTextarea()?.focus();
  } catch (error) {
    learnError("learn-create", error);
  }
}

// The file changed on disk (our own save included): refresh the list, then reconcile the open file.
async function onLearnChanged(): Promise<void> {
  if (!isLearnOpen()) return;
  await learnSaveInFlight;
  await refreshLearnList();
  const rel = learnSelectedRel;
  const textarea = learnTextarea();
  if (!rel || !textarea || learnConflict) return;
  let disk: {content: string; mtimeMs: number} | null = null;
  try {
    disk = await readLearnDisk(rel);
  } catch (error) {
    learnError("learn-read", error);
    return;
  }
  // Selection moved, a conflict appeared or a save started meanwhile: that save raises its own event
  if (learnSelectedRel !== rel || learnConflict || learnSaveInFlight !== null) return;
  const pending = textarea.value !== learnContent;
  if (!disk) {
    if (pending) {
      raiseLearnConflict();
      return;
    } else {
      rememberLearnSelected(null);
      learnContent = "";
      learnDiskMtime = 0;
      textarea.value = "";
      renderLearnList();
    }
    renderLearnEditorArea();
    return;
  }
  if (disk.mtimeMs === learnDiskMtime) return; // our own save, or nothing new
  if (!pending || disk.content === textarea.value) {
    learnContent = disk.content;
    learnDiskMtime = disk.mtimeMs;
    if (textarea.value !== disk.content) textarea.value = disk.content;
    renderLearnEditorArea();
    return;
  }
  raiseLearnConflict();
}

async function reloadLearnFromDisk(): Promise<void> {
  const rel = learnSelectedRel;
  const textarea = learnTextarea();
  if (!rel || !textarea) return;
  try {
    const disk = await readLearnDisk(rel);
    if (disk) {
      learnContent = disk.content;
      learnDiskMtime = disk.mtimeMs;
      textarea.value = disk.content;
    } else {
      // The file is gone, so there is nothing to reload
      rememberLearnSelected(null);
      learnContent = "";
      learnDiskMtime = 0;
      textarea.value = "";
    }
    learnConflict = false;
  } catch (error) {
    learnError("learn-read", error);
    return;
  }
  renderLearnList();
  renderLearnEditorArea();
}

// Saves the local text over the current disk version. The conflict clears only when that succeeds.
async function keepLearnLocal(): Promise<void> {
  const rel = learnSelectedRel;
  const textarea = learnTextarea();
  if (!rel || !textarea) return;
  try {
    const disk = await readLearnDisk(rel);
    if (!disk) {
      learnError("learn-save", new Error(`"${rel}" no longer exists on disk; use Reload`));
      return;
    }
    learnDiskMtime = disk.mtimeMs;
  } catch (error) {
    learnError("learn-read", error);
    return;
  }
  if (await saveLearnContent(textarea.value)) {
    learnConflict = false;
    renderLearnEditorArea();
  }
}

window.agentyard.on("learn-changed", () => { void onLearnChanged(); });

// Learn assistant panel: one xterm bound to the single assistant process that main keeps alive
// while the app runs (closing the modal does not stop it). The terminal is created the first time
// the modal is visible and never disposed. States: idle (nothing started yet), running, exited
// (process ended: output stays readable under the "Assistant exited" bar), failed (start returned
// ok: false: error text instead of the terminal). Only "New conversation" resets the terminal.
type LearnAssistantState = "idle" | "running" | "exited" | "failed";
interface LearnAssistantInfo {ok: true; running: string; contextSessionId: string | null; contextName: string | null}

let learnAssistantTerminal: Terminal | null = null;
let learnAssistantFit: FitAddon | null = null;
let assistantState: LearnAssistantState = "idle";
let assistantBusy = false;
let assistantContextId: string | null = null;
let assistantContextName: string | null = null;

window.agentyard.on("learn-assistant-output", (data: string) => {
  learnAssistantTerminal?.write(data);
});

window.agentyard.on("learn-assistant-exit", () => {
  assistantState = "exited";
  renderLearnAssistant();
});

function ensureLearnAssistantTerminal(): Terminal | null {
  const host = document.getElementById("learn-assistant-host");
  if (!host) return null;
  if (!learnAssistantTerminal) {
    const terminal = new Terminal(terminalOptions());
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    attachClipboard(terminal, host);
    terminal.onData((data) => window.agentyard.send("learn-assistant-input", data));
    learnAssistantTerminal = terminal;
    learnAssistantFit = fitAddon;
    new ResizeObserver(() => refitLearnAssistant()).observe(host);
  }
  // Open only while the modal is visible, so xterm measures a real cell size
  if (!learnAssistantTerminal.element && isLearnOpen()) learnAssistantTerminal.open(host);
  return learnAssistantTerminal;
}

// Fits to the host and tells the process; null while the terminal is hidden or unmeasurable
function refitLearnAssistant(): {cols: number; rows: number} | null {
  if (!isLearnOpen() || !learnAssistantTerminal?.element || !learnAssistantFit) return null;
  const dims = learnAssistantFit.proposeDimensions();
  if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows) || dims.cols < 2 || dims.rows < 1) return null;
  learnAssistantFit.fit();
  if (assistantState === "running") window.agentyard.send("learn-assistant-resize", dims.cols, dims.rows);
  return dims;
}

function renderLearnAssistant() {
  const label = document.getElementById("learn-assistant-context");
  if (label) {
    label.textContent = `Context: ${assistantContextName ?? "none"}`;
  }
  const running = assistantState === "running";
  document.getElementById("learn-assistant-switch")?.classList.toggle("hidden", !running || assistantContextId === activeSessionId);
  document.getElementById("learn-assistant-exited")?.classList.toggle("hidden", assistantState !== "exited");
  document.getElementById("learn-assistant-error")?.classList.toggle("hidden", assistantState !== "failed");
  document.getElementById("learn-assistant-host")?.classList.toggle("hidden", assistantState === "failed");
  for (const id of ["learn-assistant-new", "learn-assistant-exited-new", "learn-assistant-switch"]) {
    (document.getElementById(id) as HTMLButtonElement | null)?.toggleAttribute("disabled", assistantBusy);
  }
}

// start: reuse a running assistant (or start one); restart: kill it and begin a new conversation
async function runLearnAssistantStart(channel: "learn-assistant-start" | "learn-assistant-restart") {
  if (assistantBusy) return;
  const terminal = ensureLearnAssistantTerminal();
  if (!terminal) return;
  assistantBusy = true;
  renderLearnAssistant();
  try {
    const dims = refitLearnAssistant();
    const cols = dims?.cols ?? 80;
    const rows = dims?.rows ?? 24;
    const result = await window.agentyard.invoke(channel, cols, rows, activeSessionId) as LearnAssistantInfo | {ok: false; error: string};
    if (!result.ok) {
      assistantState = "failed";
      assistantContextId = null;
      assistantContextName = null;
      const errorBox = document.getElementById("learn-assistant-error");
      if (errorBox) errorBox.textContent = result.error;
      showToast(`${channel} failed: ${result.error}`, "error");
      return;
    }
    // Reset only now: output of the replaced process still in transit must not land in the fresh terminal.
    // RIS through the parser: xterm's reset method would leave an escape sequence the old process opened.
    if (channel === "learn-assistant-restart") terminal.write(TERMINAL_FULL_RESET);
    assistantContextId = result.contextSessionId;
    assistantContextName = result.contextName;
    // An ok reply means main holds a live process; a later exit arrives through the exit listener
    assistantState = "running";
    // The size may have changed while the call was in flight
    refitLearnAssistant();
  } catch (error) {
    assistantState = "failed";
    const errorBox = document.getElementById("learn-assistant-error");
    if (errorBox) errorBox.textContent = error instanceof Error ? error.message : String(error);
    learnError(channel, error);
  } finally {
    assistantBusy = false;
    renderLearnAssistant();
  }
}

// Called once the modal is visible. An exited assistant stays as it is (so its error can be read)
// until the user starts a new conversation.
async function startLearnAssistantPanel(): Promise<void> {
  if (ensureLearnAssistantTerminal() === null) return;
  refitLearnAssistant();
  if (assistantState === "exited" || assistantBusy) {
    renderLearnAssistant();
    return;
  }
  await runLearnAssistantStart("learn-assistant-start");
}

document.getElementById("learn-assistant-new")?.addEventListener("click", () => {
  void runLearnAssistantStart("learn-assistant-restart").then(() => learnAssistantTerminal?.focus());
});
document.getElementById("learn-assistant-exited-new")?.addEventListener("click", () => {
  void runLearnAssistantStart("learn-assistant-restart").then(() => learnAssistantTerminal?.focus());
});
document.getElementById("learn-assistant-switch")?.addEventListener("click", async () => {
  if (assistantBusy || assistantState !== "running" || assistantContextId === activeSessionId) return;
  assistantBusy = true;
  renderLearnAssistant();
  try {
    const result = await window.agentyard.invoke("learn-assistant-context", activeSessionId) as
      {contextSessionId: string | null; contextName: string | null; message: string};
    assistantContextId = result.contextSessionId;
    assistantContextName = result.contextName;
    // A paste, not typed keys, and no Enter: a permission prompt or a half-typed question on the
    // assistant's screen must not be answered or sent by the switch. xterm brackets the paste when
    // the program enabled bracketed paste.
    learnAssistantTerminal?.paste(result.message);
    showToast("Context pasted into the assistant. Press Enter to send it.", "info");
    learnAssistantTerminal?.focus();
  } catch (error) {
    learnError("learn-assistant-context", error);
  } finally {
    assistantBusy = false;
    renderLearnAssistant();
  }
});
window.addEventListener("resize", () => { refitLearnAssistant(); });
// End of Learn assistant panel

const learnStatusSelect = document.getElementById("learn-status") as HTMLSelectElement | null;
learnStatusSelect?.replaceChildren(...LEARN_STATUSES.map(status => {
  const option = document.createElement("option");
  option.value = status;
  option.textContent = `${STATUS_MARK[status]} ${STATUS_LABEL[status]}`;
  return option;
}));
document.getElementById("learn-status")?.addEventListener("change", async () => {
  if (learnConflictBlocks()) return;
  const textarea = learnTextarea();
  if (!textarea || !learnSelectedRel) return;
  const status = (document.getElementById("learn-status") as HTMLSelectElement).value as LearnStatus;
  const clean = textarea.value === learnContent;
  const saved = await saveLearnContent(setConceptStatus(textarea.value, status));
  // Like the checkbox toggle: with no other local edit, a conflict means someone (usually the
  // assistant) wrote a newer file. Show it, with its status, rather than a bar whose "Keep mine"
  // would overwrite that write with this status change. Other unsaved edits keep the bar.
  if (!saved && learnConflict && clean) await reloadLearnFromDisk();
});

document.getElementById("learn-tab-concepts")?.addEventListener("click", () => { void setLearnTab("concepts"); });
document.getElementById("learn-tab-reading")?.addEventListener("click", () => { void setLearnTab("reading"); });
document.getElementById("learn-mode-preview")?.addEventListener("click", () => { void setLearnMode("preview"); });
document.getElementById("learn-mode-edit")?.addEventListener("click", () => { void setLearnMode("edit"); });

document.getElementById("learn-textarea")?.addEventListener("input", () => {
  if (learnSaveTimer !== null) clearTimeout(learnSaveTimer);
  learnSaveTimer = null;
  if (learnConflict) return; // nothing is saved until the conflict is resolved
  learnSaveTimer = setTimeout(() => { void flushLearnSave(); }, LEARN_SAVE_DELAY_MS);
});

document.getElementById("learn-new")?.addEventListener("click", () => {
  if (learnConflictBlocks()) return;
  const form = document.getElementById("learn-new-form");
  const topicInput = document.getElementById("learn-new-topic") as HTMLInputElement | null;
  form?.classList.remove("hidden");
  if (topicInput && !topicInput.value) {
    topicInput.value = learnTopics.find(t => t.concepts.some(c => c.rel === learnSelectedRel))?.name ?? "";
  }
  (document.getElementById(topicInput?.value ? "learn-new-title" : "learn-new-topic") as HTMLElement | null)?.focus();
});
document.getElementById("learn-new-create")?.addEventListener("click", () => { void createLearnConcept(); });
document.getElementById("learn-new-cancel")?.addEventListener("click", hideLearnNewForm);
const learnCreateOnEnter = (e: Event) => {
  if ((e as KeyboardEvent).key === "Enter") {
    e.preventDefault();
    void createLearnConcept();
  }
};
document.getElementById("learn-new-topic")?.addEventListener("keydown", learnCreateOnEnter);
document.getElementById("learn-new-title")?.addEventListener("keydown", learnCreateOnEnter);

document.getElementById("learn-delete")?.addEventListener("click", async () => {
  if (learnConflictBlocks()) return;
  const rel = learnSelectedRel;
  if (!rel || rel === LEARN_READING_REL) return;
  const concept = learnTopics.flatMap(t => t.concepts).find(c => c.rel === rel);
  if (!confirm(`Delete the concept "${concept?.title ?? rel}"?`)) return;
  if (learnSaveTimer !== null) {
    clearTimeout(learnSaveTimer);
    learnSaveTimer = null;
  }
  await learnSaveInFlight;
  try {
    await window.agentyard.invoke("learn-delete", rel);
  } catch (error) {
    learnError("learn-delete", error);
    return;
  }
  rememberLearnSelected(null);
  await refreshLearnList();
  learnMode = "preview";
  rememberLearnSelected(chooseInitialLearnRel());
  await loadLearnFile();
});

document.getElementById("learn-conflict-reload")?.addEventListener("click", () => { void reloadLearnFromDisk(); });
document.getElementById("learn-conflict-keep")?.addEventListener("click", () => { void keepLearnLocal(); });

document.getElementById("learn-close")?.addEventListener("click", () => { void closeLearn(); });
learnModal()?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) void closeLearn();
});

// Jobs modal (Ctrl+Shift+O): Markdown checklists kept as files by main (~/.agentyard/jobs). The modal
// reads session state from `sessions` and never changes it; checklist edits go through main, whose
// jobs-changed event brings the new list back. The order is read from localStorage here and only
// written by the reordering code.
const JOBS_ORDER_KEY = "jobsOrder";
const JOBS_VIEW_KEY = "jobsView";
const JOBS_SORT_KEY = "jobsSort";
const JOBS_FILTERS_KEY = "jobsFilters";
const JOB_SORT_LABEL: Record<JobSortKey, string> = {job: "Job", priority: "Priority", progress: "Progress", sessions: "Sessions"};

type JobsFilter = "active" | "waiting" | "done" | "all";
type JobsView = "list" | "cards";

interface JobRowView {
  job: JobSummary;
  title: string;
  priority: JobPriority | null;
  urgency: number;
  sessionStates: JobSessionChip[];
  done: number;
  total: number;
  pct: number;
  complete: boolean;
  waiting: boolean;
  label: string;
  next: string;
}

// Short status words for the session dots' classes (see indicatorStatusClass)
const JOB_SESSION_STATUS_TEXT: Record<string, string> = {
  "status-running": "Running",
  "status-waiting": "Needs approval",
  "status-done": "Finished, unseen",
  "status-idle": "Idle",
  "status-closed": "Closed",
  "status-external": "Open elsewhere",
};
// Closed, idle and externally open sessions count as no status, so their job reads "Paused"
const JOB_SESSION_STATUS: Record<string, SessionStatus | undefined> = {
  "status-running": SessionStatus.RUNNING,
  "status-waiting": SessionStatus.WAITING,
  "status-done": SessionStatus.DONE,
};

let jobsData: JobSummary[] = [];
let jobsSelectedSlug: string | null = null;
let jobsFilter: JobsFilter = "active";
let jobsView: JobsView = localStorage.getItem(JOBS_VIEW_KEY) === "cards" ? "cards" : "list";
// A column sort (list and cards); null is the manual order, which drag-and-drop and Alt+arrows edit
let jobsSort: JobSort | null = parseJobSort(localStorage.getItem(JOBS_SORT_KEY));
// The filter bar: the chips are saved, the search text is not
let jobsChips: JobFilterChips = parseJobFilters(localStorage.getItem(JOBS_FILTERS_KEY));
let jobsSearch = "";
let jobsOpening = false;
let jobsPendingSlug: string | undefined;
let jobsCreating = false;
let jobsItemBusy = false;
let jobsPriorityWriting = false;
let jobsPriorityRequested: {slug: string; priority: JobPriority | null} | null = null;
let jobsDeleteSlug: string | null = null;
// The linked sessions named in the delete confirmation: only those are deleted with the job
let jobsDeleteSessions: string[] = [];
let jobsDeleting = false;
// The job whose title is being edited inline; the file name (slug) never changes with the title
let jobsTitleEditSlug: string | null = null;
let jobsTitleSaving = false;
// The checklist item being edited inline or asked about, at most one at a time
let jobsItemEdit: (JobsItemRef & {value: string; caret?: number}) | null = null;
let jobsItemConfirm: JobsItemRef | null = null;
// Where the selection goes when the job being deleted disappears (a jobs-changed render can come first)
let jobsDeleteNext: string | null = null;
let jobsRefreshSeq = 0;
let jobsReturnFocus: HTMLElement | null = null;

const jobsModal = () => document.getElementById("jobs-modal");
const jobsNewTitleInput = () => document.getElementById("jobs-new-title") as HTMLInputElement | null;
const jobsItemInput = () => document.getElementById("jobs-item-input") as HTMLInputElement | null;

function isJobsOpen(): boolean {
  return jobsModal()?.classList.contains("hidden") === false;
}

function jobsError(channel: string, error: unknown) {
  showToast(`${channel} failed: ${error instanceof Error ? error.message : String(error)}`, "error");
}

// The stored order (bad JSON counts as none) merged with the jobs on disk: new jobs first
function jobsOrder(): string[] {
  let stored: string[] = [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(JOBS_ORDER_KEY) ?? "[]");
    if (Array.isArray(parsed)) stored = parsed.filter((slug): slug is string => typeof slug === "string");
  } catch {
    stored = [];
  }
  return mergeOrder(stored, jobsData.map(job => job.slug));
}

// The sidebar's dot class for a linked session; a session Agentyard no longer has reads as closed
function jobSessionClass(id: string): string {
  const session = sessions.get(id);
  return session ? indicatorStatusClass(session) : "status-closed";
}

function jobRowView(job: JobSummary): JobRowView {
  const statuses = job.sessions.map(id => JOB_SESSION_STATUS[jobSessionClass(id)]);
  const {done, total, pct} = jobProgress(job.items);
  const nextItem = job.items.find(item => !item.done);
  return {
    job, done, total, pct,
    title: job.title,
    priority: job.priority,
    urgency: sessionUrgency(statuses),
    sessionStates: job.sessions.filter(id => sessions.has(id)).map(id => sessionChip(JOB_SESSION_STATUS[jobSessionClass(id)])),
    complete: total > 0 && done === total,
    waiting: statuses.includes(SessionStatus.WAITING),
    label: jobLabel(job.items, statuses),
    next: nextItem ? nextItem.text : total > 0 ? "All items done" : "No items yet",
  };
}

function jobMatchesFilter(view: JobRowView, filter: JobsFilter): boolean {
  if (filter === "active") return !view.complete;
  if (filter === "waiting") return view.waiting;
  if (filter === "done") return view.complete;
  return true;
}

// The manual order, re-sorted by the active column sort (ties keep the manual order)
function orderedJobViews(): JobRowView[] {
  const bySlug = new Map(jobsData.map(job => [job.slug, job]));
  return sortJobs(jobsOrder().flatMap(slug => {
    const job = bySlug.get(slug);
    return job ? [jobRowView(job)] : [];
  }), jobsSort);
}

function jobsFilterState(): JobFilters {
  return {text: jobsSearch, priority: jobsChips.priority, status: jobsChips.status};
}

// The jobs the list shows: the tab and the filter bar, in display order. Arrows, Delete and every
// selection fallback use this same list.
function visibleJobViews(views: JobRowView[] = orderedJobViews()): JobRowView[] {
  const filters = jobsFilterState();
  return views.filter(view => jobMatchesFilter(view, jobsFilter) && jobMatchesFilters({
    title: view.title, items: view.job.items, notes: view.job.notes, priority: view.priority, sessionStates: view.sessionStates,
  }, filters));
}

// After a filter change the selection moves into what is shown, when something is
function applyJobsFilters() {
  const visible = visibleJobViews();
  if (visible.length > 0 && !visible.some(view => view.job.slug === jobsSelectedSlug)) jobsSelectedSlug = visible[0].job.slug;
  renderJobs();
}

function setJobsChips(chips: JobFilterChips) {
  jobsChips = chips;
  localStorage.setItem(JOBS_FILTERS_KEY, JSON.stringify({priority: chips.priority, status: chips.status}));
  applyJobsFilters();
}

// The Priority / Status dropdowns: static markup (a re-render only syncs the boxes and labels, so an
// open popover and its focus survive watcher refreshes); at most one is open.
type JobsFilterMenu = "priority" | "status";
let jobsFilterMenu: JobsFilterMenu | null = null;

const jobsFilterButton = (kind: JobsFilterMenu) => document.getElementById(`jobs-${kind}-filter`);
const jobsFilterMenuEl = (kind: JobsFilterMenu) => document.getElementById(`jobs-${kind}-menu`);
const jobsFilterBoxes = (kind: JobsFilterMenu) =>
  Array.from(jobsFilterMenuEl(kind)?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? []);

function openJobsFilterMenu(kind: JobsFilterMenu) {
  if (jobsFilterMenu && jobsFilterMenu !== kind) closeJobsFilterMenu(false);
  jobsFilterMenu = kind;
  jobsFilterMenuEl(kind)?.classList.remove("hidden");
  jobsFilterButton(kind)?.setAttribute("aria-expanded", "true");
  jobsFilterBoxes(kind)[0]?.focus();
}

function closeJobsFilterMenu(returnFocus: boolean) {
  const kind = jobsFilterMenu;
  if (!kind) return;
  jobsFilterMenu = null;
  jobsFilterMenuEl(kind)?.classList.add("hidden");
  jobsFilterButton(kind)?.setAttribute("aria-expanded", "false");
  if (returnFocus) jobsFilterButton(kind)?.focus();
}

function toggleJobsFilterMenu(kind: JobsFilterMenu) {
  if (jobsFilterMenu === kind) closeJobsFilterMenu(true);
  else openJobsFilterMenu(kind);
}

// ↑ / ↓ move between the options (wrapping); Space toggles natively, Enter does the same
function onJobsFilterMenuKeydown(e: KeyboardEvent) {
  if (!jobsFilterMenu) return;
  const boxes = jobsFilterBoxes(jobsFilterMenu);
  const index = boxes.findIndex(box => box === document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    boxes[(index + step + boxes.length) % boxes.length]?.focus();
  } else if (e.key === "Enter" && index >= 0) {
    e.preventDefault();
    boxes[index].click();
  }
}

function renderJobsFilterMenus() {
  const sync = (kind: JobsFilterMenu, prefix: string, chosen: string[]) => {
    const labels: string[] = [];
    for (const box of jobsFilterBoxes(kind)) {
      const value = box.dataset.jobsPriorityChip ?? box.dataset.jobsStatusChip ?? "";
      box.checked = chosen.includes(value);
      if (box.checked) labels.push(box.parentElement?.textContent?.trim() ?? value);
    }
    const button = jobsFilterButton(kind);
    if (button) {
      button.textContent = jobFilterSummary(prefix, labels);
      button.title = labels.length > 0 ? `${prefix}: ${labels.join(", ")}` : `${prefix}: Any`;
    }
  };
  sync("priority", "Priority", jobsChips.priority);
  sync("status", "Status", jobsChips.status);
}

function clearJobsSearch() {
  const input = document.getElementById("jobs-search") as HTMLInputElement | null;
  if (input) input.value = "";
  jobsSearch = "";
  applyJobsFilters();
}

function clearJobsFilters() {
  const input = document.getElementById("jobs-search") as HTMLInputElement | null;
  if (input) input.value = "";
  jobsSearch = "";
  setJobsChips({priority: [], status: []});
}

// Typing in a text field: a checkbox or button with the focus does not count
function isJobsTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return target.type !== "checkbox" && target.type !== "radio" && target.type !== "button";
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable);
}

// Ctrl+F or / focuses the search box (terminal find is Ctrl+Shift+F and stays off while a modal is open)
function onJobsModalKeydown(e: KeyboardEvent) {
  const findKey = e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyF";
  const slash = e.key === "/" && !e.ctrlKey && !e.altKey && !e.metaKey;
  if (!findKey && !slash) return;
  if (isJobsTextEntry(e.target)) return;
  e.preventDefault();
  const input = document.getElementById("jobs-search") as HTMLInputElement | null;
  input?.focus();
  input?.select();
}

function jobsEl<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const JOB_PRIORITY_TEXT: Record<JobPriority, string> = {high: "High", medium: "Medium", low: "Low"};

// Empty (but present, so the list column keeps its place) when the job has no priority; compact
// shows the first letter with the full word as the tooltip.
function jobPriorityBadge(priority: JobPriority | null, compact = false): HTMLElement {
  const badge = jobsEl("span", compact ? "jobs-priority jobs-priority-compact" : "jobs-priority");
  if (!priority) return badge;
  const text = JOB_PRIORITY_TEXT[priority];
  badge.classList.add(`jobs-priority-${priority}`);
  badge.textContent = compact ? text.charAt(0) : text;
  badge.title = `${text} priority`;
  return badge;
}

// Text that may be cut off with an ellipsis, with the full text as its tooltip; rebuilt on every
// render, so a renamed job shows its new title
function jobsTruncated(className: string, text: string): HTMLElement {
  const el = jobsEl("span", className, text);
  el.title = text;
  return el;
}

function jobTagClass(label: string): string {
  return `jobs-tag jobs-tag-${label.toLowerCase().replace(/\s+/g, "-")}`;
}

function jobBar(view: JobRowView): HTMLElement {
  const bar = jobsEl("span", "jobs-bar");
  const fill = jobsEl("span", view.complete ? "jobs-bar-fill complete" : "jobs-bar-fill");
  fill.style.width = `${view.pct}%`;
  bar.append(fill);
  return bar;
}

function jobSessionDot(id: string): HTMLElement {
  const cls = jobSessionClass(id);
  const dot = jobsEl("span", `session-indicator ${cls}`);
  const name = sessions.get(id)?.name ?? id;
  dot.title = `${name}: ${JOB_SESSION_STATUS_TEXT[cls] ?? ""}`;
  return dot;
}

// A list header cell whose button cycles ascending → descending → manual order
function buildJobsSortHeader(key: JobSortKey, label: string, className = ""): HTMLElement {
  const cell = jobsEl("span", className);
  const active = jobsSort?.key === key ? jobsSort.dir : null;
  const button = document.createElement("button");
  button.setAttribute("aria-label", `Sort by ${label}${active === "asc" ? ", sorted ascending" : active === "desc" ? ", sorted descending" : ""}`);
  button.type = "button";
  button.className = active ? "jobs-sort-btn active" : "jobs-sort-btn";
  button.dataset.jobsFocus = `sort:${key}`;
  button.title = `Sort by ${label}`;
  button.append(document.createTextNode(label));
  if (active) button.append(jobsEl("span", "jobs-sort-arrow", active === "asc" ? "▲" : "▼"));
  button.addEventListener("click", () => {
    setJobsSort(nextJobSort(jobsSort, key));
  });
  cell.append(button);
  return cell;
}

function setJobsSort(sort: JobSort | null) {
  jobsSort = sort;
  if (sort) localStorage.setItem(JOBS_SORT_KEY, JSON.stringify(sort));
  else localStorage.removeItem(JOBS_SORT_KEY);
  renderJobs();
}

function selectJob(slug: string) {
  jobsSelectedSlug = slug;
  renderJobs();
}

// position: 1-based place in the list as shown (tab, filters and sort applied)
function buildJobRow(view: JobRowView, position: number): HTMLElement {
  const row = jobsEl("button", "jobs-row");
  row.type = "button";
  row.dataset.slug = view.job.slug;
  row.dataset.jobsFocus = `job:${view.job.slug}`;
  row.classList.toggle("selected", view.job.slug === jobsSelectedSlug);
  row.classList.toggle("waiting", view.waiting);
  row.setAttribute("aria-pressed", String(view.job.slug === jobsSelectedSlug));

  const name = jobsEl("span", "jobs-row-name");
  name.append(jobsTruncated("jobs-name", view.job.title), jobsEl("span", jobTagClass(view.label), view.label));

  const progress = jobsEl("span", "jobs-progress");
  progress.append(jobBar(view), jobsEl("span", "jobs-pct", `${view.pct}%`), jobsEl("span", "jobs-count", `${view.done}/${view.total}`));

  const dots = jobsEl("span", "jobs-row-dots");
  dots.append(...view.job.sessions.map(jobSessionDot));

  const priority = jobsEl("span", "jobs-row-priority");
  priority.append(jobPriorityBadge(view.job.priority));

  row.append(jobsEl("span", "jobs-row-num", String(position)), name, priority, progress, jobsTruncated("jobs-next", view.next), dots);
  // A span: the row is a button itself. The keyboard has the Share button in the detail pane
  const share = jobsEl("span", "jobs-row-share", "Share");
  share.title = "Save this job and its sessions to a file for a teammate";
  share.addEventListener("click", (e) => {
    e.stopPropagation();
    void openShare(view.job.slug);
  });
  row.append(share);
  row.addEventListener("click", () => selectJob(view.job.slug));
  attachJobDrag(row, view.job.slug);
  return row;
}

function buildJobCard(view: JobRowView, position: number): HTMLElement {
  const card = jobsEl("button", "jobs-card");
  card.type = "button";
  card.dataset.slug = view.job.slug;
  card.dataset.jobsFocus = `job:${view.job.slug}`;
  card.classList.toggle("selected", view.job.slug === jobsSelectedSlug);
  card.classList.toggle("waiting", view.waiting);
  card.setAttribute("aria-pressed", String(view.job.slug === jobsSelectedSlug));

  const head = jobsEl("span", "jobs-card-head");
  head.append(jobsEl("span", "jobs-card-num", String(position)), jobsTruncated("jobs-name", view.job.title), jobPriorityBadge(view.job.priority), jobsEl("span", jobTagClass(view.label), view.label));

  const progress = jobsEl("span", "jobs-progress");
  progress.append(jobBar(view), jobsEl("span", "jobs-pct", `${view.pct}%`));

  const next = jobsEl("span", "jobs-next");
  next.title = view.next;
  next.append(jobsEl("span", "jobs-muted", "Next: "), document.createTextNode(view.next));

  const chips = jobsEl("span", "jobs-card-sessions");
  chips.append(...view.job.sessions.map(id => {
    const chip = jobsEl("span", "jobs-chip");
    chip.append(jobSessionDot(id), document.createTextNode(sessions.get(id)?.name ?? id));
    return chip;
  }));

  card.append(head, progress, jobsEl("span", "jobs-muted", `${view.done} / ${view.total} items`), next, chips);
  card.addEventListener("click", () => selectJob(view.job.slug));
  attachJobDrag(card, view.job.slug);
  return card;
}

function buildJobSession(id: string): HTMLElement {
  const session = sessions.get(id);
  const cls = jobSessionClass(id);
  const row = jobsEl("div", "jobs-session");
  row.append(jobSessionDot(id));

  const text = jobsEl("span", "jobs-session-text");
  const agent = session?.config.codingAgent ?? "";
  const agentName = agent ? agent.charAt(0).toUpperCase() + agent.slice(1) : "";
  const lastActivity = session?.meta.lastActivity;
  const meta = session
    ? [agentName, JOB_SESSION_STATUS_TEXT[cls] ?? "", lastActivity ? formatAge(lastActivity, Date.now()) : "no activity yet"].filter(Boolean).join(" · ")
    : "Not found in Agentyard";
  text.append(jobsEl("span", "jobs-session-name", session?.name ?? id), jobsEl("span", "jobs-muted", meta));
  row.append(text);

  if (session) {
    const open = jobsEl("button", "btn-primary jobs-session-open", "Open");
    open.type = "button";
    open.dataset.jobsFocus = `session:${id}`;
    open.addEventListener("click", () => {
      closeJobs();
      handleSessionClick(session.id);
    });
    row.append(open);
  }
  return row;
}

interface JobsItemRef { slug: string; line: number; text: string; index: number }
const isItem = (state: JobsItemRef | null, slug: string, item: JobItem) => !!state && state.slug === slug && state.line === item.line && state.text === item.text;

// A checklist row: the checkbox, the text (double-click edits), ✎ and × (shown on hover/focus). The
// same row shows the inline edit input or the Delete item? confirmation when one is open for it.
function buildJobsCheckRow(view: JobRowView, item: JobItem, index: number): HTMLElement {
  const slug = view.job.slug;
  const ref: JobsItemRef = {slug, line: item.line, text: item.text, index};
  const row = jobsEl("div", item.done ? "jobs-check-row done" : "jobs-check-row");
  const box = jobsEl("input", "jobs-check");
  box.type = "checkbox";
  box.checked = item.done;
  box.disabled = jobsItemBusy;
  box.setAttribute("aria-label", item.text);
  box.dataset.jobsFocus = `item:${slug}:${index}`;
  box.addEventListener("change", () => { void toggleJobsItem(view.job.slug, item.text, box.checked, item.line); });
  row.append(box);
  row.addEventListener("keydown", (e) => { onJobsCheckRowKeydown(e, ref); });

  if (isItem(jobsItemEdit, slug, item) && jobsItemEdit) {
    const state = jobsItemEdit;
    const input = jobsEl("input", "form-input jobs-item-edit-input");
    input.type = "text";
    input.maxLength = 500;
    input.spellcheck = false;
    input.value = state.value;
    input.disabled = jobsItemBusy;
    input.setAttribute("aria-label", "Item text");
    input.dataset.jobsFocus = `itemedit:${slug}:${item.line}`;
    // Status changes re-render the checklist mid-edit: the text and the caret are kept in the state
    const keepCaret = () => { state.caret = input.selectionStart ?? input.value.length; };
    input.addEventListener("input", () => {
      state.value = input.value;
      keepCaret();
    });
    for (const event of ["keyup", "mouseup", "select"]) input.addEventListener(event, keepCaret);
    input.addEventListener("focus", () => {
      if (state.caret !== undefined) input.setSelectionRange(state.caret, state.caret);
    });
    // Esc is handled by the capture-phase shortcut handler
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      void saveJobsItemEdit();
    });
    row.append(input);
    return row;
  }

  const text = jobsEl("span", "jobs-check-text", item.text);
  text.addEventListener("dblclick", () => {
    startJobsItemEdit(ref);
  });
  row.append(text);

  if (isItem(jobsItemConfirm, slug, item)) {
    const yes = jobsEl("button", "btn-danger jobs-item-yes", "Yes");
    const no = jobsEl("button", "btn-secondary jobs-item-no", "No");
    yes.type = "button";
    no.type = "button";
    yes.disabled = jobsItemBusy;
    yes.dataset.jobsFocus = `itemyes:${slug}:${item.line}`;
    no.dataset.jobsFocus = `itemno:${slug}:${item.line}`;
    yes.addEventListener("click", () => { void removeJobsItemFromConfirm(); });
    no.addEventListener("click", () => { hideJobsItemConfirm(); });
    const confirm = jobsEl("span", "jobs-item-confirm");
    confirm.append(jobsEl("span", "jobs-item-confirm-text", "Delete item?"), yes, no);
    row.append(confirm);
    return row;
  }

  const edit = jobsEl("button", "jobs-item-edit", "✎");
  edit.type = "button";
  edit.title = "Edit item (F2)";
  edit.setAttribute("aria-label", "Edit item");
  edit.disabled = jobsItemBusy;
  edit.addEventListener("click", () => {
    startJobsItemEdit(ref);
  });
  const remove = jobsEl("button", "jobs-item-remove", "×");
  remove.type = "button";
  remove.title = "Delete item (Del)";
  remove.setAttribute("aria-label", "Delete item");
  remove.disabled = jobsItemBusy;
  remove.addEventListener("click", () => {
    showJobsItemConfirm(ref);
  });
  row.append(edit, remove);
  return row;
}

// F2 edits and Delete asks, from anywhere on an item row except while typing in an input
function onJobsCheckRowKeydown(e: KeyboardEvent, ref: JobsItemRef) {
  const target = e.target;
  if (target instanceof HTMLInputElement && target.type !== "checkbox") return;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (e.key === "F2") {
    e.preventDefault();
    startJobsItemEdit(ref);
  } else if (e.key === "Delete") {
    e.preventDefault();
    showJobsItemConfirm(ref);
  }
}

function focusJobsKey(key: string) {
  jobsModal()?.querySelector<HTMLElement>(`[data-jobs-focus="${CSS.escape(key)}"]`)?.focus();
}

function startJobsItemEdit(ref: JobsItemRef) {
  if (jobsItemBusy) return;
  jobsItemConfirm = null;
  jobsItemEdit = {...ref, value: ref.text};
  renderJobs();
  const input = document.querySelector<HTMLInputElement>("#jobs-checklist .jobs-item-edit-input");
  input?.focus();
  input?.select();
}

function cancelJobsItemEdit() {
  const edit = jobsItemEdit;
  jobsItemEdit = null;
  renderJobs();
  if (edit) focusJobsKey(`item:${edit.slug}:${edit.index}`);
}

async function saveJobsItemEdit(): Promise<void> {
  const edit = jobsItemEdit;
  if (!edit || jobsItemBusy) return;
  if (edit.value.trim() === edit.text) {
    cancelJobsItemEdit();
    return;
  }
  jobsItemBusy = true;
  let saved = false;
  try {
    await window.agentyard.invoke("jobs-edit-item", edit.slug, edit.line, edit.text, edit.value);
    saved = true;
  } catch (error) {
    jobsError("jobs-edit-item", error);
  } finally {
    jobsItemBusy = false;
  }
  // A failed save keeps the input open with the typed text, so it can be fixed or cancelled
  if (saved && jobsItemEdit === edit) jobsItemEdit = null;
  await refreshJobs();
  if (saved) focusJobsKey(`item:${edit.slug}:${edit.index}`);
  else document.querySelector<HTMLInputElement>("#jobs-checklist .jobs-item-edit-input")?.focus();
}

function showJobsItemConfirm(ref: JobsItemRef) {
  if (jobsItemBusy) return;
  jobsItemEdit = null;
  jobsItemConfirm = ref;
  renderJobs();
  document.querySelector<HTMLElement>("#jobs-checklist .jobs-item-no")?.focus();
}

function hideJobsItemConfirm() {
  const confirm = jobsItemConfirm;
  jobsItemConfirm = null;
  renderJobs();
  if (confirm) focusJobsKey(`item:${confirm.slug}:${confirm.index}`);
}

async function removeJobsItemFromConfirm(): Promise<void> {
  const confirm = jobsItemConfirm;
  if (!confirm || jobsItemBusy) return;
  jobsItemBusy = true;
  try {
    await window.agentyard.invoke("jobs-remove-item", confirm.slug, confirm.line, confirm.text);
  } catch (error) {
    jobsError("jobs-remove-item", error);
  } finally {
    jobsItemBusy = false;
  }
  if (jobsItemConfirm === confirm) jobsItemConfirm = null;
  await refreshJobs();
  // The row that took its place, else the one before it, else the list
  const boxes = document.querySelectorAll<HTMLElement>("#jobs-checklist .jobs-check");
  const next = boxes[Math.min(confirm.index, boxes.length - 1)];
  if (next) next.focus();
  else document.getElementById("jobs-list")?.focus();
}

function renderJobDetail(view: JobRowView | undefined) {
  const detail = document.getElementById("jobs-detail");
  detail?.classList.toggle("hidden", !view);
  if (!view) {
    hideJobsDeleteConfirm();
    return;
  }
  const title = document.getElementById("jobs-detail-title");
  if (title) title.textContent = view.job.title;
  const fill = document.getElementById("jobs-detail-fill");
  if (fill) {
    fill.style.width = `${view.pct}%`;
    fill.classList.toggle("complete", view.complete);
  }
  const pct = document.getElementById("jobs-detail-pct");
  if (pct) pct.textContent = `${view.pct}%`;
  if (jobsDeleteSlug !== null && jobsDeleteSlug !== view.job.slug) hideJobsDeleteConfirm();
  if (jobsTitleEditSlug && jobsTitleEditSlug !== view.job.slug) cancelJobsTitleEdit();
  const priority = document.getElementById("jobs-priority") as HTMLSelectElement | null;
  // While a choice is being written, the selector keeps showing it instead of the older file value
  if (priority) priority.value = (jobsPriorityRequested?.slug === view.job.slug ? jobsPriorityRequested.priority : view.job.priority) ?? "";
  const label = document.getElementById("jobs-checklist-label");
  if (label) label.textContent = `Checklist · ${view.done} / ${view.total} items`;

  // An edit or confirmation whose item is gone from the file (or from view) is dropped
  const sameItem = (state: JobsItemRef | null) => !!state && state.slug === view.job.slug
    && view.job.items.some(item => item.line === state.line && item.text === state.text);
  if (jobsItemEdit && !sameItem(jobsItemEdit)) jobsItemEdit = null;
  if (jobsItemConfirm && !sameItem(jobsItemConfirm)) jobsItemConfirm = null;
  const checklist = document.getElementById("jobs-checklist");
  checklist?.replaceChildren(...(view.job.items.length === 0
    ? [jobsEl("span", "jobs-muted", "No items yet. Add the first one below.")]
    : view.job.items.map((item, index) => buildJobsCheckRow(view, item, index))));

  // Notes are agent-written text: shown as plain text only.
  const notes = document.getElementById("jobs-notes");
  if (notes) {
    const text = view.job.notes ?? "";
    notes.textContent = text || "No notes. Use Open file to add some.";
    notes.classList.toggle("jobs-notes-empty", !text);
  }

  const sessionList = document.getElementById("jobs-sessions");
  sessionList?.replaceChildren(...(view.job.sessions.length === 0
    ? [jobsEl("span", "jobs-muted", "No sessions linked yet. Link one with + Link in the sidebar's JOBS section.")]
    : view.job.sessions.map(buildJobSession)));
}

function renderJobs() {
  // Rebuilding drops focus: put it back on the element that stands for the same thing
  const focusKey = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.jobsFocus : undefined;
  const views = orderedJobViews();
  const visible = visibleJobViews(views);
  const inTab = views.filter(view => jobMatchesFilter(view, jobsFilter));
  const filtering = jobFiltersActive(jobsFilterState());
  // A selection hidden by the filter stays shown on the right; only a missing one moves
  if (!views.some(view => view.job.slug === jobsSelectedSlug)) {
    const afterDelete = jobsDeleteNext && views.some(view => view.job.slug === jobsDeleteNext) ? jobsDeleteNext : null;
    jobsSelectedSlug = afterDelete ?? (visible[0] ?? views[0])?.job.slug ?? null;
  }

  const summary = document.getElementById("jobs-summary");
  if (summary) {
    summary.textContent = (filtering ? `${visible.length} of ${inTab.length} shown · ` : "")
      + `${views.filter(view => !view.complete).length} active · ${views.filter(view => view.waiting).length} need approval`;
  }
  for (const filter of ["active", "waiting", "done", "all"] as JobsFilter[]) {
    const button = document.getElementById(`jobs-filter-${filter}`);
    button?.classList.toggle("active", filter === jobsFilter);
    button?.setAttribute("aria-selected", String(filter === jobsFilter));
  }
  renderJobsFilterMenus();
  document.getElementById("jobs-filters-clear")?.classList.toggle("hidden", !filtering);
  for (const mode of ["list", "cards"] as JobsView[]) {
    const button = document.getElementById(`jobs-view-${mode}`);
    button?.classList.toggle("active", mode === jobsView);
    button?.setAttribute("aria-pressed", String(mode === jobsView));
  }

  const list = document.getElementById("jobs-list");
  if (list) {
    list.classList.toggle("jobs-list-cards", jobsView === "cards");
    list.classList.toggle("jobs-list-rows", jobsView === "list");
    // The # column is as wide as the longest row number, so a short list has no empty space on the left
    list.style.setProperty("--jobs-num-w", `${String(visible.length).length}ch`);
    if (jobsView === "list" && visible.length > 0) {
      const head = jobsEl("div", "jobs-row jobs-row-head");
      head.append(
        jobsEl("span", "jobs-row-num", "#"),
        buildJobsSortHeader("job", "Job"),
        buildJobsSortHeader("priority", "Priority"),
        buildJobsSortHeader("progress", "Progress"),
        jobsEl("span", "", "Next item"),
        buildJobsSortHeader("sessions", "Sessions", "jobs-row-dots"),
      );
      list.replaceChildren(head, ...visible.map((view, index) => buildJobRow(view, index + 1)));
    } else {
      list.replaceChildren(...visible.map((view, index) => buildJobCard(view, index + 1)));
    }
  }
  const sortHint = document.getElementById("jobs-sort-hint");
  if (sortHint) {
    sortHint.textContent = jobsSort ? `Sorted by ${JOB_SORT_LABEL[jobsSort.key]} — click the header again for manual order` : "";
    sortHint.classList.toggle("hidden", !jobsSort);
  }
  const empty = document.getElementById("jobs-empty");
  if (empty) {
    empty.classList.toggle("hidden", visible.length > 0);
    empty.textContent = jobsData.length === 0 ? "No jobs yet. Create one with + New job."
      : filtering ? "No jobs match the filters" : "No jobs match this filter.";
  }
  renderJobDetail(views.find(view => view.job.slug === jobsSelectedSlug));

  if (focusKey) jobsModal()?.querySelector<HTMLElement>(`[data-jobs-focus="${CSS.escape(focusKey)}"]`)?.focus();
}

async function refreshJobs(): Promise<void> {
  // Only the latest call renders, so an older reply cannot overwrite a newer list
  const seq = ++jobsRefreshSeq;
  try {
    const result = await window.agentyard.invoke("jobs-list") as {jobs: JobSummary[]};
    if (seq !== jobsRefreshSeq) return;
    jobsData = result.jobs;
  } catch (error) {
    if (seq === jobsRefreshSeq) jobsError("jobs-list", error);
    return;
  }
  if (isJobsOpen()) renderJobs();
  renderSidebarJobs();
}

async function openJobs(selectSlug?: string): Promise<void> {
  if (jobsOpening) {
    // An open is already in progress: remember the latest request and apply it when that open finishes
    if (selectSlug) jobsPendingSlug = selectSlug;
    return;
  }
  jobsOpening = true;
  jobsPendingSlug = selectSlug;
  try {
    if (!isJobsOpen()) jobsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Show first, so a second shortcut press or stray keystroke meets the modal, not the terminal
    jobsModal()?.classList.remove("hidden");
    renderJobs();
    await refreshJobs();
    const requested = jobsPendingSlug;
    const wanted = requested ? jobsData.find(job => job.slug === requested) : undefined;
    if (wanted) {
      jobsSelectedSlug = wanted.slug;
      if (!jobMatchesFilter(jobRowView(wanted), jobsFilter)) jobsFilter = "all";
      renderJobs();
    }
    jobsModal()?.querySelector<HTMLElement>(".jobs-row.selected, .jobs-card.selected")?.focus();
    if (!jobsModal()?.contains(document.activeElement)) document.getElementById("jobs-list")?.focus();
  } finally {
    jobsOpening = false;
    jobsPendingSlug = undefined;
  }
}

function closeJobs(): void {
  if (!isJobsOpen()) return;
  jobsModal()?.classList.add("hidden");
  hideJobsNewTitle();
  hideJobsDeleteConfirm();
  closeJobsFilterMenu(false);
  cancelJobsTitleEdit();
  jobsItemEdit = null;
  jobsItemConfirm = null;
  jobsReturnFocus?.focus();
  jobsReturnFocus = null;
}

function setJobsFilter(filter: JobsFilter) {
  jobsFilter = filter;
  // Picking a filter moves the selection into it
  const visible = visibleJobViews();
  if (visible.length > 0 && !visible.some(view => view.job.slug === jobsSelectedSlug)) jobsSelectedSlug = visible[0].job.slug;
  renderJobs();
}

function setJobsView(view: JobsView) {
  jobsView = view;
  localStorage.setItem(JOBS_VIEW_KEY, view);
  renderJobs();
}

function showJobsNewTitle() {
  const input = jobsNewTitleInput();
  if (!input) return;
  input.classList.remove("hidden");
  input.focus();
  input.select();
}

function hideJobsNewTitle() {
  const input = jobsNewTitleInput();
  if (!input) return;
  const hadFocus = document.activeElement === input;
  input.classList.add("hidden");
  input.value = "";
  if (hadFocus && isJobsOpen()) document.getElementById("jobs-list")?.focus();
}

async function createJobFromInput(): Promise<void> {
  const input = jobsNewTitleInput();
  const title = input?.value.trim() ?? "";
  if (!title) {
    showToast("Enter a job title", "warning");
    return;
  }
  if (jobsCreating) return;
  jobsCreating = true;
  try {
    const created = await window.agentyard.invoke("jobs-create", title) as JobSummary;
    hideJobsNewTitle();
    jobsSelectedSlug = created.slug;
    await refreshJobs();
    const view = jobsData.find(job => job.slug === created.slug);
    if (view && !jobMatchesFilter(jobRowView(view), jobsFilter)) setJobsFilter("all");
    jobsItemInput()?.focus();
  } catch (error) {
    jobsError("jobs-create", error);
  } finally {
    jobsCreating = false;
  }
}

async function toggleJobsItem(slug: string, text: string, done: boolean, line: number): Promise<void> {
  if (jobsItemBusy) return;
  jobsItemBusy = true;
  document.querySelectorAll<HTMLInputElement>("#jobs-checklist .jobs-check").forEach(box => { box.disabled = true; });
  let result: {ok: true} | {ok: false; reload: true};
  try {
    result = await window.agentyard.invoke("jobs-toggle-item", slug, text, done, line) as typeof result;
  } catch (error) {
    jobsError("jobs-toggle-item", error);
    // Put the boxes back as they are on disk
    jobsItemBusy = false;
    await refreshJobs();
    return;
  }
  jobsItemBusy = false;
  const reload = !result.ok && result.reload;
  await refreshJobs();
  if (reload) showToast("The job file changed; reloaded", "warning");
}

// Writes run one at a time; a choice made during a write replaces any waiting one and is written next.
async function setJobsPriority(slug: string, priority: JobPriority | null): Promise<void> {
  jobsPriorityRequested = {slug, priority};
  if (jobsPriorityWriting) return;
  jobsPriorityWriting = true;
  try {
    while (jobsPriorityRequested) {
      const request: {slug: string; priority: JobPriority | null} = jobsPriorityRequested;
      try {
        await window.agentyard.invoke("jobs-set-priority", request.slug, request.priority);
      } catch (error) {
        jobsError("jobs-set-priority", error);
      }
      if (jobsPriorityRequested === request) jobsPriorityRequested = null;
    }
  } finally {
    jobsPriorityWriting = false;
  }
  // Also puts the selector back to the file's value after a failure
  await refreshJobs();
}

const jobsTitleInput = () => document.getElementById("jobs-title-input") as HTMLInputElement | null;

function showJobsTitleEditor(editing: boolean) {
  jobsTitleInput()?.classList.toggle("hidden", !editing);
  document.getElementById("jobs-detail-title")?.classList.toggle("hidden", editing);
  document.getElementById("jobs-title-edit")?.classList.toggle("hidden", editing);
}

function startJobsTitleEdit() {
  const job = jobsData.find(candidate => candidate.slug === jobsSelectedSlug);
  const input = jobsTitleInput();
  if (!job || !input || !isJobsOpen()) return;
  jobsTitleEditSlug = job.slug;
  input.value = job.title;
  showJobsTitleEditor(true);
  input.focus();
  input.select();
}

function cancelJobsTitleEdit() {
  if (!jobsTitleEditSlug) return;
  const hadFocus = document.activeElement === jobsTitleInput();
  jobsTitleEditSlug = null;
  showJobsTitleEditor(false);
  if (hadFocus && isJobsOpen()) document.getElementById("jobs-title-edit")?.focus();
}

async function saveJobsTitleEdit(): Promise<void> {
  const slug = jobsTitleEditSlug;
  const input = jobsTitleInput();
  if (!slug || !input || jobsTitleSaving) return;
  const value = input.value.trim();
  const job = jobsData.find(candidate => candidate.slug === slug);
  if (job && value === job.title) {
    cancelJobsTitleEdit();
    return;
  }
  jobsTitleSaving = true;
  let saved = false;
  try {
    await window.agentyard.invoke("jobs-set-title", slug, value);
    saved = true;
  } catch (error) {
    jobsError("jobs-set-title", error);
  } finally {
    jobsTitleSaving = false;
  }
  // A refused title keeps the editor open with the text, to fix or cancel
  if (!saved) {
    input.focus();
    return;
  }
  if (jobsTitleEditSlug === slug) cancelJobsTitleEdit();
  await refreshJobs();
}

// Inline confirmation in the detail pane (no blocking dialog); No is focused so Enter does not delete
function showJobsDeleteConfirm(slug: string) {
  const job = jobsData.find(candidate => candidate.slug === slug);
  const box = document.getElementById("jobs-delete-confirm");
  const text = document.getElementById("jobs-delete-text");
  if (!job || !box || !text) return;
  jobsDeleteSlug = slug;
  text.textContent = `Delete "${job.title}" permanently?`;
  const linked = job.sessions.flatMap(id => sessions.get(id) ?? []);
  jobsDeleteSessions = linked.map(session => session.id);
  (document.getElementById("jobs-delete-sessions") as HTMLInputElement).checked = false;
  document.getElementById("jobs-delete-sessions-row")?.classList.toggle("hidden", linked.length === 0);
  const worktrees = linked.filter(session => session.config.sessionType === SessionType.WORKTREE).map(session => session.name);
  document.getElementById("jobs-delete-sessions-text")!.textContent =
    (linked.length === 1 ? `Also delete its session "${linked[0].name}"` : `Also delete its ${linked.length} sessions`)
    + (worktrees.length ? `. ⚠ Also removes the git worktree and branch of ${worktrees.join(", ")}, with any work not committed or pushed` : "");
  box.classList.remove("hidden");
  document.getElementById("jobs-delete-no")?.focus();
}

function hideJobsDeleteConfirm() {
  const box = document.getElementById("jobs-delete-confirm");
  const hadFocus = !!box && box.contains(document.activeElement);
  jobsDeleteSlug = null;
  box?.classList.add("hidden");
  if (hadFocus && isJobsOpen()) {
    focusSelectedJob();
    if (!jobsModal()?.contains(document.activeElement)) document.getElementById("jobs-list")?.focus();
  }
}

async function deleteJobFromConfirm(): Promise<void> {
  const slug = jobsDeleteSlug;
  if (!slug || jobsDeleting) return;
  const title = jobsData.find(job => job.slug === slug)?.title ?? slug;
  // The next visible job takes the selection, else the previous one, else none
  const visible = visibleJobViews().map(view => view.job.slug);
  const index = visible.indexOf(slug);
  const next = index >= 0 ? visible[index + 1] ?? visible[index - 1] ?? null : null;
  const withSessions = (document.getElementById("jobs-delete-sessions") as HTMLInputElement).checked ? jobsDeleteSessions : [];
  jobsDeleting = true;
  jobsDeleteNext = next;
  try {
    await window.agentyard.invoke("jobs-delete", slug);
  } catch (error) {
    jobsError("jobs-delete", error);
    jobsDeleting = false;
    jobsDeleteNext = null;
    hideJobsDeleteConfirm();
    await refreshJobs();
    return;
  }
  jobsDeleting = false;
  jobsDeleteNext = null;
  // session-deleted then takes each one out of the sidebar and the panes
  for (const id of withSessions) window.agentyard.send("delete-session", id);
  saveJobsOrder(jobsOrder().filter(s => s !== slug));
  if (jobsSelectedSlug === slug || !jobsData.some(job => job.slug === jobsSelectedSlug)) jobsSelectedSlug = next;
  hideJobsDeleteConfirm();
  showToast(`Deleted "${title}"`, "info");
  await refreshJobs();
  focusSelectedJob();
  if (!jobsModal()?.contains(document.activeElement)) document.getElementById("jobs-list")?.focus();
}

async function addJobsItemFromInput(): Promise<void> {
  const input = jobsItemInput();
  const text = input?.value.trim() ?? "";
  if (!input || !text || !jobsSelectedSlug || jobsItemBusy) return;
  jobsItemBusy = true;
  try {
    await window.agentyard.invoke("jobs-add-item", jobsSelectedSlug, text);
    input.value = "";
  } catch (error) {
    jobsError("jobs-add-item", error);
  } finally {
    jobsItemBusy = false;
  }
  await refreshJobs();
}

document.getElementById("jobs-close")?.addEventListener("click", () => { closeJobs(); });
jobsModal()?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) closeJobs();
});
document.getElementById("jobs-filter-active")?.addEventListener("click", () => { setJobsFilter("active"); });
document.getElementById("jobs-filter-waiting")?.addEventListener("click", () => { setJobsFilter("waiting"); });
document.getElementById("jobs-filter-done")?.addEventListener("click", () => { setJobsFilter("done"); });
document.getElementById("jobs-filter-all")?.addEventListener("click", () => { setJobsFilter("all"); });
document.getElementById("jobs-view-list")?.addEventListener("click", () => { setJobsView("list"); });
document.getElementById("jobs-view-cards")?.addEventListener("click", () => { setJobsView("cards"); });
// With the title input open and filled, the button creates the job like Enter does
document.getElementById("jobs-new")?.addEventListener("click", () => {
  const input = jobsNewTitleInput();
  if (input && !input.classList.contains("hidden") && input.value.trim()) void createJobFromInput();
  else showJobsNewTitle();
});
// Esc is handled by the capture-phase shortcut handler
document.getElementById("jobs-new-title")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  void createJobFromInput();
});
document.getElementById("jobs-item-input")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  void addJobsItemFromInput();
});
document.getElementById("jobs-item-add")?.addEventListener("click", () => { void addJobsItemFromInput(); });
document.getElementById("jobs-search")?.addEventListener("input", (e) => {
  jobsSearch = (e.currentTarget as HTMLInputElement).value;
  applyJobsFilters();
});
// Enter or ↓ leaves the box for the list; Esc is handled by the capture-phase shortcut handler
document.getElementById("jobs-search")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== "ArrowDown") return;
  e.preventDefault();
  focusSelectedJob();
  if (!jobsModal()?.contains(document.activeElement) || document.activeElement?.id === "jobs-search") document.getElementById("jobs-list")?.focus();
});
document.getElementById("jobs-priority-filter")?.addEventListener("click", () => { toggleJobsFilterMenu("priority"); });
document.getElementById("jobs-status-filter")?.addEventListener("click", () => { toggleJobsFilterMenu("status"); });
// A tick applies at once; the menu stays open for more ticks
document.querySelectorAll<HTMLInputElement>("[data-jobs-priority-chip]").forEach(box => {
  const value = box.dataset.jobsPriorityChip as JobPriorityChip;
  box.addEventListener("change", () => {
    setJobsChips({...jobsChips, priority: box.checked ? [...jobsChips.priority.filter(c => c !== value), value] : jobsChips.priority.filter(c => c !== value)});
  });
});
document.querySelectorAll<HTMLInputElement>("[data-jobs-status-chip]").forEach(box => {
  const value = box.dataset.jobsStatusChip as JobStatusChip;
  box.addEventListener("change", () => {
    setJobsChips({...jobsChips, status: box.checked ? [...jobsChips.status.filter(c => c !== value), value] : jobsChips.status.filter(c => c !== value)});
  });
});
for (const kind of ["priority", "status"] as JobsFilterMenu[]) {
  const menu = document.getElementById(`jobs-${kind}-menu`);
  menu?.addEventListener("keydown", onJobsFilterMenuKeydown);
  // Tabbing out of the dropdown closes it; a click elsewhere is handled by the mousedown below
  menu?.parentElement?.addEventListener("focusout", (e) => {
    const next = (e as FocusEvent).relatedTarget;
    if (jobsFilterMenu === kind && next instanceof Node && !menu.parentElement?.contains(next)) closeJobsFilterMenu(false);
  });
}
document.addEventListener("mousedown", (e) => {
  if (!jobsFilterMenu) return;
  const open = document.getElementById(`jobs-${jobsFilterMenu}-menu`)?.parentElement;
  if (open && e.target instanceof Node && open.contains(e.target)) return;
  closeJobsFilterMenu(false);
});
document.getElementById("jobs-filters-clear")?.addEventListener("click", () => { clearJobsFilters(); });
jobsModal()?.addEventListener("keydown", onJobsModalKeydown);
document.getElementById("jobs-detail-title")?.addEventListener("dblclick", () => { startJobsTitleEdit(); });
document.getElementById("jobs-title-edit")?.addEventListener("click", () => { startJobsTitleEdit(); });
// Esc is handled by the capture-phase shortcut handler
document.getElementById("jobs-title-input")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  void saveJobsTitleEdit();
});
document.getElementById("jobs-delete")?.addEventListener("click", () => {
  if (jobsSelectedSlug) showJobsDeleteConfirm(jobsSelectedSlug);
});
document.getElementById("jobs-delete-yes")?.addEventListener("click", () => { void deleteJobFromConfirm(); });
document.getElementById("jobs-delete-no")?.addEventListener("click", () => { hideJobsDeleteConfirm(); });
document.getElementById("jobs-priority")?.addEventListener("change", (e) => {
  const value = (e.currentTarget as HTMLSelectElement).value;
  if (!jobsSelectedSlug) return;
  void setJobsPriority(jobsSelectedSlug, value === "high" || value === "medium" || value === "low" ? value : null);
});
document.getElementById("jobs-open-file")?.addEventListener("click", async () => {
  if (!jobsSelectedSlug) return;
  try {
    const result = await window.agentyard.invoke("jobs-open-file", jobsSelectedSlug) as {ok: true} | {ok: false; error: string};
    if (!result.ok) showToast(`Could not open the job file: ${result.error}`, "error");
  } catch (error) {
    jobsError("jobs-open-file", error);
  }
});
window.agentyard.on("jobs-changed", () => {
  void refreshJobs();
});
function saveJobsOrder(order: string[]) {
  localStorage.setItem(JOBS_ORDER_KEY, JSON.stringify(order));
}

// Drag and drop: the dragged slug lands after the target when moving down, before it when moving up
let jobsDragSlug: string | null = null;

function clearJobsDropMarks() {
  document.querySelectorAll(".jobs-drop-before, .jobs-drop-after").forEach(el => el.classList.remove("jobs-drop-before", "jobs-drop-after"));
}

// The dragged element can be replaced mid-drag (renderJobs runs on status changes) and then never gets
// its own dragend, so the drag state is also reset at document level. Bubble phase: an item's drop
// handler reads jobsDragSlug before this clears it.
function resetJobsDrag() {
  jobsDragSlug = null;
  clearJobsDropMarks();
  document.querySelectorAll(".jobs-dragging").forEach(el => el.classList.remove("jobs-dragging"));
}
document.addEventListener("dragend", resetJobsDrag);
document.addEventListener("drop", resetJobsDrag);

function attachJobDrag(el: HTMLElement, slug: string) {
  // A column sort shows an order the drop could not express: rows are not draggable then
  if (jobsSort) return;
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    jobsDragSlug = slug;
    el.classList.add("jobs-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", slug);
    }
  });
  el.addEventListener("dragover", (e) => {
    if (!jobsDragSlug || jobsDragSlug === slug) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const order = jobsOrder();
    const movingDown = order.indexOf(jobsDragSlug) < order.indexOf(slug);
    clearJobsDropMarks();
    el.classList.add(movingDown ? "jobs-drop-after" : "jobs-drop-before");
  });
  el.addEventListener("dragleave", () => el.classList.remove("jobs-drop-before", "jobs-drop-after"));
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    const from = jobsDragSlug;
    jobsDragSlug = null;
    clearJobsDropMarks();
    if (!from || from === slug) return;
    // Always the full order, so jobs a filter hides keep their relative place
    saveJobsOrder(moveInOrder(jobsOrder(), from, slug));
    renderJobs();
  });
  el.addEventListener("dragend", () => {
    jobsDragSlug = null;
    el.classList.remove("jobs-dragging");
    clearJobsDropMarks();
  });
}

function focusSelectedJob() {
  const slug = jobsSelectedSlug;
  if (!slug) return;
  jobsModal()?.querySelector<HTMLElement>(`[data-jobs-focus="${CSS.escape(`job:${slug}`)}"]`)?.focus();
}

// Enter: the linked session that was active most recently, among those Agentyard knows
function openMostRecentJobSession(slug: string) {
  const job = jobsData.find(candidate => candidate.slug === slug);
  if (!job) return;
  let best: Session | undefined;
  for (const id of job.sessions) {
    const session = sessions.get(id);
    if (session && (!best || (session.meta.lastActivity ?? 0) > (best.meta.lastActivity ?? 0))) best = session;
  }
  if (!best) return;
  closeJobs();
  handleSessionClick(best.id);
}

function onJobsListKeydown(e: KeyboardEvent) {
  const target = e.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
  if (target instanceof HTMLElement && target.closest(".jobs-row-head")) return;
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  const visible = visibleJobViews().map(view => view.job.slug);
  const cards = jobsView === "cards";
  const step = e.key === "ArrowUp" || (cards && e.key === "ArrowLeft") ? -1
    : e.key === "ArrowDown" || (cards && e.key === "ArrowRight") ? 1 : 0;
  if (step !== 0) {
    e.preventDefault();
    const index = jobsSelectedSlug ? visible.indexOf(jobsSelectedSlug) : -1;
    if (index < 0) {
      if (visible.length > 0) {
        jobsSelectedSlug = visible[0];
        renderJobs();
        focusSelectedJob();
      }
      return;
    }
    const neighbour = visible[index + step];
    if (!neighbour) return;
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      if (jobsSort) return;
      saveJobsOrder(moveInOrder(jobsOrder(), visible[index], neighbour));
    } else if (e.altKey) {
      return;
    } else {
      jobsSelectedSlug = neighbour;
    }
    renderJobs();
    focusSelectedJob();
  } else if (e.altKey) {
    return;
  } else if (e.key === " ") {
    e.preventDefault();
    document.querySelector<HTMLInputElement>('#jobs-detail input[type="checkbox"]')?.focus();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (jobsSelectedSlug) openMostRecentJobSession(jobsSelectedSlug);
  } else if (e.key === "Delete") {
    e.preventDefault();
    if (jobsSelectedSlug) showJobsDeleteConfirm(jobsSelectedSlug);
  } else if (e.key === "F2") {
    e.preventDefault();
    startJobsTitleEdit();
  }
}

document.getElementById("jobs-list")?.addEventListener("keydown", onJobsListKeydown);

// Share and Import: windows above the Jobs modal. A file can only be saved after Claude reviewed
// exactly what is selected; another selection needs another review.
interface ShareSession { id: string; name: string; blocked?: string; size: number; compacted: boolean; folder: string; branch: string; work?: {unpushed: number; uncommitted: number} }
type ShareReply<T> = ({ok: true} & T) | {ok: false; error: string};

let shareSlug: string | null = null;
let shareFindings: {value: string; reason: string; count: number; action: "mask" | "remove" | "keep"}[] = [];
// What the user decided, kept while the window is open so another review does not lose it
let shareWords: string[] = [];
const shareActions = new Map<string, "mask" | "remove" | "keep">();
// Counts up when the window closes or the selection changes, so a late answer is dropped
let shareRun = 0;
let importDirs: string[] = [];

const shareEl = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function isShareOpen(): boolean {
  return ["share-modal", "import-modal"].some(id => !shareEl(id).classList.contains("hidden"));
}

// undefined after an error, which is shown
async function shareCall<T>(channel: string, ...args: unknown[]): Promise<T | undefined> {
  const reply = await window.agentyard.invoke(channel, ...args) as ShareReply<T>;
  if (reply.ok) return reply;
  showToast(reply.error, "error");
  return undefined;
}

function closeShare() {
  for (const id of ["share-modal", "import-modal"]) shareEl(id).classList.add("hidden");
  resetShareReview();
  if (isJobsOpen()) focusSelectedJob();
}

function resetShareReview() {
  shareRun++;
  shareFindings = [];
  shareEl("share-findings").replaceChildren();
  shareEl("share-result").classList.add("hidden");
  shareEl<HTMLButtonElement>("share-save").disabled = true;
  const button = shareEl<HTMLButtonElement>("share-review");
  button.disabled = false;
  button.textContent = "Review with Claude";
  void window.agentyard.invoke("share-cancel");
}

function shareCheckbox(label: string, data: Record<string, string>, checked: boolean): HTMLLabelElement {
  const row = jobsEl("label", "share-option");
  const box = jobsEl("input", "");
  box.type = "checkbox";
  box.checked = checked;
  Object.assign(box.dataset, data);
  box.addEventListener("change", resetShareReview);
  row.append(box, jobsEl("span", "", label));
  return row;
}

async function openShare(slug: string): Promise<void> {
  const info = await shareCall<{title: string; sessions: ShareSession[]}>("share-info", slug);
  if (!info) return;
  resetShareReview();
  shareWords = [];
  shareActions.clear();
  shareEl<HTMLInputElement>("share-word").value = "";
  shareSlug = slug;
  shareEl("share-title").textContent = `Share "${info.title}"`;
  shareEl<HTMLInputElement>("share-notes").checked = true;
  shareEl("share-sessions").replaceChildren(...info.sessions.flatMap(s => {
    const row = shareCheckbox(s.blocked ? `${s.name} (${s.blocked})` : s.name, {shareSession: s.id}, !s.blocked);
    if (s.blocked) {
      row.querySelector("input")!.disabled = true;
      return [row];
    }
    const place = [s.folder, s.branch, `${(s.size / 1e6).toFixed(1)} MB`];
    if (s.work?.unpushed) place.push(`⚠ ${s.work.unpushed} commits not pushed`);
    if (s.work?.uncommitted) place.push(`⚠ ${s.work.uncommitted} uncommitted files`);
    const rows = [row, jobsEl("div", "share-indent jobs-muted", place.filter(Boolean).join(" · "))];
    if (s.compacted) {
      const history = shareCheckbox("Include history before compaction", {shareHistory: s.id}, false);
      history.classList.add("share-indent");
      rows.push(history);
    }
    return rows;
  }));
  shareEl("share-modal").classList.remove("hidden");
  shareEl("share-review").focus();
}

async function reviewShare(): Promise<void> {
  resetShareReview();
  const run = shareRun;
  const button = shareEl<HTMLButtonElement>("share-review");
  button.disabled = true;
  button.textContent = "Reviewing…";
  const chosen = Array.from(document.querySelectorAll<HTMLInputElement>("[data-share-session]:checked")).map(box => ({
    id: box.dataset.shareSession!,
    includeHistory: !!document.querySelector(`[data-share-history="${CSS.escape(box.dataset.shareSession!)}"]:checked`),
  }));
  // Read now: a later answer of a canceled review must not show its error either
  const reply = await window.agentyard.invoke("share-review", shareSlug, chosen, shareEl<HTMLInputElement>("share-notes").checked) as ShareReply<{findings: {value: string; reason: string; count: number}[]}>;
  if (run !== shareRun) return;
  const words: {value: string; reason: string; count: number}[] = [];
  if (reply.ok) {
    for (const value of shareWords.filter(word => !reply.findings.some(f => f.value === word))) {
      const counted = await shareCall<{count: number}>("share-count", value);
      if (run !== shareRun) return;
      if (counted?.count) words.push({value, reason: "added by you", count: counted.count});
    }
  }
  button.disabled = false;
  button.textContent = "Review again";
  if (!reply.ok) {
    showToast(reply.error, "error");
    return;
  }
  shareFindings = [...reply.findings, ...words].map(f => ({...f, action: shareActions.get(f.value) ?? "mask"}));
  renderShareFindings();
  shareEl("share-result").classList.remove("hidden");
  shareEl<HTMLButtonElement>("share-save").disabled = false;
}

function renderShareFindings() {
  shareEl("share-summary").textContent = shareFindings.length ? `${shareFindings.length} found` : "Claude found nothing private";
  shareEl("share-findings").replaceChildren(...shareFindings.map(finding => {
    const row = jobsEl("div", "share-row");
    const text = jobsEl("span", "", finding.value);
    text.append(jobsEl("div", "jobs-muted", finding.count
      ? `${finding.reason} · ${finding.count}×`
      : `${finding.reason} · ⚠ not found word for word, cannot be hidden: check it yourself`));
    row.append(text);
    if (finding.count) {
      const select = jobsEl("select", "learn-select");
      select.setAttribute("aria-label", `What to do with ${finding.value}`);
      for (const [value, label] of [["mask", "Mask"], ["remove", "Remove message"], ["keep", "Keep"]]) select.add(new Option(label, value));
      select.value = finding.action;
      select.addEventListener("change", () => {
        finding.action = select.value as typeof finding.action;
        shareActions.set(finding.value, finding.action);
      });
      row.append(select);
    }
    return row;
  }));
}

async function hideShareWord(): Promise<void> {
  const input = shareEl<HTMLInputElement>("share-word");
  const value = input.value.trim();
  if (!value) return;
  if (shareFindings.some(f => f.value === value && f.count)) {
    input.value = "";
    return;
  }
  const run = shareRun;
  const reply = await shareCall<{count: number}>("share-count", value);
  if (!reply || run !== shareRun) return;
  if (!reply.count) {
    showToast(`"${value}" does not occur in what is shared`, "info");
    return;
  }
  shareWords.push(value);
  shareFindings.push({value, reason: "added by you", count: reply.count, action: "mask"});
  input.value = "";
  renderShareFindings();
}

async function saveShare(): Promise<void> {
  // A word typed but not added yet counts too; one that could not be added stays in the box
  const run = shareRun;
  await hideShareWord();
  if (run !== shareRun || shareEl<HTMLInputElement>("share-word").value.trim()) return;
  const reply = await shareCall<{path: string | null}>("share-save", shareFindings.map(({value, action}) => ({value, action})));
  if (!reply?.path) return;
  closeShare();
  showToast(`Saved ${reply.path}`, "info");
}

async function openImport(): Promise<void> {
  const reply = await shareCall<{share: {title: string; folders: {name: string; branch: string}[]; sessions: string[]} | null}>("share-import-open");
  if (!reply?.share) return;
  const {title, folders, sessions: names} = reply.share;
  const known = projects.flatMap(p => p.dirs);
  importDirs = folders.map(f => known.find(dir => dir.split("/").pop() === f.name) ?? "");
  shareEl("import-title").textContent = `Import "${title}"`;
  shareEl("import-sessions").textContent = names.length ? `Sessions: ${names.join(", ")}` : "No sessions";
  shareEl("import-folders").replaceChildren(...folders.map((folder, i) => {
    const row = jobsEl("div", "share-row");
    const text = jobsEl("span", "", `${folder.name}${folder.branch ? ` (branch ${folder.branch})` : ""}`);
    const chosen = jobsEl("div", "jobs-muted", importDirs[i] || "Choose your folder for this project");
    text.append(chosen);
    const button = jobsEl("button", "btn-secondary", "Choose folder");
    button.addEventListener("click", async () => {
      const dir = await window.agentyard.invoke("select-directory") as string | null;
      if (!dir) return;
      importDirs[i] = dir;
      chosen.textContent = dir;
    });
    row.append(text, button);
    return row;
  }));
  shareEl("import-modal").classList.remove("hidden");
  shareEl("import-save").focus();
}

async function saveImport(): Promise<void> {
  const reply = await shareCall<{slug: string}>("share-import-save", importDirs);
  if (!reply) return;
  closeShare();
  showToast("Imported. Open its sessions from the job to continue.", "info");
  // Before the refresh, like a new job: the list may be refreshed by jobs-changed at the same time
  jobsSelectedSlug = reply.slug;
  await refreshJobs();
}

document.getElementById("jobs-share")?.addEventListener("click", () => {
  if (jobsSelectedSlug) void openShare(jobsSelectedSlug);
});
document.getElementById("jobs-import")?.addEventListener("click", () => { void openImport(); });
document.getElementById("share-notes")?.addEventListener("change", resetShareReview);
document.getElementById("share-review")?.addEventListener("click", () => { void reviewShare(); });
document.getElementById("share-save")?.addEventListener("click", () => { void saveShare(); });
document.getElementById("share-close")?.addEventListener("click", closeShare);
document.getElementById("share-word-add")?.addEventListener("click", () => { void hideShareWord(); });
document.getElementById("share-word")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void hideShareWord();
});
document.getElementById("import-save")?.addEventListener("click", () => { void saveImport(); });
document.getElementById("import-close")?.addEventListener("click", closeShare);
// End of Jobs modal

// Jobs sidebar section
const JOBS_COLLAPSED_KEY = "jobsCollapsed";

function renderSidebarJobs(): void {
  const list = document.getElementById("jobs-sidebar-list");
  if (!list) return;
  const collapsed = localStorage.getItem(JOBS_COLLAPSED_KEY) === "1";
  list.classList.toggle("hidden", collapsed);
  const chevron = document.getElementById("jobs-chevron");
  if (chevron) chevron.textContent = collapsed ? "▸" : "▾";

  const bySlug = new Map(jobsData.map(job => [job.slug, job]));
  const visible = jobsOrder()
    .map(slug => bySlug.get(slug))
    .filter((job): job is JobSummary => job !== undefined)
    .filter(job => {
      const {done, total} = jobProgress(job.items);
      return !(total > 0 && done === total);
    });
  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "px-4 py-1 text-xs text-gray-500";
    empty.textContent = "No active jobs (+ to open)";
    list.replaceChildren(empty);
    return;
  }

  const sessionId = activeSessionId ?? focusedSession(paneState);
  list.replaceChildren(...visible.map(job => {
    const row = document.createElement("div");
    row.className = "sidebar-job-row";
    row.title = job.title;
    const label = document.createElement("span");
    label.className = "sidebar-job-title";
    label.textContent = job.title;
    label.title = job.title;
    const pct = document.createElement("span");
    pct.className = "sidebar-job-pct";
    pct.textContent = `${jobProgress(job.items).pct}%`;
    row.append(label);
    if (job.priority) row.append(jobPriorityBadge(job.priority, true));
    row.append(pct);

    if (sessionId) {
      const linked = job.sessions.includes(sessionId);
      const linkBtn = document.createElement("button");
      linkBtn.className = "sidebar-job-link-btn" + (linked ? " linked" : "");
      linkBtn.textContent = linked ? "✓ Linked" : "+ Link";
      linkBtn.title = linked ? `Unlink this session from "${job.title}"` : `Link this session to "${job.title}"`;
      linkBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void toggleJobLink(job, sessionId, !linked);
      });
      row.appendChild(linkBtn);
    }

    row.addEventListener("click", () => {
      void openJobs(job.slug);
    });
    return row;
  }));
}

async function toggleJobLink(job: JobSummary, sessionId: string, link: boolean): Promise<void> {
  try {
    if (link) {
      const result = await window.agentyard.invoke("jobs-link-session", job.slug, sessionId) as
        {job: JobSummary; skillLinked: boolean; skillError?: string; notified: boolean};
      showToast(`Linked to "${result.job.title}"` + (result.notified ? " — notice left in the prompt, press Enter to send" : ""), "info");
      if (result.skillError) showToast(result.skillError, "warning");
    } else {
      await window.agentyard.invoke("jobs-unlink-session", sessionId);
      showToast(`Unlinked from "${job.title}"`, "info");
    }
  } catch (error) {
    showToast(`${link ? "jobs-link-session" : "jobs-unlink-session"} failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
  await refreshJobs();
}

document.getElementById("jobs-toggle")?.addEventListener("click", () => {
  const collapsed = localStorage.getItem(JOBS_COLLAPSED_KEY) === "1";
  localStorage.setItem(JOBS_COLLAPSED_KEY, collapsed ? "0" : "1");
  renderSidebarJobs();
});
document.getElementById("jobs-section-open")?.addEventListener("click", () => {
  void openJobs();
});
void refreshJobs();
// End of Jobs sidebar section

// Quick Open (Ctrl+P): find a file in the active session's project directories and read it here
const quickOpenModal = () => document.getElementById("quick-open-modal");
const isQuickOpenOpen = () => quickOpenModal()?.classList.contains("hidden") === false;
const isQuickOpenViewing = () => document.getElementById("quick-open-viewer")?.classList.contains("hidden") === false;
const quickOpenInput = () => document.getElementById("quick-open-input") as HTMLInputElement | null;

let quickOpenProjectId: string | null = null;
let quickOpenFiles: QuickOpenFile[] = [];
let quickOpenKeys = new Set<string>();
let quickOpenRecent: QuickOpenFile[] = [];
let quickOpenShown: QuickOpenFile[] = [];
let quickOpenSelected = 0;
let quickOpenScanning = false;
let quickOpenTruncated = false;
let quickOpenReturnFocus: HTMLElement | null = null;

const dirLabel = (root: string) => root.split("/").filter(Boolean).pop() ?? root;

function setQuickOpenFiles(files: QuickOpenFile[]) {
  quickOpenFiles = files;
  quickOpenKeys = new Set(files.map(fileKey));
}

function renderQuickOpenResults() {
  const list = document.getElementById("quick-open-results");
  const status = document.getElementById("quick-open-status");
  if (!list || !status) return;
  const query = quickOpenInput()?.value ?? "";
  quickOpenShown = query.trim()
    ? rankFiles(query, quickOpenFiles, quickOpenRecent.map(fileKey))
    : quickOpenRecent;
  quickOpenSelected = Math.min(quickOpenSelected, Math.max(0, quickOpenShown.length - 1));
  const showingRecent = !query.trim();
  list.replaceChildren(...quickOpenShown.map((file, i) => {
    const item = document.createElement("div");
    item.className = `quick-open-item${i === quickOpenSelected ? " active" : ""}`;
    const name = document.createElement("span");
    name.className = "quick-open-item-name";
    name.textContent = file.rel.split("/").pop() ?? file.rel;
    const where = document.createElement("span");
    where.className = "quick-open-item-path";
    where.textContent = `${dirLabel(file.root)} › ${file.rel}`;
    item.append(name, where);
    if (showingRecent) {
      const remove = document.createElement("button");
      remove.className = "quick-open-item-remove";
      remove.textContent = "×";
      remove.title = "Remove from recent files";
      remove.setAttribute("aria-label", "Remove from recent files");
      remove.addEventListener("click", (e) => {
        e.stopPropagation();
        void removeQuickOpenRecent(file);
      });
      item.append(remove);
    }
    item.addEventListener("mousedown", (e) => e.preventDefault());
    item.addEventListener("click", () => { void openQuickOpenFile(file); });
    return item;
  }));
  list.querySelector(".quick-open-item.active")?.scrollIntoView({block: "nearest"});
  const notes: string[] = [];
  if (quickOpenScanning) notes.push("Scanning…");
  if (quickOpenTruncated) notes.push("List truncated (20,000 files per directory)");
  if (query.trim() && quickOpenShown.length === 0 && !quickOpenScanning) notes.push("No matching files");
  if (!query.trim() && quickOpenShown.length === 0) notes.push("No recent files, type to search");
  status.textContent = notes.join(" · ");
}

async function removeQuickOpenRecent(file: QuickOpenFile) {
  const projectId = quickOpenProjectId;
  if (!projectId) return;
  try {
    quickOpenRecent = await window.agentyard.invoke("quick-open-remove-recent", projectId, file.root, file.rel) as QuickOpenFile[];
  } catch (error) {
    showToast(`quick-open-remove-recent failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    return;
  }
  renderQuickOpenResults();
  quickOpenInput()?.focus();
}

function showQuickOpenSearch() {
  quickOpenModal()?.classList.remove("quick-open-viewing");
  document.getElementById("quick-open-viewer")?.classList.add("hidden");
  document.getElementById("quick-open-search")?.classList.remove("hidden");
  quickOpenInput()?.focus();
}

async function openQuickOpen() {
  const projectId = activeSessionId ? sessions.get(activeSessionId)?.meta.projectId : undefined;
  if (!projectId) {
    showToast("No open session", "info");
    return;
  }
  if (isQuickOpenOpen()) {
    showQuickOpenSearch();
    quickOpenInput()?.select();
    return;
  }
  quickOpenReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (quickOpenProjectId !== projectId) setQuickOpenFiles([]);
  quickOpenProjectId = projectId;
  quickOpenSelected = 0;
  const input = quickOpenInput();
  if (input) input.value = "";
  quickOpenModal()?.classList.remove("hidden");
  showQuickOpenSearch();
  try {
    const [recent, listed] = await Promise.all([
      window.agentyard.invoke("quick-open-get-recent", projectId) as Promise<QuickOpenFile[]>,
      window.agentyard.invoke("quick-open-list-files", projectId) as Promise<{files: QuickOpenFile[]; truncated: boolean; scanning: boolean}>,
    ]);
    if (quickOpenProjectId !== projectId) return;
    quickOpenRecent = recent;
    // Files streamed in while the call was in flight are kept
    if (listed.files.length > 0) setQuickOpenFiles(mergeFiles(listed.files, quickOpenFiles));
    quickOpenTruncated = listed.truncated;
    quickOpenScanning = listed.scanning;
  } catch (error) {
    showToast(`Quick Open failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
  renderQuickOpenResults();
}

function closeQuickOpen() {
  if (!isQuickOpenOpen()) return;
  quickOpenModal()?.classList.add("hidden");
  quickOpenReturnFocus?.focus();
  quickOpenReturnFocus = null;
}

function showQuickOpenNotice(text: string) {
  const notice = document.getElementById("quick-open-notice");
  if (notice) notice.textContent = text;
  notice?.classList.remove("hidden");
  document.getElementById("quick-open-content")?.classList.add("hidden");
}

async function openQuickOpenFile(file: QuickOpenFile) {
  const projectId = quickOpenProjectId;
  if (!projectId) return;
  quickOpenModal()?.classList.add("quick-open-viewing");
  document.getElementById("quick-open-search")?.classList.add("hidden");
  document.getElementById("quick-open-viewer")?.classList.remove("hidden");
  const title = document.getElementById("quick-open-viewer-title");
  if (title) title.textContent = `${dirLabel(file.root)} › ${file.rel}`;
  const gutter = document.getElementById("quick-open-gutter");
  const text = document.getElementById("quick-open-text");
  if (gutter) gutter.textContent = "";
  if (text) text.textContent = "";
  showQuickOpenNotice("Loading…");
  (document.getElementById("quick-open-back") as HTMLElement | null)?.focus();
  let view: FileView;
  try {
    view = await window.agentyard.invoke("quick-open-read-file", projectId, file.root, file.rel) as FileView;
  } catch (error) {
    view = {kind: "error", message: error instanceof Error ? error.message : String(error)};
  }
  if (view.kind === "text") {
    quickOpenRecent = [file, ...quickOpenRecent.filter(f => fileKey(f) !== fileKey(file))];
    const lines = view.content.split(/\r?\n/);
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    if (gutter) gutter.textContent = lines.map((_, i) => String(i + 1)).join("\n");
    if (text) text.textContent = lines.join("\n");
    document.getElementById("quick-open-notice")?.classList.add("hidden");
    const content = document.getElementById("quick-open-content");
    content?.classList.remove("hidden");
    content?.scrollTo(0, 0);
  } else if (view.kind === "too-large") {
    quickOpenRecent = [file, ...quickOpenRecent.filter(f => fileKey(f) !== fileKey(file))];
    showQuickOpenNotice(`File is too large (${(view.size / (1024 * 1024)).toFixed(1)} MB), not shown`);
  } else if (view.kind === "binary") {
    quickOpenRecent = [file, ...quickOpenRecent.filter(f => fileKey(f) !== fileKey(file))];
    showQuickOpenNotice("Binary file, not shown");
  } else {
    showQuickOpenNotice(`Could not open the file: ${view.message}`);
  }
}

window.agentyard.on("quick-open-files-updated", (projectId: string, payload: {added?: QuickOpenFile[]; done?: boolean; files?: QuickOpenFile[]; truncated?: boolean}) => {
  if (projectId !== quickOpenProjectId) return;
  if (payload.done && payload.files) {
    setQuickOpenFiles(payload.files);
    quickOpenTruncated = !!payload.truncated;
    quickOpenScanning = false;
  } else if (payload.added) {
    if (payload.added.some(f => !quickOpenKeys.has(fileKey(f)))) setQuickOpenFiles(mergeFiles(quickOpenFiles, payload.added));
  }
  if (isQuickOpenOpen() && !isQuickOpenViewing()) renderQuickOpenResults();
});

quickOpenInput()?.addEventListener("input", () => {
  quickOpenSelected = 0;
  renderQuickOpenResults();
});

quickOpenInput()?.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    quickOpenSelected = Math.max(0, Math.min(quickOpenShown.length - 1, quickOpenSelected + step));
    renderQuickOpenResults();
  } else if (e.key === "Enter") {
    e.preventDefault();
    const file = quickOpenShown[quickOpenSelected];
    if (file) void openQuickOpenFile(file);
  }
});

document.getElementById("quick-open-back")?.addEventListener("click", showQuickOpenSearch);
quickOpenModal()?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) closeQuickOpen();
});

// Another dialog on screen: Ctrl+P / Ctrl+N would open under it, since every overlay shares one z-index
const isOtherModalOpen = (except: string) =>
  Array.from(document.querySelectorAll(".modal-overlay:not(.hidden)")).some(el => el.id !== except);

// Capture phase, so Ctrl+P and Ctrl+N work while a terminal has focus (the shell's history keys are given up)
window.addEventListener("keydown", (e) => {
  const plainCtrl = e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;
  if (plainCtrl && e.code === "KeyP") {
    e.preventDefault();
    e.stopPropagation();
    if (!isOtherModalOpen("quick-open-modal")) void openQuickOpen();
  } else if (plainCtrl && e.code === "KeyN") {
    // Ctrl+N: the New Session dialog for the active session's project (the shell's Ctrl+N is given up)
    e.preventDefault();
    e.stopPropagation();
    if (isOtherModalOpen("")) return;
    const projectId = activeSessionId ? sessions.get(activeSessionId)?.meta.projectId : undefined;
    const preferred = projectId && !isStandaloneProject(projectId) ? projectId : undefined;
    openNewSessionDialog(preferred).catch(error => console.error("Failed to open the new session dialog:", error));
  } else if (e.key === "Escape" && isQuickOpenOpen()) {
    e.preventDefault();
    e.stopPropagation();
    if (isQuickOpenViewing()) showQuickOpenSearch();
    else closeQuickOpen();
  }
}, true);

// Central Skills (~/.agentyard/skills/<name>/SKILL.md): sidebar section + modal (Ctrl+Shift+S)
interface CentralSkillView {
  name: string;
  description: string;
  content: string;
  linked: boolean;
  warnings: string[];
}

const SKILLS_COLLAPSED_KEY = "skillsSectionCollapsed";
let centralSkills: CentralSkillView[] = [];
let selectedSkillName: string | null = null;
let skillsReturnFocus: HTMLElement | null = null;

const skillsModal = () => document.getElementById("skills-modal");
const isSkillsOpen = () => skillsModal()?.classList.contains("hidden") === false;

function activeSessionProjectDir(): string | undefined {
  const id = activeSessionId ?? focusedSession(paneState);
  const session = id ? sessions.get(id) : undefined;
  return session?.worktreePath || session?.config.projectDir || undefined;
}

async function refreshCentralSkills(): Promise<void> {
  try {
    centralSkills = await window.agentyard.invoke("list-central-skills", activeSessionProjectDir()) as CentralSkillView[];
    renderSidebarSkills();
    if (isSkillsOpen()) {
      renderSkillsModalList();
      renderSkillEditor(false);
    }
  } catch (error) {
    console.error("list-central-skills failed:", error);
  }
}

function renderSidebarSkills() {
  const list = document.getElementById("central-skills-list");
  if (!list) return;
  const collapsed = localStorage.getItem(SKILLS_COLLAPSED_KEY) === "1";
  list.classList.toggle("hidden", collapsed);
  const chevron = document.getElementById("skills-chevron");
  if (chevron) chevron.textContent = collapsed ? "▸" : "▾";

  const projectDir = activeSessionProjectDir();
  if (centralSkills.length === 0) {
    const empty = document.createElement("div");
    empty.className = "px-4 py-1 text-xs text-gray-500";
    empty.textContent = "No central skills (+ to add)";
    list.replaceChildren(empty);
    return;
  }

  list.replaceChildren(...centralSkills.map(skill => {
    const row = document.createElement("div");
    row.className = "sidebar-skill-row";
    row.title = skill.warnings.length > 0
      ? `⚠️ ${skill.warnings.join(", ")}\n${skill.description}`
      : (skill.description || skill.name);
    const label = document.createElement("span");
    label.className = "truncate mr-2";
    label.textContent = (skill.warnings.length > 0 ? "⚠️ " : "⚡ ") + skill.name;
    row.appendChild(label);

    if (projectDir) {
      const linkBtn = document.createElement("button");
      linkBtn.className = "sidebar-skill-link-btn" + (skill.linked ? " linked" : "");
      linkBtn.textContent = skill.linked ? "✓ Linked" : "+ Link";
      linkBtn.title = skill.linked
        ? `Unlink ${skill.name} from ${projectDir}`
        : `Link ${skill.name} into ${projectDir} (.agents/skills & .claude/skills)`;
      linkBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        await toggleSkillLink(skill.name, !skill.linked);
      });
      row.appendChild(linkBtn);
    }

    row.addEventListener("click", () => {
      selectedSkillName = skill.name;
      void openSkillsModal();
    });
    return row;
  }));
}

async function toggleSkillLink(name: string, enable: boolean) {
  const projectDir = activeSessionProjectDir();
  if (!projectDir) {
    showToast("Select or open a session with a project directory first", "warning");
    return;
  }
  try {
    const linked = await window.agentyard.invoke("toggle-project-skill", projectDir, name, enable) as boolean;
    showToast(linked ? `Linked /${name} to current project` : `Unlinked /${name} from current project`, "info");
    await refreshCentralSkills();
  } catch (error) {
    showToast(`toggle-project-skill failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

function renderSkillsModalList() {
  const list = document.getElementById("skills-modal-list");
  if (!list) return;
  list.replaceChildren(...centralSkills.map(skill => {
    const item = document.createElement("button");
    item.className = "notes-item" + (skill.name === selectedSkillName ? " active" : "");
    const title = document.createElement("div");
    title.className = "notes-item-title";
    title.textContent = (skill.warnings.length > 0 ? "⚠️ " : "⚡ ") + skill.name + (skill.linked ? "  ✓" : "");
    const desc = document.createElement("div");
    desc.className = "notes-item-date truncate";
    desc.textContent = skill.description || "No description";
    item.append(title, desc);
    item.addEventListener("click", () => {
      selectedSkillName = skill.name;
      renderSkillsModalList();
      renderSkillEditor(true);
    });
    return item;
  }));
}

function renderSkillEditor(loadContent = true) {
  const skill = centralSkills.find(s => s.name === selectedSkillName);
  const textarea = document.getElementById("skills-textarea") as HTMLTextAreaElement | null;
  const banner = document.getElementById("skills-audit-banner");
  document.getElementById("skills-empty")?.classList.toggle("hidden", !!skill);
  document.getElementById("skills-editor-toolbar")?.classList.toggle("hidden", !skill);
  textarea?.classList.toggle("hidden", !skill);
  if (!skill || !textarea) {
    banner?.classList.add("hidden");
    return;
  }
  if (loadContent) textarea.value = skill.content;
  const nameEl = document.getElementById("skills-current-name");
  if (nameEl) nameEl.textContent = `~/.agentyard/skills/${skill.name}/SKILL.md`;
  const linkBtn = document.getElementById("skills-link-toggle") as HTMLButtonElement | null;
  const projectDir = activeSessionProjectDir();
  if (linkBtn) {
    linkBtn.disabled = !projectDir;
    linkBtn.textContent = skill.linked ? "✓ Linked to Project" : "+ Link to Project";
    linkBtn.title = projectDir ? `Toggle symlink in ${projectDir}` : "No active session directory";
  }
  if (banner) {
    if (skill.warnings.length > 0) {
      banner.textContent = `⚠️ Security Audit Warning (Level 5): ${skill.warnings.join(" · ")}`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }
}

async function openSkillsModal() {
  skillsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  await refreshCentralSkills();
  if (!selectedSkillName || !centralSkills.some(s => s.name === selectedSkillName)) {
    selectedSkillName = centralSkills[0]?.name ?? null;
  }
  skillsModal()?.classList.remove("hidden");
  renderSkillsModalList();
  renderSkillEditor(true);
  (document.getElementById(selectedSkillName ? "skills-textarea" : "skills-new") as HTMLElement | null)?.focus();
}

function closeSkillsModal() {
  if (!isSkillsOpen()) return;
  hideNewSkillForm();
  skillsModal()?.classList.add("hidden");
  skillsReturnFocus?.focus();
  skillsReturnFocus = null;
}

function showNewSkillForm() {
  const form = document.getElementById("skills-new-form");
  const input = document.getElementById("skills-new-name") as HTMLInputElement | null;
  form?.classList.remove("hidden");
  if (input) {
    input.value = "";
    input.focus();
  }
}

function hideNewSkillForm() {
  const form = document.getElementById("skills-new-form");
  const input = document.getElementById("skills-new-name") as HTMLInputElement | null;
  form?.classList.add("hidden");
  if (input) input.value = "";
}

async function submitNewSkillName() {
  const input = document.getElementById("skills-new-name") as HTMLInputElement | null;
  const name = input?.value.trim().toLowerCase() ?? "";
  if (!name) {
    hideNewSkillForm();
    return;
  }
  try {
    const created = await window.agentyard.invoke("save-central-skill", name, "", activeSessionProjectDir()) as CentralSkillView;
    hideNewSkillForm();
    selectedSkillName = created.name;
    await refreshCentralSkills();
    renderSkillEditor(true);
    (document.getElementById("skills-textarea") as HTMLTextAreaElement | null)?.focus();
  } catch (error) {
    showToast(`Could not create skill: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

document.getElementById("skills-toggle")?.addEventListener("click", () => {
  const collapsed = localStorage.getItem(SKILLS_COLLAPSED_KEY) === "1";
  localStorage.setItem(SKILLS_COLLAPSED_KEY, collapsed ? "0" : "1");
  renderSidebarSkills();
});

document.getElementById("manage-skills-btn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  void openSkillsModal();
});

document.getElementById("skills-close")?.addEventListener("click", closeSkillsModal);
skillsModal()?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) closeSkillsModal();
});

document.getElementById("skills-new")?.addEventListener("click", () => {
  showNewSkillForm();
});

document.getElementById("skills-new-name")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    e.stopPropagation();
    void submitNewSkillName();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    hideNewSkillForm();
  }
});

document.getElementById("skills-save")?.addEventListener("click", async () => {
  if (!selectedSkillName) return;
  const textarea = document.getElementById("skills-textarea") as HTMLTextAreaElement | null;
  if (!textarea) return;
  try {
    await window.agentyard.invoke("save-central-skill", selectedSkillName, textarea.value, activeSessionProjectDir());
    showToast(`Saved skill /${selectedSkillName}`, "info");
    await refreshCentralSkills();
  } catch (error) {
    showToast(`save-central-skill failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
});

document.getElementById("skills-link-toggle")?.addEventListener("click", async () => {
  const skill = centralSkills.find(s => s.name === selectedSkillName);
  if (!skill) return;
  await toggleSkillLink(skill.name, !skill.linked);
});

document.getElementById("skills-agent-audit")?.addEventListener("click", () => {
  const skill = centralSkills.find(s => s.name === selectedSkillName);
  if (!skill) return;
  const id = activeSessionId ?? focusedSession(paneState);
  const session = id ? sessions.get(id) : undefined;
  if (!session || !session.hasActivePty) {
    showToast("Open a running agent session first to run an agent security audit", "warning");
    return;
  }
  closeSkillsModal();
  sendToSession(
    session.id,
    `Audit the skill file at ~/.agentyard/skills/${skill.name}/SKILL.md for security risks, malicious commands, or data exfiltration before I enable it.`,
  );
});

document.getElementById("skills-delete")?.addEventListener("click", async () => {
  if (!selectedSkillName) return;
  if (!confirm(`Delete central skill "${selectedSkillName}"?`)) return;
  try {
    await window.agentyard.invoke("delete-central-skill", selectedSkillName);
    selectedSkillName = null;
    await refreshCentralSkills();
    renderSkillEditor(true);
  } catch (error) {
    showToast(`delete-central-skill failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
});

function addSession(persistedSession: PersistedSession, hasActivePty: boolean, render = true) {
  const session: Session = {
    id: persistedSession.id,
    terminal: null,
    fitAddon: null,
    element: null,
    name: persistedSession.name,
    config: persistedSession.config,
    worktreePath: persistedSession.worktreePath,
    hasActivePty,
    status: persistedSession.status,
    meta: persistedSession,
  };

  sessions.set(persistedSession.id, session);

  if (render) renderSidebar();

  // Only add tab if terminal is active
  if (hasActivePty) {
    addTab(persistedSession.id, persistedSession.name);
    applyTabStatus(persistedSession.id);
  }

  return session;
}

// Pane sessions reopened by a workspace switch or at startup (sessionId → the workspace whose panes
// showed it): they come back in place, without switching workspace or taking the focus, so the
// session the user just clicked stays shown
const backgroundReopens = new Map<string, string>();

function requestReopen(sessionId: string, backgroundOf?: string) {
  if (backgroundOf) backgroundReopens.set(sessionId, backgroundOf);
  else backgroundReopens.delete(sessionId);
  window.agentyard.send("reopen-session", sessionId);
}

function activateSession(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;
  const backgroundOf = backgroundReopens.get(sessionId);
  backgroundReopens.delete(sessionId);

  // If terminal UI doesn't exist yet, create it
  if (!session.terminal) {
    const ui = createTerminalUI(sessionId);
    session.terminal = ui.terminal;
    session.fitAddon = ui.fitAddon;
    session.element = ui.element;
  }

  session.hasActivePty = true;
  updateSessionState(sessionId, true);
  if (backgroundOf !== undefined) {
    if (workspaceOf(workspaceState, sessionId) === null) {
      workspaceState = moveSessionTo(currentWorkspaces(), sessionId, backgroundOf);
      paneState = activeWorkspace(workspaceState).panes;
      savePaneState();
    }
  } else {
    enterSessionWorkspace(sessionId);
  }

  // Add tab if it doesn't exist
  if (!document.getElementById(`tab-${sessionId}`)) {
    addTab(sessionId, session.name);
  }

  if (backgroundOf !== undefined) {
    // Shown where its pane is (if it still is); takes the focus only when that pane has it
    renderPanes();
    window.dispatchEvent(new Event("resize"));
    syncActiveSession(focusedSession(paneState) === sessionId);
    stickyPrompts.get(sessionId)?.refreshPrompts();
    return;
  }

  // Switch to this session
  switchToSession(sessionId);
}

// Shown when hovering a session's status dot
const STATUS_HINTS: Record<string, string> = {
  "status-running": "Running: the agent is working",
  "status-waiting": "Waiting: the agent needs your input or approval",
  "status-done": "Done: finished, not viewed yet",
  "status-idle": "Idle: open, nothing is running",
  "status-closed": "Closed: no terminal is open",
  "status-external": "Open elsewhere: running outside Agentyard",
};
const STATUS_CLASSES = Object.keys(STATUS_HINTS);

function indicatorStatusClass(session: Session): string {
  if (runtime[session.id]?.externallyOpen) return "status-external";
  // An unseen DONE stays visible after restart even without a PTY
  if (session.status === SessionStatus.DONE) return "status-done";
  if (!session.hasActivePty) return "status-closed";
  return `status-${session.status ?? SessionStatus.IDLE}`;
}

// root: a sidebar row still being built, not yet in the document
function refreshSessionIndicator(sessionId: string, root?: HTMLElement) {
  // A live status change (not a row being built) also moves the open Jobs modal's labels and dots
  if (!root && isJobsOpen()) renderJobs();
  const session = sessions.get(sessionId);
  const row = root ?? document.getElementById(`sidebar-${sessionId}`);
  const indicator = row?.querySelector(".session-indicator");
  if (!session || !indicator) return;
  const statusClass = indicatorStatusClass(session);
  indicator.classList.remove(...STATUS_CLASSES);
  indicator.classList.add(statusClass);
  (indicator as HTMLElement).title = STATUS_HINTS[statusClass] ?? "";
}

// Claude Code and Gemini CLI report their state through hooks (status dots); other agents are
// judged from their terminal output
function hasHookStatus(config: SessionConfig): boolean {
  return config.codingAgent === "claude" || config.codingAgent === "gemini" || config.codingAgent === "antigravity";
}

// Antigravity echoes a prompt as "> <first line>" at the row start, like its input box
const AGY_PROMPT_GLYPH = "> ";

// Agents whose terminal is a full agent CLI with the pane toolbar (attach, voice, commands, model, mode)
function hasAgentToolbar(config: SessionConfig): boolean {
  return hasHookStatus(config);
}

// Fork: local Claude sessions (transcript copy) and local Antigravity sessions (agy's /fork)
function canFork(config: SessionConfig): boolean {
  return config.sessionType === SessionType.LOCAL && (config.codingAgent === "claude" || config.codingAgent === "antigravity");
}

// For hook-driven sessions the tab activity/unread classes are derived from the hook-based status
function applyTabStatus(sessionId: string) {
  const session = sessions.get(sessionId);
  const tab = document.getElementById(`tab-${sessionId}`);
  if (!session || !tab || !hasHookStatus(session.config)) return;
  tab.classList.toggle("activity", session.status === SessionStatus.RUNNING);
  tab.classList.toggle("unread", session.status === SessionStatus.WAITING || session.status === SessionStatus.DONE);
}

function updateSessionState(sessionId: string, _isActive: boolean) {
  refreshSessionIndicator(sessionId);
}

// Non-blocking notification card in the top-right corner; closes by itself or on click
type ToastKind = "info" | "success" | "warning" | "error";
const TOAST_DURATION_MS: Record<ToastKind, number> = {info: 4000, success: 4000, warning: 5000, error: 8000};

function showToast(message: string, kind: ToastKind = "info"): void {
  let container = document.getElementById("toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-container";
    container.className = "toast-container";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  toast.className = `toast toast-${kind}`;
  toast.setAttribute("role", kind === "error" ? "alert" : "status");
  toast.textContent = message;

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    toast.classList.add("toast-leaving");
    setTimeout(() => toast.remove(), 200);
  };
  let timer = setTimeout(close, TOAST_DURATION_MS[kind]);
  // Keep it open while hovered so long messages can be read
  toast.addEventListener("mouseenter", () => clearTimeout(timer));
  toast.addEventListener("mouseleave", () => {
    timer = setTimeout(close, 1500);
  });
  toast.addEventListener("click", close);

  container.appendChild(toast);
}

// "<session> is waiting for you": a card below the first pane's header that stays until its × is
// clicked; a click on the card opens the session. One per session: a newer wait replaces its card.
const WAITING_NOTICE_PROMPT_LENGTH = 120;
const waitingNotices = new Map<string, HTMLElement>();

// The notice's text, shared by the in-app card and the desktop notification
function waitingNoticeText(session: Session): {title: string; project?: string; prompt?: string} {
  const prompt = session.meta.lastPrompt?.replace(/\s+/g, " ").trim();
  return {
    title: `${session.name} is waiting for you`,
    project: projects.find(p => p.id === session.meta.projectId)?.name,
    prompt: prompt && prompt.length > WAITING_NOTICE_PROMPT_LENGTH ? `${prompt.slice(0, WAITING_NOTICE_PROMPT_LENGTH)}…` : prompt,
  };
}

// Where the notice goes follows Settings → Waiting notifications
function notifyWaiting(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  const targets = waitingNoticeTargets(terminalSettings.waitingNotice);
  if (targets.inApp) showWaitingNotice(sessionId);
  if (targets.system) {
    const text = waitingNoticeText(session);
    const body = [text.project, text.prompt].filter(Boolean).join("\n");
    window.agentyard.invoke("show-waiting-notification", sessionId, text.title, body)
      .then((result: {ok: boolean; error?: string}) => {
        if (!result.ok) {
          console.error(`Desktop notification of session ${sessionId} failed: ${result.error}`);
          // Not lost: the card shows instead when the desktop cannot
          if (!targets.inApp) showWaitingNotice(sessionId);
        }
      })
      .catch((error: unknown) => console.error(`show-waiting-notification failed for session ${sessionId}:`, error));
  }
}

function showWaitingNotice(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  closeWaitingNotice(sessionId);
  // Inside the pane area, below the first pane's header and prompt line: the top right of the
  // window holds the window buttons and the pane header's buttons, which a lasting card would cover
  let container = document.getElementById("waiting-notice-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "waiting-notice-container";
    container.className = "waiting-notice-container";
    (document.getElementById("session-container") ?? document.body).appendChild(container);
  }
  const {title, project: projectName, prompt: shortPrompt} = waitingNoticeText(session);

  const card = document.createElement("div");
  card.className = "toast toast-warning waiting-notice";
  card.setAttribute("role", "alert");
  card.title = "Open the session";
  card.innerHTML = `
    <div class="waiting-notice-head">
      <span class="waiting-notice-title">${escapeHtml(title)}</span>
      <button class="waiting-notice-close" title="Close" aria-label="Close notification">×</button>
    </div>
    ${projectName ? `<div class="waiting-notice-project">${escapeHtml(projectName)}</div>` : ""}
    ${shortPrompt ? `<div class="waiting-notice-prompt">${escapeHtml(shortPrompt)}</div>` : ""}
  `;
  card.querySelector(".waiting-notice-close")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeWaitingNotice(sessionId);
  });
  card.addEventListener("click", () => handleSessionClick(sessionId));
  waitingNotices.set(sessionId, card);
  container.appendChild(card);
}

function closeWaitingNotice(sessionId: string): void {
  const card = waitingNotices.get(sessionId);
  if (!card) return;
  waitingNotices.delete(sessionId);
  card.classList.add("toast-leaving");
  setTimeout(() => card.remove(), 200);
}

function addToSidebar(list: HTMLElement, sessionId: string, name: string, config: SessionConfig) {
  const isWorktree = config.sessionType === SessionType.WORKTREE;
  const applyMenuItem = isWorktree ? `<button class="session-menu-item apply-to-project-btn" data-id="${sessionId}">Apply to project</button>` : '';
  const skipMenuItem = hasAgentToolbar(config)
    ? `<button class="session-menu-item skip-permissions-btn" data-id="${sessionId}">Skip permissions: ${config.skipPermissions ? "on" : "off"}</button>`
    : '';
  const sess = sessions.get(sessionId);
  const moveMenuItem = sess && isLocalClaude(config) && !runtime[sessionId]?.externallyOpen
    && hasOtherDirectory(sess.meta.projectId, config.projectDir)
    ? `<button class="session-menu-item move-dir-btn" data-id="${sessionId}">Move to directory…</button>`
    : '';
  const forkMenuItem = canFork(config)
    ? `<button class="session-menu-item fork-session-btn" data-id="${sessionId}">Fork</button>`
    : '';
  const archiveMenuItem = sess
    ? `<button class="session-menu-item archive-session-btn" data-id="${sessionId}">${sess.meta.archived ? "Unarchive" : "Archive"}</button>`
    : '';
  const isFavorite = !!sess?.meta.favorite;
  const favoriteMenuItem = sess
    ? `<button class="session-menu-item favorite-session-btn" data-id="${sessionId}">${isFavorite ? "Remove from favorites" : "Add to favorites"}</button>`
    : '';
  const favoriteStar = isFavorite ? `<span class="session-favorite-star" title="Favorite" aria-label="Favorite">★</span>` : '';
  const safeName = escapeHtml(name);

  const item = document.createElement("div");
  item.id = `sidebar-${sessionId}`;
  item.className = "session-list-item";
  if (runtime[sessionId]?.externallyOpen) item.title = "open elsewhere";
  item.innerHTML = `
    <div class="flex items-center space-x-2 flex-1 session-name-container">
      <span class="session-indicator status-closed"></span>
      ${favoriteStar}
      <span class="truncate session-name-text" data-id="${sessionId}">${safeName}</span>
      <input type="text" class="session-name-input hidden" data-id="${sessionId}" value="${safeName}" />
    </div>
    <button class="session-rename-btn" data-id="${sessionId}" title="Rename" aria-label="Rename session"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
    <div class="relative">
      <button class="session-menu-btn" data-id="${sessionId}" title="Session options">⋯</button>
      <div class="session-menu hidden" data-id="${sessionId}">
        <button class="session-menu-item rename-session-btn" data-id="${sessionId}">Rename</button>
        ${forkMenuItem}
        ${moveMenuItem}
        ${skipMenuItem}
        ${applyMenuItem}
        ${favoriteMenuItem}
        ${archiveMenuItem}
        <button class="session-menu-item delete-session-btn" data-id="${sessionId}">Delete</button>
      </div>
    </div>
  `;

  // Handle input blur and enter key
  const nameInput = item.querySelector(".session-name-input") as HTMLInputElement;
  nameInput?.addEventListener("blur", () => {
    finishEditingSessionName(sessionId);
  });

  nameInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      finishEditingSessionName(sessionId);
    } else if (e.key === "Escape") {
      cancelEditingSessionName(sessionId);
    }
  });

  // Click on item to activate session
  item.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (!target.classList.contains("session-menu-btn") &&
        !target.closest(".session-rename-btn") &&
        !target.classList.contains("session-menu-item") &&
        !target.classList.contains("session-name-input") &&
        !target.closest(".session-menu")) {
      handleSessionClick(sessionId);
    }
  });

  // Menu button toggle
  const menuBtn = item.querySelector(".session-menu-btn");
  const menu = item.querySelector(".session-menu") as HTMLElement;

  menuBtn?.addEventListener("click", (e) => {
    e.stopPropagation();

    // Close all other menus
    document.querySelectorAll(".session-menu").forEach(m => {
      if (m !== menu) m.classList.add("hidden");
    });

    // Toggle this menu
    menu?.classList.toggle("hidden");
  });

  // Rename button
  // Pencil icon at the right end of the row: inline rename
  item.querySelector(".session-rename-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    startEditingSessionName(sessionId);
  });

  const renameBtn = item.querySelector(".rename-session-btn");
  renameBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    startEditingSessionName(sessionId);
  });

  // Fork: new session that starts as a copy of this conversation
  const forkBtn = item.querySelector(".fork-session-btn");
  forkBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    window.agentyard.send("fork-session", sessionId);
  });

  // Move to directory (local Claude sessions; a running one restarts in the new directory)
  const moveBtn = item.querySelector(".move-dir-btn");
  moveBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    showDirPickerFor(sessionId);
  });

  // Delete button
  const deleteBtn = item.querySelector(".delete-session-btn");
  deleteBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    deleteSession(sessionId);
  });

  const archiveBtn = item.querySelector(".archive-session-btn");
  archiveBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    void setSessionArchived(sessionId);
  });

  const favoriteBtn = item.querySelector(".favorite-session-btn");
  favoriteBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    void setSessionFavorite(sessionId);
  });

  // Apply to project button (only for worktree sessions)
  const applyBtn = item.querySelector(".apply-to-project-btn");
  applyBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    showApplyToProjectDialog(sessionId);
  });

  // Skip permissions toggle (Claude sessions only)
  const skipBtn = item.querySelector(".skip-permissions-btn");
  skipBtn?.addEventListener("click", async (e) => {
    e.stopPropagation();
    menu?.classList.add("hidden");
    const session = sessions.get(sessionId);
    if (!session) return;
    try {
      await window.agentyard.invoke("set-skip-permissions", sessionId, !session.config.skipPermissions);
      session.config = { ...session.config, skipPermissions: !session.config.skipPermissions };
      renderSidebar();
    } catch (err) {
      console.error(`set-skip-permissions failed for session ${sessionId}:`, err);
    }
  });

  list.appendChild(item);
  // The sidebar is rebuilt in detached groups, so the row cannot be found by id yet
  refreshSessionIndicator(sessionId, item);
  if (sessionId === activeSessionId) item.classList.add("active");
}

// Archive or unarchive by the session's current state; its tab and agent are left alone
async function setSessionArchived(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;
  const archived = !session.meta.archived;
  try {
    const result = await window.agentyard.invoke("set-session-archived", sessionId, archived) as {ok: boolean; error?: string};
    if (!result.ok) {
      showToast(result.error ?? "Archiving failed", "error");
      return;
    }
    session.meta = {...session.meta, archived: archived || undefined};
    renderSidebar();
  } catch (error) {
    console.error(`set-session-archived failed for session ${sessionId}:`, error);
    showToast("Archiving failed", "error");
  }
}

// Star or unstar by the session's current state; only the sidebar's order changes
async function setSessionFavorite(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;
  const favorite = !session.meta.favorite;
  try {
    const result = await window.agentyard.invoke("set-session-favorite", sessionId, favorite) as {ok: boolean; error?: string};
    if (!result.ok) {
      showToast(result.error ?? "Updating favorite failed", "error");
      return;
    }
    session.meta = {...session.meta, favorite: favorite || undefined};
    renderSidebar();
  } catch (error) {
    console.error(`set-session-favorite failed for session ${sessionId}:`, error);
    showToast("Updating favorite failed", "error");
  }
}

function renderGroupSessions(container: HTMLElement, list: PersistedSession[]) {
  for (const ps of list) {
    const s = sessions.get(ps.id);
    if (s) addToSidebar(container, s.id, s.name, s.config);
  }
}

// Per-group sidebar search: an open search box per group id (value = query), and the
// box that had focus, so it can be focused again after the sidebar is rebuilt.
const groupSearch = new Map<string, string>();
let searchFocus: {pid: string; start: number; end: number} | null = null;
const PENCIL_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
const SEARCH_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

function toggleGroupSearch(pid: string) {
  if (groupSearch.has(pid)) {
    groupSearch.delete(pid);
    searchFocus = null;
  } else {
    groupSearch.set(pid, "");
    collapsedProjects.set(pid, false);
    searchFocus = {pid, start: 0, end: 0};
  }
  renderSidebar();
}

function createGroupSearchBox(pid: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "group-search";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "group-search-input";
  input.placeholder = "Filter sessions…";
  input.value = groupSearch.get(pid) ?? "";
  input.dataset.searchPid = pid;
  input.addEventListener("click", e => e.stopPropagation());
  input.addEventListener("input", () => {
    groupSearch.set(pid, input.value);
    searchFocus = {pid, start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length};
    renderSidebar();
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      toggleGroupSearch(pid);
    }
  });
  // A rebuild removes the box (which blurs it); keep the focus target in that case
  input.addEventListener("blur", () => {
    if (!sidebarRendering && searchFocus?.pid === pid) searchFocus = null;
  });
  row.appendChild(input);
  return row;
}

// Hover card of a sidebar session: what it is about now, without opening it
const SESSION_PREVIEW_DELAY_MS = 400;
let previewRowId: string | null = null;
let previewTimer: ReturnType<typeof setTimeout> | undefined;

function fillSessionPreview(card: HTMLElement, meta: PersistedSession, name: string) {
  const line = (className: string, text: string) => {
    const el = document.createElement("div");
    el.className = className;
    el.textContent = text;
    card.appendChild(el);
  };
  const now = Date.now();
  card.replaceChildren();
  line("session-preview-name", name);
  if (meta.lastSummary) {
    const age = meta.lastSummaryAt ? ` · ${formatAge(meta.lastSummaryAt, now)}` : "";
    line("session-preview-label", `Last summary${age}`);
    line("session-preview-text", meta.lastSummary);
  }
  if (meta.lastPrompt) {
    line("session-preview-label", "Last prompt");
    line("session-preview-text", meta.lastPrompt);
  }
  const dir = meta.worktreePath || meta.linkedDir || meta.config.projectDir;
  const activity = meta.lastActivity ? `Active ${formatAge(meta.lastActivity, now)}` : "";
  line("session-preview-footer", [activity, dir].filter(Boolean).join(" · "));
}

function showSessionPreview(sessionId: string) {
  const session = sessions.get(sessionId);
  const row = document.getElementById(`sidebar-${sessionId}`);
  const card = document.getElementById("session-preview");
  if (!session || !row || !card) return;
  if (!session.meta.lastPrompt && !session.meta.lastSummary) return;
  // A rename or an open menu needs the row's attention
  if (row.querySelector(".session-name-input:not(.hidden), .session-menu:not(.hidden)")) return;
  fillSessionPreview(card, session.meta, session.name);
  card.classList.remove("hidden");
  const rowBox = row.getBoundingClientRect();
  const sidebarBox = document.querySelector(".sidebar")!.getBoundingClientRect();
  const maxTop = window.innerHeight - card.offsetHeight - 8;
  card.style.left = `${sidebarBox.right + 8}px`;
  card.style.top = `${Math.max(8, Math.min(rowBox.top, maxTop))}px`;
}

function hideSessionPreview() {
  clearTimeout(previewTimer);
  document.getElementById("session-preview")?.classList.add("hidden");
}

// Delegated: the sidebar rebuilds its rows, and a removed row never fires mouseleave
(function initSessionPreview() {
  const sidebar = document.querySelector(".sidebar");
  if (!sidebar) return;
  sidebar.addEventListener("mouseover", (e) => {
    const row = (e.target as HTMLElement).closest?.(".session-list-item");
    const id = row?.id.startsWith("sidebar-") ? row.id.slice("sidebar-".length) : null;
    if (id === previewRowId) return;
    hideSessionPreview();
    previewRowId = id;
    if (id) previewTimer = setTimeout(() => showSessionPreview(id), SESSION_PREVIEW_DELAY_MS);
  });
  sidebar.addEventListener("mouseleave", () => {
    hideSessionPreview();
    previewRowId = null;
  });
  // previewRowId stays: after a click the card returns only on another row
  sidebar.addEventListener("mousedown", hideSessionPreview);
  sidebar.addEventListener("dragstart", hideSessionPreview);
  sidebar.addEventListener("scroll", hideSessionPreview, true);
  window.addEventListener("blur", hideSessionPreview);
})();

// ---- LIMITS panel: each AI tool's account limits as it last reported them ----
const LIMITS_COLLAPSED_KEY = "limitsCollapsed";
const LIMITS_REFRESH_MS = 30_000;
const TOOL_NAMES: Record<ToolLimits["tool"], string> = {claude: "Claude"};
let usageLimits: ToolLimits[] = [];

function limitsCollapsed(): boolean {
  try {
    return localStorage.getItem(LIMITS_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function setLimitsCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(LIMITS_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch (error) {
    console.error("Error saving the LIMITS panel state:", error);
  }
}

// Only the windows the tool reports get a row: a plan without a 5-hour limit (Ultra) reports the week only
function limitsRow(label: string, window: LimitWindow, readAt: number, now: number): HTMLElement {
  const view = windowView(window, readAt, now);
  const row = document.createElement("div");
  row.className = `limits-row ${view.state === "live" ? view.level : view.state}`;
  const name = document.createElement("span");
  name.className = "limits-row-label";
  name.textContent = label;
  const bar = document.createElement("div");
  bar.className = "limits-bar";
  const fill = document.createElement("div");
  fill.className = "limits-bar-fill";
  fill.style.width = `${view.percent}%`;
  bar.appendChild(fill);
  const value = document.createElement("span");
  value.className = "limits-row-value";
  value.textContent = view.state === "reset" ? "reset" : `${Math.round(view.percent)}%`;
  row.append(name, bar, value);
  return row;
}

function windowCardLine(label: string, window: LimitWindow | undefined, readAt: number, now: number): string {
  if (!window) return "";
  const view = windowView(window, readAt, now);
  const when = window.resetsAt === undefined ? ""
    : view.state === "reset" ? " · has reset"
    : ` · resets ${new Date(window.resetsAt).toLocaleString([], {weekday: "short", hour: "2-digit", minute: "2-digit"})} (in ${formatResetIn(window.resetsAt, now)})`;
  const value = view.state === "reset" ? "new window" : `${Math.round(window.usedPercent)}% used`;
  return `<div class="limits-card-row"><span>${escapeHtml(label)}</span><span>${escapeHtml(value + when)}</span></div>`;
}

function showLimitsCard(limits: ToolLimits, anchor: HTMLElement): void {
  const card = document.getElementById("limits-card");
  if (!card) return;
  const now = Date.now();
  const stale = now - limits.readAt > STALE_AFTER_MS;
  card.innerHTML = `
    <div class="limits-card-title">${escapeHtml(TOOL_NAMES[limits.tool])} usage limits</div>
    ${windowCardLine("5-hour window", limits.fiveHour, limits.readAt, now)}
    ${windowCardLine("Weekly", limits.week, limits.readAt, now)}
    <div class="limits-card-note">Read ${escapeHtml(formatAgo(limits.readAt, now))} from a Claude session's status line${stale ? "; it may have been used elsewhere since" : ""}. Account-wide: every Claude session shares it.</div>
  `;
  card.classList.remove("hidden");
  const box = anchor.getBoundingClientRect();
  const sidebar = document.querySelector(".sidebar")?.getBoundingClientRect();
  card.style.left = `${(sidebar?.right ?? box.right) + 8}px`;
  card.style.top = `${Math.max(8, Math.min(box.top, window.innerHeight - card.offsetHeight - 8))}px`;
}

function hideLimitsCard(): void {
  document.getElementById("limits-card")?.classList.add("hidden");
}

function renderLimitsPanel(): void {
  const body = document.getElementById("limits-body");
  const summary = document.getElementById("limits-summary");
  const chevron = document.getElementById("limits-chevron");
  const toggle = document.getElementById("limits-toggle");
  if (!body || !summary) return;
  const now = Date.now();
  const collapsed = limitsCollapsed();
  if (chevron) chevron.textContent = collapsed ? "▸" : "▾";
  toggle?.setAttribute("aria-expanded", String(!collapsed));
  body.classList.toggle("hidden", collapsed);
  body.replaceChildren();
  hideLimitsCard();

  if (usageLimits.length === 0) {
    summary.textContent = "";
    const empty = document.createElement("div");
    empty.className = "limits-empty";
    empty.textContent = "Limits show after a Claude session's first reply (Pro and Max plans).";
    body.appendChild(empty);
    return;
  }

  const newest = Math.max(...usageLimits.map(l => l.readAt));
  if (collapsed) {
    // Each tool's fullest window that still holds
    summary.innerHTML = usageLimits.map(l => {
      const views = [l.fiveHour, l.week].filter((w): w is LimitWindow => !!w).map(w => windowView(w, l.readAt, now));
      const top = views.reduce((a, b) => (b.percent > a.percent ? b : a), views[0]);
      const cls = top && top.state === "live" && top.level !== "ok" ? ` class="limits-level-${top.level}"` : "";
      return `${escapeHtml(TOOL_NAMES[l.tool])} <span${cls}>${top ? Math.round(top.percent) : 0}%</span>`;
    }).join(" · ");
  } else {
    summary.textContent = formatAgo(newest, now);
  }

  for (const limits of usageLimits) {
    const block = document.createElement("div");
    const stale = now - limits.readAt > STALE_AFTER_MS;
    block.className = `limits-tool${stale ? " stale" : ""}`;
    const head = document.createElement("div");
    head.className = "limits-tool-head";
    const name = document.createElement("span");
    name.className = "limits-tool-name";
    name.textContent = TOOL_NAMES[limits.tool];
    const note = document.createElement("span");
    note.className = "limits-tool-note";
    // The next reset to come: the 5-hour window's, else the week's
    const next = [["5h", limits.fiveHour?.resetsAt], ["Wk", limits.week?.resetsAt]]
      .find((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > now);
    note.textContent = stale ? `read ${formatAgo(limits.readAt, now)}`
      : next ? `${next[0]} resets in ${formatResetIn(next[1], now)}` : "";
    head.append(name, note);
    block.appendChild(head);
    if (limits.fiveHour) block.appendChild(limitsRow("5h", limits.fiveHour, limits.readAt, now));
    if (limits.week) block.appendChild(limitsRow("Wk", limits.week, limits.readAt, now));
    block.addEventListener("mouseenter", () => showLimitsCard(limits, block));
    block.addEventListener("mouseleave", hideLimitsCard);
    body.appendChild(block);
  }
}

(function initLimitsPanel() {
  document.getElementById("limits-toggle")?.addEventListener("click", () => {
    setLimitsCollapsed(!limitsCollapsed());
    renderLimitsPanel();
  });
  window.agentyard.on("limits-changed", (limits: ToolLimits[]) => {
    usageLimits = Array.isArray(limits) ? limits : [];
    renderLimitsPanel();
  });
  window.agentyard.invoke("get-usage-limits")
    .then((limits: ToolLimits[]) => {
      usageLimits = Array.isArray(limits) ? limits : [];
      renderLimitsPanel();
    })
    .catch((error: unknown) => console.error("get-usage-limits failed:", error));
  renderLimitsPanel();
  // Ages and "resets in" move on by themselves
  setInterval(renderLimitsPanel, LIMITS_REFRESH_MS);
})();

function restoreSearchFocus() {
  if (!searchFocus) return;
  const input = document.querySelector<HTMLInputElement>(`.group-search-input[data-search-pid="${CSS.escape(searchFocus.pid)}"]`);
  if (!input) return;
  input.focus();
  input.setSelectionRange(searchFocus.start, searchFocus.end);
}

// A collapsible "<label> (n)" block of a sidebar group; nothing when the list is empty
function renderCollapsibleBlock(body: HTMLElement, label: string, expanded: PersistedFlags, pid: string, list: PersistedSession[]) {
  if (list.length === 0) return;
  const open = expanded.get(pid) === true;
  const header = document.createElement("div");
  header.className = "older-header";
  const chevron = document.createElement("span");
  chevron.className = "section-chevron";
  chevron.textContent = open ? "▾" : "▸";
  header.append(chevron, `${label} (${list.length})`);
  header.addEventListener("click", () => {
    expanded.set(pid, !open);
    renderSidebar();
  });
  body.appendChild(header);
  if (open) renderGroupSessions(body, list);
}

// Recent sessions plus the collapsible "Older (n)" and "Archive (n)" blocks of one sidebar group.
function renderGroupBody(group: SidebarGroup): HTMLElement {
  const pid = group.project.id;
  const query = groupSearch.get(pid) ?? "";
  const g = filterSidebarGroup(group, query);
  const body = document.createElement("div");
  body.className = "project-body";
  if (query.trim() && g.recent.length === 0) {
    const empty = document.createElement("div");
    empty.className = "group-search-empty";
    empty.textContent = "No matching sessions";
    body.appendChild(empty);
  }
  renderGroupSessions(body, g.recent);
  renderCollapsibleBlock(body, "Older", olderExpanded, pid, g.older);
  renderCollapsibleBlock(body, "Archive", archiveExpanded, pid, g.archived);
  return body;
}

// SESSIONS section: standalone sessions without a project header of their own.
function renderStandaloneSection(g: SidebarGroup | undefined) {
  const list = document.getElementById("standalone-session-list");
  const waiting = document.getElementById("standalone-waiting");
  if (!list) return;
  list.innerHTML = "";
  if (waiting) {
    const count = g?.waitingCount ?? 0;
    waiting.textContent = count > 0 ? `· ${count} waiting` : "";
    waiting.classList.toggle("hidden", count === 0);
  }
  const collapsed = collapsedProjects.get(STANDALONE_PROJECT_ID) === true;
  const searchSlot = document.getElementById("standalone-search-slot");
  if (searchSlot) {
    searchSlot.innerHTML = "";
    if (groupSearch.has(STANDALONE_PROJECT_ID) && !collapsed) searchSlot.appendChild(createGroupSearchBox(STANDALONE_PROJECT_ID));
  }
  const chevron = document.getElementById("standalone-chevron");
  if (chevron) chevron.textContent = collapsed ? "▸" : "▾";
  list.classList.toggle("hidden", collapsed);
  if (g && !collapsed) list.appendChild(renderGroupBody(g));
}

document.getElementById("standalone-search-btn")?.addEventListener("click", e => {
  e.stopPropagation();
  toggleGroupSearch(STANDALONE_PROJECT_ID);
});

// MCP SERVERS header is an accordion too; its state is remembered per viewer
const MCP_COLLAPSED_KEY = "mcpCollapsed";

function setMcpCollapsed(collapsed: boolean) {
  document.getElementById("mcp-server-list")?.classList.toggle("hidden", collapsed);
  const chevron = document.getElementById("mcp-chevron");
  if (chevron) chevron.textContent = collapsed ? "▸" : "▾";
  try {
    localStorage.setItem(MCP_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch (error) {
    console.error("Error saving MCP section state:", error);
  }
}

(function initMcpToggle() {
  let collapsed = false;
  try {
    collapsed = localStorage.getItem(MCP_COLLAPSED_KEY) === "1";
  } catch (error) {
    console.error("Error restoring MCP section state:", error);
  }
  setMcpCollapsed(collapsed);
  document.getElementById("mcp-toggle")?.addEventListener("click", () => {
    setMcpCollapsed(!document.getElementById("mcp-server-list")?.classList.contains("hidden"));
  });
})();

// OTHERS header works like a project accordion: click to collapse / expand
document.getElementById("standalone-toggle")?.addEventListener("click", () => {
  collapsedProjects.set(STANDALONE_PROJECT_ID, collapsedProjects.get(STANDALONE_PROJECT_ID) !== true);
  renderSidebar();
});

let sidebarRendering = false;
let sidebarRenderPending = false;

function renderSidebar() {
  const list = document.getElementById("session-list");
  if (!list) return;
  if (sidebarRendering) {
    sidebarRenderPending = true;
    return;
  }
  // Never destroy an inline rename or an open dropdown; re-render on the next event
  if (document.querySelector(".session-name-input:not(.hidden)") ||
      document.querySelector(".session-menu:not(.hidden)")) {
    sidebarRenderPending = true;
    return;
  }
  sidebarRenderPending = false;
  sidebarRendering = true;
  try {
    renderSidebarNow(list);
  } finally {
    sidebarRendering = false;
  }
  if (sidebarRenderPending) renderSidebar();
}

function renderSidebarNow(list: HTMLElement) {

  // Workspace filter: only the active workspace's sessions (unrecorded ones count as Default)
  const metas: PersistedSession[] = Array.from(sessions.values())
    .filter(s => showsInSidebar(workspaceState, s.id))
    .map(s => ({
      ...s.meta,
      name: s.name,
      config: s.config,
      status: s.status,
    }));
  const known = new Set(projects.map(p => p.id));
  const orphans = metas.filter(m => !m.projectId || !known.has(m.projectId));
  const allProjects = [...projects];
  const allMetas = metas.filter(m => !orphans.includes(m));
  if (orphans.length > 0) {
    allProjects.push({ id: OTHER_PROJECT_ID, name: "Other", dirs: [] });
    allMetas.push(...orphans.map(o => ({ ...o, projectId: OTHER_PROJECT_ID })));
  }
  const now = Date.now();
  const groups = buildSidebar(allProjects, allMetas, now, 7, loadProjectOrder()).filter(
    g => (g.project.id !== OTHER_PROJECT_ID && !workspaceState.sidebarFilter) || g.recent.length + g.older.length + g.archived.length > 0,
  );
  const orderedIds = groups.map(g => g.project.id).filter(id => id !== OTHER_PROJECT_ID);

  list.innerHTML = "";
  for (const g of groups) {
    const pid = g.project.id;
    const collapsed = collapsedProjects.get(pid) === true;
    const group = document.createElement("div");
    group.className = "project-group";

    const header = document.createElement("div");
    header.className = "project-header";
    if (pid !== OTHER_PROJECT_ID) wireProjectReorder(header, pid, orderedIds);
    const waiting = g.waitingCount > 0 ? ` <span class="project-waiting">· ${g.waitingCount} waiting</span>` : "";
    header.innerHTML = `
      <span class="project-title truncate"><span class="section-chevron">${collapsed ? "▸" : "▾"}</span>${escapeHtml(g.project.name)}${waiting}</span>
      <button class="group-search-btn${groupSearch.has(pid) ? " active" : ""}" title="Search sessions" aria-label="Search sessions">${SEARCH_ICON}</button>
      <button class="session-menu-btn edit-project-btn" title="Edit project" aria-label="Edit project">${PENCIL_ICON}</button>
      ${pid !== OTHER_PROJECT_ID ? `<button class="section-add-btn project-new-session-btn" title="New Session" aria-label="New Session">+</button>` : ""}
    `;
    header.addEventListener("click", () => {
      collapsedProjects.set(pid, !collapsed);
      renderSidebar();
    });
    header.querySelector(".group-search-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleGroupSearch(pid);
    });
    header.querySelector(".project-new-session-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openNewSessionDialog(pid).catch(error => console.error("Failed to open the new session dialog:", error));
    });
    header.querySelector(".edit-project-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openProjectModal(g.project);
    });
    group.appendChild(header);

    if (!collapsed && groupSearch.has(pid)) group.appendChild(createGroupSearchBox(pid));
    if (!collapsed) group.appendChild(renderGroupBody(g));
    list.appendChild(group);
  }

  renderStandaloneSection(buildStandaloneGroup(projects, metas, now));

  const warnEl = document.getElementById("sync-warnings");
  if (warnEl) {
    warnEl.innerHTML = syncWarnings.map(w => `<div>${escapeHtml(w)}</div>`).join("");
    warnEl.classList.toggle("hidden", syncWarnings.length === 0);
  }
  document.getElementById("standalone-search-btn")?.classList.toggle("active", groupSearch.has(STANDALONE_PROJECT_ID));
  restoreSearchFocus();
}

function startEditingSessionName(sessionId: string) {
  const sidebarItem = document.getElementById(`sidebar-${sessionId}`);
  const nameText = sidebarItem?.querySelector(".session-name-text");
  const nameInput = sidebarItem?.querySelector(".session-name-input") as HTMLInputElement;

  if (nameText && nameInput) {
    nameText.classList.add("hidden");
    nameInput.classList.remove("hidden");
    nameInput.focus();
    nameInput.select();
  }
}

function finishEditingSessionName(sessionId: string) {
  const sidebarItem = document.getElementById(`sidebar-${sessionId}`);
  const nameText = sidebarItem?.querySelector(".session-name-text");
  const nameInput = sidebarItem?.querySelector(".session-name-input") as HTMLInputElement;
  const session = sessions.get(sessionId);

  if (nameInput?.classList.contains("hidden")) return; // already finished/cancelled
  if (nameText && nameInput && session) {
    const newName = nameInput.value.trim();
    if (newName && newName !== session.name) {
      // Update session name
      session.name = newName;
      nameText.textContent = newName;

      // Update tab name if exists
      const tab = document.getElementById(`tab-${sessionId}`);
      const tabName = tab?.querySelector(".tab-name");
      if (tabName) {
        tabName.textContent = newName;
        tabName.setAttribute("title", newName);
      }

      // Save to backend
      window.agentyard.send("rename-session", sessionId, newName);
    }

    nameInput.classList.add("hidden");
    nameText.classList.remove("hidden");
    nameInput.blur();
  }
  renderSidebar();
}

function cancelEditingSessionName(sessionId: string) {
  const sidebarItem = document.getElementById(`sidebar-${sessionId}`);
  const nameText = sidebarItem?.querySelector(".session-name-text");
  const nameInput = sidebarItem?.querySelector(".session-name-input") as HTMLInputElement;
  const session = sessions.get(sessionId);

  if (nameInput?.classList.contains("hidden")) return;
  if (nameText && nameInput && session) {
    // Reset to original name
    nameInput.value = session.name;
    nameInput.classList.add("hidden");
    nameText.classList.remove("hidden");
    nameInput.blur();
  }
  renderSidebar();
}

function handleSessionClick(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  if (runtime[sessionId]?.externallyOpen) {
    showToast("This conversation is open elsewhere (VSCode/terminal). Close it there first.", "warning");
    return;
  }

  if (session.hasActivePty) {
    // Just switch to it
    switchToSession(sessionId);
  } else {
    // Reopen the session
    requestReopen(sessionId);
  }
}

function addTab(sessionId: string, name: string) {
  const tabsContainer = document.getElementById("tabs");
  if (!tabsContainer) return;

  const tab = document.createElement("div");
  tab.id = `tab-${sessionId}`;
  tab.className = "tab";
  tab.dataset.sessionId = sessionId;
  tab.draggable = true;
  tab.innerHTML = `
    <span class="unread-indicator"></span>
    <span class="tab-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
    <button class="tab-close-btn" data-id="${sessionId}">×</button>
  `;

  tab.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).classList.contains("tab-close-btn")) {
      switchToSession(sessionId);
    }
  });

  const closeBtn = tab.querySelector(".tab-close-btn");
  closeBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeSession(sessionId);
  });

  tab.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openTabContextMenu(sessionId, e.clientX, e.clientY);
  });

  tab.addEventListener("dragstart", (e) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(SESSION_DRAG_MIME, sessionId);
    e.dataTransfer.effectAllowed = "move";
    tab.classList.add("dragging");
  });
  tab.addEventListener("dragend", () => {
    tab.classList.remove("dragging");
    clearDropMarkers();
  });

  // Follow the saved tab order (restored across restarts)
  paneState = {...paneState, tabOrder: ensureInTabOrder(paneState.tabOrder, sessionId)};
  savePaneState();
  const beforeId = tabInsertBefore(paneState.tabOrder, sessionId, openTabIds());
  const before = beforeId ? document.getElementById(`tab-${beforeId}`) : null;
  tabsContainer.insertBefore(tab, before);
  applyTabVisibility();
}

function markSessionAsUnread(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  // Add unread indicator to tab
  const tab = document.getElementById(`tab-${sessionId}`);
  if (tab) {
    tab.classList.add("unread");
  }
}

function clearUnreadStatus(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  // Remove unread indicator from tab
  const tab = document.getElementById(`tab-${sessionId}`);
  if (tab) {
    tab.classList.remove("unread");
  }
}

function markSessionActivity(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  // Add activity indicator to tab
  const tab = document.getElementById(`tab-${sessionId}`);
  if (tab) {
    tab.classList.add("activity");
    tab.classList.remove("unread");
  }

  // Clear any existing timer
  const existingTimer = activityTimers.get(sessionId);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  // Set a new timer to remove activity after 1 second of no output
  const timer = setTimeout(() => {
    clearActivityStatus(sessionId);
  }, 1000);

  activityTimers.set(sessionId, timer);
}

function clearActivityStatus(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  // Remove activity indicator from tab, but keep unread if it's set
  const tab = document.getElementById(`tab-${sessionId}`);
  if (tab) {
    tab.classList.remove("activity");
    // If there's no unread status, transition to unread after activity ends
    if (!tab.classList.contains("unread") && !isShownInPane(sessionId)) {
      tab.classList.add("unread");
    }
  }

  // Clear the timer
  activityTimers.delete(sessionId);
}

type DirOccupancy =
  | {kind: "free"}
  | {kind: "agentyard"; sessionId: string; sessionName: string}
  | {kind: "external"};

interface DirInfo {
  dir: string;
  name: string;
  branch: string | null;
  occupancy: DirOccupancy;
}

// Pane header breadcrumbs: dir info per project, refreshed together and shared by panes of a project
let dirInfoCache = new Map<string, DirInfo[]>();
let breadcrumbRefreshSeq = 0;
let breadcrumbTimer: NodeJS.Timeout | null = null;
let dirPickerBusy = false;
let dirPickerCloser: (() => void) | null = null;
let dirPickerSessionId: string | null = null;

function isLocalClaude(config: SessionConfig): boolean {
  return config.sessionType === "local" && config.codingAgent === "claude";
}

async function fetchDirInfo(projectId: string | undefined): Promise<DirInfo[]> {
  if (!projectId) return [];
  try {
    return await window.agentyard.invoke("get-dir-info", projectId) as DirInfo[];
  } catch (error) {
    console.error(`get-dir-info failed for project ${projectId}:`, error);
    return [];
  }
}

function closeDirPicker() {
  if (dirPickerCloser) dirPickerCloser();
}

// Re-render every pane header from the cache, then fetch dir info once per shown project;
// a newer refresh makes older results stale. Polls every 10 s while a pane shows a session.
async function refreshPaneBreadcrumbs(): Promise<void> {
  renderPaneBreadcrumbs();
  const shown = visibleSessions(paneState);
  if (shown.length === 0) {
    if (breadcrumbTimer) {
      clearInterval(breadcrumbTimer);
      breadcrumbTimer = null;
    }
    return;
  }
  if (!breadcrumbTimer) breadcrumbTimer = setInterval(() => refreshPaneBreadcrumbs(), 10000);

  const seq = ++breadcrumbRefreshSeq;
  const projectIds = Array.from(new Set(shown.flatMap(id => {
    const projectId = sessions.get(id)?.meta.projectId;
    return projectId ? [projectId] : [];
  })));
  const results = await Promise.all(projectIds.map(id => fetchDirInfo(id)));
  if (seq !== breadcrumbRefreshSeq) return; // stale result
  dirInfoCache = new Map(projectIds.map((id, idx) => [id, results[idx]]));
  renderPaneBreadcrumbs();
}

function renderPaneBreadcrumbs() {
  paneElements.forEach((pane, leafId) => {
    const id = paneSession(paneState, leafId);
    renderPaneBreadcrumb(pane, leafId, id ? sessions.get(id) : undefined);
  });
}

// Header breadcrumb: project › session › 📁 dir ▾  ⎇ branch. Rebuilt only when its content changes,
// so a refresh landing between mousedown and click does not swallow a click on 📁.
function renderPaneBreadcrumb(pane: HTMLElement, leafId: number, session: Session | undefined) {
  const header = pane.querySelector(".pane-header") as HTMLElement | null;
  const crumb = header?.querySelector(".pane-breadcrumb") as HTMLElement | null;
  if (!header || !crumb) return;

  if (!session) {
    if (crumb.dataset.sig === "empty") return;
    crumb.dataset.sig = "empty";
    const empty = document.createElement("span");
    empty.className = "breadcrumb-empty";
    empty.textContent = "Empty pane";
    crumb.replaceChildren(empty);
    return;
  }

  const projectId = session.meta.projectId;
  const dir = session.config.projectDir;
  const info = projectId ? dirInfoCache.get(projectId)?.find(i => i.dir === dir) : undefined;
  const projectName = projectId && isStandaloneProject(projectId)
    ? STANDALONE_PROJECT_NAME
    : projects.find(p => p.id === projectId)?.name ?? "";
  const dirName = dir ? (info?.name ?? baseName(dir)) : "choose directory";
  const branch = info?.branch ?? session.meta.gitBranch ?? null;
  const dirMode = !isLocalClaude(session.config) || !hasOtherDirectory(projectId, dir) ? "text"
    : runtime[session.id]?.externallyOpen ? "external"
    : session.hasActivePty ? "active" : "free";

  const shellState = sideShells.get(session.id)?.visible ? "open"
    : sideShells.has(session.id) ? "hidden"
    : canOpenSideShell(session) ? "closed" : "off";
  const editor = terminalSettings.editor === NO_EDITOR_ID ? null
    : editorName(terminalSettings.editor, terminalSettings.editorCommand);
  const sig = JSON.stringify([session.id, projectName, session.name, dirName, dirMode, branch, shellState, editor]);
  if (crumb.dataset.sig === sig) return;
  crumb.dataset.sig = sig;

  const nodes: HTMLElement[] = [];
  const addSep = () => {
    if (nodes.length === 0) return;
    const sep = document.createElement("span");
    sep.className = "breadcrumb-sep";
    sep.textContent = "›";
    nodes.push(sep);
  };
  const addPart = (text: string) => {
    addSep();
    const part = document.createElement("span");
    part.className = "breadcrumb-part";
    part.textContent = text;
    part.title = text;
    nodes.push(part);
    return part;
  };
  if (projectName) addPart(projectName);
  addPart(session.name).classList.add("breadcrumb-name");
  const dirLabel = `📁 ${dirName}`;
  if (dirMode === "text") {
    addPart(dirLabel).classList.add("breadcrumb-dir-text");
  } else {
    addSep();
    const btn = document.createElement("button");
    btn.className = "breadcrumb-dir";
    btn.draggable = false;
    btn.textContent = `${dirLabel} ▾`;
    btn.title = dir || "Choose a directory";
    if (dirMode === "external") {
      btn.disabled = true;
      btn.title = "Session is open elsewhere";
    } else if (dirMode === "active") {
      btn.title = `${dir} — pick another directory to restart the session there`;
    }
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onPaneDirClick(leafId, session.id);
    });
    nodes.push(btn);
  }
  const shellBtn = document.createElement("button");
  shellBtn.className = `breadcrumb-shell${shellState === "open" ? " active" : ""}`;
  shellBtn.draggable = false;
  shellBtn.textContent = ">_";
  shellBtn.disabled = shellState === "off";
  shellBtn.title = shellState === "off" ? "Open the session to use a terminal here"
    : shellState === "open" ? "Hide the terminal (it keeps running)"
    : `Open a terminal in ${session.worktreePath || dir}`;
  shellBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void toggleSideShell(session.id);
  });
  nodes.push(shellBtn);
  if (editor) {
    const editorBtn = document.createElement("button");
    editorBtn.className = "breadcrumb-shell breadcrumb-editor";
    editorBtn.draggable = false;
    editorBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/></svg>`;
    editorBtn.disabled = !(session.worktreePath || dir);
    editorBtn.title = editorBtn.disabled ? "No directory to open" : `Open ${session.worktreePath || dir} in ${editor}`;
    editorBtn.setAttribute("aria-label", `Open in ${editor}`);
    editorBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void openInEditor(session.id);
    });
    nodes.push(editorBtn);
  }
  if (branch) {
    const branchEl = document.createElement("span");
    branchEl.className = "breadcrumb-branch";
    branchEl.textContent = `⎇ ${branch}`;
    branchEl.title = `${branch} — click to copy`;
    branchEl.addEventListener("click", (e) => {
      e.stopPropagation();
      copyWithToast(branch);
    });
    nodes.push(branchEl);
  }
  crumb.replaceChildren(...nodes);
}

function copyWithToast(text: string) {
  window.agentyard.invoke("clipboard-write-text", text)
    .then(() => showToast(`Copied ${text}`, "info"))
    .catch((error) => showToast(`Copy failed: ${error instanceof Error ? error.message : String(error)}`, "error"));
}

async function openInEditor(sessionId: string) {
  try {
    const result = await window.agentyard.invoke("open-in-editor", sessionId) as {ok: boolean; error?: string};
    if (!result.ok) showToast(result.error ?? "Could not open the editor", "error");
  } catch (error) {
    showToast(`open-in-editor failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

// Whether the session's project offers a directory other than the one it runs in;
// with a single directory there is nothing to switch to, so no picker is offered.
function hasOtherDirectory(projectId: string | undefined, currentDir: string): boolean {
  const dirs = projects.find(p => p.id === projectId)?.dirs ?? [];
  return dirs.some(d => !samePath(d, currentDir));
}

// 📁 in a pane header: opens the picker; a running session is restarted only once a directory is picked
function onPaneDirClick(leafId: number, sessionId: string) {
  const current = sessions.get(sessionId);
  if (!current) return;
  void leafId; // the picker anchors to the pane that shows the session
  showDirPickerFor(sessionId);
}

async function openDirPicker(sessionId: string): Promise<void> {
  closeDirPicker();
  const session = sessions.get(sessionId);
  if (!session || !isLocalClaude(session.config)) return;
  if (runtime[sessionId]?.externallyOpen) return;

  const infos = await fetchDirInfo(session.meta.projectId);
  if (infos.length === 0) return;
  closeDirPicker(); // another picker may have opened while awaiting

  const current = session.config.projectDir;
  const popover = document.createElement("div");
  popover.className = "dir-picker";
  popover.innerHTML = infos.map((info, idx) => {
    let status: string;
    let disabled = false;
    if (info.dir === current) {
      status = "current";
      disabled = true;
    } else if (info.occupancy.kind === "free") {
      status = "free";
    } else if (info.occupancy.kind === "agentyard") {
      status = `in use: ${escapeHtml(info.occupancy.sessionName)}`;
    } else {
      status = "in use elsewhere";
    }
    const branch = info.branch ? `<span class="dir-picker-branch">⎇ ${escapeHtml(info.branch)}</span>` : "";
    return `<button class="dir-picker-row" data-idx="${idx}" ${disabled ? "disabled" : ""}>
      <span class="dir-picker-name">${escapeHtml(info.name)}</span>${branch}
      <span class="dir-picker-status">${status}</span></button>`;
  }).join("");

  // Anchored under the 📁 of the pane showing the session (looked up again: headers get rebuilt)
  const position = () => {
    const leafId = paneOfSession(paneState, sessionId);
    const pane = leafId !== null ? paneElements.get(leafId) : undefined;
    const anchor = pane?.querySelector<HTMLElement>(".pane-header .breadcrumb-dir");
    const rect = anchor ? anchor.getBoundingClientRect() : null;
    popover.style.top = `${rect ? rect.bottom + 2 : 48}px`;
    popover.style.left = `${rect ? rect.left : 320}px`;
  };
  position();
  document.body.appendChild(popover);
  window.addEventListener("resize", position);

  const onDocClick = (e: MouseEvent) => {
    if (!popover.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  function close() {
    popover.remove();
    document.removeEventListener("click", onDocClick, true);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", position);
    if (dirPickerCloser === close) {
      dirPickerCloser = null;
      dirPickerSessionId = null;
    }
    if (sidebarRenderPending) renderSidebar();
  }
  dirPickerCloser = close;
  dirPickerSessionId = sessionId;
  document.addEventListener("click", onDocClick, true);
  document.addEventListener("keydown", onKey);

  popover.querySelectorAll<HTMLButtonElement>(".dir-picker-row:not([disabled])").forEach(row => {
    row.addEventListener("click", async () => {
      if (dirPickerBusy) return;
      const info = infos[Number(row.dataset.idx)];
      dirPickerBusy = true;
      popover.querySelectorAll<HTMLButtonElement>(".dir-picker-row").forEach(r => r.disabled = true);
      try {
        // A running session is closed only now that a directory was picked, then reopened there
        const wasRunning = sessions.get(sessionId)?.hasActivePty === true;
        if (wasRunning) {
          const leafId = paneOfSession(paneState, sessionId);
          closeSession(sessionId);
          if (leafId !== null) commitPanes(assignSession(paneState, leafId, sessionId));
          syncActiveSession(false);
        }
        const result = await window.agentyard.invoke("set-session-dir", sessionId, info.dir, wasRunning) as
          {ok: boolean; error?: string; warning?: string; session?: PersistedSession};
        close();
        if (!result.ok && wasRunning) requestReopen(sessionId);
        if (result.ok) {
          if (result.warning) showToast(result.warning, "warning");
          // Keep the local copy in step with the store, so the pane breadcrumb shows the new dir/branch.
          const moved = sessions.get(sessionId);
          if (moved && result.session) {
            moved.meta = result.session;
            moved.config = result.session.config;
          }
          refreshPaneBreadcrumbs();
          requestReopen(sessionId);
        } else {
          showToast(result.error ?? "Could not change directory", "error");
        }
      } catch (error) {
        close();
        showToast(`set-session-dir failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      } finally {
        dirPickerBusy = false;
      }
    });
  });
}

// Open the picker under the 📁 of the pane showing the session; a session in no pane is shown first.
async function showDirPickerFor(sessionId: string): Promise<void> {
  if (!sessions.has(sessionId)) return;
  if (paneOfSession(paneState, sessionId) === null) {
    const next = showSession(paneState, sessionId);
    if (paneOfSession(next, sessionId) === null) {
      warnAllPinned();
      return;
    }
    commitPanes(next);
    syncActiveSession(false);
  }
  await refreshPaneBreadcrumbs();
  if (paneOfSession(paneState, sessionId) === null) return; // moved out of the panes meanwhile
  await openDirPicker(sessionId);
}

window.addEventListener("focus", () => {
  refreshPaneBreadcrumbs();
});

window.agentyard.on("session-needs-dir", (sessionId: string) => {
  showDirPickerFor(sessionId);
});

function resetCreateButton() {
  const btn = document.getElementById("create-session") as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = false;
    btn.textContent = "Create Session";
    btn.classList.remove("loading");
  }
}

// Non-blocking notices from main (e.g. other agents already work in the directory)
window.agentyard.on("session-warning", (message: string) => {
  showToast(message, "warning");
});

window.agentyard.on("session-error", async (message: string) => {
  resetCreateButton();
  showToast(message, "error");
  // Keep the dialog open; refresh occupancy so the user can pick another directory
  const dialog = document.getElementById("config-modal");
  if (dialog && !dialog.classList.contains("hidden") && projectSelect?.value) {
    try {
      await loadDirectoryOptions(projectSelect.value);
    } catch (error) {
      console.error(`Failed to refresh directories for project ${projectSelect.value}:`, error);
    }
  }
});

// Split panes: a tree of panes, each showing one session's terminal; the focused pane decides activeSessionId.
// Each workspace keeps its own tree; the stored state falls back to the legacy single layout.
function loadWorkspaceState(): WorkspaceState {
  let legacy: unknown = null;
  try {
    const raw = localStorage.getItem(PANE_STATE_KEY);
    legacy = raw ? JSON.parse(raw) : null;
  } catch (error) {
    console.error("Error reading the legacy pane layout:", error);
  }
  try {
    const raw = localStorage.getItem(WORKSPACES_KEY);
    return parseWorkspaceState(raw ? JSON.parse(raw) : null, legacy);
  } catch (error) {
    console.error("Error restoring workspaces:", error);
    return createWorkspaceState(parsePaneState(legacy));
  }
}

// Workspace state with the live pane edits folded in
function currentWorkspaces(): WorkspaceState {
  return withActivePanes(workspaceState, paneState);
}

function savePaneState() {
  workspaceState = currentWorkspaces();
  try {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(workspaceState));
  } catch (error) {
    console.error("Error saving workspaces:", error);
  }
}

function commitWorkspaces(next: WorkspaceState) {
  workspaceState = next;
  paneState = activeWorkspace(next).panes;
  savePaneState();
  renderPanes();
  applyTabVisibility();
  renderWorkspaceBar();
  renderSidebar();
  window.dispatchEvent(new Event("resize"));
}

// Tabs of other workspaces stay in the DOM (status, names, drag), just hidden
function applyTabVisibility() {
  const active = workspaceState.activeId;
  document.querySelectorAll<HTMLElement>("#tabs .tab").forEach(tab => {
    const home = workspaceOf(workspaceState, tab.dataset.sessionId ?? "") ?? active;
    tab.classList.toggle("ws-hidden", home !== active);
  });
}

// Before a session is shown: a first open joins the active workspace, a session of another
// workspace brings that workspace up
function enterSessionWorkspace(sessionId: string) {
  const home = workspaceOf(workspaceState, sessionId);
  if (home === null) {
    workspaceState = moveSessionTo(currentWorkspaces(), sessionId, workspaceState.activeId);
    paneState = activeWorkspace(workspaceState).panes;
    savePaneState();
    // With the workspace filter on, the session only now belongs in the sidebar
    if (workspaceState.sidebarFilter) renderSidebar();
  } else if (home !== workspaceState.activeId) {
    switchToWorkspace(home);
  }
}

function switchToWorkspace(id: string) {
  const next = switchWorkspace(currentWorkspaces(), id);
  if (next.activeId === workspaceState.activeId) return;
  commitWorkspaces(next);
  syncActiveSession(true);
  // First visit since start: the panes' sessions open now (live ones are left alone)
  reopenVisibleSessions();
}

// Explicit move (tab dropped on a workspace chip, tab menu); the current workspace stays
function moveSessionToWorkspace(sessionId: string, workspaceId: string) {
  if (!sessions.has(sessionId) || workspaceOf(workspaceState, sessionId) === workspaceId) return;
  commitWorkspaces(moveSessionTo(currentWorkspaces(), sessionId, workspaceId));
  syncTabDomOrder();
  syncActiveSession(false);
  const name = workspaceState.workspaces.find(w => w.id === workspaceId)?.name ?? "";
  showToast(`Moved to ${name}`, "info");
}

// A moved tab joins the end of its new workspace's row: put the tab elements in each workspace's
// saved order (tabs of all workspaces share #tabs, the hidden ones included)
function syncTabDomOrder() {
  const container = document.getElementById("tabs");
  if (!container) return;
  for (const workspace of workspaceState.workspaces) {
    for (const id of workspace.panes.tabOrder) {
      const tab = document.getElementById(`tab-${id}`);
      const home = workspaceOf(workspaceState, id) ?? workspaceState.activeId;
      if (tab && home === workspace.id) container.appendChild(tab);
    }
  }
}

function createWorkspace() {
  const id = `ws-${Date.now().toString(36)}`;
  commitWorkspaces(addWorkspace(currentWorkspaces(), id, nextWorkspaceName(workspaceState)));
  syncActiveSession(true);
  startEditingWorkspaceName(id);
}

function removeWorkspace(id: string) {
  const workspace = workspaceState.workspaces.find(w => w.id === id);
  if (!workspace || id === DEFAULT_WORKSPACE_ID) return;
  if (!confirm(`Delete workspace "${workspace.name}"? Its tabs move to Default.`)) return;
  commitWorkspaces(deleteWorkspace(currentWorkspaces(), id));
  syncTabDomOrder();
  syncActiveSession(true);
  reopenVisibleSessions();
}

// Inline rename on the chip (Enter saves, Escape cancels)
function startEditingWorkspaceName(id: string) {
  const chip = document.querySelector<HTMLElement>(`.workspace-chip[data-workspace-id="${CSS.escape(id)}"]`);
  const nameEl = chip?.querySelector<HTMLElement>(".workspace-name");
  const workspace = workspaceState.workspaces.find(w => w.id === id);
  if (!chip || !nameEl || !workspace) return;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "workspace-name-input";
  input.value = workspace.name;
  // Text selection in the input instead of dragging the chip
  const wasDraggable = chip.draggable;
  chip.draggable = false;
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    const next = save ? renameWorkspace(currentWorkspaces(), id, input.value) : workspaceState;
    if (next !== workspaceState) {
      workspaceState = next;
      savePaneState();
    }
    // Swap the name back in place instead of rebuilding the bar: a blur from pressing another chip
    // would otherwise detach that chip before its click lands
    const name = workspaceState.workspaces.find(w => w.id === id)?.name ?? workspace.name;
    nameEl.textContent = name;
    chip.title = id === workspaceState.activeId ? name : `${name}: drop a tab here to move it`;
    input.replaceWith(nameEl);
    chip.draggable = wasDraggable;
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("mousedown", (e) => e.stopPropagation());
}

function isWorkspaceDrag(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(WORKSPACE_DRAG_MIME);
}

function clearWorkspaceDropMarkers() {
  document.querySelectorAll(".workspace-chip.drop-before, .workspace-chip.drop-after")
    .forEach(el => el.classList.remove("drop-before", "drop-after"));
}

// Drag a chip onto another to reorder the bar
function wireWorkspaceReorder(chip: HTMLElement, id: string) {
  chip.draggable = true;
  chip.addEventListener("dragstart", (e) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(WORKSPACE_DRAG_MIME, id);
    e.dataTransfer.effectAllowed = "move";
    chip.classList.add("dragging");
  });
  chip.addEventListener("dragend", () => {
    chip.classList.remove("dragging");
    clearWorkspaceDropMarkers();
  });
  chip.addEventListener("dragover", (e) => {
    if (!isWorkspaceDrag(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    const rect = chip.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    clearWorkspaceDropMarkers();
    chip.classList.add(after ? "drop-after" : "drop-before");
  });
  chip.addEventListener("dragleave", (e) => {
    if (!chip.contains(e.relatedTarget as Node | null)) chip.classList.remove("drop-before", "drop-after");
  });
  chip.addEventListener("drop", (e) => {
    if (!isWorkspaceDrag(e)) return;
    const after = chip.classList.contains("drop-after");
    clearWorkspaceDropMarkers();
    e.preventDefault();
    e.stopPropagation();
    const base = currentWorkspaces();
    const next = reorderWorkspace(base, e.dataTransfer!.getData(WORKSPACE_DRAG_MIME), id, after);
    if (next === base) return;
    workspaceState = next;
    savePaneState();
    renderWorkspaceBar();
  });
}

// One chip per workspace; background chips show how many of their sessions wait for input
function renderWorkspaceBar() {
  const filter = document.getElementById("workspace-filter");
  filter?.classList.toggle("active", workspaceState.sidebarFilter);
  if (filter) {
    filter.title = workspaceState.sidebarFilter
      ? "Showing only this workspace's sessions (click to show all)"
      : "Show only this workspace's sessions";
  }
  const list = document.getElementById("workspace-list");
  if (!list || list.querySelector(".workspace-name-input")) return;
  const waitingIds = Array.from(sessions.values())
    .filter(s => s.hasActivePty && s.status === SessionStatus.WAITING)
    .map(s => s.id);
  const waiting = waitingByWorkspace(workspaceState, waitingIds);
  list.innerHTML = "";
  for (const workspace of workspaceState.workspaces) {
    const id = workspace.id;
    const active = id === workspaceState.activeId;
    const chip = document.createElement("div");
    chip.className = `workspace-chip${active ? " active" : ""}`;
    chip.dataset.workspaceId = id;
    const count = active ? 0 : waiting.get(id) ?? 0;
    chip.innerHTML = `<span class="workspace-name">${escapeHtml(workspace.name)}</span>` +
      (count > 0 ? `<span class="workspace-waiting" title="${count} waiting">${count}</span>` : "");
    chip.title = active ? workspace.name : `${workspace.name}: drop a tab here to move it`;
    chip.addEventListener("click", () => switchToWorkspace(id));
    chip.addEventListener("dblclick", () => startEditingWorkspaceName(id));
    chip.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY, [
        {label: "Rename…", run: () => startEditingWorkspaceName(id)},
        {label: "Delete", run: () => removeWorkspace(id), disabled: id === DEFAULT_WORKSPACE_ID},
      ]);
    });
    wireWorkspaceReorder(chip, id);
    chip.addEventListener("dragover", (e) => {
      if (!isSessionDrag(e) || active) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "move";
      chip.classList.add("drop-target");
    });
    chip.addEventListener("dragleave", () => chip.classList.remove("drop-target"));
    chip.addEventListener("drop", (e) => {
      chip.classList.remove("drop-target");
      if (!isSessionDrag(e) || active) return;
      e.preventDefault();
      moveSessionToWorkspace(e.dataTransfer!.getData(SESSION_DRAG_MIME), id);
    });
    list.appendChild(chip);
  }
}

// --- Tab context menu (right click), VS Code style ---
type ContextMenuItem = {label: string; run: () => void; disabled?: boolean} | "separator";
let contextMenu: HTMLElement | null = null;

function closeContextMenu() {
  contextMenu?.remove();
  contextMenu = null;
  document.removeEventListener("mousedown", onContextMenuOutside, true);
  document.removeEventListener("keydown", onContextMenuKey, true);
  window.removeEventListener("blur", closeContextMenu);
  window.removeEventListener("resize", closeContextMenu);
}

function onContextMenuOutside(e: MouseEvent) {
  if (!contextMenu?.contains(e.target as Node)) closeContextMenu();
}

function onContextMenuKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  closeContextMenu();
}

function openContextMenu(x: number, y: number, items: ContextMenuItem[]) {
  closeContextMenu();
  const menu = document.createElement("div");
  menu.className = "attach-menu context-menu";
  for (const entry of items) {
    if (entry === "separator") {
      const sep = document.createElement("div");
      sep.className = "context-menu-separator";
      menu.appendChild(sep);
      continue;
    }
    const item = document.createElement("button");
    item.className = "session-menu-item";
    item.textContent = entry.label;
    item.disabled = !!entry.disabled;
    item.addEventListener("click", () => {
      closeContextMenu();
      entry.run();
    });
    menu.appendChild(item);
  }
  document.body.appendChild(menu);
  contextMenu = menu;
  // Keep the menu inside the window
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4))}px`;
  document.addEventListener("mousedown", onContextMenuOutside, true);
  document.addEventListener("keydown", onContextMenuKey, true);
  window.addEventListener("blur", closeContextMenu);
  window.addEventListener("resize", closeContextMenu);
}

function openTabContextMenu(sessionId: string, x: number, y: number) {
  const session = sessions.get(sessionId);
  if (!session) return;
  const tabs = openTabIds();
  const index = tabs.indexOf(sessionId);
  const others = tabs.filter(id => id !== sessionId);
  const toTheRight = tabs.slice(index + 1);
  const inFocusedPane = paneSession(paneState, paneState.focused) === sessionId;
  const localClaude = isLocalClaude(session.config);
  const dir = session.worktreePath || session.config.projectDir;
  const moveItems: ContextMenuItem[] = workspaceState.workspaces
    .filter(w => w.id !== workspaceState.activeId)
    .map(w => ({label: `Move to ${w.name}`, run: () => moveSessionToWorkspace(sessionId, w.id)}));
  openContextMenu(x, y, [
    {label: "Close", run: () => closeSession(sessionId)},
    {label: "Close Others", run: () => others.forEach(closeSession), disabled: others.length === 0},
    {label: "Close to the Right", run: () => toTheRight.forEach(closeSession), disabled: toTheRight.length === 0},
    {label: "Close All", run: () => tabs.forEach(closeSession)},
    "separator",
    {label: "Split Right", run: () => splitPaneWith(paneState.focused, "right", sessionId), disabled: inFocusedPane},
    {label: "Split Down", run: () => splitPaneWith(paneState.focused, "bottom", sessionId), disabled: inFocusedPane},
    ...(moveItems.length > 0 ? ["separator" as const, ...moveItems] : []),
    "separator",
    {label: "Rename…", run: () => startEditingTabName(sessionId)},
    {label: "Fork", run: () => window.agentyard.send("fork-session", sessionId), disabled: !canFork(session.config)},
    {
      label: "Fork & Split Right (A/B Compare)",
      run: () => forkAndSplitRight(sessionId),
      disabled: !canFork(session.config) || !canSplit(paneState),
    },
    {
      label: "Skillify Session…",
      run: () => sendToSession(sessionId, buildSkillifyPrompt(session.config.codingAgent, "project")),
      disabled: !session.hasActivePty || !hasAgentToolbar(session.config),
    },
    {label: "Copy Directory Path", run: () => copyWithToast(dir), disabled: !dir},
  ]);
}

// Inline rename on the tab itself (Enter saves, Escape cancels)
function startEditingTabName(sessionId: string) {
  const tab = document.getElementById(`tab-${sessionId}`);
  const nameEl = tab?.querySelector<HTMLElement>(".tab-name");
  const session = sessions.get(sessionId);
  if (!tab || !nameEl || !session) return;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "tab-name-input";
  input.value = session.name;
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    const newName = input.value.trim();
    if (save && newName && newName !== session.name) {
      session.name = newName;
      window.agentyard.send("rename-session", sessionId, newName);
    }
    nameEl.textContent = session.name;
    nameEl.setAttribute("title", session.name);
    input.replaceWith(nameEl);
    renderSidebar();
    refreshPaneBreadcrumbs();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("mousedown", (e) => e.stopPropagation());
}

function openTabIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>("#tabs .tab:not(.ws-hidden)")).map(tab => tab.dataset.sessionId ?? "");
}

function isSessionDrag(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(SESSION_DRAG_MIME);
}

function isPaneDrag(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(PANE_DRAG_MIME);
}

// Files dragged in from the OS file manager (tabs and pane headers use their own MIME types)
function isFileDrag(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
}

// Visible in any pane counts as seen for the tab unread/activity marks
function isShownInPane(sessionId: string): boolean {
  if (sessionId === sessionModalId) return true;
  return visibleSessions(paneState).includes(sessionId) && !!sessions.get(sessionId)?.element;
}

function clearDropMarkers() {
  document.querySelectorAll(".tab.drop-before, .tab.drop-after, .pane.drop-target").forEach(el => {
    el.classList.remove("drop-before", "drop-after", "drop-target");
  });
}

function warnPaneLimit() {
  showToast(`At most ${MAX_PANES} panes can be open.`, "warning");
}

// Pane DOM elements by leaf id; they survive tree changes, so terminals are only reparented
const paneElements = new Map<number, HTMLElement>();
let draggingPaneId: number | null = null;

function createPaneElement(leafId: number): HTMLElement {
  const pane = document.createElement("div");
  pane.className = "pane";
  pane.dataset.leafId = String(leafId);
  pane.appendChild(createPaneHeader(pane, leafId));
  const promptLine = document.createElement("div");
  promptLine.className = "pane-prompt empty";
  promptLine.innerHTML = `<span class="pane-prompt-glyph">❯</span><span class="pane-prompt-text"></span>
    <button class="pane-prompt-list" title="All prompts" disabled>▾</button>`;
  const listButton = promptLine.querySelector(".pane-prompt-list") as HTMLButtonElement;
  listButton.addEventListener("click", (e) => {
    e.stopPropagation();
    if (promptPickerLeafId === leafId) promptPickerCloser?.();
    else openPromptPicker(leafId, listButton);
  });
  promptLine.addEventListener("click", () => {
    const sessionId = paneSession(paneState, leafId);
    const sticky = sessionId ? stickyPrompts.get(sessionId) : undefined;
    const current = sticky?.currentIndex() ?? null;
    if (sticky && current !== null) scrollPaneToPrompt(sticky, current);
  });
  pane.appendChild(promptLine);
  pane.appendChild(createPaneToolbar(leafId));
  const placeholder = document.createElement("div");
  placeholder.className = "pane-placeholder";
  pane.appendChild(placeholder);
  const preview = document.createElement("div");
  preview.className = "pane-drop-preview";
  pane.appendChild(preview);

  // Capture phase: the terminal inside handles the mouse itself
  pane.addEventListener("mousedown", () => focusPaneAt(leafId), true);
  placeholder.addEventListener("click", () => reopenPaneSession(leafId));
  pane.addEventListener("dragover", (e) => {
    if (isFileDrag(e)) {
      onFileDragOver(e, pane, leafId);
      return;
    }
    if (!isSessionDrag(e) && !isPaneDrag(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    showDropPreview(pane, paneDropZone(e, pane, leafId));
  });
  pane.addEventListener("dragleave", (e) => {
    if (!pane.contains(e.relatedTarget as Node | null)) pane.classList.remove("drop-target");
  });
  pane.addEventListener("drop", (e) => {
    if (isFileDrag(e)) {
      onFileDrop(e, leafId);
      return;
    }
    if (!isSessionDrag(e) && !isPaneDrag(e)) return;
    e.preventDefault();
    const zone = paneDropZone(e, pane, leafId);
    clearDropMarkers();
    if (isPaneDrag(e)) {
      const from = Number(e.dataTransfer!.getData(PANE_DRAG_MIME));
      if (zone === "center") swapPanesAt(from, leafId);
      else movePaneAt(from, leafId, zone);
      return;
    }
    const sessionId = e.dataTransfer!.getData(SESSION_DRAG_MIME);
    if (zone === "center") dropSessionOnPane(leafId, sessionId);
    else splitPaneWith(leafId, zone, sessionId);
  });
  return pane;
}

// Edge zones split (tab) or move (pane header); none at the pane limit for tabs, none on the dragged pane itself
function paneDropZone(e: DragEvent, pane: HTMLElement, leafId: number): Side | "center" {
  const rect = pane.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  const allowEdges = isPaneDrag(e) ? draggingPaneId !== leafId : canSplit(paneState);
  return dropZone(x, y, allowEdges);
}

function showDropPreview(pane: HTMLElement, zone: Side | "center") {
  if (!pane.classList.contains("drop-target")) {
    document.querySelectorAll(".pane.drop-target").forEach(el => el.classList.remove("drop-target"));
    pane.classList.add("drop-target");
  }
  const preview = pane.querySelector(".pane-drop-preview") as HTMLElement;
  preview.dataset.zone = zone;
}

// Thin strip above each pane: breadcrumb, drag handle (2+ panes) plus split buttons and close (2+ panes)
function createPaneHeader(pane: HTMLElement, leafId: number): HTMLElement {
  const header = document.createElement("div");
  header.className = "pane-header";
  header.innerHTML = `
    <span class="pane-breadcrumb"></span>
    <span class="pane-header-actions">
      <button class="pane-action" data-action="pin" title="Pin pane">📌</button>
      <button class="pane-action" data-action="right" title="Split right">◫</button>
      <button class="pane-action" data-action="down" title="Split down">⬒</button>
      <button class="pane-action" data-action="close" title="Close pane">×</button>
    </span>`;
  header.querySelectorAll<HTMLButtonElement>(".pane-action").forEach(btn => {
    btn.draggable = false;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const action = btn.dataset.action;
      // × and split move another pane's same button under the pointer; a double click must not hit it
      if (action !== "pin" && isRepeatClick(e.detail)) return;
      if (action === "close") closePaneAt(leafId);
      else if (action === "pin") togglePinAt(leafId);
      else splitPaneWith(leafId, action === "right" ? "right" : "bottom", null);
    });
  });
  // dragstart always targets the header itself, so remember where the press began:
  // a slightly moved click on a header button, the 📁 picker or the branch must not start a pane drag
  let pressedOnAction = false;
  header.addEventListener("mousedown", (e) => {
    pressedOnAction = !!(e.target as HTMLElement).closest(".pane-action, .breadcrumb-dir, .breadcrumb-branch, .breadcrumb-shell, .breadcrumb-editor");
  });
  header.addEventListener("dragstart", (e) => {
    if (!e.dataTransfer || paneTotal() < 2 || pressedOnAction) {
      e.preventDefault();
      return;
    }
    draggingPaneId = leafId;
    e.dataTransfer.setData(PANE_DRAG_MIME, String(leafId));
    e.dataTransfer.effectAllowed = "move";
    pane.classList.add("dragging");
  });
  header.addEventListener("dragend", () => {
    draggingPaneId = null;
    pane.classList.remove("dragging");
    clearDropMarkers();
  });
  return header;
}

// Attachments and voice: only for a live Claude or Gemini session shown in the pane
function paneClaudeSession(leafId: number): Session | null {
  const id = paneSession(paneState, leafId);
  const session = id ? sessions.get(id) : undefined;
  if (!session || !session.terminal || !session.hasActivePty) return null;
  if (!hasAgentToolbar(session.config)) return null;
  return session;
}

// Bracketed paste of the paths, no Enter: Claude Code turns image paths into [Image #N]
function insertPathsIntoPane(leafId: number, paths: string[]) {
  const session = paneClaudeSession(leafId);
  if (!session) {
    showToast("This pane has no running Claude session", "warning");
    return;
  }
  const text = buildPathPaste(paths);
  if (!text) {
    showToast("No usable file path to insert", "warning");
    return;
  }
  window.agentyard.send("session-input", session.id, text);
  session.terminal?.focus();
}

async function attachFilesToPane(leafId: number) {
  try {
    const result = await window.agentyard.invoke("select-attachment-files") as
      { ok: true; paths: string[] } | { ok: false; error: string };
    if (!result.ok) {
      showToast(result.error, "error");
      return;
    }
    if (result.paths.length > 0) insertPathsIntoPane(leafId, result.paths);
  } catch (error) {
    showToast(`select-attachment-files failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function pasteClipboardImageToPane(leafId: number) {
  const session = paneClaudeSession(leafId);
  if (!session) return;
  try {
    const result = await window.agentyard.invoke("save-clipboard-image", session.id) as
      { ok: true; path: string } | { ok: false; error: string; empty?: boolean };
    if (!result.ok) {
      showToast(result.error, result.empty ? "warning" : "error");
      return;
    }
    insertPathsIntoPane(leafId, [result.path]);
  } catch (error) {
    showToast(`save-clipboard-image failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

async function toggleVoiceMode(leafId: number) {
  const session = paneClaudeSession(leafId);
  if (!session) return;
  if (session.config.codingAgent === "gemini") {
    // Without experimental.voiceMode Gemini sends "/voice" to the model as a prompt
    let enabled = false;
    try {
      enabled = await window.agentyard.invoke("gemini-voice-enabled", session.id) as boolean;
    } catch (error) {
      console.error(`gemini-voice-enabled failed for ${session.id}:`, error);
    }
    if (!enabled) {
      showToast("Gemini voice is experimental and off: turn on \"Voice Mode\" in /settings (Experimental), i.e. experimental.voiceMode in ~/.gemini/settings.json", "warning");
      session.terminal?.focus();
      return;
    }
    submitToSession(session.id, "/voice");
    showToast("Toggled Gemini voice dictation — the terminal shows whether it is on");
    return;
  }
  submitToSession(session.id, "/voice");
  showToast(session.config.codingAgent === "antigravity"
    ? "Started Antigravity voice dictation — the terminal shows the recording"
    : "Toggled Claude voice mode — the terminal shows whether it is on (hold Space to talk)");
}

// Toolbar at the bottom of each pane, under Claude's own prompt box: attach, voice, slash commands,
// and the session's model and permission mode. Choices are sent to the terminal (/model, /effort,
// Shift+Tab); the mode is read back from Claude Code's footer line, the model from the transcript.
const sessionModes = new Map<string, PermissionMode | GeminiApprovalMode | AgyMode>();
const sessionModels = new Map<string, {model?: string; effort?: string}>();
const modeReadTimers = new Map<string, ReturnType<typeof setTimeout>>();

function createPaneToolbar(leafId: number): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "pane-toolbar hidden";
  bar.innerHTML = `
    <button class="pane-action toolbar-btn" data-action="attach" title="Attach files or a clipboard image">+</button>
    <button class="pane-action toolbar-btn" data-action="voice" title="Toggle Claude voice mode (/voice)">🎤</button>
    <button class="pane-action toolbar-btn" data-action="commands" title="Slash commands and skills">/</button>
    <button class="pane-action toolbar-btn" data-action="skillify" title="Skillify: turn this session's workflow into a reusable skill">🧩</button>
    <button class="pane-action toolbar-btn toolbar-advance" data-action="advance" title="Advance: improve the prompt you are writing, without sending it">✨ Advance</button>
    <button class="pane-action toolbar-btn" data-action="advance-undo" title="Undo Advance: put back the prompt you wrote">↶</button>
    <button class="toolbar-chip" data-action="model" title="Model and effort"><span class="chip-main"></span><span class="chip-sub"></span></button>
    <button class="toolbar-chip" data-action="mode" title="Permission mode (Shift+Tab in the terminal)"><span class="chip-icon"></span><span class="chip-main"></span></button>`;
  bar.querySelectorAll<HTMLButtonElement>("button").forEach(btn => {
    btn.addEventListener("mousedown", (e) => e.preventDefault()); // keep the terminal focused
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      focusPaneAt(leafId);
      const action = btn.dataset.action;
      if (action === "attach") openAttachMenu(btn, leafId);
      else if (action === "voice") void toggleVoiceMode(leafId);
      else if (action === "commands") void openCommandMenu(btn, leafId);
      else if (action === "skillify") openSkillifyMenu(btn, leafId);
      else if (action === "advance") void advancePrompt(leafId, "advance");
      else if (action === "advance-undo") void advancePrompt(leafId, "undo");
      else if (action === "model") openModelMenu(btn, leafId);
      else if (action === "mode") openModeMenu(btn, leafId);
    });
  });
  return bar;
}

// The Advance plugin in the session's Claude picks the request up and changes the prompt box itself
async function advancePrompt(leafId: number, request: "advance" | "undo") {
  const session = paneClaudeSession(leafId);
  if (session?.config.codingAgent !== "claude") return;
  try {
    await window.agentyard.invoke("advance-request", session.id, request);
  } catch (error) {
    showToast(`Advance failed: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
  session.terminal?.focus();
}

function renderPaneToolbar(pane: HTMLElement, leafId: number, shown: boolean) {
  const bar = pane.querySelector(".pane-toolbar") as HTMLElement | null;
  if (!bar) return;
  bar.classList.toggle("hidden", !shown);
  const session = paneClaudeSession(leafId);
  bar.querySelectorAll<HTMLButtonElement>("button").forEach(btn => { btn.disabled = !session; });

  const isGemini = session?.config.codingAgent === "gemini";
  const isAgy = session?.config.codingAgent === "antigravity";
  // Only Claude sessions load the Advance plugin
  for (const action of ["advance", "advance-undo"]) {
    (bar.querySelector(`[data-action="${action}"]`) as HTMLElement).classList.toggle("hidden", !!session && session.config.codingAgent !== "claude");
  }
  const modelChip = bar.querySelector('[data-action="model"]') as HTMLElement;
  const modeChip = bar.querySelector('[data-action="mode"]') as HTMLElement;
  const info = session ? sessionModels.get(session.id) : undefined;
  (modelChip.querySelector(".chip-main") as HTMLElement).textContent = info?.model ? modelLabel(info.model) : "Model";
  (modelChip.querySelector(".chip-sub") as HTMLElement).textContent = info?.effort ? capitalize(info.effort) : "";
  const mode = (session && sessionModes.get(session.id)) || (isGemini || isAgy ? "default" : "manual");
  const modesList: {mode: string; label: string; icon: string}[] = isGemini ? GEMINI_PERMISSION_MODES : isAgy ? AGY_MODES : PERMISSION_MODES;
  const entry = modesList.find(m => m.mode === mode) ?? {icon: "⏵", label: mode};
  (modeChip.querySelector(".chip-icon") as HTMLElement).textContent = entry.icon;
  (modeChip.querySelector(".chip-main") as HTMLElement).textContent = entry.label;
  if (session && !sessionModels.has(session.id)) void refreshSessionModel(session.id);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function renderToolbarsOf(sessionId: string) {
  paneElements.forEach((pane, leafId) => {
    if (paneSession(paneState, leafId) !== sessionId) return;
    renderPaneToolbar(pane, leafId, !!sessions.get(sessionId)?.element?.isConnected);
  });
}

async function refreshSessionModel(sessionId: string) {
  try {
    const info = await window.agentyard.invoke("get-session-model", sessionId) as {model?: string; effort?: string};
    const prev = sessionModels.get(sessionId);
    // Keep a choice made from the menu until the next reply shows the model in the transcript
    sessionModels.set(sessionId, {model: info.model ?? prev?.model, effort: info.effort ?? prev?.effort});
  } catch (error) {
    console.error(`get-session-model failed for ${sessionId}:`, error);
    if (!sessionModels.has(sessionId)) sessionModels.set(sessionId, {});
  }
  renderToolbarsOf(sessionId);
}

// The last rows of the screen (not the scrolled viewport): Claude Code's footer with the mode line.
// skipBlankTail: Gemini CLI draws inline and leaves the rows under its footer empty, so the count
// starts at the last non-empty row.
function terminalBottomLines(term: Terminal, count: number, skipBlankTail = false): string[] {
  const buffer = term.buffer.active;
  let end = buffer.baseY + term.rows;
  if (skipBlankTail) {
    while (end > buffer.baseY && !(buffer.getLine(end - 1)?.translateToString(true) ?? "").trim()) end--;
  }
  const lines: string[] = [];
  for (let y = Math.max(0, end - count); y < end; y++) {
    lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
  }
  return lines;
}

function readSessionMode(sessionId: string): PermissionMode | GeminiApprovalMode | AgyMode | undefined {
  const session = sessions.get(sessionId);
  const term = session?.terminal;
  if (!session || !term || !term.element) return undefined;
  // Gemini CLI's mode line sits above its input box and the workspace footer
  if (session.config.codingAgent === "gemini") return parseGeminiApprovalMode(terminalBottomLines(term, 10, true));
  if (session.config.codingAgent === "antigravity") return readAgyFooter(sessionId)?.mode;
  return parsePermissionMode(terminalBottomLines(term, 4));
}

// Antigravity's footer: "[mode · ]Model · effort" on its last row
function readAgyFooter(sessionId: string) {
  const term = sessions.get(sessionId)?.terminal;
  if (!term || !term.element) return undefined;
  return parseAgyFooter(terminalBottomLines(term, 6, true));
}

// Called on terminal output: re-read the mode once the output has settled
function scheduleModeRead(sessionId: string) {
  if (modeReadTimers.has(sessionId)) return;
  modeReadTimers.set(sessionId, setTimeout(() => {
    modeReadTimers.delete(sessionId);
    if (sessions.get(sessionId)?.config.codingAgent === "antigravity") {
      // agy shows its model and effort only in the footer (its transcript has no model)
      const footer = readAgyFooter(sessionId);
      const prev = sessionModels.get(sessionId);
      if (footer && (prev?.model !== footer.model || prev?.effort !== footer.effort)) {
        sessionModels.set(sessionId, {model: footer.model, effort: footer.effort});
        renderToolbarsOf(sessionId);
      }
    }
    const mode = readSessionMode(sessionId);
    if (!mode || sessionModes.get(sessionId) === mode) return;
    sessionModes.set(sessionId, mode);
    renderToolbarsOf(sessionId);
  }, 150));
}

// Shift+Tab until the footer shows the wanted mode; a mode missing from the cycle stops after one round
async function setSessionMode(sessionId: string, target: PermissionMode) {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i <= PERMISSION_MODES.length + 1; i++) {
    const current = readSessionMode(sessionId);
    if (current === target) {
      sessionModes.set(sessionId, current);
      renderToolbarsOf(sessionId);
      return;
    }
    window.agentyard.send("session-input", sessionId, "\x1b[Z");
    await wait(250);
  }
  const label = PERMISSION_MODES.find(m => m.mode === target)?.label ?? target;
  showToast(`"${label}" mode is not available in this session`, "warning");
  scheduleModeRead(sessionId);
}

// Gemini CLI: Ctrl+Y toggles YOLO, Shift+Tab cycles the others; each key is checked on the mode line.
// Gemini skips plan while it is busy, and shows no mode line while a dialog is open.
// Antigravity: Shift+Tab cycles default -> accept-edits -> plan; each key is checked on the footer
async function setAgyMode(sessionId: string, target: AgyMode) {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i <= AGY_MODES.length; i++) {
    const current = readAgyFooter(sessionId)?.mode;
    if (!current) break;
    if (current === target) {
      sessionModes.set(sessionId, current);
      renderToolbarsOf(sessionId);
      return;
    }
    window.agentyard.send("session-input", sessionId, "\x1b[Z");
    await wait(250);
  }
  const label = AGY_MODES.find(m => m.mode === target)?.label ?? target;
  showToast(`Could not switch to "${label}" mode — Antigravity may be busy or showing a dialog`, "warning");
  scheduleModeRead(sessionId);
}

async function setGeminiMode(sessionId: string, target: GeminiApprovalMode) {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i <= GEMINI_PERMISSION_MODES.length + 1; i++) {
    const current = readSessionMode(sessionId) as GeminiApprovalMode | undefined;
    if (!current) break;
    const key = geminiModeKey(current, target);
    if (!key) {
      sessionModes.set(sessionId, current);
      renderToolbarsOf(sessionId);
      return;
    }
    window.agentyard.send("session-input", sessionId, key);
    await wait(250);
  }
  const label = GEMINI_PERMISSION_MODES.find(m => m.mode === target)?.label ?? target;
  showToast(`Could not switch to "${label}" mode — Gemini may be busy or showing a dialog`, "warning");
  scheduleModeRead(sessionId);
}

// One open toolbar menu at a time, fixed to the viewport and opening upward from the toolbar
let toolbarMenu: HTMLElement | null = null;
let toolbarMenuButton: HTMLElement | null = null;

function closeToolbarMenu() {
  toolbarMenu?.remove();
  toolbarMenu = null;
  toolbarMenuButton = null;
  document.removeEventListener("mousedown", onToolbarMenuOutside, true);
  document.removeEventListener("keydown", onToolbarMenuKey, true);
  window.removeEventListener("blur", closeToolbarMenu);
  window.removeEventListener("resize", closeToolbarMenu);
}

function onToolbarMenuOutside(e: MouseEvent) {
  const target = e.target as Node;
  if (toolbarMenu?.contains(target) || toolbarMenuButton?.contains(target)) return;
  closeToolbarMenu();
}

function onToolbarMenuKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  closeToolbarMenu();
}

/** Opens menu above button; returns false (and closes) when the same button's menu was open. */
function showToolbarMenu(button: HTMLElement, menu: HTMLElement): boolean {
  const toggledOff = toolbarMenuButton === button;
  closeToolbarMenu();
  if (toggledOff) return false;
  menu.classList.add("attach-menu", "toolbar-menu");
  document.body.appendChild(menu);
  toolbarMenu = menu;
  toolbarMenuButton = button;
  const rect = button.getBoundingClientRect();
  const left = Math.min(rect.left, window.innerWidth - menu.offsetWidth - 4);
  menu.style.left = `${Math.max(4, left)}px`;
  menu.style.top = `${Math.max(4, rect.top - menu.offsetHeight - 2)}px`;
  document.addEventListener("mousedown", onToolbarMenuOutside, true);
  document.addEventListener("keydown", onToolbarMenuKey, true);
  window.addEventListener("blur", closeToolbarMenu);
  window.addEventListener("resize", closeToolbarMenu);
  return true;
}

function menuHeading(text: string): HTMLElement {
  const heading = document.createElement("div");
  heading.className = "toolbar-menu-heading";
  heading.textContent = text;
  return heading;
}

function menuItem(label: string, checked: boolean, run: () => void, hint?: string): HTMLButtonElement {
  const item = document.createElement("button");
  item.className = "session-menu-item toolbar-menu-item";
  item.classList.toggle("checked", checked);
  const text = document.createElement("span");
  text.className = "toolbar-menu-label";
  text.textContent = label;
  item.appendChild(text);
  if (hint) {
    const sub = document.createElement("span");
    sub.className = "toolbar-menu-hint";
    sub.textContent = hint;
    item.appendChild(sub);
  }
  item.addEventListener("click", () => {
    closeToolbarMenu();
    run();
  });
  return item;
}

function sendToSession(sessionId: string, text: string) {
  window.agentyard.send("session-input", sessionId, text);
  sessions.get(sessionId)?.terminal?.focus();
}

// Gemini CLI takes an Enter that follows the previous key within 30 ms (FAST_RETURN_TIMEOUT) for a
// pasted newline, so its Enter goes separately, after a pause
const GEMINI_SUBMIT_DELAY_MS = 100;

/** Type a slash command into the session's input and submit it. */
function submitToSession(sessionId: string, command: string) {
  const agent = sessions.get(sessionId)?.config.codingAgent;
  // Antigravity gets the same separate Enter (its fast-Enter handling was not measured)
  if (agent !== "gemini" && agent !== "antigravity") {
    sendToSession(sessionId, command + "\r");
    return;
  }
  sendToSession(sessionId, command);
  setTimeout(() => window.agentyard.send("session-input", sessionId, "\r"), GEMINI_SUBMIT_DELAY_MS);
}

// agy model families (`agy models`), read once per app run by main
let agyModels: Promise<AgyModelFamily[]> | null = null;

async function openAgyModelMenu(button: HTMLElement, session: Session) {
  agyModels ??= window.agentyard.invoke("get-agy-models") as Promise<AgyModelFamily[]>;
  let families: AgyModelFamily[] = [];
  try {
    families = await agyModels;
  } catch (error) {
    console.error("get-agy-models failed:", error);
    agyModels = null;
  }
  const info = sessionModels.get(session.id) ?? {};
  const effort = info.effort ?? "medium";
  const menu = document.createElement("div");
  menu.appendChild(menuHeading("Model"));
  for (const family of families) {
    menu.appendChild(menuItem(family.label, family.label === info.model, () => {
      submitToSession(session.id, agyModelCommand(family, effort));
      sessionModels.set(session.id, {model: family.label, effort: family.efforts.includes(effort) ? effort : family.efforts[0]});
      renderToolbarsOf(session.id);
    }));
  }
  menu.appendChild(menuHeading("Effort"));
  // GPT-OSS has only medium: never offer an effort the current model lacks
  for (const level of agyEffortsFor(families, info.model)) {
    menu.appendChild(menuItem(capitalize(level), level === info.effort, () => {
      submitToSession(session.id, `/effort ${level}`);
      sessionModels.set(session.id, {...sessionModels.get(session.id), effort: level});
      renderToolbarsOf(session.id);
    }));
  }
  // agy saves /model and /effort in its settings.json, for every agy session
  const note = document.createElement("div");
  note.className = "toolbar-menu-hint toolbar-menu-note";
  note.textContent = "Antigravity makes this the default for all its sessions";
  menu.appendChild(note);
  showToolbarMenu(button, menu);
}

function openModelMenu(button: HTMLElement, leafId: number) {
  const session = paneClaudeSession(leafId);
  if (!session) return;
  if (session.config.codingAgent === "antigravity") {
    void openAgyModelMenu(button, session);
    return;
  }
  const isGemini = session.config.codingAgent === "gemini";
  const info = sessionModels.get(session.id) ?? {};
  const currentLabel = info.model ? modelLabel(info.model) : "";
  const menu = document.createElement("div");
  menu.appendChild(menuHeading("Model"));
  const choices = isGemini ? GEMINI_MODEL_CHOICES : MODEL_CHOICES;
  for (const choice of choices) {
    menu.appendChild(menuItem(choice.label, choice.label === currentLabel, () => {
      submitToSession(session.id, isGemini ? `/model set ${choice.alias}` : `/model ${choice.alias}`);
      sessionModels.set(session.id, {...info, model: choice.alias});
      renderToolbarsOf(session.id);
    }));
  }
  if (!isGemini) {
    menu.appendChild(menuHeading("Effort"));
    for (const level of EFFORT_LEVELS) {
      menu.appendChild(menuItem(capitalize(level), level === info.effort, () => {
        submitToSession(session.id, `/effort ${level}`);
        sessionModels.set(session.id, {...sessionModels.get(session.id), effort: level});
        renderToolbarsOf(session.id);
      }));
    }
  }
  showToolbarMenu(button, menu);
}

function openModeMenu(button: HTMLElement, leafId: number) {
  const session = paneClaudeSession(leafId);
  if (!session) return;
  if (session.config.codingAgent === "antigravity") {
    const current = readAgyFooter(session.id)?.mode ?? sessionModes.get(session.id) ?? "default";
    const menu = document.createElement("div");
    menu.appendChild(menuHeading("Mode"));
    for (const entry of AGY_MODES) {
      menu.appendChild(menuItem(`${entry.icon}  ${entry.label}`, entry.mode === current, () => {
        void setAgyMode(session.id, entry.mode);
        session.terminal?.focus();
      }));
    }
    showToolbarMenu(button, menu);
    return;
  }
  const isGemini = session.config.codingAgent === "gemini";
  if (isGemini) {
    const current = readSessionMode(session.id) ?? sessionModes.get(session.id) ?? "default";
    const menu = document.createElement("div");
    menu.appendChild(menuHeading("Approval mode"));
    for (const entry of GEMINI_PERMISSION_MODES) {
      menu.appendChild(menuItem(`${entry.icon}  ${entry.label}`, entry.mode === current, () => {
        void setGeminiMode(session.id, entry.mode);
        session.terminal?.focus();
      }));
    }
    showToolbarMenu(button, menu);
    return;
  }
  const current = readSessionMode(session.id) ?? sessionModes.get(session.id) ?? "manual";
  const menu = document.createElement("div");
  menu.appendChild(menuHeading("Permission mode"));
  for (const entry of PERMISSION_MODES) {
    menu.appendChild(menuItem(`${entry.icon}  ${entry.label}`, entry.mode === current, () => {
      void setSessionMode(session.id, entry.mode);
      session.terminal?.focus();
    }));
  }
  showToolbarMenu(button, menu);
}

// Searchable list; picking one types "/name " into Claude's prompt without sending it
async function openCommandMenu(button: HTMLElement, leafId: number) {
  const session = paneClaudeSession(leafId);
  if (!session) return;
  if (toolbarMenuButton === button) {
    closeToolbarMenu();
    return;
  }
  let commands: SlashCommand[] = [];
  try {
    commands = await window.agentyard.invoke("list-slash-commands", session.id) as SlashCommand[];
  } catch (error) {
    showToast(`list-slash-commands failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    return;
  }
  const menu = document.createElement("div");
  menu.classList.add("command-menu");
  const search = document.createElement("input");
  search.className = "command-menu-search";
  search.placeholder = "Search commands and skills…";
  const list = document.createElement("div");
  list.className = "command-menu-list";
  menu.append(search, list);
  const pick = (name: string) => {
    closeToolbarMenu();
    sendToSession(session.id, `/${name} `);
  };
  const renderList = () => {
    const query = search.value.trim().toLowerCase();
    list.replaceChildren();
    list.appendChild(menuItem("⚡ Manage Central Skills…", false, () => {
      closeToolbarMenu();
      void openSkillsModal();
    }, "Ctrl+Shift+S (~/.agentyard/skills)"));
    const matches = commands.filter(c => !query || c.name.toLowerCase().includes(query) || c.description.toLowerCase().includes(query));
    for (const command of matches) {
      const badge = command.source !== "built-in" ? `[${command.source}] ` : "";
      list.appendChild(menuItem(`/${command.name}`, false, () => pick(command.name), `${badge}${command.description}`));
    }
    if (matches.length === 0) list.appendChild(menuHeading("No matching command"));
  };
  search.addEventListener("input", renderList);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const query = search.value.trim().toLowerCase();
    const first = commands.find(c => !query || c.name.toLowerCase().includes(query) || c.description.toLowerCase().includes(query));
    if (first) pick(first.name);
  });
  renderList();
  if (showToolbarMenu(button, menu)) search.focus();
}

// "🧩" Skillify & Level 6 menu: pastes a prompt asking the coding agent to turn the session's workflow into a SKILL.md,
// or runs a Level 6 A/B raw baseline / wildcard test
let pendingSplitForkFromLeaf: number | null = null;
let pendingSplitForkOriginalSession: string | null = null;

function forkAndSplitRight(sessionId: string, leafId?: number) {
  const targetLeaf = leafId ?? paneOfSession(paneState, sessionId) ?? paneState.focused;
  pendingSplitForkFromLeaf = targetLeaf;
  pendingSplitForkOriginalSession = sessionId;
  window.agentyard.send("fork-session", sessionId);
}

function openSkillifyMenu(button: HTMLElement, leafId: number) {
  const session = paneClaudeSession(leafId);
  if (!session) return;
  const agent = session.config.codingAgent;
  const projectTarget = skillifyTargetDir(agent, "project");
  const userTarget = skillifyTargetDir(agent, "user");
  const centralTarget = skillifyTargetDir(agent, "central");
  const menu = document.createElement("div");
  menu.appendChild(menuHeading("Level 2: Skillify session workflow"));
  menu.appendChild(menuItem(
    "Save to Central Store (All Agents)",
    false,
    () => sendToSession(session.id, buildSkillifyPrompt(agent, "central")),
    `${centralTarget}/<name>/SKILL.md`,
  ));
  menu.appendChild(menuItem(
    "Save as Project Skill",
    false,
    () => sendToSession(session.id, buildSkillifyPrompt(agent, "project")),
    `${projectTarget}/<name>/SKILL.md`,
  ));
  menu.appendChild(menuItem(
    "Save as Global Skill",
    false,
    () => sendToSession(session.id, buildSkillifyPrompt(agent, "user")),
    `${userTarget}/<name>/SKILL.md`,
  ));
  if (agent === "antigravity") {
    menu.appendChild(menuItem(
      "Run /learn command",
      false,
      () => sendToSession(session.id, "/learn "),
      "Capture reusable skills or rules",
    ));
  }
  menu.appendChild(menuHeading("Level 6: Raw Model & Creative Freedom"));
  if (canFork(session.config) && canSplit(paneState)) {
    menu.appendChild(menuItem(
      "Fork & Split Right (A/B Compare)",
      false,
      () => forkAndSplitRight(session.id, leafId),
      "Clone session side-by-side to compare with/without skills",
    ));
  }
  menu.appendChild(menuItem(
    "Insert Raw Baseline Directive",
    false,
    () => sendToSession(session.id, buildLevel6Prompt("raw")),
    "Ignore custom rules/skills for this turn",
  ));
  menu.appendChild(menuItem(
    "Insert /wildcard Directive",
    false,
    () => sendToSession(session.id, buildLevel6Prompt("wildcard")),
    "Step outside fixed templates for unconventional ideas",
  ));
  menu.appendChild(menuHeading("Central Store"));
  menu.appendChild(menuItem(
    "Manage Central Skills…",
    false,
    () => { void openSkillsModal(); },
    "Ctrl+Shift+S",
  ));
  showToolbarMenu(button, menu);
}

// "+" dropdown, fixed to the viewport so the pane's overflow does not clip it
let attachMenu: HTMLElement | null = null;

function closeAttachMenu() {
  attachMenu?.remove();
  attachMenu = null;
  document.removeEventListener("mousedown", onAttachMenuOutside, true);
  document.removeEventListener("keydown", onAttachMenuKey, true);
  window.removeEventListener("blur", closeAttachMenu);
  window.removeEventListener("resize", closeAttachMenu);
}

function onAttachMenuOutside(e: MouseEvent) {
  const target = e.target as Node;
  if (attachMenu?.contains(target) || (target as HTMLElement).closest?.('.pane-action[data-action="attach"]')) return;
  closeAttachMenu();
}

function onAttachMenuKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  closeAttachMenu();
}

function openAttachMenu(button: HTMLElement, leafId: number) {
  const wasOpenHere = attachMenu?.dataset.leafId === String(leafId);
  closeAttachMenu();
  if (wasOpenHere || !paneClaudeSession(leafId)) return;

  const menu = document.createElement("div");
  menu.className = "attach-menu";
  menu.dataset.leafId = String(leafId);
  const items: Array<[string, () => void]> = [
    ["Attach file…", () => attachFilesToPane(leafId)],
    ["Paste image from clipboard", () => pasteClipboardImageToPane(leafId)],
  ];
  for (const [label, run] of items) {
    const item = document.createElement("button");
    item.className = "session-menu-item";
    item.textContent = label;
    item.addEventListener("click", () => {
      closeAttachMenu();
      run();
    });
    menu.appendChild(item);
  }
  document.body.appendChild(menu);
  attachMenu = menu;

  const rect = button.getBoundingClientRect();
  const left = Math.min(rect.left, window.innerWidth - menu.offsetWidth - 4);
  menu.style.left = `${Math.max(4, left)}px`;
  // The "+" sits in the pane's bottom toolbar: open upward when there is no room below
  const below = rect.bottom + 2;
  menu.style.top = `${below + menu.offsetHeight > window.innerHeight ? Math.max(4, rect.top - menu.offsetHeight - 2) : below}px`;
  document.addEventListener("mousedown", onAttachMenuOutside, true);
  document.addEventListener("keydown", onAttachMenuKey, true);
  window.addEventListener("blur", closeAttachMenu);
  window.addEventListener("resize", closeAttachMenu);
}

// OS file drops: highlight the whole pane, insert the files' paths into its session
function onFileDragOver(e: DragEvent, pane: HTMLElement, leafId: number) {
  e.preventDefault();
  if (!paneClaudeSession(leafId)) {
    e.dataTransfer!.dropEffect = "none";
    pane.classList.remove("drop-target");
    return;
  }
  e.dataTransfer!.dropEffect = "copy";
  showDropPreview(pane, "center");
}

function droppedFilePath(file: File): string {
  try {
    const filePath = window.agentyard.getPathForFile(file);
    if (filePath) return filePath;
  } catch (error) {
    console.error(`getPathForFile failed for ${file.name}:`, error);
  }
  return (file as File & {path?: string}).path ?? "";
}

function onFileDrop(e: DragEvent, leafId: number) {
  e.preventDefault();
  clearDropMarkers();
  if (!paneClaudeSession(leafId)) {
    showToast("No running Claude session in this pane to attach files to", "warning");
    return;
  }
  focusPaneAt(leafId);
  const files = Array.from(e.dataTransfer?.files ?? []);
  const paths = files.map(droppedFilePath).filter(p => p !== "");
  if (paths.length < files.length) showToast("Some dropped items have no file path and were skipped", "warning");
  if (paths.length > 0) insertPathsIntoPane(leafId, paths);
}

function paneTotal(): number {
  return leaves(paneState.root).length;
}

// Splitter bars from splitterSpecs plus, in the linked 2×2 shape, a move handle where they cross
const SPLITTER_CLASSES = {x: "splitter-x", y: "splitter-y", xy: "splitter-xy"};

interface SplitDrag {
  path: string;
  start: number; // extent of the split along its axis, as fractions of the pane area
  size: number;
}

function buildSplitters(grid: HTMLElement) {
  grid.querySelectorAll(".pane-splitter").forEach(splitter => splitter.remove());
  for (const spec of splitterSpecs(paneState.root)) {
    const drag = {path: spec.path, start: spec.start, size: spec.size};
    const splitter = createSplitter(spec.axis, spec.axis === "x" ? {x: drag} : {y: drag});
    splitter.dataset.path = spec.path;
    grid.appendChild(splitter);
  }
  const cross = crossHandle(paneState);
  if (cross) {
    // The cross moves the root split and the (linked) child splits, all spanning the full area
    const handle = createSplitter("xy", {x: {path: cross.xPath, start: 0, size: 1}, y: {path: cross.yPath, start: 0, size: 1}});
    handle.textContent = "✥";
    grid.appendChild(handle);
  }
}

function createSplitter(kind: "x" | "y" | "xy", drags: {x?: SplitDrag; y?: SplitDrag}): HTMLElement {
  const splitter = document.createElement("div");
  splitter.className = `pane-splitter ${SPLITTER_CLASSES[kind]}`;
  splitter.title = "Drag to resize, double-click to reset";
  splitter.addEventListener("mousedown", (e) => startSplitDrag(e, splitter, drags));
  splitter.addEventListener("dblclick", () => {
    let next = paneState;
    if (drags.x) next = setRatio(next, drags.x.path, 0.5);
    if (drags.y) next = setRatio(next, drags.y.path, 0.5);
    commitPanes(next);
  });
  return splitter;
}

let splitRefitFrame = 0;

function scheduleRefit() {
  if (splitRefitFrame) return;
  splitRefitFrame = requestAnimationFrame(() => {
    splitRefitFrame = 0;
    window.dispatchEvent(new Event("resize"));
  });
}

function startSplitDrag(e: MouseEvent, splitter: HTMLElement, drags: {x?: SplitDrag; y?: SplitDrag}) {
  if (e.button !== 0) return; // only the primary button resizes
  const grid = document.getElementById("pane-grid");
  if (!grid) return;
  e.preventDefault();
  const rect = grid.getBoundingClientRect();
  splitter.classList.add("dragging");
  document.body.style.cursor = getComputedStyle(splitter).cursor;
  document.body.style.userSelect = "none";

  const onMove = (ev: MouseEvent) => {
    let next = paneState;
    if (drags.x) next = setRatio(next, drags.x.path, ((ev.clientX - rect.left) / rect.width - drags.x.start) / drags.x.size);
    if (drags.y) next = setRatio(next, drags.y.path, ((ev.clientY - rect.top) / rect.height - drags.y.start) / drags.y.size);
    paneState = next;
    applySplits(grid);
    scheduleRefit();
  };
  const onUp = () => {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
    splitter.classList.remove("dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    savePaneState();
    scheduleRefit();
  };
  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", onUp);
}

const pct = (fraction: number) => `${fraction * 100}%`;

// Panes are placed absolutely; inner edges give up 1px so a divider line shows between them
function applySplits(grid: HTMLElement) {
  for (const {id, rect} of paneRects(paneState.root)) {
    const pane = paneElements.get(id);
    if (!pane) continue;
    const rightGap = rect.left + rect.width < 0.9999 ? 1 : 0;
    const bottomGap = rect.top + rect.height < 0.9999 ? 1 : 0;
    pane.style.left = pct(rect.left);
    pane.style.top = pct(rect.top);
    pane.style.width = `calc(${pct(rect.width)} - ${rightGap}px)`;
    pane.style.height = `calc(${pct(rect.height)} - ${bottomGap}px)`;
  }
  const specs = new Map(splitterSpecs(paneState.root).map(spec => [spec.path, spec]));
  grid.querySelectorAll<HTMLElement>(".pane-splitter:not(.splitter-xy)").forEach(splitter => {
    const spec = specs.get(splitter.dataset.path ?? "");
    if (!spec) return;
    if (spec.axis === "x") {
      splitter.style.left = pct(spec.pos);
      splitter.style.top = pct(spec.from);
      splitter.style.height = pct(spec.to - spec.from);
    } else {
      splitter.style.top = pct(spec.pos);
      splitter.style.left = pct(spec.from);
      splitter.style.width = pct(spec.to - spec.from);
    }
  });
  const cross = crossHandle(paneState);
  const handle = grid.querySelector<HTMLElement>(".splitter-xy");
  if (cross && handle) {
    handle.style.left = pct(cross.x);
    handle.style.top = pct(cross.y);
  }
}

function applyPaneFocus() {
  paneElements.forEach((pane, id) => pane.classList.toggle("focused", id === paneState.focused));
}

// Sync the pane DOM with paneState; terminals are reparented, never recreated
function renderPanes() {
  const container = document.getElementById("session-container");
  const grid = document.getElementById("pane-grid");
  if (!container || !grid) return;
  const shown = new Set(visibleSessions(paneState));
  const treeLeaves = leaves(paneState.root);
  const leafIds = new Set(treeLeaves.map(l => l.id));

  // The modal's session got a pane, or it was closed or deleted
  if (sessionModalId && (shown.has(sessionModalId) || !sessions.get(sessionModalId)?.element)) {
    dismissSessionModal();
  }

  // Hidden terminals wait outside the grid; panes that left the tree hand theirs back first
  sessions.forEach((session, id) => {
    if (!session.element || shown.has(id) || id === sessionModalId) return;
    session.element.classList.remove("active");
    if (session.element.parentElement !== container) container.appendChild(session.element);
  });
  paneElements.forEach((pane, id) => {
    if (leafIds.has(id)) return;
    pane.querySelectorAll(".session-wrapper").forEach(el => container.appendChild(el));
    pane.remove();
    paneElements.delete(id);
  });

  for (const leafNode of treeLeaves) {
    let pane = paneElements.get(leafNode.id);
    if (!pane) {
      pane = createPaneElement(leafNode.id);
      paneElements.set(leafNode.id, pane);
      grid.appendChild(pane);
    }
    const session = leafNode.session ? sessions.get(leafNode.session) : undefined;
    const element = session?.element;
    if (element) {
      const moved = element.parentElement !== pane;
      if (moved) pane.appendChild(element);
      element.classList.add("active");
      // First time on screen: open now so xterm measures a real cell size
      if (session?.terminal && !session.terminal.element) session.terminal.open(element);
      else if (moved && session?.terminal) resyncViewport(session.terminal);
    }
    const header = pane.querySelector(".pane-header") as HTMLElement;
    header.draggable = treeLeaves.length > 1;
    header.title = treeLeaves.length > 1 ? "Drag onto another pane: center swaps, edges move it there" : "";
    renderPaneBreadcrumb(pane, leafNode.id, session);
    renderPanePin(pane, leafNode);
    renderPanePrompt(pane, session?.id);
    renderPaneToolbar(pane, leafNode.id, !!element);
    const placeholder = pane.querySelector(".pane-placeholder") as HTMLElement;
    placeholder.classList.toggle("hidden", !!element);
    placeholder.classList.toggle("reopen", !element && !!session);
    placeholder.textContent = !element && session ? `${session.name} — click to open` : "Drop a tab here";
  }

  renderSideShells(shown);
  grid.classList.toggle("multi", treeLeaves.length > 1);
  buildSplitters(grid);
  applySplits(grid);
  applyPaneFocus();
  const template = templateOf(paneState.root);
  document.querySelectorAll<HTMLElement>(".layout-btn[data-layout]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.layout === template);
  });
  renderSplitLinkToggle();
  refreshPaneBreadcrumbs();
}

// 2×2 shape only: linked = both child splits move together, free = each on its own
function renderSplitLinkToggle() {
  const toggle = document.getElementById("split-link-toggle");
  if (!toggle) return;
  toggle.classList.toggle("hidden", !is2x2(paneState.root));
  toggle.classList.toggle("active", paneState.linkedSplits);
  toggle.title = paneState.linkedSplits
    ? "Linked splits: rows resize together (click for free)"
    : "Free splits: each row resizes on its own (click to link)";
}

function toggleLinkedSplits() {
  commitPanes(setLinkedSplits(paneState, !paneState.linkedSplits));
}

function refitVisibleTerminals() {
  const visible = visibleSessions(paneState);
  for (const id of sessionModalId ? [...visible, sessionModalId] : visible) {
    const session = sessions.get(id);
    if (!session?.fitAddon || !session.element?.isConnected) continue;
    const proposedDimensions = session.fitAddon.proposeDimensions();
    if (proposedDimensions) {
      session.fitAddon.fit();
      window.agentyard.send("session-resize", id, proposedDimensions.cols, proposedDimensions.rows);
    }
  }
  refitSideShells();
}

function commitPanes(next: PaneState) {
  paneState = next;
  savePaneState();
  renderPanes();
  // Triggers refitVisibleTerminals (and keeps other resize listeners in step)
  window.dispatchEvent(new Event("resize"));
}

function clearActiveSession() {
  activeSessionId = null;
  closeDirPicker();
  window.agentyard.send("session-viewed", null);
  const mcpSection = document.getElementById("mcp-section");
  if (mcpSection) {
    mcpSection.style.display = "none";
  }
  void refreshCentralSkills();
  renderSidebarJobs();
}

// activeSessionId follows the focused pane; force re-runs the activation (e.g. a tab click)
function syncActiveSession(force: boolean) {
  const focusedId = focusedSession(paneState);
  const session = focusedId ? sessions.get(focusedId) : undefined;
  const liveId = session?.terminal ? focusedId : null;
  if (!force && liveId === activeSessionId) return;

  sessions.forEach((_s, id) => {
    document.getElementById(`tab-${id}`)?.classList.toggle("active", id === liveId);
    document.getElementById(`sidebar-${id}`)?.classList.toggle("active", id === liveId);
  });

  if (!liveId || !session || !session.terminal) {
    clearActiveSession();
    return;
  }

  activeSessionId = liveId;
  closeDirPicker();
  refreshPaneBreadcrumbs();
  void refreshCentralSkills();
  renderSidebarJobs();

  // Show MCP section when a session is active
  const mcpSection = document.getElementById("mcp-section");
  if (mcpSection) {
    mcpSection.style.display = "block";
  }

  // Clear MCP servers from previous session and re-render
  mcpServers = [];
  renderMcpServers();

  // Load MCP servers for this session
  loadMcpServers();

  // Clear unread and activity status when switching to this session
  // Tell main which session is being viewed (any agent, so a stale Claude id is replaced)
  window.agentyard.send("session-viewed", liveId);
  if (hasHookStatus(session.config)) {
    applyTabStatus(liveId);
  } else {
    clearUnreadStatus(liveId);
    clearActivityStatus(liveId);
  }

  session.terminal.focus();
}

// Focus-only change: no DOM moves, so no refit
function focusPaneAt(leafId: number) {
  if (leafId === paneState.focused) return;
  paneState = focusPane(paneState, leafId);
  savePaneState();
  applyPaneFocus();
  syncActiveSession(false);
}

function swapPanesAt(from: number, to: number) {
  if (!Number.isInteger(from) || from === to) return;
  commitPanes(swapPanes(paneState, from, to));
  syncActiveSession(true);
}

function movePaneAt(from: number, to: number, side: Side) {
  if (!Number.isInteger(from) || from === to) return;
  commitPanes(movePane(paneState, from, to, side));
  syncActiveSession(true);
}

// Split a pane; the new half gets the dropped session (or stays empty) and focus
function splitPaneWith(leafId: number, side: Side, sessionId: string | null) {
  if (sessionId) {
    const session = sessions.get(sessionId);
    if (!session || !session.element || !session.terminal) return;
  }
  const next = splitPane(paneState, leafId, side, sessionId);
  if (!next) {
    warnPaneLimit();
    return;
  }
  if (next === paneState) return; // the pane's own session dropped on its edge
  commitPanes(next);
  syncActiveSession(true);
}

// Pinned pane: a newly opened session never lands on it
function renderPanePin(pane: HTMLElement, leafNode: LeafNode) {
  const pinned = leafNode.pinned === true;
  pane.classList.toggle("pinned", pinned);
  const button = pane.querySelector<HTMLButtonElement>('.pane-action[data-action="pin"]');
  if (!button) return;
  button.classList.toggle("active", pinned);
  button.disabled = !pinned && leafNode.session === null;
  button.title = pinned ? "Unpin pane" : "Pin pane: newly opened sessions will not replace it";
}

function togglePinAt(leafId: number) {
  commitPanes(togglePanePin(paneState, leafId));
}

function warnAllPinned() {
  showToast("Every pane is pinned. Unpin one, or drag the tab onto a pane edge to split.", "warning");
}

// Header ×: the pane goes away, its session (if any) just becomes hidden
function closePaneAt(leafId: number) {
  if (paneTotal() < 2) return;
  commitPanes(closePane(paneState, leafId));
  syncActiveSession(false);
}

// Placeholder of a session whose PTY is gone (e.g. after a restart): reopen it into this pane
// A placeholder click reopens like a tab click; a background reopen (workspace switch, startup)
// keeps the focus where it is
function reopenPaneSession(leafId: number, background = false) {
  const id = paneSession(paneState, leafId);
  const session = id ? sessions.get(id) : undefined;
  if (!id || !session || session.element) return;
  if (!background) {
    handleSessionClick(id);
    return;
  }
  if (runtime[id]?.externallyOpen) {
    showToast("This conversation is open elsewhere (VSCode/terminal). Close it there first.", "warning");
    return;
  }
  if (!session.hasActivePty) requestReopen(id, workspaceState.activeId);
}

function dropSessionOnPane(leafId: number, sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session || !session.element || !session.terminal) return;
  if (!canAssign(paneState, leafId, sessionId)) {
    showToast("This pane is pinned. Unpin it first, or drop onto its edge to split.", "warning");
    return;
  }
  commitPanes(assignSession(paneState, leafId, sessionId));
  syncActiveSession(true);
}

// Closed or deleted session (its tab is already gone); its pane stays, empty. A closed session
// keeps its workspace, a deleted one is forgotten.
function dropSessionFromPanes(sessionId: string, deleted = false) {
  const closed = removeSessionFromWorkspaces(currentWorkspaces(), sessionId, openTabIds());
  commitWorkspaces(deleted ? forgetSession(closed, sessionId) : closed);
  syncActiveSession(false);
}

function tabDropTarget(tabsContainer: HTMLElement, x: number): {tab: HTMLElement; after: boolean} | null {
  const tabs = Array.from(tabsContainer.querySelectorAll<HTMLElement>(".tab"));
  for (const tab of tabs) {
    const rect = tab.getBoundingClientRect();
    if (x < rect.left + rect.width / 2) return {tab, after: false};
  }
  const last = tabs[tabs.length - 1];
  return last ? {tab: last, after: true} : null;
}

function reorderTab(sessionId: string, target: {tab: HTMLElement; after: boolean}) {
  const dragged = document.getElementById(`tab-${sessionId}`);
  const targetId = target.tab.dataset.sessionId;
  if (!dragged || !targetId || targetId === sessionId) return;
  if (target.after) target.tab.after(dragged);
  else target.tab.before(dragged);
  paneState = {...paneState, tabOrder: moveTab(paneState.tabOrder, sessionId, targetId, target.after)};
  savePaneState();
}

(function initPanes() {
  const tabsContainer = document.getElementById("tabs");
  if (tabsContainer) {
    tabsContainer.addEventListener("dragover", (e) => {
      if (!isSessionDrag(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "move";
      const target = tabDropTarget(tabsContainer, e.clientX);
      clearDropMarkers();
      target?.tab.classList.add(target.after ? "drop-after" : "drop-before");
    });
    tabsContainer.addEventListener("dragleave", (e) => {
      if (!tabsContainer.contains(e.relatedTarget as Node | null)) clearDropMarkers();
    });
    tabsContainer.addEventListener("drop", (e) => {
      if (!isSessionDrag(e)) return;
      e.preventDefault();
      const target = tabDropTarget(tabsContainer, e.clientX);
      clearDropMarkers();
      const sessionId = e.dataTransfer!.getData(SESSION_DRAG_MIME);
      if (sessionId && target) reorderTab(sessionId, target);
    });
    // Mouse wheel scrolls the tab row horizontally so tabs pushed off the right edge stay reachable
    tabsContainer.addEventListener("wheel", (e) => {
      if (tabsContainer.scrollWidth <= tabsContainer.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (delta === 0) return;
      e.preventDefault();
      tabsContainer.scrollLeft += delta;
    }, {passive: false});
  }

  document.getElementById("workspace-add")?.addEventListener("click", createWorkspace);
  document.getElementById("workspace-filter")?.addEventListener("click", () => {
    commitWorkspaces(setSidebarFilter(currentWorkspaces(), !workspaceState.sidebarFilter));
  });
  renderWorkspaceBar();
  document.getElementById("split-link-toggle")?.addEventListener("click", toggleLinkedSplits);
  document.querySelectorAll<HTMLButtonElement>(".layout-btn[data-layout]").forEach(btn => {
    btn.addEventListener("click", () => {
      const layout = btn.dataset.layout as LayoutKind;
      // The active template is a no-op: no ratio reset or leaf renumbering
      if (!LAYOUTS.includes(layout) || templateOf(paneState.root) === layout) return;
      commitPanes(applyTemplate(paneState, layout));
      syncActiveSession(false);
    });
  });

  // A file dropped anywhere else must not make the window navigate to it
  document.addEventListener("dragover", (e) => {
    if (isFileDrag(e) && !e.defaultPrevented) {
      e.preventDefault();
      e.dataTransfer!.dropEffect = "none";
    }
  });
  document.addEventListener("drop", (e) => {
    if (isFileDrag(e)) e.preventDefault();
  });

  window.addEventListener("resize", refitVisibleTerminals);
  renderPanes();
})();

function switchToSession(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session || !session.element || !session.terminal || !session.fitAddon) return;
  enterSessionWorkspace(sessionId);
  const next = showSession(paneState, sessionId);
  if (paneOfSession(next, sessionId) === null) {
    openSessionModal(sessionId);
    return;
  }
  commitPanes(next);
  syncActiveSession(true);
  stickyPrompts.get(sessionId)?.refreshPrompts();
}

// Every pane is pinned: the session's live terminal opens in a modal instead of a pane
function openSessionModal(sessionId: string) {
  const session = sessions.get(sessionId);
  const overlay = document.getElementById("session-modal");
  const body = document.getElementById("session-modal-body");
  if (!session?.element || !session.terminal || !overlay || !body) return;
  if (sessionModalId !== sessionId) closeSessionModal();
  sessionModalId = sessionId;
  const title = document.getElementById("session-modal-title");
  if (title) title.textContent = session.name;
  // Visible before term.open(), so xterm measures a real cell size
  overlay.classList.remove("hidden");
  const moved = session.element.parentElement !== body;
  if (moved) body.appendChild(session.element);
  session.element.classList.add("active");
  if (!session.terminal.element) session.terminal.open(session.element);
  else if (moved) resyncViewport(session.terminal);
  window.dispatchEvent(new Event("resize"));

  window.agentyard.send("session-viewed", sessionId);
  if (hasHookStatus(session.config)) {
    applyTabStatus(sessionId);
  } else {
    clearUnreadStatus(sessionId);
    clearActivityStatus(sessionId);
  }
  session.terminal.focus();
  stickyPrompts.get(sessionId)?.refreshPrompts();
}

// The terminal itself goes back on the next renderPanes
function dismissSessionModal() {
  sessionModalId = null;
  document.getElementById("session-modal")?.classList.add("hidden");
  window.agentyard.send("session-viewed", activeSessionId);
}

function closeSessionModal() {
  if (sessionModalId === null) return;
  dismissSessionModal();
  renderPanes();
  if (activeSessionId) sessions.get(activeSessionId)?.terminal?.focus();
}

document.getElementById("session-modal-close")?.addEventListener("click", closeSessionModal);
// mousedown, not click: a text selection released outside the terminal also clicks the overlay.
// Escape stays with the terminal, where agents use it.
document.getElementById("session-modal")?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) closeSessionModal();
});

function closeSession(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  // Remove terminal UI
  if (session.element) {
    session.element.remove();
  }
  if (session.terminal) {
    session.terminal.dispose();
  }
  disposeTerminalFind(sessionId);

  // Remove tab
  document.getElementById(`tab-${sessionId}`)?.remove();
  disposeSideShell(sessionId);

  // Update session state
  session.terminal = null;
  session.fitAddon = null;
  session.element = null;
  session.hasActivePty = false;

  // Update UI indicator
  updateSessionState(sessionId, false);

  // Close PTY in main process
  window.agentyard.send("close-session", sessionId);

  dropSessionFromPanes(sessionId);
}

function deleteSession(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  // Confirm deletion with different message based on session type
  const isWorktree = session.config.sessionType === SessionType.WORKTREE;
  const isLocalClaude = session.config.sessionType === SessionType.LOCAL && session.config.codingAgent === "claude";
  const message = isWorktree
    ? `Delete ${session.name}? This will remove the git worktree.`
    : isLocalClaude
      ? `Remove ${session.name} from Agentyard? The conversation file is kept.`
      : `Delete ${session.name}? This will remove the session.`;

  if (!confirm(message)) {
    return;
  }

  // Remove from UI
  if (session.element) {
    session.element.remove();
  }
  if (session.terminal) {
    session.terminal.dispose();
  }
  disposeTerminalFind(sessionId);
  document.getElementById(`tab-${sessionId}`)?.remove();
  document.getElementById(`sidebar-${sessionId}`)?.remove();
  disposeSideShell(sessionId);

  // Remove from sessions map
  sessions.delete(sessionId);

  // Delete in main process (handles worktree removal)
  window.agentyard.send("delete-session", sessionId);

  dropSessionFromPanes(sessionId, true);
}

function showApplyToProjectDialog(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session) return;

  const modal = document.getElementById("apply-to-project-modal");
  const branchName = document.getElementById("apply-branch-name");
  const parentBranch = document.getElementById("apply-parent-branch");

  if (branchName && session.config.branchName) {
    branchName.textContent = session.config.branchName;
  }
  if (parentBranch && session.config.parentBranch) {
    parentBranch.textContent = session.config.parentBranch;
  }

  // Store session ID for later use in confirm handler
  modal?.setAttribute("data-session-id", sessionId);

  modal?.classList.remove("hidden");
}

// Handle session output
window.agentyard.on("session-output", (sessionId: string, data: string) => {
  const session = sessions.get(sessionId);
  if (session && session.terminal) {
    // Filter out [3J (clear scrollback) to prevent viewport resets during interactive menus
    // Keep [2J (clear screen) which is needed for the menu redraw
    const filteredData = data.replace(/\x1b\[3J/g, '');

    session.terminal.write(filteredData);
    if (hasHookStatus(session.config)) scheduleModeRead(sessionId);

    // Only mark as unread/activity if this is not the active session
    if (!hasHookStatus(session.config) && !isShownInPane(sessionId) && session.hasActivePty) {
      // Show activity spinner while output is coming in
      markSessionActivity(sessionId);

      // Check if Claude session is ready for input
      if (isClaudeSessionReady(filteredData)) {
        // Clear activity timer and set unread
        const existingTimer = activityTimers.get(sessionId);
        if (existingTimer) {
          clearTimeout(existingTimer);
          activityTimers.delete(sessionId);
        }

        const tab = document.getElementById(`tab-${sessionId}`);
        if (tab) {
          tab.classList.remove("activity");
          tab.classList.add("unread");
        }
      }
    }
  }
});

// Handle hook-based status updates from main
window.agentyard.on("session-status", (sessionId: string, status: SessionStatus) => {
  const session = sessions.get(sessionId);
  if (!session) return;
  const previous = session.status;
  session.status = status;
  session.meta = { ...session.meta, status };
  try {
    if (needsWaitingNotice(previous, status, {windowFocused: document.hasFocus(), shownInPane: isShownInPane(sessionId)})) {
      notifyWaiting(sessionId);
    }
  } catch (error) {
    console.error(`Showing the waiting notice of session ${sessionId} failed:`, error);
  }
  if (hasHookStatus(session.config)) void refreshSessionModel(sessionId);
  refreshSessionIndicator(sessionId);
  applyTabStatus(sessionId);
  renderSidebar();
  renderWorkspaceBar();
});

// A click on a desktop waiting notification (main brought the window forward)
window.agentyard.on("focus-session", (sessionId: string) => {
  handleSessionClick(sessionId);
});

// A hook event may follow a new prompt in the transcript: refresh that session's pane prompt line
window.agentyard.on("session-prompts-changed", (sessionId: string) => {
  const sticky = stickyPrompts.get(sessionId);
  if (!sticky) return;
  if (sessions.get(sessionId)?.terminal !== sticky.term) {
    stickyPrompts.delete(sessionId); // terminal was disposed or recreated
    return;
  }
  sticky.refreshPrompts();
});

// Handle session created
window.agentyard.on("session-created", (sessionId: string, persistedSession: any) => {
  const splitFromLeaf = pendingSplitForkFromLeaf;
  const splitOriginalSession = pendingSplitForkOriginalSession;
  pendingSplitForkFromLeaf = null;
  pendingSplitForkOriginalSession = null;

  const session = addSession(persistedSession, true);
  activateSession(sessionId);

  if (splitFromLeaf !== null && splitOriginalSession && sessions.has(splitOriginalSession) && canSplit(paneState)) {
    // Keep original session in splitFromLeaf and place the newly created fork on its right
    commitPanes(assignSession(paneState, splitFromLeaf, splitOriginalSession));
    splitPaneWith(splitFromLeaf, "right", sessionId);
  }

  // Reset button state and close modal
  const createBtn = document.getElementById("create-session") as HTMLButtonElement;
  const modal = document.getElementById("config-modal");
  const parentBranchSelect = document.getElementById("parent-branch") as HTMLSelectElement;
  const branchNameInput = document.getElementById("branch-name") as HTMLInputElement;
  const setupCommandsTextarea = document.getElementById("setup-commands") as HTMLTextAreaElement;

  resetCreateButton();

  modal?.classList.add("hidden");

  // Reset form
  selectedDirectory = "";
  parentBranchSelect.innerHTML = '<option value="">Loading branches...</option>';
  if (branchNameInput) {
    branchNameInput.value = "";
  }
  if (setupCommandsTextarea) {
    setupCommandsTextarea.value = "";
  }

  // Reset validation state
  const branchNameError = document.getElementById("branch-name-error");
  const branchNameHelp = document.getElementById("branch-name-help");
  branchNameError?.classList.add("hidden");
  branchNameHelp?.classList.remove("hidden");
  existingBranches = [];
});

// Handle session reopened
window.agentyard.on("session-reopened", (sessionId: string) => {
  activateSession(sessionId);
});

// Handle session deleted
window.agentyard.on("session-deleted", (sessionId: string) => {
  const session = sessions.get(sessionId);
  if (session) {
    if (session.element) session.element.remove();
    if (session.terminal) session.terminal.dispose();
    disposeTerminalFind(sessionId);
    document.getElementById(`tab-${sessionId}`)?.remove();
    document.getElementById(`sidebar-${sessionId}`)?.remove();
    disposeSideShell(sessionId);
    closeWaitingNotice(sessionId);
    sessions.delete(sessionId);
    sessionModes.delete(sessionId);
    sessionModels.delete(sessionId);
    renderSidebar();
    if (dirPickerSessionId === sessionId) closeDirPicker();
    dropSessionFromPanes(sessionId, true);
  }
});

// Load persisted sessions on startup
window.agentyard.on("load-persisted-sessions", (persistedSessions: PersistedSession[]) => {
  persistedSessions.forEach(ps => {
    addSession(ps, false, false);
  });
  renderSidebar();
  // Panes saved for sessions that no longer exist become empty
  workspaceState = pruneWorkspaces(currentWorkspaces(), new Set(sessions.keys()));
  paneState = activeWorkspace(workspaceState).panes;
  savePaneState();
  renderPanes();
  renderWorkspaceBar();
  reopenVisibleSessions();
  void reportAgyPluginStatus();
});

// Antigravity status dots need the agentyard-status plugin; say once per start when it is missing
async function reportAgyPluginStatus() {
  try {
    const result = await window.agentyard.invoke("agy-plugin-status") as {ok: boolean; reason?: string; message?: string};
    if (result.ok) return;
    showToast(result.reason === "disabled"
      ? 'Antigravity status dots are off: run "agy plugin enable agentyard-status"'
      : result.message ?? "Setting up the Antigravity status plugin failed", "warning");
  } catch (error) {
    console.error("agy-plugin-status failed:", error);
  }
}

// At startup (and on a workspace's first visit) the panes show their saved sessions without a PTY:
// reopen them instead of waiting for a click. Background tabs stay closed. Main refuses a
// conversation open elsewhere (VSCode/terminal). Only the focused pane's session takes the focus.
function reopenVisibleSessions() {
  for (const leafId of paneElements.keys()) reopenPaneSession(leafId, true);
}

window.agentyard.on("projects-updated", (updated: Project[]) => {
  projects = updated;
  renderSidebar();
});

window.agentyard.on("sessions-updated", (updated: PersistedSession[], updatedRuntime: Record<string, SessionRuntime>) => {
  runtime = updatedRuntime ?? {};
  for (const ps of updated) {
    const existing = sessions.get(ps.id);
    if (!existing) {
      addSession(ps, false, false);
      continue;
    }
    existing.meta = ps;
    existing.name = ps.name;
    existing.config = ps.config;
    if (ps.status !== undefined && !existing.hasActivePty) existing.status = ps.status;
    const tabName = document.getElementById(`tab-${ps.id}`)?.querySelector(".tab-name");
    if (tabName) {
      tabName.textContent = ps.name;
      tabName.setAttribute("title", ps.name);
    }
  }
  renderSidebar();
  renderPanes(); // placeholder names and pane breadcrumbs
});

window.agentyard.on("sync-warnings", (warnings: string[]) => {
  syncWarnings = warnings ?? [];
  renderSidebar();
});

// Modal handling
const modal = document.getElementById("config-modal");
const projectSelect = document.getElementById("session-project") as HTMLSelectElement;
const directorySelect = document.getElementById("session-directory") as HTMLSelectElement;
const createProjectFirstLink = document.getElementById("create-project-first") as HTMLAnchorElement;
const directorySelectGroup = document.getElementById("directory-select-group");
const parentBranchSelect = document.getElementById("parent-branch") as HTMLSelectElement;
const codingAgentSelect = document.getElementById("coding-agent") as HTMLSelectElement;
const skipPermissionsCheckbox = document.getElementById("skip-permissions") as HTMLInputElement;
const skipPermissionsGroup = skipPermissionsCheckbox?.parentElement?.parentElement;
const sessionTypeSelect = document.getElementById("session-type") as HTMLSelectElement;
const parentBranchGroup = document.getElementById("parent-branch-group");
const branchNameGroup = document.getElementById("branch-name-group");
const worktreeDescription = document.getElementById("worktree-description");
const localDescription = document.getElementById("local-description");
const cancelBtn = document.getElementById("cancel-session");
const createBtn = document.getElementById("create-session") as HTMLButtonElement;
const branchNameInput = document.getElementById("branch-name") as HTMLInputElement;
const branchNameError = document.getElementById("branch-name-error");
const branchNameHelp = document.getElementById("branch-name-help");

let selectedDirectory = "";
let existingBranches: string[] = [];

// Validate branch name
function validateBranchName(): boolean {
  const branchName = branchNameInput?.value.trim();

  if (!branchName) {
    // Empty branch name is allowed (it's optional)
    branchNameError?.classList.add("hidden");
    branchNameHelp?.classList.remove("hidden");
    return true;
  }

  // Check if branch already exists
  const branchExists = existingBranches.some(branch =>
    branch === branchName || branch === `origin/${branchName}`
  );

  if (branchExists) {
    branchNameError?.classList.remove("hidden");
    branchNameHelp?.classList.add("hidden");
    return false;
  } else {
    branchNameError?.classList.add("hidden");
    branchNameHelp?.classList.remove("hidden");
    return true;
  }
}

// Add input event listener for branch name validation
branchNameInput?.addEventListener("input", () => {
  validateBranchName();
});

function updateSkipPermissionsVisibility(agent: string) {
  const label = document.getElementById("skip-permissions-label");
  if (agent === "claude") {
    skipPermissionsGroup?.classList.remove("hidden");
    if (label) label.textContent = "Skip permissions (use --dangerously-skip-permissions)";
  } else if (agent === "gemini") {
    skipPermissionsGroup?.classList.remove("hidden");
    if (label) label.textContent = "Skip permissions (use --approval-mode=yolo)";
  } else if (agent === "antigravity") {
    skipPermissionsGroup?.classList.remove("hidden");
    if (label) label.textContent = "Skip permissions (use --dangerously-skip-permissions)";
  } else {
    skipPermissionsGroup?.classList.add("hidden");
  }
}

// Toggle skip permissions checkbox visibility and label based on coding agent
codingAgentSelect?.addEventListener("change", () => {
  updateSkipPermissionsVisibility(codingAgentSelect.value);
});

// Toggle parent branch and branch name visibility based on session type
sessionTypeSelect?.addEventListener("change", () => {
  const isWorktree = sessionTypeSelect.value === SessionType.WORKTREE;
  if (isWorktree) {
    parentBranchGroup?.classList.remove("hidden");
    branchNameGroup?.classList.remove("hidden");
    worktreeDescription?.style.setProperty("display", "block");
    localDescription?.style.setProperty("display", "none");
  } else {
    parentBranchGroup?.classList.add("hidden");
    branchNameGroup?.classList.add("hidden");
    worktreeDescription?.style.setProperty("display", "none");
    localDescription?.style.setProperty("display", "block");
  }
});

// SESSIONS "+": same dialog with the standalone project preselected
document.getElementById("new-standalone-session")?.addEventListener("click", () => {
  openNewSessionDialog(STANDALONE_PROJECT_ID).catch(error => console.error("Failed to open the new session dialog:", error));
});

async function openNewSessionDialog(projectId?: string): Promise<void> {
  modal?.classList.remove("hidden");

  // Load last used settings
  const lastSettings = await window.agentyard.invoke("get-last-settings");

  // Populate project and directory (default: first free directory)
  dialogIncludesStandalone = !!projectId && isStandaloneProject(projectId);
  await populateProjectSelect(projectId ?? lastSettings.projectId, lastSettings.parentBranch);

  // Set last used session type (default to worktree if not set).
  // The scratch folder is not a git repository, so standalone sessions start as local.
  if (projectId && isStandaloneProject(projectId)) {
    sessionTypeSelect.value = SessionType.LOCAL;
  } else if (lastSettings.sessionType) {
    sessionTypeSelect.value = lastSettings.sessionType;
  } else {
    sessionTypeSelect.value = SessionType.WORKTREE;
  }

  // Show/hide parent branch, branch name, and descriptions based on session type
  const isWorktree = sessionTypeSelect.value === SessionType.WORKTREE;
  if (isWorktree) {
    parentBranchGroup?.classList.remove("hidden");
    branchNameGroup?.classList.remove("hidden");
    worktreeDescription?.style.setProperty("display", "block");
    localDescription?.style.setProperty("display", "none");
  } else {
    parentBranchGroup?.classList.add("hidden");
    branchNameGroup?.classList.add("hidden");
    worktreeDescription?.style.setProperty("display", "none");
    localDescription?.style.setProperty("display", "block");
  }

  // Set last used coding agent
  if (lastSettings.codingAgent) {
    codingAgentSelect.value = lastSettings.codingAgent;
  }

  // Set last used skip permissions setting and visibility
  if (lastSettings.skipPermissions !== undefined) {
    skipPermissionsCheckbox.checked = lastSettings.skipPermissions;
  }

  // Set last used setup commands
  const setupCommandsTextarea = document.getElementById("setup-commands") as HTMLTextAreaElement;
  if (lastSettings.setupCommands && setupCommandsTextarea) {
    setupCommandsTextarea.value = lastSettings.setupCommands.join("\n");
  }

  // Show/hide skip permissions based on coding agent
  updateSkipPermissionsVisibility(codingAgentSelect.value);
}

// Guards against out-of-order dir-info responses
let dirInfoRequestSeq = 0;
// Occupancy per directory of the selected project; empty when unknown (get-dir-info failed)
let dirOccupancy = new Map<string, string>();

// Fill the Directory select from get-dir-info of the chosen project.
// Occupied dirs are disabled; default is the first free dir, else the first one.
async function loadDirectoryOptions(projectId: string, parentBranch?: string): Promise<void> {
  const seq = ++dirInfoRequestSeq;
  directorySelect.innerHTML = "";
  selectedDirectory = "";
  dirOccupancy = new Map();
  let infos: DirInfo[] = [];
  try {
    infos = projectId ? await window.agentyard.invoke("get-dir-info", projectId) : [];
  } catch (error) {
    console.error("Failed to load directory info:", error);
  }
  if (seq !== dirInfoRequestSeq) return;
  infos.forEach(i => dirOccupancy.set(i.dir, i.occupancy.kind));

  infos.forEach(info => {
    const option = document.createElement("option");
    option.value = info.dir;
    const inUse = info.occupancy.kind !== "free";
    option.textContent = info.name + (inUse ? " (in use)" : "");
    option.title = info.dir;
    directorySelect.appendChild(option);
  });

  const firstFree = infos.find(i => i.occupancy.kind === "free") ?? infos[0];
  if (firstFree) {
    directorySelect.value = firstFree.dir;
    selectedDirectory = firstFree.dir;
    await loadAndPopulateBranches(firstFree.dir, parentBranch);
    if (seq !== dirInfoRequestSeq) return;
  } else {
    parentBranchSelect.innerHTML = '<option value="">No git repository found</option>';
    existingBranches = [];
  }
  validateBranchName();
}

// Fill the Project select from `projects` (standalone last); shows the empty-state link when there are none.
// The built-in "Others" project is only offered when the dialog was opened from the OTHERS section,
// so the PROJECTS "+" keeps its "Create a project first" state when no real project exists.
let dialogIncludesStandalone = false;

async function populateProjectSelect(preferredId?: string, parentBranch?: string): Promise<void> {
  projectSelect.innerHTML = "";
  const ordered = [
    ...projects.filter(p => !isStandaloneProject(p)),
    ...(dialogIncludesStandalone ? projects.filter(p => isStandaloneProject(p)) : []),
  ];
  ordered.forEach(p => {
    const option = document.createElement("option");
    option.value = p.id;
    option.textContent = isStandaloneProject(p) ? `${p.name} (no project)` : p.name;
    projectSelect.appendChild(option);
  });

  const hasProjects = ordered.length > 0;
  projectSelect.classList.toggle("hidden", !hasProjects);
  createProjectFirstLink.classList.toggle("hidden", hasProjects);
  directorySelectGroup?.classList.toggle("hidden", !hasProjects);

  if (!hasProjects) {
    await loadDirectoryOptions("");
    return;
  }
  projectSelect.value = ordered.some(p => p.id === preferredId) ? (preferredId as string) : ordered[0].id;
  await loadDirectoryOptions(projectSelect.value, parentBranch);
}

projectSelect?.addEventListener("change", async () => {
  try {
    await loadDirectoryOptions(projectSelect.value);
  } catch (error) {
    console.error(`Failed to load directories for project ${projectSelect.value}:`, error);
  }
});

directorySelect?.addEventListener("change", async () => {
  selectedDirectory = directorySelect.value;
  if (selectedDirectory) {
    const seq = ++dirInfoRequestSeq;
    try {
      await loadAndPopulateBranches(selectedDirectory);
    } catch (error) {
      console.error(`Failed to load branches for ${selectedDirectory}:`, error);
      return;
    }
    if (seq !== dirInfoRequestSeq) return;
    validateBranchName();
  }
});

createProjectFirstLink?.addEventListener("click", (e) => {
  e.preventDefault();
  openProjectModal();
});

// Cancel button
cancelBtn?.addEventListener("click", () => {
  modal?.classList.add("hidden");
  selectedDirectory = "";
  parentBranchSelect.innerHTML = '<option value="">Loading branches...</option>';
  branchNameInput.value = "";
  branchNameError?.classList.add("hidden");
  branchNameHelp?.classList.remove("hidden");
  existingBranches = [];
});

// Create session button
createBtn?.addEventListener("click", () => {
  if (!selectedDirectory) {
    showToast("Please select a project and directory", "warning");
    return;
  }

  const sessionType = sessionTypeSelect.value as SessionType;

  // Validate parent branch is selected for worktree sessions
  if (sessionType === SessionType.WORKTREE && !parentBranchSelect.value) {
    showToast("Please select a parent branch for worktree session", "warning");
    return;
  }

  // Validate branch name doesn't already exist for worktree sessions
  if (sessionType === SessionType.WORKTREE && !validateBranchName()) {
    showToast("Cannot create worktree: branch already exists", "warning");
    return;
  }

  const setupCommandsTextarea = document.getElementById("setup-commands") as HTMLTextAreaElement;
  const setupCommandsText = setupCommandsTextarea?.value.trim();
  const setupCommands = setupCommandsText
    ? setupCommandsText.split("\n").filter(cmd => cmd.trim())
    : undefined;

  const branchNameInput = document.getElementById("branch-name") as HTMLInputElement;
  const branchName = branchNameInput?.value.trim() || undefined;

  const config: SessionConfig = {
    projectDir: selectedDirectory,
    sessionType,
    parentBranch: sessionType === SessionType.WORKTREE ? parentBranchSelect.value : undefined,
    branchName,
    codingAgent: codingAgentSelect.value,
    skipPermissions: ["claude", "gemini", "antigravity"].includes(codingAgentSelect.value) ? skipPermissionsCheckbox.checked : false,
    setupCommands,
  };

  // Show loading state
  if (createBtn) {
    createBtn.disabled = true;
    createBtn.innerHTML = '<span class="loading-spinner"></span> Creating...';
    createBtn.classList.add("loading");
  }

  // Save settings for next time
  // projectId travels beside the config (main strips it before persisting the session config)
  const request = {...config, projectId: projectSelect.value || undefined};
  window.agentyard.send("save-settings", request);

  // Create the session
  window.agentyard.send("create-session", request);
});

// Project modal
const projectModal = document.getElementById("project-modal");
const projectModalTitle = document.getElementById("project-modal-title");
const projectNameInput = document.getElementById("project-name") as HTMLInputElement;
const projectDirListEl = document.getElementById("project-dir-list");
const projectParentInput = document.getElementById("project-parent") as HTMLInputElement;
const projectPrefixInput = document.getElementById("project-prefix") as HTMLInputElement;
const projectScanResults = document.getElementById("project-scan-results");
const projectAddSelectedBtn = document.getElementById("project-add-selected");
const projectErrorEl = document.getElementById("project-error");
const projectSaveBtn = document.getElementById("project-save") as HTMLButtonElement;

const projectNameGroup = document.getElementById("project-name-group");
let editingProjectId = "";
let projectDraftDirs: string[] = [];

function showProjectError(message: string) {
  if (!projectErrorEl) return;
  projectErrorEl.textContent = message;
  projectErrorEl.classList.toggle("hidden", !message);
}

function renderProjectDirs() {
  if (!projectDirListEl) return;
  projectDirListEl.innerHTML = projectDraftDirs.map((dir, i) => `
    <div class="project-dir-row">
      <span title="${escapeHtml(dir)}">${escapeHtml(dir)}</span>
      <button class="project-dir-remove" data-index="${i}" title="Remove">×</button>
    </div>
  `).join("");
  projectDirListEl.querySelectorAll(".project-dir-remove").forEach(btn => {
    btn.addEventListener("click", () => {
      projectDraftDirs.splice(Number((btn as HTMLElement).dataset.index), 1);
      renderProjectDirs();
    });
  });
}

function clearScanResults() {
  if (projectScanResults) {
    projectScanResults.innerHTML = "";
    projectScanResults.classList.add("hidden");
  }
  projectAddSelectedBtn?.classList.add("hidden");
}

function openProjectModal(project?: Project): void {
  editingProjectId = project?.id ?? "";
  projectDraftDirs = project ? [...project.dirs] : [];
  const standalone = isStandaloneProject(project);
  if (projectModalTitle) {
    projectModalTitle.textContent = standalone ? "Session Directories" : project ? "Edit Project" : "New Project";
  }
  // The built-in project's name is fixed; main keeps it and re-adds the scratch folder if no directory is left.
  projectNameGroup?.classList.toggle("hidden", standalone);
  projectNameInput.value = project?.name ?? "";
  projectParentInput.value = "";
  projectPrefixInput.value = "";
  projectSaveBtn.disabled = false;
  showProjectError("");
  clearScanResults();
  renderProjectDirs();
  projectModal?.classList.remove("hidden");
}

function closeProjectModal() {
  projectModal?.classList.add("hidden");
}

document.getElementById("new-project")?.addEventListener("click", () => openProjectModal());

document.getElementById("standalone-edit-dirs")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const standalone = projects.find(p => isStandaloneProject(p));
  if (!standalone) {
    showToast("Standalone sessions are not loaded yet", "warning");
    return;
  }
  openProjectModal(standalone);
});
document.getElementById("project-cancel")?.addEventListener("click", closeProjectModal);

document.getElementById("project-add-folder")?.addEventListener("click", async () => {
  try {
    const dir = await window.agentyard.invoke("select-directory");
    if (dir && !projectDraftDirs.includes(dir)) {
      projectDraftDirs.push(dir);
      renderProjectDirs();
    }
  } catch (error) {
    showProjectError(`Could not select folder: ${error instanceof Error ? error.message : String(error)}`);
  }
});

document.getElementById("project-parent-browse")?.addEventListener("click", async () => {
  try {
    const dir = await window.agentyard.invoke("select-directory");
    if (dir) {
      projectParentInput.value = dir;
      clearScanResults();
    }
  } catch (error) {
    showProjectError(`Could not select folder: ${error instanceof Error ? error.message : String(error)}`);
  }
});

document.getElementById("project-scan")?.addEventListener("click", async () => {
  if (!projectScanResults) return;
  const parent = projectParentInput.value.trim();
  const prefix = projectPrefixInput.value.trim();
  showProjectError("");
  clearScanResults();
  if (!parent) {
    showProjectError("Select a parent folder first");
    return;
  }
  projectScanResults.classList.remove("hidden");
  let found: string[] = [];
  try {
    found = await window.agentyard.invoke("scan-parent-dir", parent, prefix);
  } catch (error) {
    projectScanResults.innerHTML = `<div class="text-xs text-gray-500">${escapeHtml(`Scan failed: ${error instanceof Error ? error.message : String(error)}`)}</div>`;
    return;
  }
  if (!found || found.length === 0) {
    projectScanResults.innerHTML = '<div class="text-xs text-gray-500">No git repositories found</div>';
    return;
  }
  projectScanResults.innerHTML = found.map(dir => {
    const present = projectDraftDirs.includes(dir);
    return `<label class="${present ? "muted" : ""}">
      <input type="checkbox" class="form-checkbox scan-item" value="${escapeHtml(dir)}" checked ${present ? "disabled" : ""} />
      <span class="truncate" title="${escapeHtml(dir)}">${escapeHtml(baseName(dir))}${present ? " (already added)" : ""}</span>
    </label>`;
  }).join("");
  projectAddSelectedBtn?.classList.remove("hidden");
});

projectAddSelectedBtn?.addEventListener("click", () => {
  projectScanResults?.querySelectorAll<HTMLInputElement>("input.scan-item:checked:not(:disabled)").forEach(cb => {
    if (!projectDraftDirs.includes(cb.value)) projectDraftDirs.push(cb.value);
  });
  renderProjectDirs();
  clearScanResults();
});

projectSaveBtn?.addEventListener("click", async () => {
  const name = isStandaloneProject(editingProjectId) ? STANDALONE_PROJECT_NAME : projectNameInput.value.trim();
  if (!name) {
    showProjectError("Project name is required");
    return;
  }
  showProjectError("");
  projectSaveBtn.disabled = true;
  const previousIds = new Set(projects.map(p => p.id));
  try {
    const result = await window.agentyard.invoke("save-project", {id: editingProjectId, name, dirs: projectDraftDirs});
    if (!result?.ok) {
      showProjectError(result?.error || "Could not save project");
      return;
    }
    projects = await window.agentyard.invoke("get-projects");
    renderSidebar();
    closeProjectModal();
    // Refresh the new-session dialog's project list when it is open
    if (modal && !modal.classList.contains("hidden")) {
      const saved = editingProjectId
        ? projects.find(p => p.id === editingProjectId)
        : projects.find(p => !previousIds.has(p.id));
      await populateProjectSelect(saved?.id ?? projectSelect.value);
    }
  } catch (error) {
    showProjectError(`Could not save project: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    projectSaveBtn.disabled = false;
  }
});

// MCP Server management functions
async function loadMcpServers() {
  // Only load MCP servers if there's an active session
  if (!activeSessionId) {
    return;
  }

  try {
    await window.agentyard.invoke("list-mcp-servers", activeSessionId);
    // Results will come via mcp-servers-updated event
  } catch (error) {
    console.error("Failed to load MCP servers:", error);
  }
}

// Force immediate refresh of MCP servers after add/remove operations
async function refreshMcpServers() {
  if (!activeSessionId) {
    return;
  }

  // Show loading state on add button
  const addMcpServerBtn = document.getElementById("add-mcp-server");
  if (addMcpServerBtn) {
    addMcpServerBtn.innerHTML = '<span class="loading-spinner"></span>';
    addMcpServerBtn.classList.add("pointer-events-none");
  }

  try {
    // Trigger MCP list command
    await window.agentyard.invoke("list-mcp-servers", activeSessionId);
    // Wait a bit for the poller to process and send results
    await new Promise(resolve => setTimeout(resolve, 500));
  } catch (error) {
    console.error("Failed to refresh MCP servers:", error);
  } finally {
    // Restore add button will happen via mcp-servers-updated event
  }
}

function renderMcpServers() {
  const list = document.getElementById("mcp-server-list");
  if (!list) return;

  list.innerHTML = "";

  mcpServers.forEach(server => {
    const item = document.createElement("div");
    item.className = "session-list-item";
    const indicatorClass = server.connected ? "active" : "disconnected";
    item.innerHTML = `
      <div class="flex items-center space-x-2 flex-1">
        <span class="session-indicator ${indicatorClass}"></span>
        <span class="truncate">${escapeHtml(server.name)}</span>
      </div>
      <button class="session-delete-btn mcp-remove-btn" data-name="${escapeHtml(server.name)}" title="Remove server">×</button>
    `;

    // Click to show details
    item.addEventListener("click", async (e) => {
      const target = e.target as HTMLElement;
      if (!target.classList.contains("mcp-remove-btn")) {
        await showMcpServerDetails(server.name);
      }
    });

    const removeBtn = item.querySelector(".mcp-remove-btn");
    removeBtn?.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (confirm(`Remove MCP server "${server.name}"?`)) {
        // Optimistically remove from UI
        mcpServers = mcpServers.filter(s => s.name !== server.name);
        renderMcpServers();

        try {
          await window.agentyard.invoke("remove-mcp-server", server.name);
        } catch (error) {
          showToast(`Failed to remove server: ${error}`, "error");
          // Refresh to restore correct state on error
          await refreshMcpServers();
        }
      }
    });

    list.appendChild(item);
  });
}

async function showMcpServerDetails(name: string) {
  const detailsModal = document.getElementById("mcp-details-modal");
  const detailsTitle = document.getElementById("mcp-details-title");
  const detailsContent = document.getElementById("mcp-details-content");

  // Show modal immediately with loading state
  if (detailsTitle) {
    detailsTitle.textContent = name;
  }

  if (detailsContent) {
    detailsContent.innerHTML = '<div class="flex items-center justify-center py-8"><span class="loading-spinner" style="width: 24px; height: 24px; border-width: 3px;"></span></div>';
  }

  detailsModal?.classList.remove("hidden");

  try {
    const details = await window.agentyard.invoke("get-mcp-server-details", name);

    if (detailsContent) {
      detailsContent.innerHTML = mcpServerDetailsHtml(details);
    }

    // Store current server name for remove button
    const removeMcpDetailsBtn = document.getElementById("remove-mcp-details") as HTMLButtonElement;
    if (removeMcpDetailsBtn) {
      removeMcpDetailsBtn.dataset.serverName = name;
    }
  } catch (error) {
    console.error("Failed to get server details:", error);
    if (detailsContent) {
      detailsContent.innerHTML = `<div class="text-red-400">Failed to load server details</div>`;
    }
  }
}

// MCP Modal handling
const mcpModal = document.getElementById("mcp-modal");
const mcpNameInput = document.getElementById("mcp-name") as HTMLInputElement;
const mcpTypeSelect = document.getElementById("mcp-type") as HTMLSelectElement;
const mcpCommandInput = document.getElementById("mcp-command") as HTMLInputElement;
const mcpArgsInput = document.getElementById("mcp-args") as HTMLInputElement;
const mcpEnvInput = document.getElementById("mcp-env") as HTMLTextAreaElement;
const mcpUrlInput = document.getElementById("mcp-url") as HTMLInputElement;
const mcpHeadersInput = document.getElementById("mcp-headers") as HTMLTextAreaElement;
const mcpAlwaysAllowInput = document.getElementById("mcp-always-allow") as HTMLInputElement;
const localFields = document.getElementById("local-fields");
const remoteFields = document.getElementById("remote-fields");
const cancelMcpBtn = document.getElementById("cancel-mcp");
const addMcpBtn = document.getElementById("add-mcp") as HTMLButtonElement;

// Toggle fields based on server type
mcpTypeSelect?.addEventListener("change", () => {
  if (mcpTypeSelect.value === "local") {
    localFields!.style.display = "block";
    remoteFields!.style.display = "none";
  } else {
    localFields!.style.display = "none";
    remoteFields!.style.display = "block";
  }
});

// Add MCP server button - opens modal
document.getElementById("add-mcp-server")?.addEventListener("click", () => {
  mcpModal?.classList.remove("hidden");
  mcpNameInput.value = "";
  mcpTypeSelect.value = "local";
  mcpCommandInput.value = "";
  mcpArgsInput.value = "";
  mcpEnvInput.value = "";
  mcpUrlInput.value = "";
  mcpHeadersInput.value = "";
  mcpAlwaysAllowInput.value = "";
  localFields!.style.display = "block";
  remoteFields!.style.display = "none";
});

// Cancel MCP button
cancelMcpBtn?.addEventListener("click", () => {
  mcpModal?.classList.add("hidden");
});

// Add MCP button
addMcpBtn?.addEventListener("click", async () => {
  const name = mcpNameInput.value.trim();
  const serverType = mcpTypeSelect.value;

  if (!name) {
    showToast("Please enter a server name", "warning");
    return;
  }

  const config: any = {};

  if (serverType === "local") {
    config.type = "stdio";

    const command = mcpCommandInput.value.trim();
    const argsInput = mcpArgsInput.value.trim();

    if (!command) {
      showToast("Please enter a command", "warning");
      return;
    }

    config.command = command;
    if (argsInput) {
      config.args = argsInput.split(" ").filter(a => a.trim());
    }

    // Parse environment variables if provided
    const envInput = mcpEnvInput.value.trim();
    if (envInput) {
      try {
        config.env = JSON.parse(envInput);
      } catch (error) {
        showToast("Invalid JSON for environment variables", "warning");
        return;
      }
    }
  } else {
    // Remote server
    config.type = "sse";

    const url = mcpUrlInput.value.trim();

    if (!url) {
      showToast("Please enter a server URL", "warning");
      return;
    }

    config.url = url;

    // Parse headers if provided
    const headersInput = mcpHeadersInput.value.trim();
    if (headersInput) {
      try {
        config.headers = JSON.parse(headersInput);
      } catch (error) {
        showToast("Invalid JSON for headers", "warning");
        return;
      }
    }
  }

  // Parse always allow tools
  const alwaysAllowInput = mcpAlwaysAllowInput.value.trim();
  if (alwaysAllowInput) {
    config.alwaysAllow = alwaysAllowInput.split(",").map(t => t.trim()).filter(t => t);
  }

  // Show loading state
  const originalText = addMcpBtn.innerHTML;
  addMcpBtn.innerHTML = '<span class="loading-spinner"></span> Adding...';
  addMcpBtn.disabled = true;
  addMcpBtn.classList.add("opacity-50", "cursor-not-allowed");

  try {
    await window.agentyard.invoke("add-mcp-server", name, config);
    mcpModal?.classList.add("hidden");
    // Force immediate refresh of MCP servers
    await refreshMcpServers();
  } catch (error) {
    console.error("Error adding server:", error);
    showToast(`Failed to add server: ${error}`, "error");
  } finally {
    // Reset button state
    addMcpBtn.innerHTML = originalText;
    addMcpBtn.disabled = false;
    addMcpBtn.classList.remove("opacity-50", "cursor-not-allowed");
  }
});

// MCP Details Modal handling
const closeMcpDetailsBtn = document.getElementById("close-mcp-details");
const removeMcpDetailsBtn = document.getElementById("remove-mcp-details") as HTMLButtonElement;
const mcpDetailsModal = document.getElementById("mcp-details-modal");

closeMcpDetailsBtn?.addEventListener("click", () => {
  mcpDetailsModal?.classList.add("hidden");
});

removeMcpDetailsBtn?.addEventListener("click", async () => {
  const serverName = removeMcpDetailsBtn.dataset.serverName;
  if (!serverName) return;

  if (confirm(`Remove MCP server "${serverName}"?`)) {
    // Close modal immediately
    mcpDetailsModal?.classList.add("hidden");

    // Optimistically remove from UI
    mcpServers = mcpServers.filter(s => s.name !== serverName);
    renderMcpServers();

    try {
      await window.agentyard.invoke("remove-mcp-server", serverName);
    } catch (error) {
      showToast(`Failed to remove server: ${error}`, "error");
      // Refresh to restore correct state on error
      await refreshMcpServers();
    }
  }
});

// Listen for MCP polling started event
window.agentyard.on("mcp-polling-started", (sessionId: string) => {
  if (sessionId === activeSessionId) {
    const addMcpServerBtn = document.getElementById("add-mcp-server");
    if (addMcpServerBtn) {
      addMcpServerBtn.innerHTML = '<span class="loading-spinner"></span>';
      addMcpServerBtn.classList.add("pointer-events-none");
    }
  }
});

// Listen for MCP server updates from main process
window.agentyard.on("mcp-servers-updated", (sessionId: string, servers: McpServer[]) => {
  // Any finished poll ends the spinner, even if the focus moved to another session meanwhile
  const addMcpServerBtn = document.getElementById("add-mcp-server");
  if (addMcpServerBtn) {
    addMcpServerBtn.innerHTML = '+';
    addMcpServerBtn.classList.remove("pointer-events-none");
  }
  // The list itself is only shown for the active session
  if (sessionId === activeSessionId) {
    mcpServers = servers;
    renderMcpServers();
  }
});

// Settings Modal handling
const settingsModal = document.getElementById("settings-modal");
const openSettingsBtn = document.getElementById("open-settings");
const cancelSettingsBtn = document.getElementById("cancel-settings");
const resetSettingsBtn = document.getElementById("reset-settings");
const saveSettingsBtn = document.getElementById("save-settings");

const settingsTheme = document.getElementById("settings-theme") as HTMLSelectElement;
const settingsFontFamily = document.getElementById("settings-font-family") as HTMLSelectElement;
const settingsFontSize = document.getElementById("settings-font-size") as HTMLInputElement;
const settingsCursorBlink = document.getElementById("settings-cursor-blink") as HTMLInputElement;
const settingsWorktreeDir = document.getElementById("settings-worktree-dir") as HTMLInputElement;
const settingsScrollSpeed = document.getElementById("settings-scroll-speed") as HTMLSelectElement;
const settingsDisableFullscreen = document.getElementById("settings-disable-fullscreen") as HTMLInputElement;
const settingsWaitingNotice = document.getElementById("settings-waiting-notice") as HTMLSelectElement;
const settingsEditor = document.getElementById("settings-editor") as HTMLSelectElement;
const settingsEditorCommand = document.getElementById("settings-editor-command") as HTMLInputElement;
const settingsEditorCommandGroup = document.getElementById("settings-editor-command-group");

// Editor choices: the presets, then "Custom…" (its command field shows only then)
if (settingsEditor) {
  for (const preset of EDITOR_PRESETS) settingsEditor.add(new Option(preset.name, preset.id));
  settingsEditor.add(new Option("Custom…", CUSTOM_EDITOR_ID));
  settingsEditor.add(new Option("None (hide button)", NO_EDITOR_ID));
  settingsEditor.addEventListener("change", syncEditorCommandField);
}

function syncEditorCommandField() {
  settingsEditorCommandGroup?.classList.toggle("hidden", settingsEditor?.value !== CUSTOM_EDITOR_ID);
}
const browseWorktreeDirBtn = document.getElementById("browse-worktree-dir");

// The renderer cannot ask Node for the home dir, so the default worktreeDir arrives over IPC.
// It only fills the default; saved settings are merged over it in loadSettings.
async function loadHomeWorktreeDir() {
  try {
    const home = await window.agentyard.invoke("get-home-dir") as string;
    const separator = home.includes("\\") ? "\\" : "/";
    DEFAULT_SETTINGS.worktreeDir = `${home.replace(/[\\/]+$/, "")}${separator}worktrees`;
    if (!terminalSettings.worktreeDir) terminalSettings.worktreeDir = DEFAULT_SETTINGS.worktreeDir;
  } catch (error) {
    console.error("Loading the home directory failed:", error);
  }
}

// Load saved settings on startup
async function loadSettings() {
  // The default worktree dir needs the home dir (main process); both requests go out together and
  // the merge below runs only after both, so a saved value still wins
  const [, savedSettings] = await Promise.all([loadHomeWorktreeDir(), window.agentyard.invoke("get-terminal-settings")]);
  if (savedSettings) {
    terminalSettings = { ...DEFAULT_SETTINGS, ...savedSettings };
    terminalSettings.waitingNotice = parseWaitingNoticeMode(terminalSettings.waitingNotice);
  }
}

// Populate settings form
function populateSettingsForm() {
  // Set theme
  settingsTheme.value = terminalSettings.theme;

  // Set font family - match against dropdown options
  const fontOptions = Array.from(settingsFontFamily.options);
  const matchingOption = fontOptions.find(opt => opt.value === terminalSettings.fontFamily);
  if (matchingOption) {
    settingsFontFamily.value = matchingOption.value;
  } else {
    // Default to first option (Menlo) if no match
    settingsFontFamily.selectedIndex = 0;
  }

  settingsFontSize.value = terminalSettings.fontSize.toString();
  settingsCursorBlink.checked = terminalSettings.cursorBlink;
  settingsWorktreeDir.value = terminalSettings.worktreeDir;
  settingsScrollSpeed.value = String(terminalSettings.scrollSpeed);
  if (settingsScrollSpeed.selectedIndex === -1) settingsScrollSpeed.value = "0";
  settingsDisableFullscreen.checked = terminalSettings.disableClaudeFullscreen;
  settingsWaitingNotice.value = terminalSettings.waitingNotice;
  const known = [CUSTOM_EDITOR_ID, NO_EDITOR_ID].includes(terminalSettings.editor)
    || EDITOR_PRESETS.some(p => p.id === terminalSettings.editor);
  settingsEditor.value = known ? terminalSettings.editor : DEFAULT_EDITOR_ID;
  settingsEditorCommand.value = terminalSettings.editorCommand;
  syncEditorCommandField();
}

// Apply settings to all existing terminals
function applySettingsToAllTerminals() {
  const themeColors = THEME_PRESETS[terminalSettings.theme] || THEME_PRESETS["macos-dark"];

  sessions.forEach((session) => {
    if (session.terminal) {
      session.terminal.options.fontFamily = terminalSettings.fontFamily;
      session.terminal.options.fontSize = terminalSettings.fontSize;
      session.terminal.options.cursorBlink = terminalSettings.cursorBlink;
      session.terminal.options.theme = themeColors;
      session.terminal.options.scrollSensitivity = terminalSettings.scrollSpeed || 1;

      // Refresh terminal to apply changes
      if (session.fitAddon) {
        session.fitAddon.fit();
      }
    }
  });
  sideShells.forEach(shell => Object.assign(shell.terminal.options, terminalOptions()));
  if (learnAssistantTerminal) {
    Object.assign(learnAssistantTerminal.options, terminalOptions());
    refitLearnAssistant();
  }
  refitVisibleTerminals();
}

// Open settings modal
openSettingsBtn?.addEventListener("click", async () => {
  populateSettingsForm();

  // Load and display app version
  const version = await window.agentyard.invoke("get-app-version");
  const versionElement = document.getElementById("app-version");
  if (versionElement) {
    versionElement.textContent = `Agentyard v${version}`;
  }

  settingsModal?.classList.remove("hidden");
});

// Cancel settings
cancelSettingsBtn?.addEventListener("click", () => {
  settingsModal?.classList.add("hidden");
});

// Reset settings to default
resetSettingsBtn?.addEventListener("click", () => {
  terminalSettings = { ...DEFAULT_SETTINGS };
  populateSettingsForm();
});

// Browse worktree directory
browseWorktreeDirBtn?.addEventListener("click", async () => {
  const dir = await window.agentyard.invoke("select-directory");
  if (dir) {
    settingsWorktreeDir.value = dir;
  }
});

// Save settings
saveSettingsBtn?.addEventListener("click", async () => {
  // Read values from form
  terminalSettings.theme = settingsTheme.value;
  terminalSettings.fontFamily = settingsFontFamily.value || DEFAULT_SETTINGS.fontFamily;
  terminalSettings.fontSize = parseInt(settingsFontSize.value) || DEFAULT_SETTINGS.fontSize;
  terminalSettings.cursorBlink = settingsCursorBlink.checked;
  terminalSettings.worktreeDir = settingsWorktreeDir.value || DEFAULT_SETTINGS.worktreeDir;
  terminalSettings.scrollSpeed = Number(settingsScrollSpeed.value) || 0;
  terminalSettings.disableClaudeFullscreen = settingsDisableFullscreen.checked;
  terminalSettings.waitingNotice = parseWaitingNoticeMode(settingsWaitingNotice.value);
  terminalSettings.editor = settingsEditor.value || DEFAULT_EDITOR_ID;
  terminalSettings.editorCommand = settingsEditorCommand.value.trim();

  // Save to electron-store
  await window.agentyard.invoke("save-terminal-settings", terminalSettings);

  // Apply to all existing terminals
  applySettingsToAllTerminals();
  renderPaneBreadcrumbs();

  // Close modal
  settingsModal?.classList.add("hidden");
});

// Load settings on startup (pane headers name the chosen editor)
loadSettings().then(renderPaneBreadcrumbs).catch(error => console.error("Error loading settings:", error));

// Apply to Project Modal
const applyToProjectModal = document.getElementById("apply-to-project-modal");
const cancelApplyToProjectBtn = document.getElementById("cancel-apply-to-project");
const confirmApplyToProjectBtn = document.getElementById("confirm-apply-to-project");

cancelApplyToProjectBtn?.addEventListener("click", () => {
  applyToProjectModal?.classList.add("hidden");
});

confirmApplyToProjectBtn?.addEventListener("click", async () => {
  const sessionId = applyToProjectModal?.getAttribute("data-session-id");
  if (!sessionId) return;

  // Disable button during operation
  if (confirmApplyToProjectBtn) {
    confirmApplyToProjectBtn.textContent = "Applying...";
    confirmApplyToProjectBtn.setAttribute("disabled", "true");
  }

  try {
    const result = await window.agentyard.invoke("apply-session-to-project", sessionId);

    if (result.success) {
      showToast(`Changes applied successfully to project directory.`, "success");
      applyToProjectModal?.classList.add("hidden");
    } else {
      showToast(`Failed to apply changes: ${result.error}`, "error");
    }
  } catch (error) {
    showToast(`Error applying changes: ${error}`, "error");
  } finally {
    // Re-enable button
    if (confirmApplyToProjectBtn) {
      confirmApplyToProjectBtn.textContent = "Apply Changes";
      confirmApplyToProjectBtn.removeAttribute("disabled");
    }
  }
});

// Minimize / maximize-restore / close of the frameless window (right of the tab row)
(function initWindowControls() {
  const bind = (id: string, action: "minimize" | "toggle-maximize" | "close") =>
    document.getElementById(id)?.addEventListener("click", () => window.agentyard.send("window-control", action));
  bind("window-minimize", "minimize");
  bind("window-maximize", "toggle-maximize");
  bind("window-close", "close");
  window.agentyard.on("window-maximized-changed", (maximized: boolean) => {
    document.body.classList.toggle("window-maximized", maximized);
    const btn = document.getElementById("window-maximize");
    if (btn) {
      btn.title = maximized ? "Restore" : "Maximize";
      btn.setAttribute("aria-label", btn.title);
    }
  });
})();

// Sidebar show/hide (button at the left of the tab row, Ctrl+Shift+B); remembered per viewer.
// Ctrl+B is left to the terminal: Claude Code uses it to background a running command.
const SIDEBAR_HIDDEN_KEY = "sidebarHidden";

function setSidebarHidden(hidden: boolean) {
  document.body.classList.toggle("sidebar-hidden", hidden);
  document.getElementById("toggle-sidebar")?.classList.toggle("active", !hidden);
  try {
    localStorage.setItem(SIDEBAR_HIDDEN_KEY, hidden ? "1" : "0");
  } catch (error) {
    console.error("Error saving sidebar visibility:", error);
  }
  window.dispatchEvent(new Event("resize")); // refit the terminals to the new width
}

(function initSidebarToggle() {
  let hidden = false;
  try {
    hidden = localStorage.getItem(SIDEBAR_HIDDEN_KEY) === "1";
  } catch (error) {
    console.error("Error restoring sidebar visibility:", error);
  }
  setSidebarHidden(hidden);
  document.getElementById("toggle-sidebar")?.addEventListener("click", () => {
    setSidebarHidden(!document.body.classList.contains("sidebar-hidden"));
  });
  // Capture phase, so the shortcut works while a terminal has focus
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyB") {
      e.preventDefault();
      e.stopPropagation();
      setSidebarHidden(!document.body.classList.contains("sidebar-hidden"));
    }
  }, true);
})();

// Resizable sidebar (VSCode-like): drag the handle, double-click to reset; width is remembered
const SIDEBAR_DEFAULT_WIDTH = 256;
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 640;
const SIDEBAR_WIDTH_KEY = "sidebarWidth";

function applySidebarWidth(width: number): number {
  const sidebar = document.querySelector(".sidebar") as HTMLElement | null;
  const clamped = Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
  if (sidebar) sidebar.style.width = `${clamped}px`;
  return clamped;
}

(function initSidebarResizer() {
  const resizer = document.getElementById("sidebar-resizer");
  if (!resizer) return;

  try {
    const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (saved) applySidebarWidth(saved);
  } catch (error) {
    console.error("Error restoring sidebar width:", error);
  }

  let resizeFrame = 0;
  const refitTerminal = () => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      window.dispatchEvent(new Event("resize"));
    });
  };

  const saveWidth = (width: number) => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
    } catch (error) {
      console.error("Error saving sidebar width:", error);
    }
  };

  resizer.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const sidebar = document.querySelector(".sidebar") as HTMLElement | null;
    if (!sidebar) return;
    const startX = e.clientX;
    const startWidth = sidebar.getBoundingClientRect().width;
    let width = startWidth;

    resizer.classList.add("dragging");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: MouseEvent) => {
      width = applySidebarWidth(startWidth + ev.clientX - startX);
      refitTerminal();
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      resizer.classList.remove("dragging");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      saveWidth(width);
      refitTerminal();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });

  resizer.addEventListener("dblclick", () => {
    saveWidth(applySidebarWidth(SIDEBAR_DEFAULT_WIDTH));
    refitTerminal();
  });
})();

// Close session menus when clicking outside
document.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  if (!target.closest(".session-menu") && !target.classList.contains("session-menu-btn")) {
    document.querySelectorAll(".session-menu").forEach(menu => {
      menu.classList.add("hidden");
    });
  }
  if (sidebarRenderPending) renderSidebar();
});
