import * as fs from "fs";
import * as path from "path";
import {TERMINAL_FULL_RESET} from "./terminal-utils";

const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const source = fs.readFileSync(path.join(__dirname, "renderer.ts"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");

describe("Learn modal wiring", () => {
  const ids = [...html.matchAll(/<(?:button|input|select|textarea)\b[^>]*\bid="(learn-[a-z-]+)"/g)].map(m => m[1]);

  it("finds the interactive Learn elements in index.html", () => {
    expect(ids).toEqual(expect.arrayContaining([
      "learn-close", "learn-tab-concepts", "learn-tab-reading", "learn-new", "learn-new-topic", "learn-new-title",
      "learn-new-create", "learn-new-cancel", "learn-status", "learn-mode-preview", "learn-mode-edit",
      "learn-delete", "learn-conflict-reload", "learn-conflict-keep", "learn-textarea",
    ]));
  });

  // Handlers that are wired by a shared helper or are not click/change/input targets
  const noOwnListener = new Set(["learn-new-topic", "learn-new-title"]);
  it.each(ids.filter(id => !noOwnListener.has(id)))("renderer.ts attaches a listener to #%s", (id) => {
    expect(source).toContain(`getElementById("${id}")?.addEventListener(`);
  });

  it.each([...noOwnListener])("renderer.ts attaches the Enter handler to #%s by literal id", (id) => {
    expect(source).toContain(`getElementById("${id}")?.addEventListener("keydown"`);
  });

  it("has the layout containers", () => {
    for (const id of ["learn-modal", "learn-list", "learn-empty", "learn-toolbar", "learn-meta", "learn-conflict", "learn-preview", "learn-assistant"]) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  it("opens and closes from a capture-phase Ctrl+Shift+L handler", () => {
    expect(source).toMatch(/e\.code === "KeyL"[\s\S]{0,300}(openLearn|closeLearn)\(/);
  });

  it("uses English interface text", () => {
    expect(html).toContain("+ New concept");
    expect(html).toContain("Concepts");
    expect(html).toContain("Reading");
  });

  it("listens for learn-changed and sends learn-watch", () => {
    expect(source).toMatch(/\.on\("learn-changed"/);
    expect(source).toMatch(/\.send\("learn-watch"/);
  });

  it("checks the conflict state before flushing on select, tab, mode, status, delete and new", () => {
    for (const fn of ["selectLearnConcept", "setLearnTab", "setLearnMode", "createLearnConcept"]) {
      expect(source).toMatch(new RegExp(`function ${fn}\\([^)]*\\)[^{]*\\{\\s*if \\(learnConflictBlocks\\(\\)\\) return`));
    }
    for (const id of ["learn-status", "learn-delete", "learn-new"]) {
      expect(source).toMatch(new RegExp(`getElementById\\("${id}"\\)\\?\\.addEventListener\\("[a-z]+", (?:async )?\\([^)]*\\) => \\{\\s*if \\(learnConflictBlocks\\(\\)\\) return`));
    }
    expect(source).toContain("Resolve the file conflict first: Reload or Keep mine");
  });

  it("keeps Notes, Skills and Learn from opening over each other", () => {
    expect(source).toMatch(/e\.code === "KeyN"[\s\S]{0,400}if \(isLearnOpen\(\)\) return;[\s\S]{0,60}openNotes\(/);
    expect(source).toMatch(/e\.code === "KeyS"[\s\S]{0,200}if \(isLearnOpen\(\)\) return;[\s\S]{0,60}openSkillsModal\(/);
    expect(source).toMatch(/e\.code === "KeyL"[\s\S]{0,300}isOtherModalOpen\("learn-modal"\)[^;]*learnOpening[\s\S]{0,60}openLearn\(/);
  });

  it("shows the modal before awaiting the list, and guards a second open", () => {
    expect(source).toMatch(/async function openLearn[\s\S]{0,400}classList\.remove\("hidden"\)[\s\S]{0,200}await refreshLearnList\(\)/);
  });

  it("reloads the file instead of raising the conflict bar when a status change meets a newer file and nothing else is pending", () => {
    const start = source.indexOf('getElementById("learn-status")?.addEventListener("change"');
    const handler = source.slice(start, source.indexOf("\n});", start));
    expect(handler).toMatch(/const clean = textarea\.value === learnContent;[\s\S]*await saveLearnContent\(setConceptStatus\(textarea\.value, status\)\)/);
    expect(handler).toMatch(/if \(!saved && learnConflict && clean\) await reloadLearnFromDisk\(\);/);
  });

  it("takes the Learn list and save types from learn-store.ts as type-only imports", () => {
    expect(source).toMatch(/import type \{[^}]*\bLearnSaveResult\b[^}]*\bLearnTopic\b[^}]*\} from "\.\/learn-store"/);
    expect(source).not.toMatch(/^interface Learn(Concept|Topic)View\b/m);
    expect(source).not.toMatch(/^type LearnSaveResult\b/m);
    expect(source).not.toMatch(/^import \{[^}]*\} from "\.\/learn-store"/m);
    expect(source).not.toContain("Task 7");
  });

  it("sends the last seen mtime with every save and never replaces text after a failed flush", () => {
    expect(source).toMatch(/"learn-save", rel, next, learnDiskMtime/);
    expect(source).toMatch(/if \(!await flushLearnSave\(\)\) return;\s*learnTab =/);
  });
  describe("Markdown preview", () => {
    it("renders the body with markdown-it through renderLearnMarkdown and toggles with toggleCheckbox", () => {
      expect(source).toMatch(/import \{[^}]*\btoggleCheckbox\b[^}]*\} from "\.\/learn-model"/);
      expect(source).toMatch(/import \{[^}]*\brenderLearnMarkdown\b[^}]*\} from "\.\/learn-preview"/);
      expect(source).toMatch(/preview\.innerHTML = renderLearnMarkdown\(body\)/);
    });

    it("has one click listener on #learn-preview that reads data-task-index and opens links through the confirmed flow", () => {
      expect(source.match(/getElementById\("learn-preview"\)\?\.addEventListener\(/g)).toHaveLength(1);
      expect(source).toMatch(/getElementById\("learn-preview"\)\?\.addEventListener\("click"[\s\S]{0,300}data-task-index[\s\S]{0,600}a\[href\][\s\S]{0,300}preventDefault\(\)[\s\S]{0,400}terminalLinkHandler\.activate/);
      expect(source).toMatch(/protocol === "http:" \|\| protocol === "https:"/);
    });

    it("refuses a checkbox click during a conflict and restores the text after a failed save", () => {
      expect(source).toMatch(/async function toggleLearnTask[\s\S]{0,200}learnConflictBlocks\(\)\) return/);
      expect(source).toMatch(/const saved = await saveLearnContent\(next\);[\s\S]{0,300}if \(!saved && textarea\.value === next\) textarea\.value = before;/);
    });

    it("keeps the preview a div (not a pre) and the markdown-it raw HTML switch off", () => {
      expect(html).toMatch(/<div id="learn-preview"/);
      expect(fs.readFileSync(path.join(__dirname, "learn-preview.ts"), "utf8")).toMatch(/html: false/);
    });

    it("leaves the Content-Security-Policy as it was", () => {
      expect(html).toContain(`content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'"`);
    });
  });
  describe("Assistant panel", () => {
    const panel = () => source.slice(source.indexOf("// Learn assistant panel"), source.indexOf("// End of Learn assistant panel"));

    it("has the panel markup", () => {
      for (const id of ["learn-assistant-context", "learn-assistant-switch", "learn-assistant-new", "learn-assistant-host", "learn-assistant-exited", "learn-assistant-exited-new"]) {
        expect(html).toContain(`id="${id}"`);
      }
      expect(html).toMatch(/id="learn-assistant-switch"[^>]*hidden/);
      expect(html).toMatch(/id="learn-assistant-exited"[^>]*hidden/);
      expect(html).toContain("Switch to this session");
      expect(html).toContain("Assistant exited");
    });

    it.each(["learn-assistant-switch", "learn-assistant-new", "learn-assistant-exited-new"])("attaches a listener to #%s", (id) => {
      expect(source).toContain(`getElementById("${id}")?.addEventListener("click"`);
    });

    it("has a delimited panel block", () => {
      expect(panel().length).toBeGreaterThan(500);
    });

    it("listens for output and exit; the exit handler sets the exited state and does not touch the terminal", () => {
      expect(source).toContain('window.agentyard.on("learn-assistant-output"');
      const exit = panel().match(/learn-assistant-exit", \(\) => \{[^}]*\}/)?.[0] ?? "";
      expect(exit).toContain('assistantState = "exited"');
      expect(exit).not.toMatch(/reset|clear/);
    });

    it("has no exit counter: an ok reply means running", () => {
      expect(panel()).not.toContain("assistantExitSeq");
    });

    it("each New conversation button restarts the assistant", () => {
      for (const id of ["learn-assistant-new", "learn-assistant-exited-new"]) {
        expect(panel()).toMatch(new RegExp(`getElementById\\("${id}"\\)\\?\\.addEventListener\\("click", \\(\\) => \\{\\s*void runLearnAssistantStart\\("learn-assistant-restart"\\)`));
      }
    });

    it("resets the terminal only after the restart resolved ok, then sends the size once", () => {
      const block = panel();
      expect(block).toMatch(/await window\.agentyard\.invoke\(channel[\s\S]*?if \(channel === "learn-assistant-restart"\) terminal\.write\(TERMINAL_FULL_RESET\)/);
      expect(block).not.toMatch(/try \{\s*if \(channel === "learn-assistant-restart"\) terminal\.write/);
      expect(block).toMatch(/assistantState = "running";[^;]*\n\s*refitLearnAssistant\(\)/);
    });

    it("clears the terminal for a new conversation with RIS, not Terminal.reset() (which keeps the parser state)", () => {
      expect(source).toMatch(/import \{[^}]*\bTERMINAL_FULL_RESET\b[^}]*\} from "\.\/terminal-utils"/);
      expect(TERMINAL_FULL_RESET).toBe("\x1bc");
      expect(panel()).not.toMatch(/\.reset\(\)/);
    });

    it("does nothing on Switch when the context already equals the active session", () => {
      expect(panel()).toMatch(/assistantContextId === activeSessionId\) return/);
    });

    describe("Switch to this session delivers the context as a paste, never a submit", () => {
      const switchHandler = () => {
        const block = panel();
        const start = block.indexOf('getElementById("learn-assistant-switch")?.addEventListener("click"');
        return block.slice(start, block.indexOf("\n});", start));
      };
      const mainSource = fs.readFileSync(path.join(__dirname, "main.ts"), "utf8");
      const contextHandler = () => {
        const start = mainSource.indexOf('trustedIpc.handle("learn-assistant-context"');
        return mainSource.slice(start, mainSource.indexOf("\n});", start));
      };

      it("pastes the message main returns into the assistant terminal and tells the user to press Enter", () => {
        const handler = switchHandler();
        expect(handler).toMatch(/"learn-assistant-context", activeSessionId/);
        expect(handler).toMatch(/learnAssistantTerminal\??\.paste\(result\.message\)/);
        expect(handler).toContain('showToast("Context pasted into the assistant. Press Enter to send it.", "info")');
        expect(handler).toMatch(/learnAssistantTerminal\??\.focus\(\)/);
      });

      it("sends no Enter from the renderer", () => {
        const handler = switchHandler();
        expect(handler).not.toContain('"\\r"');
        expect(handler).not.toContain("learn-assistant-input");
      });

      it("main resolves and returns the context without writing to the assistant PTY", () => {
        const handler = contextHandler();
        expect(handler.length).toBeGreaterThan(100);
        expect(handler).toMatch(/const message = toSingleLine\(buildContextMessage\(ctx\)\)[\s\S]*return \{[^}]*\bmessage\b[^}]*\}/);
        expect(handler).toContain("The Learn assistant is not running");
        expect(handler).not.toMatch(/\.write\(/);
        expect(handler).not.toContain('"\\r"');
        expect(handler).not.toContain("setTimeout");
        expect(mainSource).not.toContain("LEARN_SUBMIT_DELAY_MS");
      });
    });

    it("covers the panel body with the error box and hides the host while failed", () => {
      expect(panel()).toMatch(/learn-assistant-host"\)\?\.classList\.toggle\("hidden", assistantState === "failed"\)/);
      expect(css).toMatch(/\.learn-assistant-host\.hidden/);
    });

    it("builds one terminal like the side shell and forwards input and size", () => {
      const block = panel();
      expect(block).toMatch(/new Terminal\(terminalOptions\(\)\)/);
      expect(block).toContain("new FitAddon()");
      expect(block).toContain("attachClipboard(");
      expect(block).toMatch(/onData\([^)]*\) => window\.agentyard\.send\("learn-assistant-input"/);
      expect(block).toContain('"learn-assistant-resize"');
      expect(block).not.toContain("dispose()");
    });

    it("opens the terminal only after the modal is visible", () => {
      expect(source).toMatch(/async function openLearn[\s\S]{0,400}classList\.remove\("hidden"\)[\s\S]{0,300}startLearnAssistantPanel\(/);
    });

    it("applies terminal settings changes to the assistant terminal", () => {
      expect(source).toMatch(/Object\.assign\(learnAssistantTerminal\.options, terminalOptions\(\)\)/);
    });

    it("starts with the active session and starts a new conversation through restart", () => {
      const block = panel();
      expect(block).toMatch(/invoke\(channel, cols, rows, activeSessionId\)/);
      expect(block).toContain('runLearnAssistantStart("learn-assistant-start")');
      expect(block).toContain('runLearnAssistantStart("learn-assistant-restart")');
      expect(block).toMatch(/terminal\.write\(TERMINAL_FULL_RESET\)/);
      expect(block).toContain("Context: ");
      expect(block).toContain('"learn-assistant-context", activeSessionId');
    });

    it("closing the modal neither restarts nor stops the assistant", () => {
      const close = source.slice(source.indexOf("async function closeLearn"), source.indexOf("function hideLearnNewForm"));
      expect(close).not.toContain("learn-assistant-restart");
      expect(close).not.toContain("learn-assistant-start");
      expect(close).not.toMatch(/dispose|kill/);
    });

    it("keeps the output visible after exit and disables the buttons while a start is in flight", () => {
      const block = panel();
      expect(block).toMatch(/learn-assistant-exit[\s\S]{0,400}learn-assistant-exited/);
      expect(block).toContain("assistantBusy");
      expect(block).toMatch(/toggleAttribute\("disabled", assistantBusy\)/);
      expect(block.match(/learn-assistant-exit", \(\) => \{[^}]*\}/)?.[0]).not.toMatch(/reset|clear/);
    });

    it("does not swallow Ctrl+Shift+L or Escape in a terminal key handler", () => {
      expect(panel()).not.toContain("attachCustomKeyEventHandler");
      expect(source).toMatch(/e\.key === "Escape" && isLearnOpen\(\)[\s\S]{0,200}closest\("#learn-assistant-host"\)\) return/);
    });

    it("skips the rewrite for an unchanged body and shows a too-large note as plain text", () => {
      expect(source).toMatch(/function renderLearnPreview[\s\S]{0,300}rel === learnPreviewRel && body === learnPreviewBody\) return/);
      expect(source).toMatch(/learnPreviewMode\(body\) === "plain"[\s\S]{0,500}textContent = body/);
      expect(source).toContain("Note is too large to preview, shown as plain text");
    });

    it("ignores a second checkbox click while a toggle saves, reloads on a conflict and refocuses the box", () => {
      const toggle = source.slice(source.indexOf("async function toggleLearnTask"), source.indexOf('document.getElementById("learn-preview")?.addEventListener'));
      expect(toggle).toMatch(/learnToggleBusy \|\|/);
      expect(toggle).toMatch(/learnConflict && clean[\s\S]{0,120}reloadLearnFromDisk\(\)/);
      expect(toggle).toMatch(/data-task-index="\$\{index\}"[\s\S]{0,200}focus\(\)/);
    });
  });
});

describe("Learn assistant process in main", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "main.ts"), "utf8");

  it("marks the assistant's env so the external agent scan skips it", () => {
    const start = mainSource.indexOf("function startLearnAssistant(");
    const fn = mainSource.slice(start, mainSource.indexOf("\n}\n", start));
    expect(fn).toMatch(/delete env\.AGENTYARD_SESSION_ID;\s*env\[LEARN_ASSISTANT_ENV\] = "1";[\s\S]*pty\.spawn\([\s\S]*?\benv\}\)/);
    expect(mainSource).toMatch(/import \{[^}]*\bLEARN_ASSISTANT_ENV\b[^}]*\} from "\.\/process-scan"/);
  });
});
