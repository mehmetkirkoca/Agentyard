import * as fs from "fs";
import * as path from "path";
import {findCountLabel, isFindKey} from "./terminal-find";

const key = (code: string, mods: {ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean} = {}, type = "keydown") => ({
  type,
  code,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: !!mods.meta,
});

describe("isFindKey", () => {
  it("is Ctrl+Shift+F on keydown only", () => {
    expect(isFindKey(key("KeyF", {ctrl: true, shift: true}))).toBe(true);
    expect(isFindKey(key("KeyF", {ctrl: true, shift: true}, "keyup"))).toBe(false);
  });

  it("leaves Ctrl+F, Ctrl+Alt+Shift+F and Meta variants to the terminal", () => {
    expect(isFindKey(key("KeyF", {ctrl: true}))).toBe(false);
    expect(isFindKey(key("KeyF", {ctrl: true, shift: true, alt: true}))).toBe(false);
    expect(isFindKey(key("KeyF", {ctrl: true, shift: true, meta: true}))).toBe(false);
    expect(isFindKey(key("KeyG", {ctrl: true, shift: true}))).toBe(false);
  });
});

describe("findCountLabel", () => {
  it("is empty without a query", () => {
    expect(findCountLabel("", -1, 0)).toBe("");
  });

  it("counts from one", () => {
    expect(findCountLabel("foo", 0, 3)).toBe("1/3");
    expect(findCountLabel("foo", 2, 3)).toBe("3/3");
  });

  it("reports no match, and matches without an active one", () => {
    expect(findCountLabel("foo", -1, 0)).toBe("No results");
    expect(findCountLabel("foo", -1, 4)).toBe("?/4");
  });
});

// The find bar lives in renderer.ts: check it is wired, since a green store test does not prove the shortcut works
describe("renderer wiring", () => {
  const source = fs.readFileSync(path.join(__dirname, "renderer.ts"), "utf8");

  it("loads a SearchAddon into every session terminal", () => {
    expect(source).toMatch(/import \{SearchAddon\} from "@xterm\/addon-search"/);
    expect(source).toMatch(/term\.loadAddon\(searchAddon\)/);
  });

  it("opens the find bar from a capture-phase Ctrl+Shift+F handler", () => {
    expect(source).toMatch(/if \(isFindKey\(e\)\)[\s\S]{0,200}openTerminalFind\(/);
  });

  it("drops the find bar of a closed or deleted session", () => {
    const disposals = source.match(/disposeTerminalFind\(sessionId\)/g) ?? [];
    expect(disposals.length).toBeGreaterThanOrEqual(3);
  });
});
