import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {installClaudePlugin} from "./claude-plugin";

describe("installClaudePlugin", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-plugin-")); });
  afterEach(() => { fs.rmSync(dir, {recursive: true, force: true}); });

  it("copies the plugin's files and folders, and updates only what changed", () => {
    const from = path.join(dir, "from");
    const to = path.join(dir, "to", "advance");
    fs.mkdirSync(path.join(from, "hooks"), {recursive: true});
    fs.writeFileSync(path.join(from, "plugin.json"), "{}");
    fs.writeFileSync(path.join(from, "hooks", "register.tsx"), "v1");
    expect(installClaudePlugin(from, to)).toBe(to);
    expect(fs.readFileSync(path.join(to, "hooks", "register.tsx"), "utf8")).toBe("v1");

    const kept = fs.statSync(path.join(to, "plugin.json")).mtimeMs;
    fs.writeFileSync(path.join(from, "hooks", "register.tsx"), "v2");
    fs.utimesSync(path.join(to, "plugin.json"), new Date(0), new Date(0));
    installClaudePlugin(from, to);
    expect(fs.readFileSync(path.join(to, "hooks", "register.tsx"), "utf8")).toBe("v2");
    expect(fs.statSync(path.join(to, "plugin.json")).mtimeMs).not.toBe(kept);
    expect(fs.statSync(path.join(to, "plugin.json")).mtimeMs).toBe(0);
  });

  it("ships the Advance plugin with its manifest and hooks module", () => {
    const plugin = path.join(__dirname, "claude-plugin", "advance");
    expect(JSON.parse(fs.readFileSync(path.join(plugin, ".claude-plugin", "plugin.json"), "utf8")).name).toBe("agentyard-advance");
    expect(JSON.parse(fs.readFileSync(path.join(plugin, "hooks", "hooks.json"), "utf8")).modules).toEqual(["./register.tsx"]);
    const module = fs.readFileSync(path.join(plugin, "hooks", "register.tsx"), "utf8");
    // Agentyard's request file, and nothing drawn in or read from the terminal
    expect(module).toContain("printenv', name]");
    expect(module).toContain("/.agentyard/advance/${session}");
    expect(module).not.toMatch(/ui\.render|ui\.key/);
  });
});
