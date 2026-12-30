import * as fs from "fs";
import * as path from "path";

const html = (name: string) => fs.readFileSync(path.join(__dirname, name), "utf8");
const renderer = html("renderer.ts");
const main = html("main.ts");

describe("Advance toolbar buttons", () => {
  it("has ✨ Advance and ↶ in the pane toolbar, routed to advancePrompt", () => {
    expect(renderer).toMatch(/data-action="advance" [^>]*>✨ Advance<\/button>/);
    expect(renderer).toMatch(/data-action="advance-undo" [^>]*>↶<\/button>/);
    expect(renderer).toContain('else if (action === "advance") void advancePrompt(leafId, "advance");');
    expect(renderer).toContain('else if (action === "advance-undo") void advancePrompt(leafId, "undo");');
  });

  it("asks main for the request, only for Claude, and shows a failure", () => {
    const fn = renderer.slice(renderer.indexOf("async function advancePrompt("), renderer.indexOf("function renderPaneToolbar("));
    expect(fn).toContain('codingAgent !== "claude") return;');
    expect(fn).toContain('invoke("advance-request", session.id, request)');
    expect(fn).toMatch(/catch \(error\) \{\s*showToast\(`Advance failed/);
    expect(renderer).toMatch(/for \(const action of \["advance", "advance-undo"\]\)[\s\S]{0,200}toggle\("hidden", !!session && session\.config\.codingAgent !== "claude"\)/);
  });

  it("writes the request privately under the session's own id, and starts Claude with the plugin", () => {
    const start = main.indexOf('trustedIpc.handle("advance-request"');
    const handler = main.slice(start, main.indexOf("\n});", start));
    expect(handler).toContain('request !== "advance" && request !== "undo"');
    expect(handler).toContain("getPersistedSessions().find(s => s.id === sessionId)");
    expect(handler).toContain('writePrivateFile(path.join(dir, session.id), request)');
    expect(main).toContain("pluginDir: claudePluginDir(),");
  });
});
