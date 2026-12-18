import * as fs from "fs";
import * as path from "path";

const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const source = fs.readFileSync(path.join(__dirname, "renderer.ts"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");
const mainSource = fs.readFileSync(path.join(__dirname, "main.ts"), "utf8");

const mainHandler = (channel: string) => {
  const start = mainSource.indexOf(`trustedIpc.${channel === "delete-session" ? "on" : "handle"}("${channel}"`);
  if (start < 0) return "";
  const end = mainSource.indexOf("\n});", start);
  const endAlt = mainSource.indexOf("\n  }));", start);
  const stop = [end, endAlt].filter(i => i > start).sort((a, b) => a - b)[0] ?? mainSource.length;
  return mainSource.slice(start, stop);
};

const jobsBlock = () => {
  const start = source.indexOf("// Jobs modal (Ctrl+Shift+O)");
  const end = source.indexOf("// End of Jobs modal");
  return start >= 0 && end > start ? source.slice(start, end) : "";
};

describe("Jobs modal wiring", () => {
  const buttons = [
    "jobs-close", "jobs-filter-active", "jobs-filter-waiting", "jobs-filter-done", "jobs-filter-all",
    "jobs-view-list", "jobs-view-cards", "jobs-new", "jobs-item-add", "jobs-open-file", "jobs-section-open",
    "jobs-delete", "jobs-delete-yes", "jobs-delete-no", "jobs-filters-clear", "jobs-priority-filter", "jobs-status-filter",
    "jobs-title-edit", "jobs-share", "jobs-import",
  ];
  const inputs = ["jobs-new-title", "jobs-item-input", "jobs-search", "jobs-title-input"];
  const selects = ["jobs-priority"];
  const checkboxes = ["jobs-delete-sessions"];

  it("has every Jobs element id in index.html", () => {
    for (const id of [...buttons, ...inputs, ...selects, "jobs-modal", "jobs-list", "jobs-detail", "jobs-empty"]) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  it.each(buttons)("#%s is a button", (id) => {
    expect(html).toMatch(new RegExp(`<button\\b[^>]*\\bid="${id}"`));
  });

  it.each(inputs)("#%s is an input", (id) => {
    expect(html).toMatch(new RegExp(`<input\\b[^>]*\\bid="${id}"`));
  });

  it("finds no Jobs button or input without a wiring assertion", () => {
    const found = [...html.matchAll(/<(?:button|input|select|textarea)\b[^>]*\bid="(jobs-[a-z-]+)"/g)].map(m => m[1]);
    expect(found.sort()).toEqual([...buttons, ...inputs, ...selects, ...checkboxes].sort());
  });

  it.each(buttons)("renderer.ts attaches a click listener to #%s", (id) => {
    expect(source).toContain(`getElementById("${id}")?.addEventListener("click"`);
  });

  it.each(inputs)("renderer.ts attaches the keydown handler to #%s by literal id", (id) => {
    expect(source).toContain(`getElementById("${id}")?.addEventListener("keydown"`);
  });

  it("lists the keyboard hints in the footer", () => {
    const start = html.indexOf('<div class="jobs-footer">');
    const footer = html.slice(start, html.indexOf("</div>", start));
    const text = footer.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(text).toContain("↑ ↓ move · Alt+↑ ↓ reorder · Space checklist · Enter open session · Esc close");
  });

  it("uses the shared modal overlay and starts hidden", () => {
    expect(html).toMatch(/<div id="jobs-modal" class="modal-overlay hidden"/);
  });

  it("has a delimited Jobs block without blocking dialogs or innerHTML", () => {
    const block = jobsBlock();
    expect(block.length).toBeGreaterThan(1000);
    expect(block).not.toMatch(/\b(prompt|confirm|alert)\(/);
    expect(block).not.toContain("innerHTML");
  });

  it("exposes the functions later tasks call", () => {
    const block = jobsBlock();
    expect(block).toMatch(/async function openJobs\(selectSlug\?: string\): Promise<void>/);
    expect(block).toMatch(/function closeJobs\(\): void/);
    expect(block).toMatch(/function isJobsOpen\(\): boolean/);
    expect(block).toMatch(/async function refreshJobs\(\): Promise<void>/);
    expect(block).toMatch(/function jobsOrder\(\): string\[\]/);
  });

  it("opens and closes from a capture-phase Ctrl+Shift+O handler, blocked by other dialogs", () => {
    expect(source).toMatch(/e\.code === "KeyO"[\s\S]{0,300}(openJobs|closeJobs)\(/);
    expect(source).toMatch(/e\.code === "KeyO"[\s\S]{0,300}isOtherModalOpen\("jobs-modal"\)[^;]*jobsOpening/);
  });

  it("creates the job when + New job is clicked while the title input holds text", () => {
    expect(source).toMatch(/getElementById\("jobs-new"\)\?\.addEventListener\("click"[\s\S]{0,300}classList\.contains\("hidden"\)[\s\S]{0,200}createJobFromInput\(\)[\s\S]{0,100}showJobsNewTitle\(\)/);
  });

  it("keeps the inline title input narrow despite the later full-width .form-input rule", () => {
    expect(css).toMatch(/\.jobs-header \.jobs-new-title \{\s*width: 260px;/);
  });

  it("closes on Escape, cancelling an open inline input first", () => {
    expect(source).toMatch(/e\.key === "Escape" && isJobsOpen\(\)[\s\S]{0,1200}jobs-new-title[\s\S]{0,600}closeJobs\(\)/);
  });

  it("keeps Notes and Skills from opening over Jobs", () => {
    expect(source).toMatch(/e\.code === "KeyN"[\s\S]{0,300}if \(isJobsOpen\(\)\) return;/);
    expect(source).toMatch(/e\.code === "KeyS"[\s\S]{0,200}if \(isJobsOpen\(\)\) return;/);
  });

  it("shows the modal before awaiting the list", () => {
    expect(jobsBlock()).toMatch(/async function openJobs[\s\S]{0,900}classList\.remove\("hidden"\)[\s\S]{0,200}await refreshJobs\(\)/);
  });

  it("uses English interface text", () => {
    const both = html + source;
    for (const text of [
      "Jobs", "Active", "Needs approval", "Done", "All", "List", "Cards", "+ New job", "Add an item…", "Add",
      "Open", "Next item", "Sessions", "No jobs match this filter.",
    ]) {
      expect(both).toContain(text);
    }
    expect(jobsBlock()).toContain("active · ");
    expect(jobsBlock()).toContain(" need approval");
  });

  it("refreshes on jobs-changed", () => {
    expect(source).toMatch(/window\.agentyard\.on\("jobs-changed", \(\) => \{\s*void refreshJobs\(\);/);
  });

  it("calls the Task 3 channels", () => {
    const block = jobsBlock();
    for (const channel of ["jobs-list", "jobs-create", "jobs-toggle-item", "jobs-add-item", "jobs-open-file"]) {
      expect(block).toContain(`invoke("${channel}"`);
    }
  });

  it("sends the item's line with a toggle so duplicates flip the clicked one", () => {
    const block = jobsBlock();
    expect(block).toMatch(/toggleJobsItem\(view\.job\.slug, item\.text, box\.checked, item\.line\)/);
    expect(block).toMatch(/async function toggleJobsItem\(slug: string, text: string, done: boolean, line: number\)/);
    expect(block).toContain('invoke("jobs-toggle-item", slug, text, done, line)');
    expect(mainHandler("jobs-toggle-item")).toMatch(/\(_event, slug: unknown, text: unknown, done: unknown, line: unknown\)[\s\S]*toggleJobItem\(dir, slug, text, done, line\)/);
  });

  it("reloads and tells the user when a toggle meets a changed file", () => {
    expect(jobsBlock()).toMatch(/reload[\s\S]{0,200}await refreshJobs\(\)[\s\S]{0,100}showToast\("The job file changed; reloaded"/);
  });

  it("opens a session like the sidebar row click, after closing the modal", () => {
    expect(jobsBlock()).toMatch(/closeJobs\(\);\s*handleSessionClick\([a-zA-Z.]+\);/);
    expect(jobsBlock()).not.toMatch(/switchToSession\(/);
  });

  it("reads the order and the view from localStorage", () => {
    const block = jobsBlock();
    expect(block).toContain('"jobsOrder"');
    expect(block).toContain('"jobsView"');
    expect(block).toMatch(/mergeOrder\(/);
    expect(source).toMatch(/import \{[^}]*\bjobLabel\b[^}]*\bjobProgress\b[^}]*\bmergeOrder\b[^}]*\} from "\.\/jobs-model"/);
    expect(source).toMatch(/import type \{[^}]*\bJobSummary\b[^}]*\} from "\.\/jobs-store"/);
  });

  it("colours session dots with the sidebar status classes", () => {
    expect(jobsBlock()).toContain("indicatorStatusClass(");
    expect(jobsBlock()).toContain("session-indicator");
  });

  it("re-renders the open modal when a session's status indicator changes", () => {
    const start = source.indexOf("function refreshSessionIndicator(");
    const fn = source.slice(start, source.indexOf("\n}\n", start));
    expect(fn).toMatch(/if \(!root && isJobsOpen\(\)\) renderJobs\(\);/);
    // The status hook path goes through it
    expect(source).toMatch(/session\.status = status;[\s\S]{0,600}refreshSessionIndicator\(sessionId\);/);
  });

  describe("ordering and keyboard", () => {
    it("makes rows and cards draggable and wires the drag events", () => {
      const block = jobsBlock();
      expect(block).toMatch(/draggable = true|setAttribute\("draggable", "true"\)/);
      for (const ev of ["dragstart", "dragover", "drop", "dragend"]) expect(block).toContain(`"${ev}"`);
      expect(block).toContain("jobs-drop-before");
      expect(block).toContain("jobs-drop-after");
      expect(block).toContain("jobs-dragging");
    });

    it("reorders through the full order with moveInOrder and persists it", () => {
      const block = jobsBlock();
      expect(block).toMatch(/moveInOrder\(jobsOrder\(\)/);
      expect(block).toMatch(/localStorage\.setItem\((JOBS_ORDER_KEY|"jobsOrder"),/);
      expect(block).toMatch(/function saveJobsOrder\(order: string\[\]\)/);
      expect(block).toMatch(/localStorage\.setItem\((JOBS_VIEW_KEY|"jobsView"),/);
    });

    it("handles keys on #jobs-list, not on window, and ignores inputs", () => {
      const block = jobsBlock();
      expect(block).toMatch(/getElementById\("jobs-list"\)\?\.addEventListener\("keydown"/);
      expect(block).not.toMatch(/window\.addEventListener\("keydown"/);
      expect(block).toMatch(/instanceof HTMLInputElement \|\| [a-z.]+ instanceof HTMLTextAreaElement/);
    });

    it("moves the selected job with Alt+arrows and the selection with plain arrows", () => {
      const block = jobsBlock();
      expect(block).toMatch(/e\.altKey[\s\S]{0,400}ArrowUp|ArrowUp[\s\S]{0,400}e\.altKey/);
      for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) expect(block).toContain(`"${key}"`);
    });

    it("Space focuses the first checkbox and Enter opens the most recently active session", () => {
      const block = jobsBlock();
      expect(block).toMatch(/e\.key === " "/);
      expect(block).toContain('#jobs-detail input[type="checkbox"]');
      expect(block).toMatch(/e\.key === "Enter"/);
      expect(block).toContain("meta.lastActivity");
      expect(block).toMatch(/closeJobs\(\);\s*handleSessionClick\(/);
    });

    it("resets the drag state from document-level dragend and drop, not from renderJobs", () => {
      const block = jobsBlock();
      const reset = /function resetJobsDrag\(\)[^{]*\{([\s\S]*?)\n\}/.exec(block);
      expect(reset).not.toBeNull();
      expect(reset![1]).toContain("jobsDragSlug = null;");
      expect(reset![1]).toContain("clearJobsDropMarks();");
      expect(reset![1]).toContain("jobs-dragging");
      expect(block).toContain('document.addEventListener("dragend", resetJobsDrag)');
      expect(block).toContain('document.addEventListener("drop", resetJobsDrag)');
      const render = block.slice(block.indexOf("function renderJobs("));
      const renderBody = render.slice(0, render.indexOf("\n}\n"));
      expect(renderBody).not.toContain("jobsDragSlug = null");
      expect(renderBody).not.toContain("resetJobsDrag");
    });

    it("styles the drop lines and the dragged item", () => {
      expect(css).toMatch(/\.jobs-drop-before/);
      expect(css).toMatch(/\.jobs-drop-after/);
      expect(css).toMatch(/\.jobs-dragging \{[^}]*opacity: 0\.4/);
    });
  });

  it("styles the list row with 6px vertical padding and a 4px bar", () => {
    expect(css).toMatch(/\.jobs-row \{[^}]*padding: 6px/);
    expect(css).toMatch(/\.jobs-row \.jobs-bar \{[^}]*height: 4px/);
  });
});

describe("Jobs priority wiring", () => {
  it("has a priority <select> in the detail pane with None / High / Medium / Low", () => {
    const start = html.indexOf('id="jobs-detail"');
    const select = /<select\b[^>]*\bid="jobs-priority"[^>]*>([\s\S]*?)<\/select>/.exec(html);
    expect(select).not.toBeNull();
    expect(html.indexOf('id="jobs-priority"')).toBeGreaterThan(start);
    expect(select![0]).toMatch(/aria-label="Priority"/);
    const options = [...select![1].matchAll(/<option value="([a-z]*)">([^<]+)<\/option>/g)].map(m => [m[1], m[2]]);
    expect(options).toEqual([["", "None"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]]);
  });

  it("writes the choice through jobs-set-priority, reports errors and refreshes", () => {
    const block = jobsBlock();
    expect(block).toContain('getElementById("jobs-priority")?.addEventListener("change"');
    expect(block).toMatch(/async function setJobsPriority\(slug: string, priority: JobPriority \| null\): Promise<void>/);
    expect(block).toContain('invoke("jobs-set-priority", request.slug, request.priority)');
    expect(block).toMatch(/invoke\("jobs-set-priority"[\s\S]{0,200}catch \(error\) \{\s*jobsError\("jobs-set-priority", error\);[\s\S]{0,300}await refreshJobs\(\)/);
  });

  it("shows the file's priority in the selector on every render", () => {
    const detail = jobsBlock().slice(jobsBlock().indexOf("function renderJobDetail("));
    const body = detail.slice(0, detail.indexOf("\n}\n"));
    expect(body).toMatch(/\.value = \(jobsPriorityRequested\?\.slug === view\.job\.slug \? jobsPriorityRequested\.priority : view\.job\.priority\) \?\? ""/);
    expect(body).not.toMatch(/priority\.disabled/);
  });

  it("keeps the selector focusable across renders and writes only the latest choice, one at a time", () => {
    expect(html).toMatch(/<select id="jobs-priority"[^>]*data-jobs-focus="priority"/);
    const block = jobsBlock();
    const fnStart = block.indexOf("async function setJobsPriority(");
    const body = block.slice(fnStart, block.indexOf("\n}\n", fnStart));
    expect(body).toMatch(/jobsPriorityRequested = \{slug, priority\};\s*if \(jobsPriorityWriting\) return;/);
    expect(body).toMatch(/while \(jobsPriorityRequested\)/);
    expect(body).toMatch(/finally \{\s*jobsPriorityWriting = false;/);
  });

  it("handles jobs-set-priority in main through jobsHandler as a write", () => {
    expect(mainHandler("jobs-set-priority")).toMatch(/\(_event, slug: unknown, priority: unknown\) =>\s*jobsHandler\("jobs-set-priority", true, dir => setJobPriority\(dir, slug, priority\)\)/);
  });

  it("builds a textContent badge for the list, the cards and the sidebar", () => {
    const block = jobsBlock();
    const badge = /function jobPriorityBadge\([^)]*\): HTMLElement \{[\s\S]*?\n\}/.exec(block)?.[0] ?? "";
    expect(badge).toContain("jobs-priority-");
    expect(badge).toMatch(/High[\s\S]*Medium[\s\S]*Low|JOB_PRIORITY_TEXT/);
    expect(badge).not.toContain("innerHTML");
    expect(block).toMatch(/function buildJobRow[\s\S]*?jobPriorityBadge\(view\.job\.priority/);
    expect(block).toMatch(/function buildJobCard[\s\S]*?jobPriorityBadge\(view\.job\.priority/);
    const sidebarStart = source.indexOf("// Jobs sidebar section");
    expect(source.slice(sidebarStart, source.indexOf("// End of Jobs sidebar section"))).toMatch(/jobPriorityBadge\(job\.priority, true\)/);
    expect(block).toMatch(/JOB_PRIORITY_TEXT[^=]*= \{\s*high: "High", medium: "Medium", low: "Low"/);
  });

  it("adds the Priority column to the list header", () => {
    expect(jobsBlock()).toMatch(/"Job"[\s\S]{0,400}"Priority"[\s\S]{0,400}"Progress"[\s\S]{0,400}"Next item"[\s\S]{0,400}"Sessions"/);
    expect(css).toMatch(/\.jobs-row \{[^}]*grid-template-columns: var\(--jobs-num-w, 2ch\) minmax\(0, \d+fr\) minmax\(0, \d+fr\) minmax\(0, \d+fr\) minmax\(0, \d+fr\) minmax\(0, \d+fr\) 44px;/);
  });

  it("colours the badges red, amber and grey", () => {
    expect(css).toMatch(/\.jobs-priority-high \{[^}]*var\(--vsc-danger\)/);
    expect(css).toMatch(/\.jobs-priority-medium \{[^}]*#e5a50a/);
    expect(css).toMatch(/\.jobs-priority-low \{[^}]*var\(--vsc-fg-muted\)/);
  });
});

describe("Jobs column sort wiring", () => {
  const fn = (name: string) => {
    const block = jobsBlock();
    const start = block.indexOf(`function ${name}(`);
    return start < 0 ? "" : block.slice(start, block.indexOf("\n}\n", start));
  };

  it("imports the sort helpers from jobs-model", () => {
    expect(source).toMatch(/import \{[^}]*\bnextJobSort\b[^}]*\bparseJobSort\b[^}]*\bsessionUrgency\b[^}]*\bsortJobs\b[^}]*\} from "\.\/jobs-model"/);
  });

  it("reads and writes the sort as localStorage jobsSort, removing it when off", () => {
    const block = jobsBlock();
    expect(block).toContain('const JOBS_SORT_KEY = "jobsSort";');
    expect(block).toMatch(/let jobsSort: JobSort \| null = parseJobSort\(localStorage\.getItem\(JOBS_SORT_KEY\)\)/);
    const set = fn("setJobsSort");
    expect(set).toMatch(/localStorage\.setItem\(JOBS_SORT_KEY, JSON\.stringify\(/);
    expect(set).toMatch(/localStorage\.removeItem\(JOBS_SORT_KEY\)/);
    expect(set).toContain("renderJobs()");
  });

  it("sorts the list and the cards through orderedJobViews, not the sidebar", () => {
    expect(fn("orderedJobViews")).toMatch(/return sortJobs\([\s\S]*\), jobsSort\);$/);
    const sidebar = source.slice(source.indexOf("// Jobs sidebar section"), source.indexOf("// End of Jobs sidebar section"));
    expect(sidebar).not.toContain("jobsSort");
    expect(sidebar).not.toContain("orderedJobViews");
    expect(fn("jobRowView")).toMatch(/urgency: sessionUrgency\(statuses\)/);
  });

  it("makes Job, Priority, Progress and Sessions header buttons that cycle the sort, with ▲/▼ and the state in the label", () => {
    const head = fn("buildJobsSortHeader");
    expect(head).toContain('document.createElement("button")');
    expect(head).toMatch(/\.type = "button"/);
    expect(head).toMatch(/addEventListener\("click", \(\) => \{?\s*setJobsSort\(nextJobSort\(jobsSort, key\)\)/);
    // The rows are buttons, not table rows: no table roles, the sort state is in the button's label
    expect(head).not.toMatch(/setAttribute\("role"|aria-sort/);
    expect(head).toMatch(/setAttribute\("aria-label", `Sort by \$\{label\}\$\{/);
    expect(head).toContain(", sorted ascending");
    expect(head).toContain(", sorted descending");
    expect(head).toContain('"▲"');
    expect(head).toContain('"▼"');
    expect(head).not.toContain("innerHTML");
    const render = fn("renderJobs");
    for (const [key, label] of [["job", "Job"], ["priority", "Priority"], ["progress", "Progress"], ["sessions", "Sessions"]]) {
      expect(render).toContain(`buildJobsSortHeader("${key}", "${label}"`);
    }
    expect(render).toContain('jobsEl("span", "", "Next item")');
  });

  it("leaves header buttons to their own Enter / Space", () => {
    expect(fn("onJobsListKeydown")).toMatch(/closest\("\.jobs-row-head"\)\) return;/);
  });

  it("turns drag-and-drop and Alt+arrows off while sorted", () => {
    expect(fn("attachJobDrag")).toMatch(/^function attachJobDrag\([^)]*\) \{\s*\/\/[^\n]*\n\s*if \(jobsSort\) return;/);
    expect(fn("onJobsListKeydown")).toMatch(/e\.altKey && \(e\.key === "ArrowUp" \|\| e\.key === "ArrowDown"\)\) \{\s*if \(jobsSort\) return;/);
  });

  it("shows the sorted-by hint in the footer", () => {
    expect(html).toMatch(/<div class="jobs-footer">[\s\S]*<span id="jobs-sort-hint" class="jobs-sort-hint hidden"><\/span>/);
    expect(fn("renderJobs")).toContain("`Sorted by ${JOB_SORT_LABEL[jobsSort.key]} — click the header again for manual order`");
    expect(fn("renderJobs")).toMatch(/jobs-sort-hint[\s\S]{0,300}classList\.toggle\("hidden", !jobsSort\)/);
    expect(css).toMatch(/\.jobs-sort-btn \{/);
  });
});

describe("Jobs delete wiring", () => {
  const fn = (name: string) => {
    const block = jobsBlock();
    const start = block.indexOf(`function ${name}(`);
    return start < 0 ? "" : block.slice(start, block.indexOf("\n}\n", start));
  };

  it("has the Delete job button and a hidden inline confirmation in the detail pane", () => {
    const detail = html.slice(html.indexOf('id="jobs-detail"'), html.indexOf('<div class="jobs-footer">'));
    expect(detail).toMatch(/<button id="jobs-delete" [^>]*>Delete job<\/button>/);
    expect(detail).toMatch(/<div id="jobs-delete-confirm" class="jobs-delete-confirm hidden"[^>]*>[\s\S]*id="jobs-delete-text"[\s\S]*<button id="jobs-delete-yes" class="btn-danger[^"]*"[^>]*>Yes<\/button>[\s\S]*<button id="jobs-delete-no"[^>]*>No<\/button>/);
    expect(css).toMatch(/\.jobs-delete-confirm\.hidden/);
  });

  it("asks with the exact text through textContent and no blocking dialog", () => {
    const show = fn("showJobsDeleteConfirm");
    expect(show).toMatch(/\.textContent = `Delete "\$\{[^}]+\}" permanently\?`/);
    expect(show).toContain('classList.remove("hidden")');
    expect(jobsBlock()).not.toMatch(/\b(confirm|alert|prompt)\(/);
    expect(jobsBlock()).not.toContain("innerHTML");
  });

  it("deletes the linked sessions only when ticked, after the job, and warns about worktrees", () => {
    expect(html).toMatch(/<input id="jobs-delete-sessions" type="checkbox">/);
    const show = fn("showJobsDeleteConfirm");
    expect(show).toMatch(/"jobs-delete-sessions"\) as HTMLInputElement\)\.checked = false/);
    expect(show).toMatch(/SessionType\.WORKTREE[\s\S]*not committed or pushed/);
    const del = fn("deleteJobFromConfirm");
    expect(del).toMatch(/\.checked \? jobsDeleteSessions : \[\]/);
    expect(del.indexOf('send("delete-session", id)')).toBeGreaterThan(del.indexOf('jobsError("jobs-delete", error)'));
  });

  it("wires Delete job, Yes and No", () => {
    expect(source).toMatch(/getElementById\("jobs-delete"\)\?\.addEventListener\("click", \(\) => \{[\s\S]{0,120}showJobsDeleteConfirm\(jobsSelectedSlug\)/);
    expect(source).toMatch(/getElementById\("jobs-delete-yes"\)\?\.addEventListener\("click", \(\) => \{ void deleteJobFromConfirm\(\); \}\)/);
    expect(source).toMatch(/getElementById\("jobs-delete-no"\)\?\.addEventListener\("click", \(\) => \{ hideJobsDeleteConfirm\(\); \}\)/);
  });

  it("opens the confirmation with the Delete key on the jobs list", () => {
    expect(fn("onJobsListKeydown")).toMatch(/e\.key === "Delete"\) \{\s*e\.preventDefault\(\);\s*if \(jobsSelectedSlug\) showJobsDeleteConfirm\(jobsSelectedSlug\);/);
  });

  it("cancels the confirmation on Esc before the modal closes", () => {
    expect(source).toMatch(/e\.key === "Escape" && isJobsOpen\(\)[\s\S]{0,800}jobs-delete-confirm"\)\?\.classList\.contains\("hidden"\)\) hideJobsDeleteConfirm\(\);[\s\S]{0,800}closeJobs\(\)/);
    expect(fn("closeJobs")).toContain("hideJobsDeleteConfirm()");
  });

  it("deletes through jobs-delete, then fixes the order, selection, toast and lists", () => {
    const del = fn("deleteJobFromConfirm");
    expect(del).toContain('invoke("jobs-delete", slug)');
    expect(del).toMatch(/catch \(error\) \{\s*jobsError\("jobs-delete", error\);/);
    expect(del).toMatch(/saveJobsOrder\(jobsOrder\(\)\.filter\(s => s !== slug\)\)/);
    expect(del).toMatch(/visible\[index \+ 1\] \?\? visible\[index - 1\] \?\? null/);
    expect(del).toContain("showToast(`Deleted \"${title}\"`");
    expect(del).toContain("await refreshJobs()");
  });

  it("hides a confirmation meant for another job when the selection changes or no job is shown", () => {
    expect(fn("renderJobDetail")).toMatch(/jobsDeleteSlug !== view\.job\.slug\) hideJobsDeleteConfirm\(\)/);
    expect(fn("renderJobDetail")).toMatch(/if \(!view\) \{\s*hideJobsDeleteConfirm\(\);\s*return;\s*\}/);
  });

  it("keeps the chosen next selection even when jobs-changed renders before the reply", () => {
    const del = fn("deleteJobFromConfirm");
    expect(del.indexOf("jobsDeleteNext = next;")).toBeGreaterThan(-1);
    expect(del.indexOf("jobsDeleteNext = next;")).toBeLessThan(del.indexOf('invoke("jobs-delete"'));
    expect(del).toMatch(/if \(jobsSelectedSlug === slug \|\| !jobsData\.some\(job => job\.slug === jobsSelectedSlug\)\) jobsSelectedSlug = next;/);
    expect(fn("renderJobs")).toMatch(/jobsDeleteNext && views\.some\(view => view\.job\.slug === jobsDeleteNext\)/);
  });

  it("handles jobs-delete in main through jobsHandler as a write", () => {
    expect(mainHandler("jobs-delete")).toMatch(/\(_event, slug: unknown\) =>\s*jobsHandler\("jobs-delete", true, dir => deleteJob\(dir, slug\)\)/);
  });

  it("lists Del in the footer keyboard hints", () => {
    const start = html.indexOf('<div class="jobs-footer">');
    expect(html.slice(start, html.indexOf("</div>", start)).replace(/<[^>]+>/g, "")).toContain("Del delete");
  });
});

describe("Jobs checklist item edit and delete wiring", () => {
  const fn = (name: string) => {
    const block = jobsBlock();
    const start = block.indexOf(`function ${name}(`);
    return start < 0 ? "" : block.slice(start, block.indexOf("\n}\n", start));
  };
  const rowBuilder = () => fn("buildJobsCheckRow");

  it("builds item rows as divs (not labels) with a pencil and an × button, by textContent", () => {
    const row = rowBuilder();
    expect(row).toMatch(/jobsEl\("div", item\.done \? "jobs-check-row done" : "jobs-check-row"\)/);
    expect(row).toMatch(/jobsEl\("button", "jobs-item-edit", "✎"\)/);
    expect(row).toMatch(/jobsEl\("button", "jobs-item-remove", "×"\)/);
    expect(row).toContain('setAttribute("aria-label", "Edit item")');
    expect(row).toContain('setAttribute("aria-label", "Delete item")');
    expect(row).toContain('toggleJobsItem(view.job.slug, item.text, box.checked, item.line)');
    expect(fn("renderJobDetail")).toContain("buildJobsCheckRow(");
    expect(jobsBlock()).not.toContain("innerHTML");
  });

  it("starts editing on double-click of the text or the pencil", () => {
    const row = rowBuilder();
    expect(row).toMatch(/addEventListener\("dblclick", \(\) => \{?\s*startJobsItemEdit\(/);
    expect(row).toMatch(/edit\.addEventListener\("click", \(\) => \{?\s*startJobsItemEdit\(/);
  });

  it("edits through an inline input: Enter saves through jobs-edit-item, errors go to jobsError", () => {
    const row = rowBuilder();
    expect(row).toMatch(/jobsEl\("input", "form-input jobs-item-edit-input"\)/);
    expect(row).toMatch(/e\.key !== "Enter"\) return;[\s\S]{0,80}saveJobsItemEdit\(\)/);
    const save = fn("saveJobsItemEdit");
    expect(save).toContain('invoke("jobs-edit-item", edit.slug, edit.line, edit.text, edit.value)');
    expect(save).toMatch(/catch \(error\) \{\s*jobsError\("jobs-edit-item", error\);/);
    expect(save).toContain("await refreshJobs()");
  });

  it("asks Delete item? inline on the row, focusing No; Yes removes through jobs-remove-item", () => {
    const row = rowBuilder();
    expect(row).toContain('"Delete item?"');
    expect(row).toMatch(/jobsEl\("button", "btn-danger jobs-item-yes", "Yes"\)/);
    expect(row).toMatch(/jobsEl\("button", "btn-secondary jobs-item-no", "No"\)/);
    expect(row).toMatch(/remove\.addEventListener\("click", \(\) => \{?\s*showJobsItemConfirm\(/);
    expect(fn("showJobsItemConfirm")).toContain(".jobs-item-no");
    const del = fn("removeJobsItemFromConfirm");
    expect(del).toContain('invoke("jobs-remove-item", confirm.slug, confirm.line, confirm.text)');
    expect(del).toMatch(/catch \(error\) \{\s*jobsError\("jobs-remove-item", error\);/);
  });

  it("F2 and Delete act only from an item row, never while typing in an input", () => {
    const keys = fn("onJobsCheckRowKeydown");
    expect(keys).toMatch(/instanceof HTMLInputElement && target\.type !== "checkbox"/);
    expect(keys).toMatch(/instanceof HTMLTextAreaElement/);
    expect(keys).toMatch(/e\.key === "F2"[\s\S]{0,120}startJobsItemEdit\(/);
    expect(keys).toMatch(/e\.key === "Delete"[\s\S]{0,120}showJobsItemConfirm\(/);
    expect(rowBuilder()).toMatch(/row\.addEventListener\("keydown", \(e\) => \{?\s*onJobsCheckRowKeydown\(e,/);
  });

  it("Esc cancels an item edit or confirmation before the modal closes", () => {
    expect(source).toMatch(/e\.key === "Escape" && isJobsOpen\(\)[\s\S]{0,700}if \(jobsItemEdit\) cancelJobsItemEdit\(\);\s*else if \(jobsItemConfirm\) hideJobsItemConfirm\(\);[\s\S]{0,900}closeJobs\(\)/);
  });

  it("handles both channels in main through jobsHandler as writes", () => {
    expect(mainHandler("jobs-edit-item")).toMatch(/\(_event, slug: unknown, line: unknown, oldText: unknown, newText: unknown\) =>\s*jobsHandler\("jobs-edit-item", true, dir => editJobItem\(dir, slug, line, oldText, newText\)\)/);
    expect(mainHandler("jobs-remove-item")).toMatch(/\(_event, slug: unknown, line: unknown, text: unknown\) =>\s*jobsHandler\("jobs-remove-item", true, dir => removeJobItem\(dir, slug, line, text\)\)/);
  });

  it("shows the row buttons on hover and keyboard focus", () => {
    expect(css).toMatch(/\.jobs-check-row:hover \.jobs-item-edit,[\s\S]{0,200}\.jobs-check-row:focus-within \.jobs-item-remove \{[^}]*opacity: 1/);
  });
});

describe("Jobs filter bar wiring", () => {
  const fn = (name: string) => {
    const block = jobsBlock();
    const start = block.indexOf(`function ${name}(`);
    return start < 0 ? "" : block.slice(start, block.indexOf("\n}\n", start));
  };
  const bar = () => {
    const start = html.indexOf('<div id="jobs-filter-bar"');
    return start < 0 ? "" : html.slice(start, html.indexOf('<div id="jobs-list"', start));
  };

  it("puts one row above the list: search, the Priority and Status dropdowns, Clear", () => {
    expect(bar().length).toBeGreaterThan(100);
    expect(html.indexOf('id="jobs-filter-bar"')).toBeGreaterThan(html.indexOf('id="jobs-filter-all"'));
    expect(bar()).toMatch(/<input id="jobs-search" class="form-input jobs-search" type="text"[^>]*placeholder="Search jobs"[^>]*aria-label="Search jobs"/);
    for (const kind of ["priority", "status"]) {
      expect(bar()).toMatch(new RegExp(`<button id="jobs-${kind}-filter" class="jobs-filter-select" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="jobs-${kind}-menu">`));
      expect(bar()).toMatch(new RegExp(`<div id="jobs-${kind}-menu" class="jobs-filter-menu hidden" role="group" aria-label="Filter by ${kind === "priority" ? "priority" : "session status"}">`));
    }
    const options = (attr: string) => [...bar().matchAll(new RegExp(`<label class="jobs-filter-option"><input type="checkbox" ${attr}="([a-z]+)"><span>([^<]+)</span></label>`, "g"))].map(m => [m[1], m[2]]);
    expect(options("data-jobs-priority-chip")).toEqual([["high", "High"], ["medium", "Medium"], ["low", "Low"], ["none", "None"]]);
    expect(options("data-jobs-status-chip")).toEqual([["waiting", "Needs approval"], ["running", "Running"], ["unseen", "Unseen"], ["paused", "Paused"], ["none", "No session"]]);
    expect(bar()).toMatch(/<button id="jobs-filters-clear" class="jobs-filters-clear hidden" type="button">Clear<\/button>/);
    expect(bar()).not.toContain("jobs-filter-chip");
    expect(css).not.toContain(".jobs-filter-chip");
  });

  it("opens one popover at a time from its button and closes it on Esc, outside clicks and Tab-out", () => {
    const block = jobsBlock();
    expect(block).toMatch(/getElementById\("jobs-priority-filter"\)\?\.addEventListener\("click", \(\) => \{ toggleJobsFilterMenu\("priority"\); \}\)/);
    expect(block).toMatch(/getElementById\("jobs-status-filter"\)\?\.addEventListener\("click", \(\) => \{ toggleJobsFilterMenu\("status"\); \}\)/);
    const open = fn("openJobsFilterMenu");
    expect(open).toMatch(/if \(jobsFilterMenu && jobsFilterMenu !== kind\) closeJobsFilterMenu\(false\);/);
    expect(open).toContain('setAttribute("aria-expanded", "true")');
    const close = fn("closeJobsFilterMenu");
    expect(close).toContain('setAttribute("aria-expanded", "false")');
    expect(close).toMatch(/if \(returnFocus\) [^;]*\.focus\(\)/);
    expect(block).toMatch(/document\.addEventListener\("mousedown", \(e\) => \{[\s\S]{0,300}closeJobsFilterMenu\(false\)/);
    expect(block).toContain('"focusout"');
    expect(source).toMatch(/e\.key === "Escape" && isJobsOpen\(\)[\s\S]{0,700}if \(jobsFilterMenu\) closeJobsFilterMenu\(true\);\s*else if \(jobsItemEdit\)/);
    expect(fn("closeJobs")).toContain("closeJobsFilterMenu(false)");
  });

  it("moves between options with arrows and toggles with Space or Enter, applying at once", () => {
    const keys = fn("onJobsFilterMenuKeydown");
    expect(keys).toContain('"ArrowDown"');
    expect(keys).toContain('"ArrowUp"');
    expect(keys).toMatch(/e\.key === "Enter"[\s\S]{0,120}\.click\(\)/);
    expect(jobsBlock()).toMatch(/querySelectorAll<HTMLInputElement>\("\[data-jobs-priority-chip\]"\)[\s\S]{0,300}addEventListener\("change"[\s\S]{0,200}setJobsChips\(/);
    expect(jobsBlock()).toMatch(/querySelectorAll<HTMLInputElement>\("\[data-jobs-status-chip\]"\)[\s\S]{0,300}addEventListener\("change"[\s\S]{0,200}setJobsChips\(/);
  });

  it("labels the buttons with jobFilterSummary and syncs the boxes on every render without rebuilding them", () => {
    const render = fn("renderJobs");
    expect(render).toContain("renderJobsFilterMenus()");
    const menus = fn("renderJobsFilterMenus");
    expect(menus).toMatch(/\.textContent = jobFilterSummary\(prefix, labels\)/);
    expect(menus).toContain('sync("priority", "Priority", jobsChips.priority)');
    expect(menus).toContain('sync("status", "Status", jobsChips.status)');
    expect(menus).toMatch(/\.checked = /);
    expect(menus).toMatch(/\.textContent = /);
    expect(menus).not.toMatch(/replaceChildren|innerHTML|createElement/);
  });

  it("filters live and persists only the chips as jobsFilters", () => {
    const block = jobsBlock();
    expect(block).toContain('const JOBS_FILTERS_KEY = "jobsFilters";');
    expect(block).toMatch(/let jobsChips: JobFilterChips = parseJobFilters\(localStorage\.getItem\(JOBS_FILTERS_KEY\)\)/);
    expect(block).toMatch(/getElementById\("jobs-search"\)\?\.addEventListener\("input", [\s\S]{0,200}jobsSearch = [\s\S]{0,100}applyJobsFilters\(\)/);
    expect(fn("setJobsChips")).toMatch(/localStorage\.setItem\(JOBS_FILTERS_KEY, JSON\.stringify\(\{priority: chips\.priority, status: chips\.status\}\)\)/);
    expect(block).not.toMatch(/localStorage\.setItem\([^)]*jobsSearch/);
  });

  it("uses one filtered list for rendering, arrows, Delete and the selection fallbacks", () => {
    const visible = fn("visibleJobViews");
    expect(visible).toMatch(/jobMatchesFilter\(view, jobsFilter\) && jobMatchesFilters\(/);
    for (const name of ["renderJobs", "setJobsFilter", "onJobsListKeydown", "deleteJobFromConfirm", "applyJobsFilters"]) {
      expect(fn(name)).toContain("visibleJobViews(");
    }
    expect(jobsBlock()).not.toMatch(/orderedJobViews\(\)\.filter\(view => jobMatchesFilter\(view, jobsFilter\)\)/);
    expect(fn("jobRowView")).toMatch(/sessionStates: job\.sessions\.filter\(id => sessions\.has\(id\)\)\.map\(id => sessionChip\(/);
  });

  it("shows the count, Clear and the filtered empty state", () => {
    const render = fn("renderJobs");
    expect(render).toContain("`${visible.length} of ${inTab.length} shown · `");
    expect(render).toContain('"No jobs match the filters"');
    expect(render).toMatch(/jobs-filters-clear[\s\S]{0,200}classList\.toggle\("hidden", !filtering\)/);
    expect(fn("clearJobsFilters")).toMatch(/jobsSearch = "";[\s\S]*setJobsChips\(\{priority: \[\], status: \[\]\}\)/);
    expect(source).toMatch(/getElementById\("jobs-filters-clear"\)\?\.addEventListener\("click", \(\) => \{ clearJobsFilters\(\); \}\)/);
  });

  it("focuses the search box on Ctrl+F or / unless typing in another input", () => {
    const keys = fn("onJobsModalKeydown");
    expect(keys).toMatch(/e\.ctrlKey && !e\.shiftKey && !e\.altKey && !e\.metaKey && e\.code === "KeyF"/);
    expect(keys).toMatch(/e\.key === "\/" && !e\.ctrlKey && !e\.altKey && !e\.metaKey/);
    expect(keys).toMatch(/if \(isJobsTextEntry\(e\.target\)\) return;/);
    expect(fn("isJobsTextEntry")).toMatch(/target\.type !== "checkbox"/);
    expect(jobsBlock()).toContain('jobsModal()?.addEventListener("keydown", onJobsModalKeydown)');
  });

  it("Esc in the search box clears it first, then leaves it like the other inline inputs", () => {
    expect(source).toMatch(/e\.key === "Escape" && isJobsOpen\(\)[\s\S]{0,1200}document\.activeElement === searchInput[\s\S]{0,200}if \(searchInput\.value\) clearJobsSearch\(\);\s*else document\.getElementById\("jobs-list"\)\?\.focus\(\);[\s\S]{0,600}closeJobs\(\)/);
  });

  it("keeps the bar on one row: a narrow search box and select-like buttons with an ellipsis", () => {
    expect(css).toMatch(/\.jobs-filter-bar \.jobs-search \{\s*width: \d+px;/);
    expect(css).toMatch(/\.jobs-filter-bar \{[^}]*flex-wrap: wrap/);
    const select = /\.jobs-filter-select \{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(select).toMatch(/height: 26px/);
    expect(select).toMatch(/border: 1px solid var\(--vsc-input-border\)/);
    expect(select).toMatch(/border-radius: 2px/);
    expect(select).toMatch(/max-width: \d+px/);
    expect(select).toMatch(/text-overflow: ellipsis/);
    expect(css).toMatch(/\.jobs-filter-menu\.hidden/);
  });
});

describe("Jobs row numbers wiring", () => {
  const fn = (name: string) => {
    const block = jobsBlock();
    const start = block.indexOf(`function ${name}(`);
    return start < 0 ? "" : block.slice(start, block.indexOf("\n}\n", start));
  };

  it("numbers rows and cards by their position in the list as shown", () => {
    const render = fn("renderJobs");
    expect(render).toContain("visible.map((view, index) => buildJobRow(view, index + 1))");
    expect(render).toContain("visible.map((view, index) => buildJobCard(view, index + 1))");
    expect(fn("buildJobRow")).toMatch(/^function buildJobRow\(view: JobRowView, position: number\): HTMLElement/);
    expect(fn("buildJobRow")).toMatch(/row\.append\(jobsEl\("span", "jobs-row-num", String\(position\)\), /);
    expect(fn("buildJobCard")).toMatch(/jobsEl\("span", "jobs-card-num", String\(position\)\)/);
  });

  it("starts the header with a plain # cell that does not sort", () => {
    expect(fn("renderJobs")).toMatch(/head\.append\(\s*jobsEl\("span", "jobs-row-num", "#"\),\s*buildJobsSortHeader\("job", "Job"\)/);
  });

  it("styles the number narrow, right-aligned, tabular and muted", () => {
    const rule = /\.jobs-row-num \{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(rule).toContain("text-align: right");
    expect(rule).toContain("font-variant-numeric: tabular-nums");
    expect(rule).toContain("color: var(--vsc-fg-muted)");
    expect(css).toMatch(/\.jobs-card-num \{[^}]*font-variant-numeric: tabular-nums/);
  });
});

describe("Jobs title edit wiring", () => {
  const fn = (name: string) => {
    const block = jobsBlock();
    const start = block.indexOf(`function ${name}(`);
    return start < 0 ? "" : block.slice(start, block.indexOf("\n}\n", start));
  };

  it("has a pencil and a hidden inline input next to the detail title", () => {
    const row = html.slice(html.indexOf('<div class="jobs-detail-title-row">'), html.indexOf('id="jobs-open-file"'));
    expect(row).toMatch(/<input id="jobs-title-input" class="form-input jobs-title-input hidden" type="text"[^>]*maxlength="200"[^>]*aria-label="Job title">/);
    expect(row).toMatch(/<button id="jobs-title-edit" class="jobs-title-edit" type="button" title="Rename \(F2\)" aria-label="Rename job">✎<\/button>/);
    expect(css).toMatch(/\.jobs-detail-title-row:hover \.jobs-title-edit,\s*\.jobs-detail-title-row:focus-within \.jobs-title-edit \{[^}]*opacity: 1/);
  });

  it("starts from double-click, the pencil, or F2 on the jobs list", () => {
    expect(source).toMatch(/getElementById\("jobs-detail-title"\)\?\.addEventListener\("dblclick", \(\) => \{ startJobsTitleEdit\(\); \}\)/);
    expect(source).toMatch(/getElementById\("jobs-title-edit"\)\?\.addEventListener\("click", \(\) => \{ startJobsTitleEdit\(\); \}\)/);
    expect(fn("onJobsListKeydown")).toMatch(/e\.key === "F2"\) \{\s*e\.preventDefault\(\);\s*startJobsTitleEdit\(\);/);
    const start = fn("startJobsTitleEdit");
    expect(start).toMatch(/input\.value = job\.title;/);
    expect(start).toContain("input.select()");
  });

  it("saves on Enter through jobs-set-title, refusing via jobsError, and Esc cancels first", () => {
    expect(source).toMatch(/getElementById\("jobs-title-input"\)\?\.addEventListener\("keydown", \(e\) => \{\s*if \(e\.key !== "Enter"\) return;\s*e\.preventDefault\(\);\s*void saveJobsTitleEdit\(\);/);
    const save = fn("saveJobsTitleEdit");
    expect(save).toMatch(/const value = input\.value\.trim\(\);/);
    expect(save).toMatch(/if \(job && value === job\.title\) \{\s*cancelJobsTitleEdit\(\);/);
    expect(save).toContain('invoke("jobs-set-title", slug, value)');
    expect(save).toMatch(/catch \(error\) \{\s*jobsError\("jobs-set-title", error\);/);
    expect(source).toMatch(/e\.key === "Escape" && isJobsOpen\(\)[\s\S]{0,900}else if \(jobsTitleEditSlug\) cancelJobsTitleEdit\(\);[\s\S]{0,800}closeJobs\(\)/);
    expect(fn("closeJobs")).toContain("cancelJobsTitleEdit()");
    expect(fn("renderJobDetail")).toMatch(/if \(jobsTitleEditSlug && jobsTitleEditSlug !== view\.job\.slug\) cancelJobsTitleEdit\(\);/);
  });

  it("handles jobs-set-title in main through jobsHandler as a write", () => {
    expect(mainHandler("jobs-set-title")).toMatch(/\(_event, slug: unknown, title: unknown\) =>\s*jobsHandler\("jobs-set-title", true, dir => setJobTitle\(dir, slug, title\)\)/);
  });
});

describe("Jobs list layout and view toggle", () => {
  it("sizes the # column to the widest row number so short lists have no empty space on the left", () => {
    expect(source.slice(source.indexOf("function renderJobs("), source.indexOf("\n}\n", source.indexOf("function renderJobs(")))).toMatch(/list\.style\.setProperty\("--jobs-num-w", `\$\{String\(visible\.length\)\.length\}ch`\);/);
  });

  it("starts the # column right after an 8px left padding, 6px from the title", () => {
    const row = /\.jobs-row \{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(row).toContain("padding: 6px 12px 6px 8px;");
    expect(row).toContain("box-shadow: inset 3px 0 0 transparent;");
    expect(/\.jobs-row-num \{[^}]*\}/.exec(css)?.[0]).toContain("margin-right: -6px;");
  });

  it("renders List / Cards as a segmented toggle with icons and its own classes", () => {
    const views = /<div class="jobs-views" role="group" aria-label="View">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(views).not.toContain("learn-tab");
    expect(views).toMatch(/<button id="jobs-view-list" class="jobs-view-btn active" type="button" aria-pressed="true"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1\.4"><path d="M1\.5 3h11M1\.5 7h11M1\.5 11h11"\/><\/svg><span>List<\/span><\/button>/);
    const cards = /<button id="jobs-view-cards" class="jobs-view-btn" type="button" aria-pressed="false"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1\.4">([\s\S]*?)<\/svg><span>Cards<\/span><\/button>/.exec(views);
    expect(cards).not.toBeNull();
    const rects = [...cards![1].matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="4\.5" height="4\.5" rx="1"\/>/g)].map(m => [m[1], m[2]]);
    expect(rects).toEqual([["1.5", "1.5"], ["8", "1.5"], ["1.5", "8"], ["8", "8"]]);
  });

  it("styles the toggle like the design and keeps aria-pressed in sync", () => {
    const btn = /\.jobs-view-btn \{[^}]*\}/.exec(css)?.[0] ?? "";
    for (const decl of ["height: 26px;", "padding: 0 10px;", "display: inline-flex;", "align-items: center;", "gap: 6px;", "border: 0;", "border-radius: 3px;", "font-size: 12px;", "background-color: transparent;", "color: #9d9d9d;"]) {
      expect(btn).toContain(decl);
    }
    const active = /\.jobs-view-btn\.active \{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(active).toContain("background-color: var(--vsc-active);");
    expect(active).toContain("color: var(--vsc-fg-strong);");
    const box = /\.jobs-views \{\s*padding: 2px;[^}]*\}/.exec(css)?.[0] ?? "";
    expect(box).toContain("border-radius: 4px;");
    expect(box).toContain("background-color: var(--vsc-bg);");
    expect(jobsBlock()).toMatch(/jobs-view-\$\{mode\}[\s\S]{0,200}setAttribute\("aria-pressed", String\(mode === jobsView\)\)/);
  });
});

describe("Jobs full-title tooltips", () => {
  const fn = (name: string) => {
    const block = jobsBlock();
    const start = block.indexOf(`function ${name}(`);
    return start < 0 ? "" : block.slice(start, block.indexOf("\n}\n", start));
  };

  it("gives truncated text its full text as the title, set as a property", () => {
    const helper = fn("jobsTruncated");
    expect(helper).toMatch(/el\.title = text;/);
    expect(helper).not.toContain("innerHTML");
  });

  it("uses it for the list title and Next item, the card title and Next line, and the sidebar name", () => {
    expect(fn("buildJobRow")).toContain('jobsTruncated("jobs-name", view.job.title)');
    expect(fn("buildJobRow")).toContain('jobsTruncated("jobs-next", view.next)');
    expect(fn("buildJobCard")).toContain('jobsTruncated("jobs-name", view.job.title)');
    expect(fn("buildJobCard")).toContain("next.title = view.next;");
    const sidebar = source.slice(source.indexOf("// Jobs sidebar section"), source.indexOf("// End of Jobs sidebar section"));
    expect(sidebar).toMatch(/label\.textContent = job\.title;\s*label\.title = job\.title;/);
  });
});

describe("Jobs sidebar section wiring", () => {
  const sidebarBlock = () => {
    const start = source.indexOf("// Jobs sidebar section");
    const end = source.indexOf("// End of Jobs sidebar section");
    return start >= 0 && end > start ? source.slice(start, end) : "";
  };

  it("has the section markup after the skills section", () => {
    for (const id of ["jobs-section", "jobs-toggle", "jobs-chevron", "jobs-section-open", "jobs-sidebar-list"]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html.indexOf('id="jobs-section"')).toBeGreaterThan(html.indexOf('id="skills-section"'));
  });

  it("attaches the toggle and opens the modal from +", () => {
    expect(source).toContain('getElementById("jobs-toggle")?.addEventListener("click"');
    expect(source).toMatch(/getElementById\("jobs-section-open"\)\?\.addEventListener\("click"[\s\S]{0,120}openJobs\(\)/);
    expect(source).toContain('"jobsCollapsed"');
  });

  it("renders rows with Link / Linked and the link IPC calls", () => {
    const block = sidebarBlock();
    expect(block.length).toBeGreaterThan(500);
    expect(block).toContain('"+ Link"');
    expect(block).toContain('"✓ Linked"');
    expect(block).toContain('invoke("jobs-link-session"');
    expect(block).toContain('invoke("jobs-unlink-session"');
    expect(block).toContain("jobsOrder()");
    expect(block).toContain("openJobs(job.slug)");
    expect(block).not.toContain("innerHTML");
  });

  it("uses the exact toast texts", () => {
    const block = sidebarBlock();
    expect(block).toContain("`Linked to \"${");
    expect(block).toContain(" — notice left in the prompt, press Enter to send");
    expect(block).toContain("`Unlinked from \"${");
    expect(block).toMatch(/skillError[\s\S]{0,120}"warning"/);
  });

  it("re-renders the sidebar wherever the active session changes", () => {
    expect(source).toMatch(/function clearActiveSession\(\) \{[\s\S]*?renderSidebarJobs\(\);[\s\S]*?\n\}/);
    expect(source).toMatch(/function syncActiveSession\([\s\S]*?renderSidebarJobs\(\);/);
  });

  it("shares the modal's jobs cache: refreshJobs feeds the sidebar and runs at startup", () => {
    expect(source).toMatch(/async function refreshJobs\(\): Promise<void> \{[\s\S]*?renderSidebarJobs\(\);/);
    expect(source).toMatch(/^void refreshJobs\(\);/m);
    expect(sidebarBlock()).not.toContain('invoke("jobs-list"');
  });

  it("keeps the latest slug requested while an open is in progress", () => {
    const block = jobsBlock();
    expect(block).toContain("jobsPendingSlug");
    expect(block).toMatch(/if \(jobsOpening\) \{[\s\S]{0,200}jobsPendingSlug = selectSlug/);
  });

  it("styles the job rows", () => {
    expect(css).toContain(".sidebar-job-row");
  });

  it("keeps Link / Linked on one line at one width; the title shrinks with an ellipsis instead", () => {
    const rule = (sel: string) => new RegExp(`${sel.replace(/[.]/g, "\\.")} \\{[^}]*\\}`).exec(css)?.[0] ?? "";
    const btn = rule(".sidebar-job-link-btn");
    for (const decl of ["flex: none;", "white-space: nowrap;", "width: 64px;", "text-align: center;", "line-height: 16px;", "align-self: center;"]) {
      expect(btn).toContain(decl);
    }
    const title = rule(".sidebar-job-title");
    for (const decl of ["flex: 1 1 auto;", "min-width: 0;", "white-space: nowrap;", "text-overflow: ellipsis;", "overflow: hidden;"]) {
      expect(title).toContain(decl);
    }
    expect(rule(".sidebar-job-pct")).toMatch(/flex: none;[\s\S]*text-align: right;/);
    expect(source).toContain('label.className = "sidebar-job-title";');
  });
});

describe("Jobs notes wiring", () => {
  const notesCode = () => {
    const start = source.indexOf('document.getElementById("jobs-notes")');
    return start < 0 ? "" : source.slice(start, source.indexOf("jobs-sessions", start));
  };

  it("has #jobs-notes in index.html", () => {
    expect(html).toContain('id="jobs-notes"');
  });

  it("sets the notes through textContent and never innerHTML", () => {
    const code = notesCode();
    expect(code).toMatch(/notes\.textContent = /);
    expect(code).not.toContain("innerHTML");
  });

  it("styles the notes block as wrapped, scrollable text", () => {
    const rule = /\.jobs-notes \{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(rule).toContain("white-space: pre-wrap");
    expect(rule).toMatch(/max-height/);
    expect(rule).toMatch(/overflow-y: auto/);
  });
});

describe("Jobs main-process wiring", () => {
  it("unlinks a deleted session from its job, logs a failure, then tells the renderer", () => {
    const handler = mainHandler("delete-session");
    expect(handler).toMatch(/try \{\s*unlinkSession\(jobsDir\(\), sessionId\);\s*\} catch \(error\) \{\s*console\.error\([\s\S]{0,200}\}\s*sendJobsChanged\(\);/);
    expect(handler.indexOf("unlinkSession(")).toBeGreaterThan(handler.indexOf("savePersistedSessions("));
  });

  it("passes the session status to linkSessionToJob so no notice is pasted over an approval prompt", () => {
    expect(mainHandler("jobs-link-session")).toMatch(/linkSessionToJob\([\s\S]*status: session\.status/);
  });
});

describe("Job share and import wiring", () => {
  it.each(["jobs-share", "jobs-import", "share-review", "share-save", "share-close", "share-word-add", "import-save", "import-close"])("#%s is a button with a click handler", id => {
    expect(html).toMatch(new RegExp(`<button id="${id}"`));
    expect(source).toContain(`document.getElementById("${id}")?.addEventListener("click"`);
  });

  it("has a Share button on every row of the list that does not select the row", () => {
    const row = source.slice(source.indexOf("function buildJobRow("), source.indexOf("function buildJobCard("));
    expect(row).toMatch(/e\.stopPropagation\(\);\s*void openShare\(view\.job\.slug\)/);
  });

  it("needs a new review before saving when the selection changes", () => {
    expect(html).toMatch(/<button id="share-save" [^>]*disabled>/);
    const reset = source.slice(source.indexOf("function resetShareReview("), source.indexOf("function shareCheckbox("));
    expect(reset).toContain('("share-save").disabled = true');
    expect(source).toContain('box.addEventListener("change", resetShareReview)');
    expect(source).toContain('getElementById("share-notes")?.addEventListener("change", resetShareReview)');
  });

  it("saves only reviewed content, readable by its owner only, and logs nothing", () => {
    const block = mainSource.slice(mainSource.indexOf("// Sharing a job"), mainSource.indexOf("// Learn (Ctrl+Shift+L)"));
    expect(mainHandler("share-save")).toMatch(/hide\(draft\.content, actions\)[\s\S]*writePrivateFile/);
    expect(block).not.toContain("console.");
  });

  it("keeps the user's words and choices over another review, and does not save past an unadded word", () => {
    const part = (name: string) => source.slice(source.indexOf(`async function ${name}(`), source.indexOf("\n}\n", source.indexOf(`async function ${name}(`)));
    expect(part("reviewShare")).toContain("shareActions.get(f.value)");
    expect(part("reviewShare")).toContain("shareWords.filter(");
    expect(part("saveShare")).toMatch(/await hideShareWord\(\);[\s\S]*return;[\s\S]*"share-save"/);
    expect(mainHandler("share-save")).toContain('"shared-job.agentyard-job"');
  });
});
