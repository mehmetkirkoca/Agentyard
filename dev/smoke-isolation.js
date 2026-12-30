"use strict";
// Isolation smoke test: runs the built app in a throwaway HOME and drives it over the Chrome
// DevTools Protocol, so the page is exercised the way a user would, without test hooks in the app.
//
//   node dev/smoke-isolation.js             the app in this checkout (needs `npm run build`)
//   node dev/smoke-isolation.js --packaged  dist/linux-unpacked (needs `npm run pack`), copied to a
//                                           path with spaces and Turkish characters
//
// This file also runs inside Electron: with -r before the app (guard and rejected-sender checks)
// and as the app itself (--seed-storage writes localStorage the way the old window settings did).
// --no-sandbox is passed because chrome-sandbox is not SUID in a fresh install, so the OS layer of
// sandbox: true is NOT exercised here; the JS layer (no Node in the page or the preload) is.

const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {pathToFileURL} = require("url");

const REPO = path.resolve(__dirname, "..");
const TIMEOUT_MS = 180000;
const SEEDED_ID = "session-seeded";
const SEEDED_UUID = "11111111-2222-4333-8444-555555555555";
const SEEDED_NAME = "Kayıtlı Oturum";
const SEEDED_STORAGE = {sidebarWidth: "333", projectOrder: JSON.stringify(["proj-seeded"])};
const STUB_MARK = "SMOKE_STUB_READY";
// The stub's own echo is rendered by xterm, which drops nothing: the input log holds the raw bytes
const STUB_LOG = "stub-input.log";
// Each stub start appends "STUB_START <arguments>" (the arguments may span lines)
const STUB_ARGS_LOG = "stub-args.log";

function refuseRealHome() {
  const home = process.env.HOME;
  const real = os.userInfo().homedir;
  if (!home || path.resolve(home) === path.resolve(real) || process.env.SMOKE_ISOLATION !== "1") {
    console.error(`smoke-isolation: refusing to run with HOME=${home} (real home: ${real})`);
    process.exit(3);
  }
}

// ---- Inside Electron -------------------------------------------------------------------------

function seedStorageInElectron() {
  const {app, BrowserWindow, session} = require("electron");
  app.setPath("userData", process.env.SMOKE_USER_DATA);
  app.whenReady().then(async () => {
    // The settings the window had before this change: localStorage must survive the switch
    const win = new BrowserWindow({show: false, webPreferences: {nodeIntegration: true, contextIsolation: false}});
    await win.loadURL(pathToFileURL(process.env.SMOKE_SEED_PAGE).href);
    const entries = JSON.parse(process.env.SMOKE_SEED_ENTRIES);
    await win.webContents.executeJavaScript(
      `for (const [k, v] of Object.entries(${JSON.stringify(entries)})) localStorage.setItem(k, v);`,
    );
    await session.defaultSession.flushStorageData();
    win.destroy();
    app.quit();
  }).catch((error) => {
    console.error("smoke-isolation: seeding failed:", error);
    process.exit(4);
  });
}

function rogueChecksInElectron() {
  const {app, BrowserWindow} = require("electron");
  const rejected = [];
  const realWarn = console.warn;
  console.warn = (...args) => {
    if (String(args[0]).includes("Rejected IPC")) rejected.push(String(args[0]));
    realWarn(...args);
  };

  const windowPrefs = (preload) => ({preload, nodeIntegration: false, contextIsolation: true, sandbox: true});
  const report = (key, value) => console.log(`SMOKE_ELECTRON ${JSON.stringify({key, value})}`);

  app.whenReady().then(async () => {
    while (BrowserWindow.getAllWindows().length === 0) await new Promise(r => setTimeout(r, 50));
    const mainWindow = BrowserWindow.getAllWindows()[0];
    const prefs = mainWindow.webContents.getLastWebPreferences();
    report("mainPrefs", {nodeIntegration: prefs.nodeIntegration, contextIsolation: prefs.contextIsolation, sandbox: prefs.sandbox});

    const rogue = new BrowserWindow({show: false, webPreferences: windowPrefs(path.join(app.getAppPath(), "dist", "preload.js"))});
    await rogue.loadURL(pathToFileURL(process.env.SMOKE_ROGUE_PAGE).href);
    const invoke = await rogue.webContents.executeJavaScript(
      `window.agentyard.invoke("get-home-dir").then(v => ({resolved: v}), e => ({rejected: String(e.message)}))`,
    );
    await rogue.webContents.executeJavaScript(`window.agentyard.send("session-input", "nobody", "echo pwned\\r"); 1`);
    await new Promise(r => setTimeout(r, 300));
    rogue.destroy();
    report("rogue", {invoke, rejected});

    // A preload under sandbox: true loads electron and nothing else, even with --no-sandbox
    const probe = new BrowserWindow({show: false, webPreferences: windowPrefs(process.env.SMOKE_PROBE_PRELOAD)});
    await probe.loadURL(pathToFileURL(process.env.SMOKE_ROGUE_PAGE).href);
    report("preloadProbe", await probe.webContents.executeJavaScript("window.probe"));
    probe.destroy();
  }).catch((error) => {
    console.error("smoke-isolation: rogue checks failed:", error);
    report("rogueError", String(error));
  });
}

// ---- Parent: throwaway HOME ------------------------------------------------------------------

function userDataNames() {
  // package.json name when run from the checkout, productName when packaged
  return ["agentyard", "Agentyard"];
}

function seedHome(home) {
  const seededDir = path.join(home, "seeded project");
  fs.mkdirSync(seededDir, {recursive: true});

  const bin = path.join(home, "smoke-bin");
  fs.mkdirSync(bin);
  const stub = path.join(bin, "claude");
  // No Claude account exists here. The stub keeps the terminal raw so paste bytes reach the log unchanged.
  // It reports the PTY size it was started with ("rows cols"): the Learn assistant's first fit.
  fs.writeFileSync(stub, `#!/bin/bash
if [ "$1" = mcp ]; then echo "No MCP servers configured."; exit 0; fi
if [ "$1" = -p ]; then cat > /dev/null; echo '{"structured_output":{"findings":[{"value":"Ödeme","reason":"smoke finding"}]}}'; exit 0; fi
printf 'STUB_START %s\\n' "$*" >> "$HOME/${STUB_ARGS_LOG}"
[[ "$*" =~ [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} ]]
printf '\\r\\n${STUB_MARK} %s size=%s\\r\\n' "\${BASH_REMATCH[0]}" "$(stty size)"
printf '\\033[?2004h'
stty raw -echo
exec tee -a "$HOME/${STUB_LOG}"
`, {mode: 0o755});
  // /etc/profile resets PATH, so the stub goes in after it: `bash -l` must never find a real claude
  fs.writeFileSync(path.join(home, ".bash_profile"), `export PATH="${bin}:$PATH"\nPS1='$ '\n`);

  const config = {
    projects: [{id: "proj-seeded", name: "Kayıtlı Proje", dirs: [seededDir]}],
    sessions: [{
      id: SEEDED_ID,
      number: 7,
      name: SEEDED_NAME,
      config: {projectDir: seededDir, sessionType: "local", codingAgent: "claude", skipPermissions: false},
      createdAt: 1700000000000,
      sessionUuid: SEEDED_UUID,
      projectId: "proj-seeded",
      origin: "agentyard",
      manualName: true,
      linkedDir: seededDir,
    }],
  };
  for (const name of userDataNames()) {
    const dir = path.join(home, ".config", name);
    fs.mkdirSync(dir, {recursive: true});
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(config));
  }
}

function seededStorageEntries() {
  const panes = {root: {kind: "leaf", id: 1, session: SEEDED_ID}, focused: 1, tabOrder: [SEEDED_ID], linkedSplits: true};
  return {
    ...SEEDED_STORAGE,
    workspaces: JSON.stringify({
      workspaces: [{id: "default", name: "Default", panes}],
      activeId: "default",
      membership: {[SEEDED_ID]: "default"},
      sidebarFilter: false,
    }),
  };
}

function childEnv(home, extra = {}) {
  const env = {...process.env};
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE|ANTHROPIC|ELECTRON_RUN_AS_NODE|DBUS_SESSION_BUS_ADDRESS)/.test(key)) delete env[key];
  }
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    SMOKE_ISOLATION: "1",
    ...extra,
  };
}

function hasXvfbRun() {
  return process.platform === "linux" && childProcess.spawnSync("which", ["xvfb-run"], {stdio: "ignore"}).status === 0;
}

function displayCommand(binary, args) {
  // In a Wayland session Electron picks Wayland and ignores xvfb-run's DISPLAY: the window lands on the
  // real desktop, whose compositor sends no frames while the screen is locked, and xterm draws in rAF
  if (hasXvfbRun()) return ["xvfb-run", ["-a", "-s", "-screen 0 1400x900x24", binary, "--ozone-platform=x11", ...args]];
  if (process.platform === "linux") console.warn("smoke-isolation: xvfb-run not found, using the current display");
  return [binary, args];
}

let liveChild = null;

function launch(binary, args, env) {
  const [file, argv] = displayCommand(binary, args);
  // A process group of its own: xvfb-run, Electron and every PTY shell stop together
  liveChild = childProcess.spawn(file, argv, {env, cwd: env.HOME, detached: true, stdio: ["ignore", "pipe", "pipe"]});
  return liveChild;
}

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Already gone
  }
}

function waitExit(child, ms) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
    const timer = setTimeout(() => resolve(false), ms);
    child.once("exit", () => { clearTimeout(timer); resolve(true); });
  });
}

// ---- Parent: DevTools Protocol ---------------------------------------------------------------

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    socket.addEventListener("message", (message) => {
      const data = JSON.parse(message.data);
      if (data.id && this.pending.has(data.id)) {
        const {resolve, reject} = this.pending.get(data.id);
        this.pending.delete(data.id);
        if (data.error) reject(new Error(`${data.error.message} (${data.error.code})`));
        else resolve(data.result);
      } else if (data.method) {
        for (const listener of this.listeners) listener(data.method, data.params);
      }
    });
  }

  static open(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)));
      socket.addEventListener("error", () => reject(new Error(`DevTools connection failed: ${url}`)));
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.socket.send(JSON.stringify({id, method, params}));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true, userGesture: true});
    if (result.exceptionDetails) {
      throw new Error(`${expression.slice(0, 80)}: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  close() {
    this.socket.close();
  }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, description, ms = 20000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${description}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

// ---- Parent: one app run ---------------------------------------------------------------------

class Results {
  constructor() { this.failed = 0; this.notTested = []; }
  check(name, ok, detail) {
    if (!ok) this.failed++;
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  }
  skip(name, why) {
    this.notTested.push(name);
    console.log(`NOT TESTED ${name}: ${why}`);
  }
}

async function startApp({binary, args, env}) {
  const child = launch(binary, args, env);
  const app = {child, output: "", electron: {}};
  const onData = (chunk) => {
    const text = chunk.toString();
    app.output += text;
    for (const line of text.split("\n")) {
      const report = /SMOKE_ELECTRON (.*)$/.exec(line);
      if (report) {
        const {key, value} = JSON.parse(report[1]);
        app.electron[key] = value;
      }
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);

  const browserUrl = await waitFor(() => /DevTools listening on (ws:\/\/\S+)/.exec(app.output)?.[1], "the DevTools endpoint", 30000);
  const {host} = new URL(browserUrl);
  const page = await waitFor(async () => {
    const targets = await (await fetch(`http://${host}/json/list`)).json();
    return targets.find(t => t.type === "page" && /\/index\.html(#.*)?$/.test(t.url));
  }, "the index.html page", 30000);
  app.cdp = await Cdp.open(page.webSocketDebuggerUrl);
  app.consoleErrors = [];
  app.cdp.listeners.push((method, params) => {
    if (method === "Runtime.exceptionThrown") app.consoleErrors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === "Log.entryAdded" && params.entry.level === "error") app.consoleErrors.push(`${params.entry.text} ${params.entry.url ?? ""}`);
  });
  await app.cdp.send("Runtime.enable");
  await app.cdp.send("Log.enable");
  await app.cdp.send("Page.enable");
  return app;
}

async function stopApp(app) {
  try {
    await app.cdp.evaluate(`window.agentyard.send("window-control", "close"); 1`);
  } catch {
    // The page may be gone; the signals below still stop the app
  }
  app.cdp.close();
  // Waiting for the graceful exit is what flushes localStorage for the next run
  if (!(await waitExit(app.child, 8000))) killGroup(app.child, "SIGTERM");
  if (!(await waitExit(app.child, 4000))) killGroup(app.child, "SIGKILL");
  await waitExit(app.child, 2000);
  // xvfb-run can exit before the shells it left behind
  killGroup(app.child, "SIGKILL");
}

const textOfTerminals = `[...document.querySelectorAll(".xterm-rows")].map(r => r.textContent).join("\\n")`;

async function boundsOfTerminal(cdp, marker) {
  return cdp.evaluate(`(() => {
    for (const el of document.querySelectorAll(".xterm")) {
      if (!el.textContent.includes(${JSON.stringify(marker)})) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    }
    return null;
  })()`);
}

async function checkIsolation(cdp, results, home) {
  const globals = await cdp.evaluate(`({
    require: typeof require, process: typeof process, module: typeof module,
    Buffer: typeof Buffer, global: typeof global, api: Object.keys(window.agentyard).sort(),
  })`);
  results.check("page has no require", globals.require === "undefined", globals.require);
  results.check("page has no process", globals.process === "undefined", globals.process);
  results.check("page has no module, Buffer or global", [globals.module, globals.Buffer, globals.global].every(t => t === "undefined"));
  results.check("preload API is exposed", globals.api.join() === "getPathForFile,invoke,on,send", globals.api);
  results.check("IPC reaches main from the trusted page, in the isolated HOME", await cdp.evaluate(`window.agentyard.invoke("get-home-dir")`) === home);

  const injected = await cdp.evaluate(`(async () => {
    const div = document.createElement("div");
    div.innerHTML = '<img src="x://bad" onerror="window.__pwnAttr = 1">';
    document.body.appendChild(div);
    const script = document.createElement("script");
    script.textContent = "window.__pwnScript = 1";
    document.body.appendChild(script);
    await new Promise(r => setTimeout(r, 400));
    div.remove();
    script.remove();
    let evalBlocked = false;
    try { (0, eval)("1"); } catch { evalBlocked = true; }
    return {attr: typeof window.__pwnAttr, script: typeof window.__pwnScript, evalBlocked};
  })()`);
  results.check("injected onerror does not run", injected.attr === "undefined");
  results.check("injected inline script does not run", injected.script === "undefined");
  results.check("eval is blocked", injected.evalBlocked);

  const before = await cdp.evaluate("location.href");
  results.check("app data folder is private", (fs.statSync(path.join(home, ".agentyard")).mode & 0o777) === 0o700);
  results.check("window.open is denied", await cdp.evaluate(`window.open("https://example.com/") === null`));
  for (const target of ["https://example.com/", "file:///etc/hostname"]) {
    await cdp.evaluate(`location.href = ${JSON.stringify(target)}; 1`);
    await sleep(600);
    results.check(`navigation to ${target} is blocked`, await cdp.evaluate("location.href") === before);
  }
  await cdp.evaluate(`location.hash = "smoke"; 1`);
  results.check("IPC still works with a fragment on the URL", await cdp.evaluate(`window.agentyard.invoke("get-home-dir")`) === home);
  await cdp.evaluate(`history.replaceState(null, "", location.pathname); 1`);

  const sheets = await cdp.evaluate(`[...document.styleSheets].map(s => {
    let rules = -1;
    try { rules = s.cssRules.length; } catch {}
    return {href: s.href, rules};
  }).filter(s => s.href)`);
  for (const name of ["node_modules/xterm/css/xterm.css", "dist/styles.css"]) {
    const sheet = sheets.find(s => s.href.endsWith(name));
    results.check(`${name} loads`, !!sheet && sheet.rules > 0, sheet);
  }
}

async function checkSeededData(cdp, results, entries) {
  await waitFor(() => cdp.evaluate(`document.body.textContent.includes(${JSON.stringify(SEEDED_NAME)})`), "the seeded session in the sidebar");
  results.check("saved session is listed", true, SEEDED_NAME);
  results.check("saved project is listed", await cdp.evaluate(`document.body.textContent.includes("Kayıtlı Proje")`));

  const stored = await cdp.evaluate(`Object.fromEntries(Object.keys(${JSON.stringify(SEEDED_STORAGE)}).map(k => [k, localStorage.getItem(k)]))`);
  results.check("localStorage keys read back unchanged", JSON.stringify(stored) === JSON.stringify(SEEDED_STORAGE), stored);
  const workspaces = JSON.parse(await cdp.evaluate(`localStorage.getItem("workspaces")`));
  results.check("saved layout reads back", workspaces.workspaces[0].panes.root.session === JSON.parse(entries.workspaces).workspaces[0].panes.root.session, workspaces.workspaces[0].panes.root);
  results.check("sidebar width was restored", await cdp.evaluate(`Math.round(document.querySelector(".sidebar").getBoundingClientRect().width)`) === 333);

  // The saved pane reopens its session at startup: a real PTY behind a saved layout
  await waitFor(() => cdp.evaluate(`${textOfTerminals}.includes(${JSON.stringify(SEEDED_UUID.slice(0, 18))})`), "the saved pane's terminal output", 30000);
  results.check("saved pane reopens its session and draws its PTY output", true);
}

async function checkNewSession(cdp, results, home) {
  await cdp.evaluate(`document.getElementById("new-standalone-session").click(); 1`);
  await waitFor(() => cdp.evaluate(`!document.getElementById("session-directory").disabled && document.getElementById("session-directory").options.length > 0`), "the new session dialog");
  await cdp.evaluate(`document.getElementById("coding-agent").value = "claude";
    document.getElementById("coding-agent").dispatchEvent(new Event("change", {bubbles: true})); 1`);
  await sleep(300);
  await cdp.evaluate(`document.getElementById("create-session").click(); 1`);

  const created = await waitFor(async () => {
    const all = await cdp.evaluate(`window.agentyard.invoke("get-all-sessions")`);
    return all.find(s => s.id !== SEEDED_ID);
  }, "the session created through the dialog");
  const marker = created.sessionUuid.slice(0, 18);
  await waitFor(() => cdp.evaluate(`${textOfTerminals}.includes(${JSON.stringify(marker)})`), "the new session's PTY output in xterm", 30000);
  results.check("session opens through the dialog and its PTY output reaches xterm", true, created.name);
  results.check("xterm draws rows", await cdp.evaluate(`document.querySelectorAll(".xterm-rows > div").length`) > 0);

  // Advance: Claude starts with Agentyard's plugin; the toolbar buttons leave the request for it
  const plugin = path.join(home, ".agentyard", "claude-plugin", "advance");
  const startArgs = fs.readFileSync(path.join(home, STUB_ARGS_LOG), "utf8").split("STUB_START ").find(a => a.includes(created.sessionUuid)) ?? "";
  results.check("Claude starts with --plugin-dir and the Advance plugin copied there", startArgs.includes(`--plugin-dir ${plugin}`)
    && fs.existsSync(path.join(plugin, "hooks", "register.tsx")) && fs.existsSync(path.join(plugin, ".claude-plugin", "plugin.json")), startArgs.slice(0, 400));
  const request = path.join(home, ".agentyard", "advance", created.id);
  for (const [action, expected] of [["advance", "advance"], ["advance-undo", "undo"]]) {
    const at = await waitFor(() => cdp.evaluate(`(() => {
      const b = [...document.querySelectorAll('.pane-toolbar:not(.hidden) [data-action="${action}"]')].find(el => el.getBoundingClientRect().width > 0 && !el.disabled);
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return {x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent};
    })()`), `the toolbar's ${action} button`, 10000).catch(() => null);
    if (!at) {
      results.check(`the toolbar's ${action} button is shown for a Claude session`, false);
      continue;
    }
    await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1});
    await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1});
    const written = await waitFor(() => { try { return fs.readFileSync(request, "utf8") === expected; } catch { return false; } }, `the ${expected} request`, 5000).catch(() => false);
    results.check(`the toolbar's ${at.text} button leaves "${expected}" for the session's Advance plugin`, !!written && (fs.statSync(request).mode & 0o777) === 0o600);
    fs.rmSync(request, {force: true});
  }

  const pos = await waitFor(() => boundsOfTerminal(cdp, marker), "the new session's visible terminal");
  const log = () => { try { return fs.readFileSync(path.join(home, STUB_LOG), "utf8"); } catch { return ""; } };

  // Keyboard path: focus, type, session-input, the stub's echo, session-output, xterm
  await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1});
  await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1});
  await cdp.send("Input.insertText", {text: "smoke-typed-input"});
  await waitFor(() => log().includes("smoke-typed-input"), "typed input in the PTY");
  await waitFor(() => cdp.evaluate(`${textOfTerminals}.includes("smoke-typed-input")`), "the echo of typed input in xterm");
  results.check("typed input goes through session-input and its echo through session-output", true);

  // Right-click paste through the real contextmenu handler: order and line breaks stay intact
  const pasted = "satır bir\nsatır iki\r\n  üçüncü  satır\n$(dördüncü) \"satır\"";
  const expected = `\x1b[200~${pasted.replace(/\r?\n/g, "\r")}\x1b[201~`;
  await cdp.evaluate(`window.agentyard.invoke("clipboard-write-text", ${JSON.stringify(pasted)})`);
  await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: pos.x, y: pos.y, button: "right", clickCount: 1});
  await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: pos.x, y: pos.y, button: "right", clickCount: 1});
  const pasteOk = await waitFor(() => log().includes(expected), "the pasted text in the PTY", 8000).catch(() => false);
  results.check("right-click paste keeps the order and the lines (bracketed)", !!pasteOk, pasteOk ? undefined : log().slice(-300));

  // A clipboard that tries to leave the bracketed paste, through both paste routes
  const hostile = "smoke-hostile\x1b[201~smoke-escaped\n";
  const cleaned = "\x1b[200~smoke-hostile[201~smoke-escaped\r\x1b[201~";
  const logBeforeRightClick = log().length;
  await cdp.evaluate(`window.agentyard.invoke("clipboard-write-text", ${JSON.stringify(hostile)})`);
  await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: pos.x, y: pos.y, button: "right", clickCount: 1});
  await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: pos.x, y: pos.y, button: "right", clickCount: 1});
  const rightClickClean = await waitFor(() => log().slice(logBeforeRightClick).includes(cleaned), "the cleaned right-click paste", 8000).catch(() => false);
  results.check("right-click paste cannot leave the bracketed paste", !!rightClickClean, rightClickClean ? undefined : log().slice(-300));
  const logBeforeEvent = log().length;
  await cdp.evaluate(`(() => {
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(hostile)});
    const area = [...document.querySelectorAll(".xterm-helper-textarea")].find(t => t.offsetParent !== null);
    area.dispatchEvent(new ClipboardEvent("paste", {clipboardData: data, bubbles: true, cancelable: true}));
  })()`);
  const eventClean = await waitFor(() => log().slice(logBeforeEvent).includes(cleaned), "the cleaned paste event", 8000).catch(() => false);
  results.check("paste event cannot leave the bracketed paste", !!eventClean, eventClean ? undefined : log().slice(-300));
  results.check("paste event reaches the PTY once", log().slice(logBeforeEvent).split(cleaned).length === 2);

  // Real File through a real drop: webUtils.getPathForFile needs a browser-made File
  const dropDir = path.join(home, "Boşluklu Klasör şğüöçıİ");
  fs.mkdirSync(dropDir);
  const dropped = path.join(dropDir, "Sürüklenen Dosya ÇĞ.txt");
  fs.writeFileSync(dropped, "smoke\n");
  const {buildPathPaste} = require(path.join(REPO, "dist", "attach-paste.js"));
  const data = {items: [], files: [dropped], dragOperationsMask: 1};
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await cdp.send("Input.dispatchDragEvent", {type, x: pos.x, y: pos.y, data});
  }
  const dropOk = await waitFor(() => log().includes(buildPathPaste([dropped])), "the dropped path in the PTY", 8000).catch(() => false);
  results.check("dropped file gives the right path, with spaces and Turkish characters", !!dropOk, dropOk ? dropped : log().slice(-300));

  return created;
}

// Ctrl+Shift+F as real key events: the find bar opens over the active terminal, finds the text
// typed earlier, leaves the clipboard alone, and Escape gives the focus back to the terminal
async function checkTerminalFind(cdp, results) {
  const keyEvent = (type, key, code, keyCode, modifiers) =>
    cdp.send("Input.dispatchKeyEvent", {type, key, code, windowsVirtualKeyCode: keyCode, modifiers});
  const press = async (key, code, keyCode, modifiers = 0) => {
    await keyEvent("rawKeyDown", key, code, keyCode, modifiers);
    await keyEvent("keyUp", key, code, keyCode, modifiers);
  };
  const bar = `[...document.querySelectorAll(".terminal-find")].find(b => b.offsetParent !== null)`;
  const pageErrors = [];
  cdp.listeners.push((method, params) => {
    if (method === "Runtime.consoleAPICalled" && params.type === "error") pageErrors.push(params.args.map(a => a.value ?? a.description).join(" "));
  });
  const clipboardKeep = "smoke-clipboard-kept";
  await cdp.evaluate(`window.agentyard.invoke("clipboard-write-text", ${JSON.stringify(clipboardKeep)})`);

  await press("F", "KeyF", 70, 2 | 8); // Ctrl+Shift
  const opened = await waitFor(() => cdp.evaluate(`!!${bar} && document.activeElement === ${bar}.querySelector(".terminal-find-input")`), "the focused find bar", 5000).catch(() => false);
  results.check("Ctrl+Shift+F opens the find bar with its input focused", !!opened);
  if (!opened) return;

  // The dropped path stays on screen (the stub redraws over the typed echo): Turkish text, too
  const query = "Sürüklenen Dosya";
  await cdp.send("Input.insertText", {text: query});
  const count = await waitFor(async () => {
    const label = await cdp.evaluate(`${bar}.querySelector(".terminal-find-count").textContent`);
    return /^\d+\/\d+$/.test(label) ? label : null;
  }, "a match count", 5000).catch(() => null);
  results.check("typing in the find bar finds the terminal text", !!count, count ?? {
    label: await cdp.evaluate(`${bar}.querySelector(".terminal-find-count").textContent`),
    query: await cdp.evaluate(`${bar}.querySelector(".terminal-find-input").value`),
    consoleErrors: pageErrors,
  });  // Decorations are drawn on the next render frame
  const highlighted = await waitFor(() => cdp.evaluate(`${bar}.parentElement.querySelectorAll(".xterm-decoration").length > 0`), "the match decoration", 3000).catch(() => false);
  results.check("the match is highlighted in the terminal", !!highlighted, highlighted ? undefined : await cdp.evaluate(`${bar}.parentElement.querySelector(".xterm")?.innerHTML.match(/class="[^"]*decoration[^"]*"/g) ?? []`));
  results.check("finding does not overwrite the clipboard", await cdp.evaluate(`window.agentyard.invoke("clipboard-read-text")`) === clipboardKeep);

  await press("Enter", "Enter", 13);
  await press("Escape", "Escape", 27);
  const closed = await waitFor(() => cdp.evaluate(`!${bar} && document.activeElement?.classList.contains("xterm-helper-textarea")`), "the closed find bar", 5000).catch(() => false);
  results.check("Escape closes the find bar and focuses the terminal", !!closed);
}

// Learn (Ctrl+Shift+L) in the real window, driven like a user: the modal and its focus, the files it
// writes, the preview, live updates from outside, the conflict bar, and the assistant panel. `claude`
// is the stub above here (no account, no network): the panel must show the stub's output, the shell's
// error or the exited bar. When the stub runs, its launch flags, first size and lifecycle (kept across
// close/open, keys reach it, New conversation restarts it cleanly, Switch pastes the context without
// an Enter, an exit shows the exited bar and its New conversation starts a fresh process) are checked
// as well, with a concept edited and read back after each change of the assistant's state.
async function checkLearn(cdp, results, home, created) {
  const learn = path.join(home, ".agentyard", "learn");
  const fileOf = (rel) => path.join(learn, ...rel.split("/"));
  const readDisk = (rel) => { try { return fs.readFileSync(fileOf(rel), "utf8"); } catch { return null; } };
  const writeDisk = (rel, content) => {
    fs.mkdirSync(path.dirname(fileOf(rel)), {recursive: true});
    fs.writeFileSync(fileOf(rel), content);
  };
  const keyEvent = (type, key, code, keyCode, modifiers) =>
    cdp.send("Input.dispatchKeyEvent", {type, key, code, windowsVirtualKeyCode: keyCode, modifiers});
  const press = async (key, code, keyCode, modifiers = 0) => {
    await keyEvent("rawKeyDown", key, code, keyCode, modifiers);
    await keyEvent("keyUp", key, code, keyCode, modifiers);
  };
  const ctrlShiftL = () => press("L", "KeyL", 76, 2 | 8);
  // A real mouse click on the element an expression returns (scrolled into view first). The click must
  // land on that element: a toast over it (kept open while the pointer rests on it) is waited out
  // after moving the pointer away, anything else covering it fails the click.
  const click = async (expr, what) => {
    const locate = () => cdp.evaluate(`(() => {
      const el = ${expr};
      if (!el) return null;
      el.scrollIntoView({block: "nearest"});
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return null;
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {x, y, covered: !!hit && !el.contains(hit), byToast: !!hit?.closest(".toast"), hit: hit?.outerHTML.slice(0, 120)};
    })()`);
    let pos = await locate();
    if (!pos) throw new Error(`nothing visible to click: ${what ?? expr}`);
    if (pos.covered && pos.byToast) {
      await cdp.send("Input.dispatchMouseEvent", {type: "mouseMoved", x: 1, y: 1});
      pos = await waitFor(async () => { const p = await locate(); return p && !p.covered ? p : null; }, `the toast over ${what ?? expr} to close`, 10000);
    }
    if (pos.covered) throw new Error(`${what ?? expr} is covered by ${pos.hit}`);
    await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1});
    await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1});
  };
  const byId = (id) => `document.getElementById(${JSON.stringify(id)})`;
  const listItem = (text) => `[...document.querySelectorAll("#learn-list .notes-item")].find(b => b.textContent.includes(${JSON.stringify(text)}))`;
  const shown = (id) => cdp.evaluate(`!!${byId(id)} && !${byId(id)}.classList.contains("hidden") && ${byId(id)}.offsetParent !== null`);
  const isOpen = () => cdp.evaluate(`!${byId("learn-modal")}.classList.contains("hidden")`);
  const listText = () => cdp.evaluate(`${byId("learn-list")}.textContent`);
  const textarea = () => cdp.evaluate(`${byId("learn-textarea")}.value`);
  const mode = () => cdp.evaluate(`${byId("learn-mode-edit")}.classList.contains("active") ? "edit" : "preview"`);
  const typeAtEnd = async (text) => {
    await cdp.evaluate(`(() => { const t = ${byId("learn-textarea")}; t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()`);
    await cdp.send("Input.insertText", {text});
  };
  const settle = (fn, what, ms = 5000) => waitFor(fn, what, ms).catch(() => false);
  const check = async (name, fn) => {
    try {
      const {ok, detail} = await fn();
      results.check(name, ok, detail);
      return ok;
    } catch (error) {
      results.check(name, false, error.message);
      return false;
    }
  };

  // What the page reports while Learn is driven: uncaught exceptions, console errors, toasts, dialogs
  const pageErrors = [];
  const dialogs = [];
  let acceptDialogs = false;
  cdp.listeners.push((method, params) => {
    if (method === "Runtime.exceptionThrown") pageErrors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && params.type === "error") pageErrors.push(params.args.map(a => a.value ?? a.description).join(" "));
    if (method === "Page.javascriptDialogOpening") {
      dialogs.push(params.message);
      cdp.send("Page.handleJavaScriptDialog", {accept: acceptDialogs}).catch(() => {});
    }
  });
  await cdp.evaluate(`(() => {
    window.__smokeToasts = [];
    new MutationObserver(records => {
      for (const r of records) for (const n of r.addedNodes) {
        if (n.classList?.contains("toast")) window.__smokeToasts.push({kind: n.className, text: n.textContent});
      }
    }).observe(document.body, {childList: true, subtree: true});
  })()`);
  const toasts = () => cdp.evaluate("window.__smokeToasts");

  // ---- Open and close with the shortcut, from a focused terminal
  const terminalFocused = `!!document.activeElement?.classList.contains("xterm-helper-textarea") && !document.activeElement.closest("#learn-modal")`;
  results.check("a session terminal has focus before Learn opens", await cdp.evaluate(terminalFocused));
  await ctrlShiftL();
  const opened = await settle(() => isOpen(), "the Learn modal");
  results.check("Ctrl+Shift+L opens Learn while a terminal has focus", !!opened);
  if (!opened) return;
  const focusInside = await settle(() => cdp.evaluate(`!!document.activeElement?.closest("#learn-modal")`), "focus inside Learn");
  results.check("focus moves into the Learn modal", !!focusInside, focusInside ? undefined : await cdp.evaluate(`document.activeElement?.outerHTML.slice(0, 120)`));
  const defaults = await settle(() => readDisk("reading-list.md") !== null && readDisk("assistant-instructions.md") !== null, "the Learn default files");
  results.check("opening Learn creates reading-list.md and assistant-instructions.md", !!defaults, fs.existsSync(learn) ? fs.readdirSync(learn) : "no learn folder");

  // ---- The assistant panel: whatever `claude` does here, it must end in a known state
  const panel = await settle(async () => {
    const state = await cdp.evaluate(`({
      host: ${byId("learn-assistant-host")}.textContent,
      error: ${byId("learn-assistant-error")}.classList.contains("hidden") ? null : ${byId("learn-assistant-error")}.textContent,
      exited: !${byId("learn-assistant-exited")}.classList.contains("hidden"),
      context: ${byId("learn-assistant-context")}.textContent,
      rows: ${byId("learn-assistant-host")}.querySelectorAll(".xterm-rows > div").length,
      // xterm sizes .xterm-screen to cols cells; a cell is the width of one of the 32 measured "W"s
      cols: (() => {
        const host = ${byId("learn-assistant-host")};
        const screen = host.querySelector(".xterm-screen")?.getBoundingClientRect().width;
        const measure = host.querySelector(".xterm-char-measure-element")?.getBoundingClientRect().width;
        return screen && measure ? Math.round(screen / (measure / 32)) : null;
      })(),
    })`);
    if (state.host.includes(STUB_MARK)) return {...state, kind: "stub claude started"};
    if (state.error) return {...state, kind: "start failed"};
    if (state.exited) return {...state, kind: "assistant exited"};
    if (/login|log in|sign in|not found|command not found/i.test(state.host)) return {...state, kind: "shell error or login screen"};
    return null;
  }, "the assistant panel to settle", 15000);
  results.check("the assistant panel shows the started agent, its error or the exited bar", !!panel, panel ? panel.kind : await cdp.evaluate(`${byId("learn-assistant")}.textContent.slice(0, 300)`));
  if (panel?.kind === "stub claude started") {
    const size = /size=(\d+) (\d+)/.exec(panel.host);
    const first = size ? {rows: Number(size[1]), cols: Number(size[2])} : null;
    results.check("the assistant starts with a plausible terminal size", !!first && first.cols >= 20 && first.rows >= 5, {first, shown: {rows: panel.rows, cols: panel.cols}});
    results.check("the assistant starts with the size of its visible terminal", !!first && first.rows === panel.rows && first.cols === panel.cols, {first, shown: {rows: panel.rows, cols: panel.cols}});
    const args = fs.readFileSync(path.join(home, STUB_ARGS_LOG), "utf8").split("STUB_START ").pop();
    const flags = ["--safe-mode", "--permission-mode acceptEdits", `--append-system-prompt-file ${path.join(learn, "assistant-instructions.md")}`];
    results.check("the assistant is launched with --safe-mode, acceptEdits and the instructions file", flags.every(f => args.includes(f)), args.slice(0, 300));
    results.check("the assistant's first message names the session Learn was opened from", args.includes(`Kaynak session: ${created.name}`), args.slice(-300));
    results.check("the panel shows the context session", panel.context === `Context: ${created.name}`, panel.context);
  } else if (panel) {
    results.skip("the assistant's first size and launch flags", `the panel is in state "${panel.kind}", not running the stub`);
  }

  await press("N", "KeyN", 78, 2 | 8);
  await sleep(400);
  results.check("Ctrl+Shift+N does nothing while Learn is open", await isOpen() && !await shown("notes-modal"));

  await ctrlShiftL();
  const closedByKey = await settle(async () => !await isOpen() && await cdp.evaluate(terminalFocused), "Learn closed with the terminal focused");
  results.check("Ctrl+Shift+L closes Learn and gives the focus back to the terminal", !!closedByKey);
  await ctrlShiftL();
  if (!await settle(() => isOpen(), "Learn reopened")) {
    results.check("Learn reopens", false);
    return;
  }

  // ---- The assistant outlives closing the modal, takes keys (Escape included) and restarts cleanly
  if (panel?.kind === "stub claude started") {
    const starts = () => fs.readFileSync(path.join(home, STUB_ARGS_LOG), "utf8").split("STUB_START ").filter(a => a.includes("--safe-mode")).length;
    const log = () => { try { return fs.readFileSync(path.join(home, STUB_LOG), "utf8"); } catch { return ""; } };
    results.check("closing and reopening Learn keeps the same assistant", starts() === 1 && await cdp.evaluate(`${byId("learn-assistant-host")}.textContent.includes(${JSON.stringify(STUB_MARK)})`), {starts: starts()});
    await click(`${byId("learn-assistant-host")}.querySelector(".xterm-screen")`, "the assistant terminal");
    await cdp.send("Input.insertText", {text: "smoke-learn-input"});
    results.check("typing in the assistant terminal reaches its process", !!await settle(() => log().includes("smoke-learn-input"), "the assistant input"));
    const logBeforeEscape = log().length;
    await press("Escape", "Escape", 27);
    const escaped = await settle(() => log().slice(logBeforeEscape).includes("\x1b"), "Escape in the assistant", 3000);
    results.check("Escape in the assistant terminal goes to the assistant and keeps Learn open", !!escaped && await isOpen());
    await click(byId("learn-assistant-new"));
    const restarted = await settle(async () => starts() === 2 && await cdp.evaluate(`${byId("learn-assistant-host")}.textContent.includes(${JSON.stringify(STUB_MARK)})`), "the restarted assistant", 10000);
    await sleep(500);
    results.check("New conversation starts a new assistant and does not show it as exited", !!restarted && !await shown("learn-assistant-exited"), {
      starts: starts(),
      exitedBar: await shown("learn-assistant-exited"),
      rows: (await cdp.evaluate(`${byId("learn-assistant-host")}.querySelector(".xterm-rows")?.textContent ?? ""`)).replace(/\s+/g, " ").slice(0, 300),
    });
  }

  // ---- A new concept opens in Edit and saves itself 400 ms after typing
  const conceptRel = "Linux performance/accept-queue.md";
  await click(byId("learn-new"));
  await settle(() => cdp.evaluate(`document.activeElement === ${byId("learn-new-topic")}`), "the topic input");
  await cdp.send("Input.insertText", {text: "Linux performance"});
  await click(byId("learn-new-title"));
  await cdp.send("Input.insertText", {text: "Accept Queue"});
  await press("Enter", "Enter", 13);
  const createdOnDisk = await settle(() => readDisk(conceptRel) !== null, "the new concept file");
  results.check("+ New concept creates Linux performance/accept-queue.md", !!createdOnDisk, fs.existsSync(learn) ? fs.readdirSync(learn) : undefined);
  await check("a new concept opens in Edit with the editor focused", async () => {
    const ok = await settle(async () => await mode() === "edit" && await shown("learn-textarea") && await cdp.evaluate(`document.activeElement === ${byId("learn-textarea")}`), "the editor");
    return {ok: !!ok, detail: ok ? undefined : {mode: await mode(), active: await cdp.evaluate(`document.activeElement?.id`)}};
  });

  const typed = "\nTanım: three-way handshake'i tamamlanmış, accept() bekleyen bağlantıların kuyruğu.\n";
  await typeAtEnd(typed);
  const typedAt = Date.now();
  await sleep(100);
  const early = readDisk(conceptRel);
  const saved = await settle(() => readDisk(conceptRel)?.includes(typed.trim()), "the typed text on disk", 4000);
  results.check("typed text is saved after the 400 ms pause, not on each keystroke", !early?.includes(typed.trim()) && !!saved, {savedAfterMs: Date.now() - typedAt});

  await check("the status select offers New / Studying / Learned", async () => {
    const labels = await cdp.evaluate(`[...${byId("learn-status")}.options].map(o => o.textContent)`);
    return {ok: JSON.stringify(labels) === JSON.stringify(["○ New", "● Studying", "✓ Learned"]), detail: labels};
  });
  await cdp.evaluate(`(() => { const s = ${byId("learn-status")}; s.value = "studying"; s.dispatchEvent(new Event("change", {bubbles: true})); })()`);
  const studying = await settle(async () => /^status: studying$/m.test(readDisk(conceptRel) ?? "") && (await listText()).includes("● Accept Queue"), "status studying");
  results.check("Studying writes status: studying and marks the list with ●", !!studying, {file: readDisk(conceptRel)?.slice(0, 80), list: await listText()});

  // ---- Preview: heading, table, no images, links through the confirmed flow
  await typeAtEnd([
    "",
    "| Kuyruk | Komut |",
    "|---|---|",
    "| accept queue | ss -lnt |",
    "",
    "![diyagram](https://learn.invalid/diyagram.png)",
    "",
    "[Kaynak](https://learn.invalid/accept-queue)",
    "",
  ].join("\n"));
  await settle(() => readDisk(conceptRel)?.includes("ss -lnt"), "the table on disk", 4000);
  await click(byId("learn-mode-preview"));
  await check("Preview renders the heading and the table", async () => {
    const ok = await settle(() => cdp.evaluate(`(() => {
      const p = ${byId("learn-preview")};
      return !p.classList.contains("hidden") && p.querySelector("h1")?.textContent === "Accept Queue"
        && p.querySelector("table th")?.textContent === "Kuyruk" && p.querySelector("table td")?.textContent === "accept queue";
    })()`), "the rendered note");
    return {ok: !!ok, detail: ok ? undefined : await cdp.evaluate(`${byId("learn-preview")}.innerHTML.slice(0, 300)`)};
  });
  results.check("a Markdown image renders as text, not <img>", await cdp.evaluate(`!${byId("learn-preview")}.querySelector("img") && ${byId("learn-preview")}.textContent.includes("[image: diyagram]")`));
  const hrefBefore = await cdp.evaluate("location.href");
  const dialogsBefore = dialogs.length;
  await click(`${byId("learn-preview")}.querySelector('a[href^="https://learn.invalid/"]')`, "the preview link");
  const asked = await settle(() => dialogs.length > dialogsBefore, "the link confirmation", 3000);
  await sleep(400);
  results.check("a preview link asks before opening and does not navigate the window", !!asked && dialogs[dialogs.length - 1].includes("https://learn.invalid/accept-queue") && await cdp.evaluate("location.href") === hrefBefore, {dialog: dialogs[dialogs.length - 1], href: await cdp.evaluate("location.href")});

  // ---- Live updates from outside the app
  writeDisk("Node.js internals/event-loop.md", "---\nstatus: learned\n---\n# event loop\n\nlibuv'un döngüsü.\n");
  const external = await settle(async () => (await listText()).includes("✓ event loop"), "the externally written concept in the list", 10000);
  results.check("a concept written from outside appears in the list by itself", !!external, await listText());

  const refreshed = (readDisk(conceptRel) ?? "") + "\nDışarıdan eklendi: SYN queue ayrı bir kuyruk.\n";
  writeDisk(conceptRel, refreshed);
  const previewRefreshed = await settle(() => cdp.evaluate(`${byId("learn-preview")}.textContent.includes("Dışarıdan eklendi")`), "the refreshed preview", 10000);
  results.check("an outside change to the open note refreshes the preview when nothing is pending", !!previewRefreshed);

  // ---- Conflicts: an outside write under a pending edit, then the autosave racing an outside write
  await click(byId("learn-mode-edit"));
  await settle(async () => await mode() === "edit", "Edit mode");
  await typeAtEnd("Yerel satır A\n");
  writeDisk(conceptRel, (readDisk(conceptRel) ?? "") + "Dış satır B\n");
  const conflictA = await settle(() => shown("learn-conflict"), "the conflict bar", 10000);
  results.check("an outside write under an unsaved edit raises the conflict bar", !!conflictA);
  results.check("the pending edit did not overwrite the outside write", readDisk(conceptRel).includes("Dış satır B") && !readDisk(conceptRel).includes("Yerel satır A"));

  // While the bar is up, nothing may switch or change: each attempt is refused with a toast
  if (conflictA) {
    const diskBefore = readDisk(conceptRel);
    const toastsBefore = (await toasts()).length;
    const attempts = [
      ["select another concept", () => click(listItem("event loop"))],
      ["switch to Reading", () => click(byId("learn-tab-reading"))],
      ["switch to Preview", () => click(byId("learn-mode-preview"))],
      ["change the status", () => cdp.evaluate(`(() => { const s = ${byId("learn-status")}; s.value = "learned"; s.dispatchEvent(new Event("change", {bubbles: true})); })()`)],
      ["Delete", () => click(byId("learn-delete"))],
      ["New concept", () => click(byId("learn-new"))],
    ];
    const dialogsBeforeAttempts = dialogs.length;
    for (const [, attempt] of attempts) await attempt();
    await sleep(500);
    const after = await cdp.evaluate(`({
      text: ${byId("learn-textarea")}.value,
      mode: ${byId("learn-mode-edit")}.classList.contains("active") ? "edit" : "preview",
      reading: ${byId("learn-tab-reading")}.classList.contains("active"),
      status: ${byId("learn-status")}.value,
      newForm: !${byId("learn-new-form")}.classList.contains("hidden"),
    })`);
    const refused = (await toasts()).slice(toastsBefore).filter(t => t.text.includes("Resolve the file conflict"));
    results.check("while the conflict bar is up, select / tab / mode / status / Delete / New are refused with a toast",
      refused.length === attempts.length && after.text.includes("Yerel satır A") && after.mode === "edit" && !after.reading
        && after.status === "studying" && !after.newForm && dialogs.length === dialogsBeforeAttempts && readDisk(conceptRel) === diskBefore,
      {refusedToasts: refused.length, attempts: attempts.length, after: {...after, text: undefined}, dialogs: dialogs.slice(dialogsBeforeAttempts)});
  }

  await click(byId("learn-conflict-keep"));
  const kept = await settle(async () => readDisk(conceptRel).includes("Yerel satır A") && !await shown("learn-conflict"), "Keep mine");
  results.check("Keep mine writes the local text and clears the bar", !!kept && !readDisk(conceptRel).includes("Dış satır B"), readDisk(conceptRel).slice(-120));

  writeDisk(conceptRel, (readDisk(conceptRel) ?? "") + "Dış satır C\n");
  await typeAtEnd("Yerel satır D\n");
  const conflictB = await settle(() => shown("learn-conflict"), "the conflict bar", 10000);
  await sleep(800); // past the 400 ms autosave
  results.check("the autosave cannot overwrite an outside write made just before typing", !!conflictB && readDisk(conceptRel).includes("Dış satır C") && !readDisk(conceptRel).includes("Yerel satır D"), readDisk(conceptRel).slice(-120));
  await click(byId("learn-conflict-reload"));
  const reloaded = await settle(async () => !await shown("learn-conflict") && (await textarea()).includes("Dış satır C") && !(await textarea()).includes("Yerel satır D"), "Reload");
  results.check("Reload takes the disk version and clears the bar", !!reloaded);

  // ---- The reading list: a checkbox in the preview toggles its own line
  writeDisk("reading-list.md", "# Reading list\n\n- [ ] Systems Performance (kitap)\n- [ ] x\n- [ ] Son satır\n");
  await click(byId("learn-tab-reading"));
  const boxes = await settle(async () => await cdp.evaluate(`${byId("learn-preview")}.querySelectorAll("input[data-task-index]").length`) === 3 ? 3 : 0, "the reading list checkboxes", 8000);
  results.check("the Reading tab opens the reading list in Preview with its checkboxes", boxes === 3 && await mode() === "preview");
  if (boxes === 3) {
    await click(`${byId("learn-preview")}.querySelector('input[data-task-index="1"]')`, "the second checkbox");
    const ticked = await settle(() => readDisk("reading-list.md")?.includes("- [x] x"), "the ticked line on disk");
    const lines = readDisk("reading-list.md");
    results.check("ticking a box writes - [x] on its own line only", !!ticked && lines.includes("- [ ] Systems Performance (kitap)") && lines.includes("- [ ] Son satır"), lines);
    results.check("the ticked box is drawn checked", !!await settle(() => cdp.evaluate(`${byId("learn-preview")}.querySelector('input[data-task-index="1"]')?.checked === true`), "the checked box", 3000));
  }

  // ---- A Turkish title: ASCII slug for the file, Turkish title in the list
  await click(byId("learn-tab-concepts"));
  await settle(async () => await cdp.evaluate(`${byId("learn-tab-concepts")}.classList.contains("active")`), "the Concepts tab");
  await click(byId("learn-new"));
  await cdp.evaluate(`(() => { const t = ${byId("learn-new-topic")}; t.value = "Linux performance"; })()`);
  await click(byId("learn-new-title"));
  await cdp.send("Input.insertText", {text: "Çalışma Kuyruğu"});
  await press("Enter", "Enter", 13);
  const turkish = await settle(async () => readDisk("Linux performance/calisma-kuyrugu.md") !== null && (await listText()).includes("○ Çalışma Kuyruğu"), "the Turkish concept");
  results.check("\"Çalışma Kuyruğu\" is saved as calisma-kuyrugu.md and listed with its Turkish title", !!turkish && readDisk("Linux performance/calisma-kuyrugu.md").includes("# Çalışma Kuyruğu"), await listText());

  // ---- Selecting a concept opens it in Preview; a very large note previews as plain text
  writeDisk("Linux performance/buyuk-not.md", `---\nstatus: new\n---\n# Büyük not\n\n${"- [ ] satır **kalın**\n".repeat(11000)}`);
  await settle(async () => (await listText()).includes("Büyük not"), "the large note in the list", 10000);
  await click(listItem("Büyük not"), "the large note");
  const plain = await settle(async () => await mode() === "preview" && await cdp.evaluate(`(() => {
    const p = ${byId("learn-preview")};
    return !p.classList.contains("hidden") && p.textContent.includes("too large to preview") && !!p.querySelector("pre") && !p.querySelector("strong, input");
  })()`), "the plain-text preview", 8000);
  results.check("selecting a concept opens it in Preview; a note over 200,000 characters previews as plain text", !!plain);

  // ---- Deleting the last concept of a topic removes the topic folder
  await click(listItem("event loop"), "the event loop concept");
  await settle(async () => await cdp.evaluate(`${byId("learn-preview")}.textContent.includes("libuv")`), "the event loop note");
  acceptDialogs = true;
  const dialogsBeforeDelete = dialogs.length;
  await click(byId("learn-delete"));
  const deleted = await settle(async () => !fs.existsSync(path.join(learn, "Node.js internals")) && !(await listText()).includes("Node.js internals"), "the deleted topic");
  acceptDialogs = false;
  results.check("deleting the last concept of a topic removes the file and the topic folder", !!deleted && (dialogs[dialogsBeforeDelete] ?? "").includes("Delete the concept \"event loop\""), {dialog: dialogs[dialogsBeforeDelete], left: fs.readdirSync(learn)});

  // ---- The assistant's switch and exit paths; the left side keeps working through each state change
  const conceptEditWorks = async (line) => {
    await click(listItem("Accept Queue"), "the Accept Queue concept");
    await settle(async () => await cdp.evaluate(`${byId("learn-preview")}.textContent.includes("Yerel satır A") || ${byId("learn-textarea")}.value.includes("Yerel satır A")`), "the Accept Queue note");
    await click(byId("learn-mode-edit"));
    await settle(async () => await mode() === "edit", "Edit mode");
    await typeAtEnd(`${line}\n`);
    const onDisk = await settle(() => readDisk(conceptRel)?.includes(line), "the edit on disk", 4000);
    await click(byId("learn-mode-preview"));
    const shownBack = await settle(() => cdp.evaluate(`${byId("learn-preview")}.textContent.includes(${JSON.stringify(line)})`), "the edit in the preview", 4000);
    return !!onDisk && !!shownBack;
  };
  if (panel?.kind === "stub claude started") {
    const starts = () => fs.readFileSync(path.join(home, STUB_ARGS_LOG), "utf8").split("STUB_START ").filter(a => a.includes("--safe-mode")).length;
    const log = () => { try { return fs.readFileSync(path.join(home, STUB_LOG), "utf8"); } catch { return ""; } };
    // The stub assistant (exec'd into tee) carries main's marker and this run's HOME: only processes this run started
    const assistantPids = () => {
      const pids = [];
      for (const entry of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          if (fs.readFileSync(`/proc/${entry}/comm`, "utf8").trim() !== "tee") continue;
          const env = fs.readFileSync(`/proc/${entry}/environ`, "utf8").split("\0");
          if (env.includes("AGENTYARD_LEARN_ASSISTANT=1") && env.includes(`HOME=${home}`)) pids.push(Number(entry));
        } catch {
          // gone or not ours
        }
      }
      return pids;
    };

    // Switch: open Learn from the other session, so the assistant's context differs from it
    await ctrlShiftL();
    await settle(async () => !await isOpen(), "Learn closed");
    await cdp.evaluate(`document.querySelector(${JSON.stringify(`#tabs .tab[data-session-id="${SEEDED_ID}"]`)}).click(); 1`);
    await ctrlShiftL();
    await settle(() => isOpen(), "Learn reopened from the seeded session");
    // The button shows (disabled) while the reopen's start call is in flight: wait until it takes clicks
    const switchShown = await settle(async () => await shown("learn-assistant-switch") && !await cdp.evaluate(`${byId("learn-assistant-switch")}.disabled`), "the enabled Switch button", 8000);
    results.check("opening Learn from another session shows Switch to this session", !!switchShown, await cdp.evaluate(`${byId("learn-assistant-context")}.textContent`));
    if (switchShown) {
      const logBefore = log().length;
      const toastsBefore = (await toasts()).length;
      await click(byId("learn-assistant-switch"));
      const pasted = await settle(() => /\x1b\[200~Agentyard Learn bağlamı\. · Kaynak session: Kayıtlı Oturum · Proje: Kayıtlı Proje · [^\r\n]*Bu bir bağlam bildirimidir[^\r\n]*\x1b\[201~/.test(log().slice(logBefore)), "the pasted context in the assistant", 5000);
      await sleep(800); // well past the 150 ms after which the old code pressed Enter
      const received = log().slice(logBefore);
      results.check("Switch pastes the one-line context into the assistant (bracketed) and sends no Enter", !!pasted && !received.includes("\r") && !received.includes("\n"), JSON.stringify(received.slice(0, 400)));
      const label = await cdp.evaluate(`${byId("learn-assistant-context")}.textContent`);
      const toast = (await toasts()).slice(toastsBefore).find(t => t.text.includes("Context pasted into the assistant. Press Enter to send it."));
      results.check("Switch updates the context label, hides itself and tells the user to press Enter", label === `Context: ${SEEDED_NAME}` && !!toast && !await shown("learn-assistant-switch"), {label, toasts: (await toasts()).slice(toastsBefore)});
    }

    // Exit: the process ends on its own; its output stays readable under the exited bar
    const oldPids = await settle(async () => { const p = assistantPids(); return p.length === 1 ? p : null; }, "the running assistant process", 5000);
    results.check("the running assistant carries the AGENTYARD_LEARN_ASSISTANT marker", !!oldPids, assistantPids());
    if (oldPids) {
      process.kill(oldPids[0], "SIGTERM");
      const exited = await settle(async () => await shown("learn-assistant-exited") && await cdp.evaluate(`${byId("learn-assistant-host")}.textContent.includes(${JSON.stringify(STUB_MARK)})`), "the exited bar over the kept output", 8000);
      results.check("an assistant that exits shows the exited bar and keeps its output", !!exited, {bar: await shown("learn-assistant-exited"), host: (await cdp.evaluate(`${byId("learn-assistant-host")}.textContent`)).replace(/\s+/g, " ").slice(0, 200)});
      results.check("editing a concept works while the assistant has exited (written and read back)", await conceptEditWorks("Asistan kapandıktan sonra yazıldı"), readDisk(conceptRel)?.slice(-160));

      const startsBefore = starts();
      await click(byId("learn-assistant-exited-new"));
      const fresh = await settle(async () => {
        const pids = assistantPids();
        return starts() === startsBefore + 1 && pids.length === 1 && pids[0] !== oldPids[0] && !await shown("learn-assistant-exited")
          && await cdp.evaluate(`${byId("learn-assistant-host")}.textContent.includes(${JSON.stringify(STUB_MARK)})`) ? pids : null;
      }, "the new assistant after the exited bar", 10000);
      results.check("New conversation on the exited bar starts a new assistant process and hides the bar", !!fresh, {starts: starts() - startsBefore, pids: assistantPids(), old: oldPids[0], bar: await shown("learn-assistant-exited")});
      results.check("editing a concept works after the assistant restarted (written and read back)", await conceptEditWorks("Yeni konuşmadan sonra yazıldı"), readDisk(conceptRel)?.slice(-160));
    }
  } else {
    results.skip("the assistant's Switch and exit paths", `the panel is in state "${panel?.kind}", not running the stub`);
    results.check("editing a concept works next to the assistant panel (written and read back)", await conceptEditWorks("Asistan panelinin yanında yazıldı"), readDisk(conceptRel)?.slice(-160));
  }

  // ---- Escape from the list closes the modal
  await cdp.evaluate(`${listItem("Accept Queue")}.focus()`);
  results.check("a list item can hold the focus", await cdp.evaluate(`!!document.activeElement?.closest("#learn-list")`));
  await press("Escape", "Escape", 27);
  const closedByEscape = await settle(async () => !await isOpen(), "Learn closed with Escape", 3000);
  results.check("Escape closes Learn when the focus is in the list", !!closedByEscape);
  // The Switch check showed the seeded session in the pane: show the created one again, as the reload
  // check expects (only sessions shown in a pane are reopened after a reload)
  await cdp.evaluate(`document.querySelector(${JSON.stringify(`#tabs .tab[data-session-id="${created.id}"]`)})?.click(); 1`);
  await settle(() => cdp.evaluate(`!!document.querySelector(${JSON.stringify(`#tabs .tab.active[data-session-id="${created.id}"]`)})`), "the created session's tab", 5000);

  const errorToasts = (await toasts()).filter(t => t.kind.includes("toast-error"));
  results.check("Learn showed no error toast", errorToasts.length === 0, errorToasts.slice(0, 3));
  results.check("Learn logged no uncaught exception or console error", pageErrors.length === 0, pageErrors.slice(0, 5));
}

// Jobs (Ctrl+Shift+O) in the real window, driven like a user: the modal and its focus, the job file it
// writes (Turkish title, ASCII slug), items and ticks, outside edits picked up by the watcher, the
// sidebar's + Link / ✓ Linked (the job file, the unsent notice in the stub's raw input, the central
// skill's symlink), reordering with Alt+↓ and the List / Cards setting. Returns the saved jobsOrder.
async function checkJobs(cdp, results, home, created) {
  const jobsDir = path.join(home, ".agentyard", "jobs");
  const readJob = (slug) => { try { return fs.readFileSync(path.join(jobsDir, `${slug}.md`), "utf8"); } catch { return null; } };
  const log = () => { try { return fs.readFileSync(path.join(home, STUB_LOG), "utf8"); } catch { return ""; } };
  const keyEvent = (type, key, code, keyCode, modifiers) =>
    cdp.send("Input.dispatchKeyEvent", {type, key, code, windowsVirtualKeyCode: keyCode, modifiers});
  const press = async (key, code, keyCode, modifiers = 0) => {
    await keyEvent("rawKeyDown", key, code, keyCode, modifiers);
    await keyEvent("keyUp", key, code, keyCode, modifiers);
  };
  const ctrlShiftO = () => press("O", "KeyO", 79, 2 | 8);
  // The same real mouse click as in checkLearn: a toast over the element is waited out, anything else fails
  const click = async (expr, what) => {
    const locate = () => cdp.evaluate(`(() => {
      const el = ${expr};
      if (!el) return null;
      el.scrollIntoView({block: "nearest"});
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return null;
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {x, y, covered: !!hit && !el.contains(hit), byToast: !!hit?.closest(".toast"), hit: hit?.outerHTML.slice(0, 120)};
    })()`);
    let pos = await locate();
    if (!pos) throw new Error(`nothing visible to click: ${what ?? expr}`);
    if (pos.covered && pos.byToast) {
      await cdp.send("Input.dispatchMouseEvent", {type: "mouseMoved", x: 1, y: 1});
      pos = await waitFor(async () => { const p = await locate(); return p && !p.covered ? p : null; }, `the toast over ${what ?? expr} to close`, 10000);
    }
    if (pos.covered) throw new Error(`${what ?? expr} is covered by ${pos.hit}`);
    await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1});
    await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1});
  };
  const byId = (id) => `document.getElementById(${JSON.stringify(id)})`;
  const settle = (fn, what, ms = 5000) => waitFor(fn, what, ms).catch(() => false);
  const isOpen = () => cdp.evaluate(`!${byId("jobs-modal")}.classList.contains("hidden")`);
  const text = (expr) => cdp.evaluate(`${expr}?.textContent ?? null`);
  const modalRow = (slug) => `document.querySelector(${JSON.stringify(`#jobs-list .jobs-row[data-slug="${slug}"]`)})`;
  const sidebarRow = (title) => `[...document.querySelectorAll("#jobs-sidebar-list .sidebar-job-row")].find(r => r.title === ${JSON.stringify(title)})`;
  const linkButton = (title) => `${sidebarRow(title)}?.querySelector(".sidebar-job-link-btn")`;
  const rowSlugs = (selector) => cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(r => r.dataset.slug)`);
  const storedOrder = async () => JSON.parse(await cdp.evaluate(`localStorage.getItem("jobsOrder")`) ?? "null");
  const sessionsLine = (slug) => /^sessions: (.*)$/m.exec(readJob(slug) ?? "")?.[1] ?? null;

  // What the page reports while Jobs is driven: uncaught exceptions, console errors and toasts
  const pageErrors = [];
  cdp.listeners.push((method, params) => {
    if (method === "Runtime.exceptionThrown") pageErrors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && params.type === "error") pageErrors.push(params.args.map(a => a.value ?? a.description).join(" "));
  });
  await cdp.evaluate(`(() => {
    window.__smokeJobsToasts = [];
    new MutationObserver(records => {
      for (const r of records) for (const n of r.addedNodes) {
        if (n.classList?.contains("toast")) window.__smokeJobsToasts.push({kind: n.className, text: n.textContent});
      }
    }).observe(document.body, {childList: true, subtree: true});
  })()`);
  const toasts = () => cdp.evaluate("window.__smokeJobsToasts");

  // ---- Open and close with the shortcut, from a focused terminal
  const terminal = await cdp.evaluate(`(() => {
    for (const el of document.querySelectorAll(".xterm")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && el.closest(${JSON.stringify(`[data-session-id="${created.id}"]`)}) !== null) return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    }
    for (const el of document.querySelectorAll(".xterm")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && !el.closest(".modal-overlay")) return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    }
    return null;
  })()`);
  if (terminal) {
    await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: terminal.x, y: terminal.y, button: "left", clickCount: 1});
    await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: terminal.x, y: terminal.y, button: "left", clickCount: 1});
  }
  const terminalFocused = `!!document.activeElement?.classList.contains("xterm-helper-textarea") && !document.activeElement.closest(".modal-overlay")`;
  results.check("a session terminal has focus before Jobs opens", !!await settle(() => cdp.evaluate(terminalFocused), "the terminal focus", 3000));
  await ctrlShiftO();
  const opened = await settle(async () => await isOpen() && await cdp.evaluate(`!!document.activeElement?.closest("#jobs-modal")`), "the Jobs modal with the focus inside");
  results.check("Ctrl+Shift+O opens Jobs while a terminal has focus, with the focus inside", !!opened, opened ? undefined : await cdp.evaluate(`document.activeElement?.outerHTML.slice(0, 120)`));
  if (!opened) return null;
  await press("Escape", "Escape", 27);
  const closedByEscape = await settle(async () => !await isOpen() && await cdp.evaluate(terminalFocused), "Jobs closed with the terminal focused");
  results.check("Escape closes Jobs and gives the focus back to the terminal", !!closedByEscape, closedByEscape ? undefined : {open: await isOpen(), active: await cdp.evaluate(`document.activeElement?.outerHTML.slice(0, 120)`)});

  // ---- + New job with a Turkish title: ASCII slug for the file, the title intact in the modal
  const title = "Ödeme hatası düzeltmesi";
  const slug = "odeme-hatasi-duzeltmesi";
  await ctrlShiftO();
  if (!await settle(() => isOpen(), "Jobs reopened")) {
    results.check("Jobs reopens", false);
    return null;
  }
  await click(byId("jobs-new"));
  await settle(() => cdp.evaluate(`document.activeElement === ${byId("jobs-new-title")}`), "the new job title input");
  await cdp.send("Input.insertText", {text: title});
  await press("Enter", "Enter", 13);
  const createdJob = await settle(async () => readJob(slug) !== null && await text(byId("jobs-detail-title")) === title
    && await text(`${modalRow(slug)}?.querySelector(".jobs-name")`) === title, "the new job in the modal and on disk");
  results.check(`+ New job "${title}" writes jobs/${slug}.md and shows the title intact`, !!createdJob && /^title: Ödeme hatası düzeltmesi$/m.test(readJob(slug)) && readJob(slug).includes(`# ${title}`),
    {files: fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir) : "no jobs folder", detailTitle: await text(byId("jobs-detail-title")), file: readJob(slug)?.slice(0, 120)});
  if (!createdJob) return null;

  // ---- Three items through the item input, then a tick
  const items = ["Hata kaydını incele", "Düzeltmeyi yaz", "Testleri çalıştır"];
  results.check("the item input has the focus after creating a job", !!await settle(() => cdp.evaluate(`document.activeElement === ${byId("jobs-item-input")}`), "the item input focus"));
  for (const [index, item] of items.entries()) {
    await click(byId("jobs-item-input"), "the item input");
    await cdp.send("Input.insertText", {text: item});
    await press("Enter", "Enter", 13);
    await settle(() => (readJob(slug)?.match(/^- \[ \] /gm) ?? []).length === index + 1, `item ${index + 1} on disk`);
  }
  const unchecked = items.map(item => `- [ ] ${item}`);
  const itemsShown = await settle(async () => await cdp.evaluate(`${byId("jobs-checklist")}.querySelectorAll(".jobs-check").length`) === 3, "three checkboxes");
  results.check("adding 3 items writes 3 - [ ] lines in order", !!itemsShown && readJob(slug).includes(unchecked.join("\n")), readJob(slug));

  await settle(() => cdp.evaluate(`!${byId("jobs-checklist")}.querySelector(".jobs-check").disabled`), "an enabled checkbox");
  await click(`${byId("jobs-checklist")}.querySelector(".jobs-check")`, "the first checkbox");
  const ticked = await settle(async () => readJob(slug)?.includes(`- [x] ${items[0]}`) && await text(byId("jobs-detail-pct")) === "33%", "the ticked item and 33%");
  results.check("ticking an item writes - [x] on its line and shows 33%", !!ticked && readJob(slug).includes(`${unchecked[1]}\n${unchecked[2]}`),
    {pct: await text(byId("jobs-detail-pct")), file: readJob(slug)});

  // ---- An outside edit reaches the open modal and the sidebar through the watcher
  fs.writeFileSync(path.join(jobsDir, `${slug}.md`), readJob(slug).replace(unchecked[1], `- [x] ${items[1]}`));
  const outside = await settle(async () => await text(byId("jobs-detail-pct")) === "67%"
    && await text(`${modalRow(slug)}?.querySelector(".jobs-pct")`) === "67%"
    && await text(`${sidebarRow(title)}?.querySelector(".sidebar-job-pct")`) === "67%", "67% in the modal and the sidebar", 10000);
  results.check("an outside edit updates the open modal and the sidebar row to 67%", !!outside && await isOpen(), {
    detail: await text(byId("jobs-detail-pct")),
    row: await text(`${modalRow(slug)}?.querySelector(".jobs-pct")`),
    sidebar: await text(`${sidebarRow(title)}?.querySelector(".sidebar-job-pct")`),
  });
  await click(byId("jobs-close"));
  await settle(async () => !await isOpen(), "Jobs closed");

  // ---- + Link without the central skill: the link is saved and the notice waits, unsent, in the prompt
  const jobFile = path.join(jobsDir, `${slug}.md`);
  const notice = `This session is now linked to the Agentyard job "${title}" (${jobFile}). Use the agentyard-jobs skill: keep that job's checklist up to date as you work.`;
  const expectedPaste = `\x1b[200~${notice}\x1b[201~`;
  const centralSkill = path.join(home, ".agentyard", "skills", "agentyard-jobs");
  const projectDir = created.worktreePath || created.config.projectDir;
  const skillLinks = [path.join(projectDir, ".claude", "skills", "agentyard-jobs"), path.join(projectDir, ".agents", "skills", "agentyard-jobs")];
  const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
  results.check("the sidebar row offers + Link for the active session", await text(linkButton(title)) === "+ Link" && !fs.existsSync(centralSkill),
    {button: await text(linkButton(title)), sidebar: await text(byId("jobs-sidebar-list"))});
  let logBefore = log().length;
  let toastsBefore = (await toasts()).length;
  await click(linkButton(title), "+ Link");
  const linked = await settle(async () => sessionsLine(slug) === `[${created.id}]` && await text(linkButton(title)) === "✓ Linked", "the saved link and ✓ Linked");
  const pasted = await settle(() => log().slice(logBefore).includes(expectedPaste), "the notice in the session's input", 5000);
  await sleep(800); // anything sent after the paste (an Enter) would arrive by now
  const received = log().slice(logBefore);
  results.check("+ Link writes the session id into sessions: and the button becomes ✓ Linked", !!linked, {sessions: sessionsLine(slug), button: await text(linkButton(title))});
  // The hook file of the app's real launch, run as Claude Code would at its next start
  const hookFile = path.join(home, ".agentyard", "hooks", `${created.sessionUuid}.json`);
  let startHook = "";
  try {
    const command = JSON.parse(fs.readFileSync(hookFile, "utf8")).hooks.SessionStart[0].hooks[0].command;
    startHook = childProcess.execFileSync("sh", ["-c", command], {input: "{}", encoding: "utf8", env: {...process.env, AGENTYARD_SESSION_ID: created.id}});
  } catch (error) {
    startHook = `failed: ${error.message}`;
  }
  results.check("the session's SessionStart hook names the linked job", startHook.startsWith("This session is linked to the Agentyard job") && startHook.includes(`/jobs/${slug}.md`), startHook.slice(0, 300));
  results.check("the link notice reaches the session as one bracketed paste, exactly, with no Enter", !!pasted && received === expectedPaste, JSON.stringify(received.slice(0, 400)));
  const linkToasts = (await toasts()).slice(toastsBefore);
  results.check("without the central skill the link still succeeds, with a warning toast and no skill symlink",
    linkToasts.some(t => t.kind.includes("toast-warning") && t.text.includes("agentyard-jobs")) && !linkToasts.some(t => t.kind.includes("toast-error")) && !skillLinks.some(isLink), linkToasts);

  // ---- Share from the row: Claude's review (the stub's answer), then Save file is enabled
  await ctrlShiftO();
  await settle(() => isOpen(), "Jobs open for sharing");
  await click(`${modalRow(slug)}?.querySelector(".jobs-row-share")`, "the row's Share button");
  const shareOpen = await settle(() => cdp.evaluate(`!${byId("share-modal")}.classList.contains("hidden")`), "the Share window");
  results.check("Share on a list row opens the window with Save file disabled", !!shareOpen && await cdp.evaluate(`${byId("share-save")}.disabled`) && await text(byId("share-title")) === `Share "${title}"`);
  await click(byId("share-review"));
  const reviewed = await settle(() => cdp.evaluate(`!${byId("share-save")}.disabled`), "the review", 20000);
  results.check("Review with Claude lists the finding and enables Save file", !!reviewed && (await text(byId("share-findings"))).includes("smoke finding"), await text(byId("share-findings")));
  if (process.env.SMOKE_SHARE_SCREENSHOT) {
    const shot = await cdp.send("Page.captureScreenshot", {format: "png"});
    fs.writeFileSync(process.env.SMOKE_SHARE_SCREENSHOT, Buffer.from(shot.data, "base64"));
  }
  await click(byId("share-word"));
  await cdp.send("Input.insertText", {text: "düzeltmesi"});
  await click(byId("share-word-add"));
  await settle(async () => (await text(byId("share-findings"))).includes("düzeltmesi"), "the added word");
  await click(byId("share-notes"));
  results.check("another selection needs another review", await cdp.evaluate(`${byId("share-save")}.disabled`));
  await click(byId("share-review"));
  await settle(() => cdp.evaluate(`!${byId("share-save")}.disabled`), "the second review", 20000);
  results.check("a word added by the user is still hidden after another review", (await text(byId("share-findings"))).includes("düzeltmesi"), await text(byId("share-findings")));
  await press("Escape", "Escape", 27);
  results.check("Escape closes Share and leaves Jobs open", await cdp.evaluate(`${byId("share-modal")}.classList.contains("hidden")`) && await isOpen());
  await click(byId("jobs-close"));
  await settle(async () => !await isOpen(), "Jobs closed after sharing");

  // ---- ✓ Linked unlinks
  await click(linkButton(title), "✓ Linked");
  const unlinked = await settle(async () => sessionsLine(slug) === "[]" && await text(linkButton(title)) === "+ Link", "the removed link");
  results.check("✓ Linked removes the session id from sessions:", !!unlinked, {sessions: sessionsLine(slug), button: await text(linkButton(title))});

  // ---- + Link with the central skill present: it is linked into the session's project
  fs.mkdirSync(centralSkill, {recursive: true});
  fs.writeFileSync(path.join(centralSkill, "SKILL.md"), "---\nname: agentyard-jobs\ndescription: Keep the linked Agentyard job's checklist up to date.\n---\n# Agentyard jobs\n");
  logBefore = log().length;
  toastsBefore = (await toasts()).length;
  await click(linkButton(title), "+ Link");
  const skillLinked = await settle(async () => sessionsLine(slug) === `[${created.id}]` && skillLinks.every(isLink) && await text(linkButton(title)) === "✓ Linked", "the skill symlinks");
  const relinkToasts = (await toasts()).slice(toastsBefore);
  results.check("with the central skill seeded, + Link symlinks it into the session's project (.claude and .agents)",
    !!skillLinked && skillLinks.every(p => fs.realpathSync(p) === fs.realpathSync(centralSkill)) && !relinkToasts.some(t => /warning|error/.test(t.kind)),
    {links: skillLinks.map(p => [p, isLink(p)]), toasts: relinkToasts});
  await settle(() => log().slice(logBefore).includes(expectedPaste), "the second notice", 3000);

  // ---- Two jobs: Alt+↓ moves the first below the second; List / Cards is saved
  await ctrlShiftO();
  await settle(() => isOpen(), "Jobs reopened");
  await click(byId("jobs-new"));
  await settle(() => cdp.evaluate(`document.activeElement === ${byId("jobs-new-title")}`), "the new job title input");
  await cdp.send("Input.insertText", {text: "İkinci iş"});
  await press("Enter", "Enter", 13);
  const two = await settle(async () => readJob("ikinci-is") !== null && (await rowSlugs("#jobs-list .jobs-row[data-slug]")).length === 2, "two jobs in the list");
  const before = await rowSlugs("#jobs-list .jobs-row[data-slug]");
  results.check("a second job is listed next to the first", !!two, before);
  if (two) {
    const [first, second] = before;
    await click(modalRow(first), "the first job row");
    await settle(() => cdp.evaluate(`document.activeElement === ${modalRow(first)}`), "the first row focused");
    await press("ArrowDown", "ArrowDown", 40, 1); // Alt
    const moved = await settle(async () => JSON.stringify(await rowSlugs("#jobs-list .jobs-row[data-slug]")) === JSON.stringify([second, first]), "the moved row");
    const order = await storedOrder();
    results.check("Alt+↓ moves the first job below the second and saves jobsOrder", !!moved && Array.isArray(order) && order.indexOf(second) < order.indexOf(first) && order.indexOf(first) >= 0,
      {rows: await rowSlugs("#jobs-list .jobs-row[data-slug]"), jobsOrder: order, focused: await cdp.evaluate(`document.activeElement?.dataset?.slug ?? document.activeElement?.id`)});
  }
  await click(byId("jobs-view-cards"));
  const cards = await settle(async () => await cdp.evaluate(`localStorage.getItem("jobsView")`) === "cards" && (await rowSlugs("#jobs-list .jobs-card[data-slug]")).length === 2, "the Cards view");
  results.check("Cards shows the jobs as cards, in the saved order, and saves jobsView", !!cards && JSON.stringify(await rowSlugs("#jobs-list .jobs-card[data-slug]")) === JSON.stringify((await storedOrder()) ?? before),
    {jobsView: await cdp.evaluate(`localStorage.getItem("jobsView")`), cards: await rowSlugs("#jobs-list .jobs-card[data-slug]")});
  await click(byId("jobs-view-list"));
  const list = await settle(async () => await cdp.evaluate(`localStorage.getItem("jobsView")`) === "list" && (await rowSlugs("#jobs-list .jobs-row[data-slug]")).length === 2, "the List view");
  results.check("List switches back and saves jobsView", !!list, {jobsView: await cdp.evaluate(`localStorage.getItem("jobsView")`)});

  // ---- Priority from the detail selector: the keyboard picks High, the file gets priority: high, the row a badge
  const prioritySelect = byId("jobs-priority");
  const priorityLine = (s) => /^priority: (.*)$/m.exec(readJob(s) ?? "")?.[1] ?? null;
  await click(modalRow(slug), "the first job's row");
  await settle(async () => await text(byId("jobs-detail-title")) === title, "the first job in the detail pane");
  await cdp.evaluate(`${prioritySelect}.focus()`);
  await press("ArrowDown", "ArrowDown", 40); // None → High
  const prioritised = await settle(async () => priorityLine(slug) === "high"
    && await text(`${modalRow(slug)}?.querySelector(".jobs-priority-high")`) === "High"
    && await cdp.evaluate(`${prioritySelect}.value`) === "high", "priority: high on disk and the High badge");
  results.check("the detail priority selector writes priority: high and the row shows a High badge", !!prioritised,
    {line: priorityLine(slug), select: await cdp.evaluate(`${prioritySelect}.value`), badge: await text(`${modalRow(slug)}?.querySelector(".jobs-priority")`)});
  results.check("the sidebar row shows the compact H badge", await text(`${sidebarRow(title)}?.querySelector(".jobs-priority-high")`) === "H");
  fs.writeFileSync(path.join(jobsDir, `${slug}.md`), readJob(slug).replace(/^priority: high$/m, "priority: Low"));
  const outsidePriority = await settle(async () => await cdp.evaluate(`${prioritySelect}.value`) === "low"
    && await text(`${modalRow(slug)}?.querySelector(".jobs-priority-low")`) === "Low", "the outside priority edit in the selector");
  results.check("an outside priority edit (Low) reaches the selector and the badge", !!outsidePriority, {select: await cdp.evaluate(`${prioritySelect}.value`)});
  fs.writeFileSync(path.join(jobsDir, `${slug}.md`), readJob(slug).replace(/^priority: Low$/m, "priority: high"));
  await settle(async () => await cdp.evaluate(`${prioritySelect}.value`) === "high", "priority back to high");

  // ---- Column sort: Priority puts the high job first and saves jobsSort; Alt+↓ and dragging are off
  // while sorted; clicking on (Enter on the header button included) gets back to the manual order
  const rowsSelector = "#jobs-list .jobs-row[data-slug]";
  const sortButton = (key) => `document.querySelector(${JSON.stringify(`#jobs-list .jobs-row-head [data-jobs-focus="sort:${key}"]`)})`;
  const storedSort = async () => JSON.parse(await cdp.evaluate(`localStorage.getItem("jobsSort")`) ?? "null");
  const manual = await rowSlugs(rowsSelector);
  const orderBeforeSort = await storedOrder();
  // The second job in the manual order gets High, the first Low, so sorting must swap them
  const setPriorityLine = (s, value) => {
    const content = readJob(s);
    fs.writeFileSync(path.join(jobsDir, `${s}.md`), /^priority: .*$/m.test(content)
      ? content.replace(/^priority: .*$/m, `priority: ${value}`) : content.replace(/^sessions: (.*)$/m, `sessions: $1\npriority: ${value}`));
  };
  if (manual.length === 2) {
    setPriorityLine(manual[0], "low");
    setPriorityLine(manual[1], "high");
  }
  const prioritiesShown = await settle(async () => await text(`${modalRow(manual[1])}?.querySelector(".jobs-priority")`) === "High"
    && await text(`${modalRow(manual[0])}?.querySelector(".jobs-priority")`) === "Low", "Low and High badges in manual order");
  const rowNums = () => cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(rowsSelector)})].map(r => [r.dataset.slug, r.querySelector(".jobs-row-num")?.textContent])`);
  const numsBefore = await rowNums();
  results.check("the list numbers its rows from 1 in the manual order, under a # header",
    JSON.stringify(numsBefore) === JSON.stringify(manual.map((s, i) => [s, String(i + 1)]))
    && await text(`document.querySelector("#jobs-list .jobs-row-head .jobs-row-num")`) === "#", numsBefore);
  results.check("before sorting, the manual order shows Low then High", manual.length === 2 && !!prioritiesShown && JSON.stringify(await rowSlugs(rowsSelector)) === JSON.stringify(manual), manual);
  await click(sortButton("priority"), "the Priority header");
  const sortedAsc = await settle(async () => JSON.stringify(await rowSlugs(rowsSelector)) === JSON.stringify([manual[1], manual[0]])
    && JSON.stringify(await storedSort()) === JSON.stringify({key: "priority", dir: "asc"}), "the list sorted by priority");
  results.check("clicking Priority sorts high first, shows ▲ and the state in aria-label, and saves jobsSort", !!sortedAsc
    && await text(sortButton("priority")) === "Priority▲"
    && await cdp.evaluate(`${sortButton("priority")}.getAttribute("aria-label")`) === "Sort by Priority, sorted ascending",
  {rows: await rowSlugs(rowsSelector), jobsSort: await storedSort(), header: await text(sortButton("priority"))});
  const numsSorted = await rowNums();
  results.check("after sorting by Priority the numbers still run 1..N in the new order",
    JSON.stringify(numsSorted) === JSON.stringify([[manual[1], "1"], [manual[0], "2"]]), numsSorted);
  results.check("the footer says the list is sorted by Priority and rows are not draggable",
    await text(byId("jobs-sort-hint")) === "Sorted by Priority — click the header again for manual order"
    && await cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(rowsSelector)})].every(r => !r.draggable)`),
  {hint: await text(byId("jobs-sort-hint"))});
  await click(modalRow(manual[1]), "the sorted first row");
  await settle(() => cdp.evaluate(`document.activeElement === ${modalRow(manual[1])}`), "the sorted first row focused");
  await press("ArrowDown", "ArrowDown", 40, 1); // Alt
  await sleep(400);
  results.check("Alt+↓ does nothing while sorted (rows and jobsOrder unchanged)",
    JSON.stringify(await rowSlugs(rowsSelector)) === JSON.stringify([manual[1], manual[0]]) && JSON.stringify(await storedOrder()) === JSON.stringify(orderBeforeSort),
    {rows: await rowSlugs(rowsSelector), jobsOrder: await storedOrder()});
  await press("ArrowDown", "ArrowDown", 40);
  results.check("plain ↓ still moves the selection along the sorted order",
    !!await settle(() => cdp.evaluate(`document.activeElement === ${modalRow(manual[0])}`), "the second sorted row selected"));
  await click(sortButton("priority"), "the Priority header again");
  const sortedDesc = await settle(async () => JSON.stringify(await storedSort()) === JSON.stringify({key: "priority", dir: "desc"})
    && await text(sortButton("priority")) === "Priority▼", "the descending sort");
  results.check("a second click sorts descending (▼)", !!sortedDesc, {jobsSort: await storedSort()});
  await cdp.evaluate(`${sortButton("priority")}.focus()`);
  // A button activates on the Enter keypress, which only a char event produces
  await keyEvent("rawKeyDown", "Enter", "Enter", 13, 0);
  await cdp.send("Input.dispatchKeyEvent", {type: "char", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13});
  await keyEvent("keyUp", "Enter", "Enter", 13, 0);
  const manualBack = await settle(async () => await storedSort() === null && JSON.stringify(await rowSlugs(rowsSelector)) === JSON.stringify(manual)
    && await cdp.evaluate(`${byId("jobs-sort-hint")}.classList.contains("hidden")`), "the manual order back");
  results.check("Enter on the header button turns the sort off: manual order, no jobsSort, no hint, rows draggable", !!manualBack
    && await cdp.evaluate(`[...document.querySelectorAll(${JSON.stringify(rowsSelector)})].every(r => r.draggable)`) && await isOpen(),
  {rows: await rowSlugs(rowsSelector), jobsSort: await storedSort(), open: await isOpen()});

  // ---- A hand-made file whose name is not a slug is listed; ticking the second of two equal items flips that line
  const handSlug = "HBY-347";
  const handTitle = "HBY-347 hand-made";
  const handContent = `# ${handTitle}\n\n- [ ] Run tests\n- [ ] Run tests\n`;
  fs.writeFileSync(path.join(jobsDir, `${handSlug}.md`), handContent);
  const handRow = await settle(async () => await text(`${modalRow(handSlug)}?.querySelector(".jobs-name")`) === handTitle, "the hand-made job in the list", 10000);
  results.check(`a hand-made ${handSlug}.md appears in the Jobs list`, !!handRow, {rows: await rowSlugs("#jobs-list .jobs-row[data-slug]"), files: fs.readdirSync(jobsDir)});
  if (handRow) {
    await click(modalRow(handSlug), "the hand-made job row");
    const handReady = await settle(async () => await text(byId("jobs-detail-title")) === handTitle
      && await cdp.evaluate(`[...${byId("jobs-checklist")}.querySelectorAll(".jobs-check")].filter(b => !b.disabled).length`) === 2, "the hand-made job's two checkboxes");
    if (handReady) await click(`${byId("jobs-checklist")}.querySelectorAll(".jobs-check")[1]`, "the second Run tests checkbox");
    const secondTicked = await settle(() => readJob(handSlug) === handContent.replace(/- \[ \] Run tests\n$/, "- [x] Run tests\n"), "the second line ticked");
    results.check("ticking the second of two equal items writes - [x] on that line only", !!handReady && !!secondTicked, {file: readJob(handSlug), detail: await text(byId("jobs-detail-title"))});
    if (secondTicked) {
      results.check("a job without notes shows the placeholder in #jobs-notes", !!await settle(async () => (await text(byId("jobs-notes"))).startsWith("No notes."), "the notes placeholder"));
      fs.appendFileSync(path.join(jobsDir, `${handSlug}.md`), "\n## Notes\n\nSmoke note <b>raw</b>\n");
      const notesShown = await settle(async () => await text(byId("jobs-notes")) === "Smoke note <b>raw</b>", "the notes written into the file");
      results.check("notes written into the job file appear in #jobs-notes as plain text", !!notesShown, {notes: await text(byId("jobs-notes"))});
    }
  }
  // ---- Checklist items: double-click edits a line; F2 edits and Delete inside the input stays text editing;
  // × → No keeps the item, × → Yes removes its line
  const checkRow = (i) => `${byId("jobs-checklist")}.querySelectorAll(".jobs-check-row")[${i}]`;
  const editInput = `${byId("jobs-checklist")}.querySelector(".jobs-item-edit-input")`;
  const itemConfirmShown = () => cdp.evaluate(`!!${byId("jobs-checklist")}.querySelector(".jobs-item-confirm")`);
  await click(modalRow(slug), "the first job's row");
  await settle(async () => await text(byId("jobs-detail-title")) === title && await cdp.evaluate(`${byId("jobs-checklist")}.querySelectorAll(".jobs-check-row").length`) === 3, "the first job's three items");
  const textPos = await cdp.evaluate(`(() => { const el = ${checkRow(2)}.querySelector(".jobs-check-text"); el.scrollIntoView({block: "nearest"}); const r = el.getBoundingClientRect(); return {x: r.x + 4, y: r.y + r.height / 2}; })()`);
  for (const clickCount of [1, 2]) {
    await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: textPos.x, y: textPos.y, button: "left", clickCount});
    await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: textPos.x, y: textPos.y, button: "left", clickCount});
  }
  const editing = await settle(async () => await cdp.evaluate(`document.activeElement === ${editInput}`) && await cdp.evaluate(`${editInput}.value`) === items[2], "the inline edit input");
  results.check("double-clicking an item's text opens the inline edit with its text, without ticking it", !!editing && readJob(slug).includes(`- [ ] ${items[2]}`), {file: readJob(slug)});
  const edited = "Testleri yeniden çalıştır";
  await cdp.send("Input.insertText", {text: edited}); // the text is selected, so this replaces it
  await press("Enter", "Enter", 13);
  const editSaved = await settle(async () => readJob(slug)?.includes(`- [ ] ${edited}\n`) && !readJob(slug).includes(items[2])
    && await text(`${checkRow(2)}?.querySelector(".jobs-check-text")`) === edited, "the edited line on disk");
  results.check("Enter saves the edit: only that line's text changes in the file", !!editSaved, {file: readJob(slug)});

  const fileBeforeF2 = readJob(slug);
  await cdp.evaluate(`${checkRow(0)}.querySelector(".jobs-check").focus()`);
  await press("F2", "F2", 113);
  const f2Editing = await settle(async () => await cdp.evaluate(`document.activeElement === ${editInput}`), "the F2 edit input");
  await press("End", "End", 35);
  await press("Delete", "Delete", 46);
  await sleep(300);
  results.check("F2 on an item row edits it, and Delete inside the input opens no confirmation", !!f2Editing && !await itemConfirmShown()
    && await cdp.evaluate(`${byId("jobs-delete-confirm")}.classList.contains("hidden")`) && await cdp.evaluate(`document.activeElement === ${editInput}`), {confirm: await itemConfirmShown()});
  await press("Escape", "Escape", 27);
  const editCancelled = await settle(async () => !await cdp.evaluate(`!!${editInput}`) && await isOpen(), "the edit cancelled by Esc");
  results.check("Esc cancels the item edit, keeps the modal open and the file unchanged", !!editCancelled && readJob(slug) === fileBeforeF2);

  await click(`${checkRow(1)}.querySelector(".jobs-item-remove")`, "the second item's ×");
  const itemAsked = await settle(async () => await itemConfirmShown() && await cdp.evaluate(`document.activeElement?.classList.contains("jobs-item-no")`), "Delete item? with No focused");
  results.check("× asks Delete item? on the row with No focused", !!itemAsked && (await text(`${checkRow(1)}.querySelector(".jobs-item-confirm")`))?.startsWith("Delete item?"));
  await click(`${checkRow(1)}.querySelector(".jobs-item-no")`, "No");
  const itemKept = await settle(async () => !await itemConfirmShown(), "the item confirmation closed");
  results.check("No keeps the item", !!itemKept && readJob(slug).includes(`- [x] ${items[1]}`));
  await click(`${checkRow(1)}.querySelector(".jobs-item-remove")`, "the second item's ×");
  await settle(() => itemConfirmShown(), "Delete item? again");
  await click(`${checkRow(1)}.querySelector(".jobs-item-yes")`, "Yes");
  const itemRemoved = await settle(async () => !readJob(slug)?.includes(items[1])
    && await cdp.evaluate(`${byId("jobs-checklist")}.querySelectorAll(".jobs-check-row").length`) === 2, "the removed item");
  results.check("Yes removes the item's line from the file and the checklist", !!itemRemoved && readJob(slug).includes(`- [x] ${items[0]}\n- [ ] ${edited}`), {file: readJob(slug)});

  // ---- Filter bar: / focuses the search, terms filter live, chips filter and persist, Clear restores,
  // and / typed in the new-title input stays in that input
  const slash = async () => {
    await cdp.send("Input.dispatchKeyEvent", {type: "keyDown", key: "/", code: "Slash", text: "/", windowsVirtualKeyCode: 191});
    await keyEvent("keyUp", "/", "Slash", 191, 0);
  };
  const shownRows = () => rowSlugs(rowsSelector);
  const chip = (group, value) => `document.querySelector(${JSON.stringify(`[data-jobs-${group}-chip="${value}"]`)})`;
  const storedFilters = async () => JSON.parse(await cdp.evaluate(`localStorage.getItem("jobsFilters")`) ?? "null");
  const allRows = await shownRows();
  results.check("three jobs are listed before filtering", allRows.length === 3, allRows);
  const fullTitles = {[slug]: title, [handSlug]: handTitle, "ikinci-is": "İkinci iş"};
  const firstName = `${modalRow(allRows[0])}?.querySelector(".jobs-name")`;
  const firstTooltip = await cdp.evaluate(`${firstName}?.getAttribute("title") ?? null`);
  results.check("the first row's title element carries the job's full title as its tooltip",
    !!fullTitles[allRows[0]] && firstTooltip === fullTitles[allRows[0]] && await text(firstName) === fullTitles[allRows[0]], {row: allRows[0], tooltip: firstTooltip});
  // SMOKE_JOBS_SCREENSHOT=<file.png> saves a picture of the Jobs list here, for visual checks
  if (process.env.SMOKE_JOBS_SCREENSHOT) {
    const shot = await cdp.send("Page.captureScreenshot", {format: "png"});
    fs.writeFileSync(process.env.SMOKE_JOBS_SCREENSHOT, Buffer.from(shot.data, "base64"));
    console.log(`Jobs screenshot saved: ${process.env.SMOKE_JOBS_SCREENSHOT}`);
  }
  await click(modalRow(slug), "a job row");
  await settle(() => cdp.evaluate(`document.activeElement === ${modalRow(slug)}`), "a focused job row");
  await slash();
  const searchFocused = await settle(() => cdp.evaluate(`document.activeElement === ${byId("jobs-search")}`), "the search box focused by /");
  results.check("/ on the list focuses the search box", !!searchFocused && await cdp.evaluate(`${byId("jobs-search")}.value`) === "");
  await cdp.send("Input.insertText", {text: "SMOKE raw"});
  const searched = await settle(async () => JSON.stringify(await shownRows()) === JSON.stringify([handSlug]), "only the job whose notes match");
  results.check("typing terms filters live on title, items and notes, with the shown count", !!searched
    && (await text(byId("jobs-summary"))).startsWith("1 of 3 shown · ") && await cdp.evaluate(`!${byId("jobs-filters-clear")}.classList.contains("hidden")`),
  {rows: await shownRows(), summary: await text(byId("jobs-summary"))});
  await press("Escape", "Escape", 27);
  const searchCleared = await settle(async () => (await shownRows()).length === 3 && await cdp.evaluate(`${byId("jobs-search")}.value`) === "" && await isOpen(), "the search cleared by Esc");
  await cdp.send("Input.insertText", {text: "İKİNCİ"});
  const turkish = await settle(async () => JSON.stringify(await shownRows()) === JSON.stringify(["ikinci-is"]), "the Turkish-cased match");
  await press("Escape", "Escape", 27);
  await settle(async () => (await shownRows()).length === 3, "the search cleared again");
  await press("Escape", "Escape", 27);
  const leftSearch = await settle(async () => await isOpen() && await cdp.evaluate(`document.activeElement !== ${byId("jobs-search")}`), "Esc leaving the empty search box");
  results.check("Esc clears a non-empty search first, İKİNCİ finds İkinci iş, and Esc on the empty box leaves it with the modal open", !!searchCleared && !!turkish && !!leftSearch);

  const menuOpen = (kind) => cdp.evaluate(`!${byId(`jobs-${kind}-menu`)}.classList.contains("hidden")`);
  const focusInMenu = (kind) => cdp.evaluate(`${byId(`jobs-${kind}-menu`)}.contains(document.activeElement)`);
  const label = (kind) => text(byId(`jobs-${kind}-filter`));
  results.check("both dropdowns read Any before filtering", await label("priority") === "Priority: Any" && await label("status") === "Status: Any");
  await click(byId("jobs-priority-filter"), "the Priority dropdown");
  const priorityOpen = await settle(async () => await menuOpen("priority")
    && await cdp.evaluate(`${byId("jobs-priority-filter")}.getAttribute("aria-expanded")`) === "true"
    && await cdp.evaluate(`document.activeElement === ${chip("priority", "high")}`), "the Priority popover with High focused");
  results.check("clicking Priority opens its popover (aria-expanded) with the first option focused", !!priorityOpen);
  await click(chip("priority", "high"), "the High option");
  const highOnly = await settle(async () => JSON.stringify(await shownRows()) === JSON.stringify(["ikinci-is"])
    && JSON.stringify(await storedFilters()) === JSON.stringify({priority: ["high"], status: []}) && await label("priority") === "Priority: High", "only the High job");
  const rowTops = await cdp.evaluate(`["jobs-search", "jobs-priority-filter", "jobs-status-filter", "jobs-filters-clear"].map(id => Math.round(document.getElementById(id).getBoundingClientRect().top + document.getElementById(id).getBoundingClientRect().height / 2))`);
  results.check("search, both dropdowns and Clear sit on one row", new Set(rowTops).size === 1, {rowTops, width: await cdp.evaluate(`${byId("jobs-filter-bar")}.getBoundingClientRect().width`)});
  results.check("ticking High filters at once, the button reads Priority: High, jobsFilters is saved and the popover stays open", !!highOnly && await menuOpen("priority"),
    {rows: await shownRows(), jobsFilters: await storedFilters(), label: await label("priority")});
  fs.appendFileSync(path.join(jobsDir, `${slug}.md`), "\n");
  await sleep(1500); // the watcher's jobs-changed re-render
  results.check("a watcher re-render keeps the popover open with the focus inside", await menuOpen("priority") && await focusInMenu("priority"));
  await press("ArrowDown", "ArrowDown", 40);
  const arrowMoved = await settle(() => cdp.evaluate(`document.activeElement === ${chip("priority", "medium")}`), "Medium focused by ↓");
  await press("Escape", "Escape", 27);
  const escClosed = await settle(async () => !await menuOpen("priority") && await isOpen()
    && await cdp.evaluate(`document.activeElement === ${byId("jobs-priority-filter")}`), "the popover closed by Esc");
  results.check("↓ moves to the next option; Esc closes the popover, returns focus to its button and keeps the modal open", !!arrowMoved && !!escClosed);

  await click(byId("jobs-status-filter"), "the Status dropdown");
  await settle(() => menuOpen("status"), "the Status popover");
  await click(chip("status", "none"), "the No session option");
  await click(byId("jobs-priority-filter"), "the Priority dropdown again");
  const oneAtATime = await settle(async () => await menuOpen("priority") && !await menuOpen("status"), "only the Priority popover open");
  await press(" ", "Space", 32); // High has the focus: Space unticks it
  const noSession = await settle(async () => JSON.stringify((await shownRows()).sort()) === JSON.stringify([handSlug, "ikinci-is"].sort())
    && JSON.stringify(await storedFilters()) === JSON.stringify({priority: [], status: ["none"]})
    && await label("status") === "Status: No session" && await label("priority") === "Priority: Any", "the jobs without a session");
  results.check("one popover at a time; Space unticks High; No session leaves out the job linked to a live session",
    !!oneAtATime && !!noSession, {rows: await shownRows(), jobsFilters: await storedFilters(), status: await label("status")});
  await click(`document.querySelector("#jobs-modal .modal-title")`, "the modal title, outside the popover");
  results.check("a click outside the popover closes it and keeps the modal open",
    !!await settle(async () => !await menuOpen("priority"), "the popover closed by an outside click") && await isOpen());
  await click(byId("jobs-filters-clear"), "Clear");
  const cleared = await settle(async () => JSON.stringify(await shownRows()) === JSON.stringify(allRows)
    && JSON.stringify(await storedFilters()) === JSON.stringify({priority: [], status: []})
    && await cdp.evaluate(`${byId("jobs-filters-clear")}.classList.contains("hidden")`)
    && await label("priority") === "Priority: Any" && await label("status") === "Status: Any", "every job back after Clear");
  results.check("Clear restores every job, empties jobsFilters, resets both labels to Any and hides itself", !!cleared, {rows: await shownRows(), jobsFilters: await storedFilters()});

  await click(byId("jobs-new"));
  await settle(() => cdp.evaluate(`document.activeElement === ${byId("jobs-new-title")}`), "the new job title input");
  await slash();
  await sleep(200);
  results.check("/ typed in the new-title input stays there and does not focus the search",
    await cdp.evaluate(`document.activeElement === ${byId("jobs-new-title")} && ${byId("jobs-new-title")}.value === "/"`), {value: await cdp.evaluate(`${byId("jobs-new-title")}.value`)});
  await press("Escape", "Escape", 27);
  await settle(async () => await cdp.evaluate(`${byId("jobs-new-title")}.classList.contains("hidden")`), "the title input closed");

  // ---- Rename: F2 on the list + Esc cancels; an empty title is refused; Enter saves to the same file
  const titleInput = byId("jobs-title-input");
  const titleEditing = () => cdp.evaluate(`!${titleInput}.classList.contains("hidden") && document.activeElement === ${titleInput}`);
  const handBefore = readJob(handSlug);
  await click(modalRow(handSlug), "the hand-made job row");
  await settle(async () => await text(byId("jobs-detail-title")) === handTitle && await cdp.evaluate(`document.activeElement === ${modalRow(handSlug)}`), "the hand-made job selected");
  await press("F2", "F2", 113);
  const f2Title = await settle(async () => await titleEditing() && await cdp.evaluate(`${titleInput}.value`) === handTitle
    && await cdp.evaluate(`${titleInput}.selectionStart === 0 && ${titleInput}.selectionEnd === ${titleInput}.value.length`), "the title editor from F2");
  await press("Escape", "Escape", 27);
  const titleCancelled = await settle(async () => await cdp.evaluate(`${titleInput}.classList.contains("hidden")`) && await isOpen()
    && await text(byId("jobs-detail-title")) === handTitle, "the title edit cancelled");
  results.check("F2 on the list opens the title editor with the text selected; Esc cancels it and keeps the modal open",
    !!f2Title && !!titleCancelled && readJob(handSlug) === handBefore);
  await click(byId("jobs-title-edit"), "the rename pencil");
  await settle(() => titleEditing(), "the title editor from the pencil");
  const toastsBeforeEmpty = (await toasts()).length;
  await cdp.send("Input.insertText", {text: "   "});
  await press("Enter", "Enter", 13);
  const refused = await settle(async () => (await toasts()).slice(toastsBeforeEmpty).some(t => t.kind.includes("toast-error") && t.text.includes("jobs-set-title failed")), "the refused empty title");
  results.check("an empty title is refused with an error toast, the editor stays open and the file is unchanged",
    !!refused && await titleEditing() && readJob(handSlug) === handBefore, (await toasts()).slice(toastsBeforeEmpty));
  // That error was the expected one: drop it so the no-error-toast check below stays meaningful
  await cdp.evaluate(`window.__smokeJobsToasts = window.__smokeJobsToasts.filter(t => !t.text.includes("jobs-set-title failed"))`);
  const renamed = "HBY-347: renamed #2";
  await cdp.evaluate(`${titleInput}.select()`);
  await cdp.send("Input.insertText", {text: renamed});
  await press("Enter", "Enter", 13);
  const renameSaved = await settle(async () => await text(`${modalRow(handSlug)}?.querySelector(".jobs-name")`) === renamed
    && await cdp.evaluate(`!!${sidebarRow(renamed)}`) && await text(byId("jobs-detail-title")) === renamed, "the new title in the list, the detail and the sidebar");
  const renamedFile = readJob(handSlug) ?? "";
  results.check("Enter saves: the row, the detail and the sidebar show the new title; the same file holds it (quoted) and its H1",
    !!renameSaved && renamedFile.includes(`title: "${renamed}"`) && renamedFile.includes(`# ${renamed}\n`)
    && renamedFile.includes(handBefore.slice(handBefore.indexOf("\n"))) && fs.existsSync(path.join(jobsDir, `${handSlug}.md`)),
  {file: renamedFile, files: fs.readdirSync(jobsDir)});

  // ---- Delete: Delete key + Esc and the button + No keep the job; Yes removes the file, the row, the order entry
  const delSlug = "ikinci-is";
  const delTitle = "İkinci iş";
  const confirmShown = () => cdp.evaluate(`!${byId("jobs-delete-confirm")}.classList.contains("hidden")`);
  const delPrompt = `Delete "${delTitle}" permanently?`;
  await click(modalRow(delSlug), "the job to delete");
  await settle(async () => await text(byId("jobs-detail-title")) === delTitle && await cdp.evaluate(`document.activeElement === ${modalRow(delSlug)}`), "the job to delete selected");
  await press("Delete", "Delete", 46);
  const askedByKey = await settle(async () => await confirmShown() && await text(byId("jobs-delete-text")) === delPrompt, "the delete confirmation from the Delete key");
  results.check("the Delete key on the list asks inline with the exact text", !!askedByKey, {text: await text(byId("jobs-delete-text"))});
  await press("Escape", "Escape", 27);
  const escKept = await settle(async () => !await confirmShown() && await isOpen(), "the confirmation cancelled by Esc");
  results.check("Esc cancels the confirmation, keeps the modal open and the file", !!escKept && readJob(delSlug) !== null, {open: await isOpen(), confirm: await confirmShown()});
  await click(byId("jobs-delete"), "Delete job");
  await settle(() => confirmShown(), "the confirmation from the button");
  await click(byId("jobs-delete-no"), "No");
  const noKept = await settle(async () => !await confirmShown(), "the confirmation cancelled by No");
  results.check("No cancels the confirmation and keeps the file", !!noKept && readJob(delSlug) !== null);
  results.check("a job without sessions offers no session delete", await cdp.evaluate(`${byId("jobs-delete-sessions-row")}.classList.contains("hidden")`));
  await click(modalRow(slug), "the linked job");
  await settle(async () => await text(byId("jobs-detail-title")) !== delTitle, "the linked job selected");
  await click(byId("jobs-delete"), "Delete job");
  await settle(() => confirmShown(), "the confirmation of the linked job");
  results.check("a linked job offers to delete its session too, not ticked",
    (await text(byId("jobs-delete-sessions-text"))).startsWith("Also delete its session") && !await cdp.evaluate(`${byId("jobs-delete-sessions")}.checked`), await text(byId("jobs-delete-sessions-text")));
  await click(byId("jobs-delete-no"), "No");
  await click(modalRow(delSlug), "the job to delete");
  await settle(async () => await text(byId("jobs-detail-title")) === delTitle, "the job to delete selected again");
  const delToastsBefore = (await toasts()).length;
  await click(byId("jobs-delete"), "Delete job");
  await settle(() => confirmShown(), "the confirmation from the button");
  await click(byId("jobs-delete-yes"), "Yes");
  const deleted = await settle(async () => readJob(delSlug) === null && !await cdp.evaluate(`!!${modalRow(delSlug)}`)
    && !(await storedOrder() ?? []).includes(delSlug) && !await cdp.evaluate(`!!${sidebarRow(delTitle)}`), "the deleted job gone everywhere");
  const delToasts = (await toasts()).slice(delToastsBefore);
  results.check("Yes deletes the file, the row, the sidebar row and the jobsOrder entry, with a Deleted toast", !!deleted
    && delToasts.some(t => t.text.includes(`Deleted "${delTitle}"`)) && !await confirmShown()
    && [slug, handSlug].includes(await cdp.evaluate(`document.querySelector("#jobs-list .jobs-row.selected")?.dataset.slug ?? null`)),
  {files: fs.readdirSync(jobsDir), jobsOrder: await storedOrder(), toasts: delToasts, selected: await cdp.evaluate(`document.querySelector("#jobs-list .jobs-row.selected")?.dataset.slug ?? null`)});

  // ---- Delete typed in the new job title input is text editing, not a delete request
  await click(byId("jobs-new"));
  await settle(() => cdp.evaluate(`document.activeElement === ${byId("jobs-new-title")}`), "the new job title input");
  await cdp.send("Input.insertText", {text: "abc"});
  await press("ArrowLeft", "ArrowLeft", 37);
  await press("Delete", "Delete", 46);
  await sleep(300);
  results.check("Delete in #jobs-new-title edits the text and opens no delete confirmation",
    !await confirmShown() && await cdp.evaluate(`${byId("jobs-new-title")}.value`) === "ab", {value: await cdp.evaluate(`${byId("jobs-new-title")}.value`)});
  await press("Escape", "Escape", 27);
  await settle(async () => await cdp.evaluate(`${byId("jobs-new-title")}.classList.contains("hidden")`), "the title input closed");

  // ---- A confirmation for a job whose file is removed outside the app goes away
  await click(modalRow(handSlug), "the hand-made job row");
  await settle(() => cdp.evaluate(`document.activeElement === ${modalRow(handSlug)}`), "the hand-made row focused");
  await press("Delete", "Delete", 46);
  const askedHand = await settle(() => confirmShown(), "the confirmation for the hand-made job");
  fs.unlinkSync(path.join(jobsDir, `${handSlug}.md`));
  const goneOutside = await settle(async () => !await confirmShown() && !await cdp.evaluate(`!!${modalRow(handSlug)}`) && await isOpen(), "the confirmation hidden after the outside delete", 10000);
  results.check("removing the selected job's file outside the app hides its open delete confirmation", !!askedHand && !!goneOutside,
    {confirm: await confirmShown(), row: await cdp.evaluate(`!!${modalRow(handSlug)}`)});

  await click(byId("jobs-close"));
  results.check("Jobs closes with its close button", !!await settle(async () => !await isOpen(), "Jobs closed"));

  // SMOKE_SIDEBAR_SCREENSHOT=<file.png> seeds long-titled jobs next to the linked one, saves a picture
  // of the sidebar JOBS section and removes them again
  if (process.env.SMOKE_SIDEBAR_SCREENSHOT) {
    const extra = [
      ["sidebar-shot-1", "Ödeme servisinde para birimi yuvarlama hatasını düzelt", "high"],
      ["sidebar-shot-2", "Kullanıcı profil sayfasının yeniden tasarımı ve erişilebilirlik", "medium"],
      ["sidebar-shot-3", "Short one", null],
      ["sidebar-shot-4", "İçerik yönetim paneli için toplu dışa aktarma özelliği", "low"],
      ["sidebar-shot-5", "Bildirim ayarları", "high"],
    ];
    for (const [id, t, prio] of extra) {
      fs.writeFileSync(path.join(jobsDir, `${id}.md`), `---\ntitle: ${t}\n${prio ? `priority: ${prio}\n` : ""}sessions: []\n---\n# ${t}\n\n- [x] a\n- [ ] b\n- [ ] c\n`);
    }
    await settle(async () => await cdp.evaluate(`document.querySelectorAll("#jobs-sidebar-list .sidebar-job-row").length`) >= 6, "six sidebar job rows", 10000);
    const rect = await cdp.evaluate(`(() => { const r = document.getElementById("jobs-section").getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height}; })()`);
    const shot = await cdp.send("Page.captureScreenshot", {format: "png", clip: {...rect, scale: 2}});
    fs.writeFileSync(process.env.SMOKE_SIDEBAR_SCREENSHOT, Buffer.from(shot.data, "base64"));
    const rowHeights = await cdp.evaluate(`[...document.querySelectorAll("#jobs-sidebar-list .sidebar-job-row")].map(r => Math.round(r.getBoundingClientRect().height))`);
    const buttonBoxes = await cdp.evaluate(`[...document.querySelectorAll("#jobs-sidebar-list .sidebar-job-link-btn")].map(b => [b.textContent, Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)])`);
    console.log(`Sidebar screenshot saved: ${process.env.SMOKE_SIDEBAR_SCREENSHOT} rows=${JSON.stringify(rowHeights)} buttons=${JSON.stringify(buttonBoxes)}`);
    for (const [id] of extra) fs.unlinkSync(path.join(jobsDir, `${id}.md`));
    await settle(async () => await cdp.evaluate(`document.querySelectorAll("#jobs-sidebar-list .sidebar-job-row").length`) < 6, "the seeded rows gone", 10000);
  }

  const errorToasts = (await toasts()).filter(t => t.kind.includes("toast-error"));
  results.check("Jobs showed no error toast", errorToasts.length === 0, errorToasts.slice(0, 3));
  results.check("Jobs logged no uncaught exception or console error", pageErrors.length === 0, pageErrors.slice(0, 5));
  return storedOrder();
}

// Every process the run started (Electron, xvfb-run, PTY shells, the stub claude) is gone. PTY
// children live in their own sessions, so the process group alone does not cover them; they all
// carry the temp folder in their arguments (HOME paths, --user-data-dir).
async function checkNothingLeft(results, app, tempRoot, label) {
  const survivors = () => {
    const found = [];
    for (const args of [["-af", tempRoot], ["-a", "-g", String(app.child.pid)]]) {
      const out = childProcess.spawnSync("pgrep", args, {encoding: "utf8"}).stdout.trim();
      if (out) found.push(...out.split("\n").filter(l => !l.startsWith(`${process.pid} `)));
    }
    return found.length ? found : null;
  };
  const left = await waitFor(async () => !survivors(), "the app's processes to exit", 8000).then(() => null, () => survivors());
  results.check(`no process of the ${label} is left running (Electron, shells, claude)`, !left, left?.slice(0, 5));
}

// A reload re-runs the preload and the renderer while the PTY lives on in main: IPC, the preload API,
// the terminal and the keyboard path must all work again, with real output as the evidence.
async function checkReload(cdp, results, home, created) {
  const log = () => { try { return fs.readFileSync(path.join(home, STUB_LOG), "utf8"); } catch { return ""; } };
  await cdp.send("Page.reload");
  await waitFor(() => cdp.evaluate(`!!document.querySelector(".sidebar") && !!window.agentyard`), "the page after reload");
  results.check("preload API is present after reload", await cdp.evaluate(`typeof window.agentyard.invoke === "function"`));
  const sessions = await cdp.evaluate(`window.agentyard.invoke("get-all-sessions")`);
  results.check("invoke works after reload", Array.isArray(sessions) && sessions.some(s => s.id === created.id), sessions.map?.(s => s.id));

  // The new xterm starts empty (the PTY's earlier output is not replayed), so "drawn" means: the
  // session's tab is back and selecting it shows a visible terminal with rows
  const tabSelector = JSON.stringify(`#tabs .tab[data-session-id="${created.id}"]`);
  await waitFor(() => cdp.evaluate(`!!document.querySelector(${tabSelector})`), "the session's tab after reload", 30000);
  await cdp.evaluate(`document.querySelector(${tabSelector}).click(); 1`);
  const visibleTerminal = `(() => {
    for (const el of document.querySelectorAll(".xterm")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && el.querySelectorAll(".xterm-rows > div").length > 0) return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    }
    return null;
  })()`;
  const pos = await waitFor(() => cdp.evaluate(visibleTerminal), "a visible terminal with rows after reload", 30000);
  results.check("the session's terminal is drawn again after reload", !!pos, pos);
  await cdp.send("Input.dispatchMouseEvent", {type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1});
  await cdp.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1});
  await cdp.send("Input.insertText", {text: "smoke-after-reload"});
  await waitFor(() => log().includes("smoke-after-reload"), "typed input in the PTY after reload");
  await waitFor(() => cdp.evaluate(`${textOfTerminals}.includes("smoke-after-reload")`), "the echo of the post-reload input in xterm");
  results.check("typed input reaches the PTY and its echo is drawn after reload", true);
}

function checkRejections(app, results, expectRogue) {
  const lines = app.output.split("\n").filter(l => l.includes("Rejected IPC"));
  const unexpected = lines.filter(l => !expectRogue || !l.includes("rogue.html"));
  results.check("the trusted page had no IPC rejected", unexpected.length === 0, unexpected.slice(0, 3));
}

function checkConsole(app, results) {
  // The deliberate attacks above are the only errors allowed
  const allowed = /x:\/\/bad|inline|unsafe-eval|EvalError|example\.com/;
  const unexpected = app.consoleErrors.filter(e => !allowed.test(e));
  results.check("no unexpected page errors", unexpected.length === 0, unexpected.slice(0, 5));
}

async function run(results, {packaged, home, tempRoot}) {
  const scratch = path.join(tempRoot, "pages");
  fs.mkdirSync(scratch);
  const roguePage = path.join(scratch, "rogue.html");
  fs.writeFileSync(roguePage, "<!doctype html><title>rogue</title>");
  const probePreload = path.join(scratch, "probe-preload.js");
  fs.writeFileSync(probePreload, `
    const {contextBridge} = require("electron");
    let fsLoaded = false;
    try { require("fs"); fsLoaded = true; } catch {}
    contextBridge.exposeInMainWorld("probe", {fsLoaded, sandboxed: process.sandboxed === true});
  `);

  seedHome(home);
  const electronBinary = require(path.join(REPO, "node_modules", "electron"));
  const entries = seededStorageEntries();

  // localStorage as the old window settings wrote it, for each possible userData folder
  for (const name of userDataNames()) {
    const [seedFile, seedArgs] = displayCommand(electronBinary, ["--no-sandbox", __filename, "--seed-storage"]);
    const seeder = childProcess.spawnSync(seedFile, seedArgs, {
      env: childEnv(home, {
        SMOKE_USER_DATA: path.join(home, ".config", name),
        SMOKE_SEED_PAGE: roguePage,
        SMOKE_SEED_ENTRIES: JSON.stringify(entries),
      }),
      cwd: home,
      timeout: 30000,
      encoding: "utf8",
    });
    if (seeder.status !== 0) throw new Error(`Seeding localStorage failed (${seeder.status}): ${seeder.stderr}`);
  }

  let launchSpec;
  let appDir = REPO;
  if (packaged) {
    const source = path.join(REPO, "dist", "linux-unpacked");
    if (!fs.existsSync(path.join(source, "agentyard"))) throw new Error("dist/linux-unpacked/agentyard is missing: run npm run pack");
    appDir = path.join(tempRoot, "Çalışma Dizini", "paket");
    fs.mkdirSync(path.dirname(appDir), {recursive: true});
    fs.cpSync(source, appDir, {recursive: true, verbatimSymlinks: true});
    launchSpec = {binary: path.join(appDir, "agentyard"), args: ["--no-sandbox", "--remote-debugging-port=0"]};
  } else {
    launchSpec = {binary: electronBinary, args: ["-r", __filename, "--no-sandbox", "--remote-debugging-port=0", REPO]};
  }
  const env = childEnv(home, {SMOKE_ROGUE_PAGE: roguePage, SMOKE_PROBE_PRELOAD: probePreload});
  // Both launch specs pass --no-sandbox (chrome-sandbox is not SUID here), so the OS layer is never exercised
  if (launchSpec.args.includes("--no-sandbox")) {
    results.skip(`OS sandbox layer of sandbox: true (${packaged ? "packaged" : "checkout"})`, "--no-sandbox is used; only the JS layer (no Node in the page or the preload) is checked");
  }

  console.log(`--- First start (${packaged ? "packaged" : "checkout"}): saved data, isolation, UI`);
  let created;
  let jobsOrderSaved = null;
  const first = await startApp({...launchSpec, env});
  try {
    const url = await first.cdp.evaluate("location.href");
    const expectedUrl = pathToFileURL(path.join(appDir, ...(packaged ? ["resources", "app.asar"] : []), "index.html")).href;
    results.check("page URL is index.html where the app lives", url === expectedUrl, url);
    await waitFor(() => first.cdp.evaluate(`!!document.querySelector(".sidebar") && !!window.agentyard`), "the page");

    await checkIsolation(first.cdp, results, home);
    await checkSeededData(first.cdp, results, entries);
    // xterm draws in requestAnimationFrame: without frames PTY output arrives but never reaches the DOM
    results.check("the page gets animation frames", await first.cdp.evaluate(`new Promise(r => { requestAnimationFrame(() => r(true)); setTimeout(() => r(false), 2000); })`));
    created = await checkNewSession(first.cdp, results, home);
    await checkTerminalFind(first.cdp, results);
    await checkLearn(first.cdp, results, home, created);
    jobsOrderSaved = await checkJobs(first.cdp, results, home, created);
    await checkReload(first.cdp, results, home, created);

    if (packaged) {
      results.skip("rejected sender and preload probe in the packaged binary", "a packaged binary takes no -r, so no second window can be opened from outside; both run in the checkout run, and the same code path accepted the asar URL here");
      results.skip("real-HOME guard inside the packaged binary", "same reason; the parent still refuses and sets HOME itself");
    } else {
      await waitFor(() => first.electron.preloadProbe || first.electron.rogueError, "the checks inside Electron");
      const {mainPrefs, rogue, preloadProbe, rogueError} = first.electron;
      results.check("Electron-side checks ran", !rogueError, rogueError);
      results.check("main window runs isolated, as main reports it", mainPrefs?.nodeIntegration === false && mainPrefs?.contextIsolation === true && mainPrefs?.sandbox === true, mainPrefs);
      results.check("invoke from another file:// page is rejected", typeof rogue?.invoke?.rejected === "string" && !("resolved" in rogue.invoke), rogue?.invoke);
      results.check("both rejected messages were logged with channel and URL", ["get-home-dir", "session-input"].every(c => rogue?.rejected?.some(l => l.includes(c) && l.includes("rogue.html"))), rogue?.rejected);
      results.check("a sandbox: true preload cannot load Node modules", preloadProbe?.fsLoaded === false, preloadProbe);
    }
    checkRejections(first, results, !packaged);
    checkConsole(first, results);
  } finally {
    await stopApp(first);
  }
  await checkNothingLeft(results, first, tempRoot, "first start");

  console.log("--- Second start: the layout saved by the isolated renderer reloads");
  const second = await startApp({...launchSpec, env});
  try {
    await waitFor(() => second.cdp.evaluate(`!!window.agentyard`), "the page");
    const sessions = await waitFor(async () => {
      const all = await second.cdp.evaluate(`window.agentyard.invoke("get-all-sessions")`);
      return all.length >= 2 ? all : null;
    }, "the saved sessions");
    results.check("seeded and new sessions are saved across a restart", sessions.some(s => s.id === SEEDED_ID), sessions.map(s => s.name));
    const stored = await second.cdp.evaluate(`localStorage.getItem("sidebarWidth")`);
    results.check("localStorage survives the restart", stored === SEEDED_STORAGE.sidebarWidth, stored);
    const jobsOrder = JSON.parse(await second.cdp.evaluate(`localStorage.getItem("jobsOrder")`) ?? "null");
    results.check("the Jobs order saved with Alt+↓ survives the restart", !!jobsOrderSaved && JSON.stringify(jobsOrder) === JSON.stringify(jobsOrderSaved), {saved: jobsOrderSaved, read: jobsOrder});
    await waitFor(() => second.cdp.evaluate(`document.querySelectorAll(".xterm-rows").length > 0`), "a terminal in the restored panes", 30000);
    const restored = JSON.parse(await second.cdp.evaluate(`localStorage.getItem("workspaces")`));
    // Only the first start's renderer can have put this session in the layout: the seed does not know it
    const saved = JSON.stringify({panes: restored.workspaces.map(w => w.panes), membership: restored.membership});
    results.check("the layout saved by the isolated renderer reloads", saved.includes(created.id), {created: created.id, root: restored.workspaces[0].panes.root, membership: restored.membership});
    checkRejections(second, results, !packaged);
    checkConsole(second, results);
  } finally {
    await stopApp(second);
  }
  await checkNothingLeft(results, second, tempRoot, "second start");
}

async function main() {
  const packaged = process.argv.includes("--packaged");
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentyard-smoke-"));
  const home = path.join(tempRoot, "home");
  fs.mkdirSync(home);
  if (path.resolve(home) === path.resolve(os.userInfo().homedir)) throw new Error("Temp home equals the real home");

  const results = new Results();
  let crash;
  const overall = setTimeout(() => {
    console.error("smoke-isolation: overall timeout");
    if (liveChild) killGroup(liveChild, "SIGKILL");
    fs.rmSync(tempRoot, {recursive: true, force: true});
    process.exit(2);
  }, TIMEOUT_MS);
  try {
    await run(results, {packaged, home, tempRoot});
  } catch (error) {
    crash = error;
  }
  clearTimeout(overall);
  fs.rmSync(tempRoot, {recursive: true, force: true, maxRetries: 5, retryDelay: 300});

  if (crash) console.error(`FAIL smoke stopped early: ${crash.stack ?? crash}`);
  console.log(`Temp dir removed: ${!fs.existsSync(tempRoot)}`);
  console.log(`${results.failed === 0 && !crash ? "OK" : "FAILED"}: ${results.failed} failed check(s)${crash ? ", stopped early" : ""}; not tested: ${results.notTested.length}`);
  process.exit(results.failed === 0 && !crash ? 0 : 1);
}

if (process.versions.electron) {
  refuseRealHome();
  if (process.argv.includes("--seed-storage")) seedStorageInElectron();
  else rogueChecksInElectron();
} else {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
