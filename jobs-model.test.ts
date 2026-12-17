import {SessionStatus} from "./types";
import {
  addItem, editItem, removeItem, setTitle, assertItemText, assertJobTitle, jobLabel, jobProgress, jobSlug, jobTemplate, linkNotice,
  mergeOrder, moveInOrder, nextJobSort, parseJob, parseJobSort, sessionUrgency, setItemDone, setPriority, setSessions,
  sortJobs, JobItem, JobSortFields,
  jobFilterSummary, jobFiltersActive, jobMatchesFilters, jobSearchTerms, parseJobFilters, sessionChip, JobFilterFields,
} from "./jobs-model";

const SAMPLE = [
  "---",
  "title: HBY-347 Payment bug",
  "created: 2026-12-16",
  "sessions: [3f2a, 9c1b]",
  "---",
  "# HBY-347 Payment bug",
  "",
  "- [x] Reproduce the bug locally",
  "- [x] Find root cause: currency rounding",
  "- [ ] Apply review feedback",
  "",
  "## Notes",
  "- [ ] not an item",
].join("\n");

const item = (done: boolean): JobItem => ({text: "t", done, line: 0});

describe("parseJob", () => {
  it("reads title, created, sessions and the checklist", () => {
    const job = parseJob(SAMPLE, "fallback");
    expect(job.title).toBe("HBY-347 Payment bug");
    expect(job.created).toBe("2026-12-16");
    expect(job.sessions).toEqual(["3f2a", "9c1b"]);
    expect(job.items).toHaveLength(3);
    expect(job.items.map(i => i.done)).toEqual([true, true, false]);
    expect(job.items[0]).toEqual({text: "Reproduce the bug locally", done: true, line: 7});
  });

  it("parses malformed files", () => {
    expect(parseJob("# My job\n", "fb").title).toBe("My job");
    expect(parseJob("just text", "fb").title).toBe("fb");
    const job = parseJob("* [X] a\r\n  - [ ] b\r\n", "fb");
    expect(job.items.map(i => [i.text, i.done])).toEqual([["a", true], ["b", false]]);
    expect(parseJob("---\nsessions: garbage\n---\n", "fb").sessions).toEqual([]);
    expect(() => parseJob("", "fb")).not.toThrow();
    expect(parseJob("", "fb")).toEqual({title: "fb", sessions: [], items: [], notes: "", priority: null});
  });
});

describe("parseJob quoted values", () => {
  it("strips one pair of surrounding quotes from titles, dates and session ids", () => {
    const job = parseJob('---\ntitle: "Ödeme hatası"\ncreated: \'2026-12-16\'\nsessions: ["a", \'b\', c]\n---\n', "fb");
    expect(job.title).toBe("Ödeme hatası");
    expect(job.created).toBe("2026-12-16");
    expect(job.sessions).toEqual(["a", "b", "c"]);
  });
  it("keeps inner and unmatched quotes", () => {
    const job = parseJob('---\ntitle: ""x""\nsessions: ["a\', b"]\n---\n', "fb");
    expect(job.title).toBe('"x"');
    expect(job.sessions).toEqual(['"a\'', 'b"']);
  });
});

describe("jobProgress", () => {
  it("computes done, total and rounded percent", () => {
    expect(jobProgress([item(true), item(true), item(true), item(true), item(false)])).toEqual({done: 4, total: 5, pct: 80});
    expect(jobProgress([])).toEqual({done: 0, total: 0, pct: 0});
    expect(jobProgress([item(true), item(false), item(false)]).pct).toBe(33);
  });
});

describe("jobLabel", () => {
  const S = SessionStatus;
  it("applies the precedence", () => {
    expect(jobLabel([item(true)], [S.WAITING, S.RUNNING])).toBe("Needs approval");
    expect(jobLabel([item(true)], [S.RUNNING])).toBe("Done");
    expect(jobLabel([item(false)], [S.RUNNING, S.DONE])).toBe("Running");
    expect(jobLabel([item(false)], [S.DONE])).toBe("Unseen");
    expect(jobLabel([], [])).toBe("Paused");
    expect(jobLabel([item(false)], [S.IDLE, undefined])).toBe("Paused");
  });
});

describe("setItemDone", () => {
  const content = "---\r\ntitle: X\r\n---\r\n# X\r\n\r\n  * [ ] Write the fix\r\n- [ ] Other\r\n";
  it("flips only that line and keeps eol, indent and bullet", () => {
    expect(setItemDone(content, "Write the fix", true)).toBe(content.replace("* [ ] Write", "* [x] Write"));
  });
  it("returns null for unknown text and content when already in state", () => {
    expect(setItemDone(content, "Nope", true)).toBeNull();
    expect(setItemDone(content, "Write the fix", false)).toBe(content);
  });
  it("can uncheck", () => {
    expect(setItemDone("- [x] a\n", "a", false)).toBe("- [ ] a\n");
  });
  it("flips the given line when two items share the text", () => {
    const dup = "# J\n- [ ] Run tests\n- [ ] Fix\n- [ ] Run tests\n";
    expect(setItemDone(dup, "Run tests", true, 3)).toBe("# J\n- [ ] Run tests\n- [ ] Fix\n- [x] Run tests\n");
    expect(setItemDone(dup, "Run tests", true, 1)).toBe("# J\n- [x] Run tests\n- [ ] Fix\n- [ ] Run tests\n");
  });
  it("falls back to the text search when the line no longer holds that text", () => {
    const moved = "# J\n- [ ] New\n- [ ] Run tests\n";
    expect(setItemDone(moved, "Run tests", true, 1)).toBe("# J\n- [ ] New\n- [x] Run tests\n");
    expect(setItemDone(moved, "Run tests", true, 99)).toBe("# J\n- [ ] New\n- [x] Run tests\n");
    expect(setItemDone(moved, "Gone", true, 2)).toBeNull();
  });
  it("leaves the content unchanged when the given line is already in state", () => {
    const dup = "- [x] a\n- [ ] a\n";
    expect(setItemDone(dup, "a", true, 0)).toBe(dup);
  });
});

describe("addItem", () => {
  it("inserts after the last checklist line", () => {
    expect(addItem("# T\n\n- [ ] a\n- [x] b\n\n## Notes\n", "c")).toBe("# T\n\n- [ ] a\n- [x] b\n- [ ] c\n\n## Notes\n");
  });
  it("inserts before the first ## when there are no items", () => {
    const out = addItem("# T\n\n## Notes\nfoo\n", "c");
    expect(parseJob(out, "").items.map(i => i.text)).toEqual(["c"]);
    expect(out.indexOf("- [ ] c")).toBeLessThan(out.indexOf("## Notes"));
  });
  it("appends at the end otherwise and keeps CRLF", () => {
    expect(addItem("# T\n", "c")).toBe("# T\n- [ ] c\n");
    expect(addItem("# T", "c")).toBe("# T\n- [ ] c");
    expect(addItem("- [ ] a\r\n", "c")).toBe("- [ ] a\r\n- [ ] c\r\n");
  });
});

describe("setSessions", () => {
  it("rewrites only the sessions line", () => {
    expect(setSessions(SAMPLE, ["a", "b"])).toBe(SAMPLE.replace("[3f2a, 9c1b]", "[a, b]"));
    expect(setSessions(SAMPLE, [])).toContain("sessions: []");
  });
  it("adds the line inside existing frontmatter", () => {
    expect(setSessions("---\ntitle: X\n---\n# X\n", ["a"])).toBe("---\ntitle: X\nsessions: [a]\n---\n# X\n");
  });
  it("adds frontmatter when there is none", () => {
    const out = setSessions("# X\n- [ ] a\n", ["a", "b"]);
    expect(out).toBe("---\nsessions: [a, b]\n---\n# X\n- [ ] a\n");
    expect(parseJob(out, "").sessions).toEqual(["a", "b"]);
  });
});

describe("jobTemplate", () => {
  it("parses back", () => {
    const t = jobTemplate("X", "2026-12-16");
    const job = parseJob(t, "fb");
    expect(job).toEqual({title: "X", created: "2026-12-16", sessions: [], items: [], notes: "", priority: null});
    expect(t).toContain("## Notes");
  });
});

describe("jobSlug", () => {
  it("slugifies with a fallback", () => {
    expect(jobSlug("HBY-347 Ödeme hatası")).toBe("hby-347-odeme-hatasi");
    expect(jobSlug("!!!")).toBe("job");
  });
});

describe("order helpers", () => {
  it("mergeOrder puts new first and drops unknown", () => {
    expect(mergeOrder(["b", "x", "a"], ["a", "b", "c"])).toEqual(["c", "b", "a"]);
  });
  it("moveInOrder with a filtered view", () => {
    expect(moveInOrder(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(moveInOrder(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveInOrder(["a", "b"], "a", "a")).toEqual(["a", "b"]);
    expect(moveInOrder(["a", "b"], "z", "a")).toEqual(["a", "b"]);
    expect(moveInOrder(["a", "b"], "a", "z")).toEqual(["a", "b"]);
  });
});

describe("linkNotice", () => {
  it("matches the exact text on a single line", () => {
    const n = linkNotice("T", "/h/.agentyard/jobs/t.md");
    expect(n).toBe('This session is now linked to the Agentyard job "T" (/h/.agentyard/jobs/t.md). Use the agentyard-jobs skill: keep that job\'s checklist up to date as you work.');
    expect(n).not.toMatch(/[\r\n]/);
  });
});

describe("assertions", () => {
  it("assertJobTitle", () => {
    expect(assertJobTitle(" a ")).toBe("a");
    for (const v of ["", "a\nb", "a".repeat(201), 5, null]) expect(() => assertJobTitle(v)).toThrow();
    expect(assertJobTitle("a".repeat(200))).toHaveLength(200);
  });
  it("assertItemText", () => {
    expect(assertItemText(" a ")).toBe("a");
    for (const v of ["  ", "a\r\nb", "a".repeat(501), undefined]) expect(() => assertItemText(v)).toThrow();
    expect(assertItemText("a".repeat(500))).toHaveLength(500);
  });
});

describe("parseJob notes", () => {
  const head = ["---", "title: T", "---", "# T", "", "- [ ] a", ""];
  it("returns the text under ## Notes", () => {
    expect(parseJob([...head, "## Notes", "", "Some note", ""].join("\n"), "x").notes).toBe("Some note");
  });
  it("is empty when there is no Notes section", () => {
    expect(parseJob(head.join("\n"), "x").notes).toBe("");
    expect(parseJob([...head, "## notes", "lower case"].join("\n"), "x").notes).toBe("");
  });
  it("keeps inner blank lines", () => {
    expect(parseJob([...head, "## Notes", "one", "", "", "two", ""].join("\n"), "x").notes).toBe("one\n\n\ntwo");
  });
  it("handles CRLF", () => {
    expect(parseJob([...head, "## Notes", "one", "", "two", ""].join("\r\n"), "x").notes).toBe("one\n\ntwo");
  });
  it("stops at the next ## section and ignores other sections", () => {
    const content = [...head, "## Before", "ignored", "## Notes", "kept", "## Other", "not kept"].join("\n");
    expect(parseJob(content, "x").notes).toBe("kept");
  });
});

describe("parseJob priority", () => {
  const withPriority = (value: string) => `---\ntitle: X\npriority: ${value}\n---\n# X\n`;
  it("reads high, medium and low", () => {
    expect(parseJob(withPriority("high"), "fb").priority).toBe("high");
    expect(parseJob(withPriority("medium"), "fb").priority).toBe("medium");
    expect(parseJob(withPriority("low"), "fb").priority).toBe("low");
  });
  it("ignores case and one pair of quotes", () => {
    expect(parseJob(withPriority("HIGH"), "fb").priority).toBe("high");
    expect(parseJob(withPriority("Medium"), "fb").priority).toBe("medium");
    expect(parseJob(withPriority('"low"'), "fb").priority).toBe("low");
    expect(parseJob(withPriority("'High'"), "fb").priority).toBe("high");
  });
  it("is null when absent, empty or unknown", () => {
    expect(parseJob(SAMPLE, "fb").priority).toBeNull();
    expect(parseJob(withPriority(""), "fb").priority).toBeNull();
    expect(parseJob(withPriority("urgent"), "fb").priority).toBeNull();
    expect(parseJob(withPriority("high!"), "fb").priority).toBeNull();
    expect(parseJob("# X\npriority: high\n", "fb").priority).toBeNull();
  });
});

describe("setPriority", () => {
  it("inserts the line before the closing --- and keeps the rest byte-identical", () => {
    const out = setPriority(SAMPLE, "high");
    expect(out).toBe(SAMPLE.replace("sessions: [3f2a, 9c1b]\n---", "sessions: [3f2a, 9c1b]\npriority: high\n---"));
    expect(parseJob(out, "").priority).toBe("high");
  });
  it("replaces an existing line, whatever its case or quotes", () => {
    const src = "---\ntitle: X\npriority: \"HIGH\"\nsessions: []\n---\n# X\n";
    expect(setPriority(src, "low")).toBe("---\ntitle: X\npriority: low\nsessions: []\n---\n# X\n");
  });
  it("removes the line for null and leaves a file without one unchanged", () => {
    const src = "---\ntitle: X\npriority: medium\n---\n# X\n";
    expect(setPriority(src, null)).toBe("---\ntitle: X\n---\n# X\n");
    expect(setPriority(SAMPLE, null)).toBe(SAMPLE);
    expect(setPriority("# X\n", null)).toBe("# X\n");
  });
  it("adds frontmatter when there is none", () => {
    const out = setPriority("# X\n- [ ] a\n", "medium");
    expect(out).toBe("---\npriority: medium\n---\n# X\n- [ ] a\n");
    expect(parseJob(out, "").priority).toBe("medium");
  });
  it("replaces the first priority line and removes the duplicates", () => {
    const src = "---\ntitle: X\npriority: low\nsessions: []\npriority: HIGH\npriority : medium\n---\n# X\npriority: body text\n";
    expect(setPriority(src, "medium")).toBe("---\ntitle: X\npriority: medium\nsessions: []\n---\n# X\npriority: body text\n");
    expect(setPriority(src, null)).toBe("---\ntitle: X\nsessions: []\n---\n# X\npriority: body text\n");
  });
  it("keeps a leading BOM at the very start", () => {
    expect(setPriority("\uFEFF# X\n", "low")).toBe("\uFEFF---\npriority: low\n---\n# X\n");
    expect(parseJob(setPriority("\uFEFF# X\n", "low"), "").priority).toBe("low");
    expect(setPriority("\uFEFF---\ntitle: X\n---\n", "high")).toBe("\uFEFF---\ntitle: X\npriority: high\n---\n");
  });
  it("keeps CRLF line endings", () => {
    const src = "---\r\ntitle: X\r\n---\r\n# X\r\n";
    const out = setPriority(src, "high");
    expect(out).toBe("---\r\ntitle: X\r\npriority: high\r\n---\r\n# X\r\n");
    expect(setPriority(out, "low")).toBe("---\r\ntitle: X\r\npriority: low\r\n---\r\n# X\r\n");
    expect(setPriority(out, null)).toBe(src);
    expect(setPriority("# X\r\n", "low")).toBe("---\r\npriority: low\r\n---\r\n# X\r\n");
  });
});

describe("job sorting", () => {
  type Row = JobSortFields & {id: string};
  const row = (id: string, f: Partial<JobSortFields>): Row => ({id, title: id, priority: null, pct: 0, urgency: 3, ...f});
  const ids = (rows: Row[]) => rows.map(r => r.id);
  const rows: Row[] = [
    row("a", {title: "Şeker", priority: "low", pct: 50, urgency: 2}),
    row("b", {title: "Çay", priority: null, pct: 10, urgency: 3}),
    row("c", {title: "Zeytin", priority: "high", pct: 90, urgency: 0}),
    row("d", {title: "Ayva", priority: "medium", pct: 50, urgency: 1}),
    row("e", {title: "İncir", priority: "high", pct: 0, urgency: 3}),
  ];

  it("keeps the manual order without a sort", () => {
    expect(ids(sortJobs(rows, null))).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("sorts titles with Turkish collation", () => {
    expect(ids(sortJobs(rows, {key: "job", dir: "asc"}))).toEqual(["d", "b", "e", "a", "c"]);
    expect(ids(sortJobs(rows, {key: "job", dir: "desc"}))).toEqual(["c", "a", "e", "b", "d"]);
  });
  it("sorts priority high first ascending, low first descending, ties in manual order", () => {
    expect(ids(sortJobs(rows, {key: "priority", dir: "asc"}))).toEqual(["c", "e", "d", "a", "b"]);
    expect(ids(sortJobs(rows, {key: "priority", dir: "desc"}))).toEqual(["a", "d", "c", "e", "b"]);
  });
  it("keeps jobs without a priority last in both directions", () => {
    const some: Row[] = [row("n1", {}), row("h", {priority: "high"}), row("n2", {}), row("l", {priority: "low"})];
    expect(ids(sortJobs(some, {key: "priority", dir: "asc"}))).toEqual(["h", "l", "n1", "n2"]);
    expect(ids(sortJobs(some, {key: "priority", dir: "desc"}))).toEqual(["l", "h", "n1", "n2"]);
  });
  it("sorts progress low first ascending, ties in manual order", () => {
    expect(ids(sortJobs(rows, {key: "progress", dir: "asc"}))).toEqual(["e", "b", "a", "d", "c"]);
    expect(ids(sortJobs(rows, {key: "progress", dir: "desc"}))).toEqual(["c", "a", "d", "b", "e"]);
  });
  it("sorts sessions most urgent first ascending", () => {
    expect(ids(sortJobs(rows, {key: "sessions", dir: "asc"}))).toEqual(["c", "d", "a", "b", "e"]);
    expect(ids(sortJobs(rows, {key: "sessions", dir: "desc"}))).toEqual(["b", "e", "a", "d", "c"]);
  });
  it("does not change the input array", () => {
    const copy = [...rows];
    sortJobs(rows, {key: "job", dir: "asc"});
    expect(rows).toEqual(copy);
  });
  it("ranks session urgency like the row labels: approval, running, unseen, then the rest", () => {
    expect(sessionUrgency([SessionStatus.RUNNING, SessionStatus.WAITING])).toBe(0);
    expect(sessionUrgency([SessionStatus.DONE, SessionStatus.RUNNING])).toBe(1);
    expect(sessionUrgency([undefined, SessionStatus.DONE])).toBe(2);
    expect(sessionUrgency([undefined])).toBe(3);
    expect(sessionUrgency([])).toBe(3);
  });
  it("cycles ascending → descending → off, and starts ascending on another column", () => {
    expect(nextJobSort(null, "priority")).toEqual({key: "priority", dir: "asc"});
    expect(nextJobSort({key: "priority", dir: "asc"}, "priority")).toEqual({key: "priority", dir: "desc"});
    expect(nextJobSort({key: "priority", dir: "desc"}, "priority")).toBeNull();
    expect(nextJobSort({key: "priority", dir: "desc"}, "job")).toEqual({key: "job", dir: "asc"});
  });
  it("reads a stored sort and treats anything malformed as none", () => {
    expect(parseJobSort('{"key":"progress","dir":"desc"}')).toEqual({key: "progress", dir: "desc"});
    for (const bad of [null, "", "x", "[]", "null", '{"key":"next","dir":"asc"}', '{"key":"job","dir":"up"}', '{"key":"job"}']) {
      expect(parseJobSort(bad)).toBeNull();
    }
  });
});

describe("editItem", () => {
  it("replaces only the text of the item on that line, keeping marker, indentation and state", () => {
    expect(editItem(SAMPLE, 9, "Apply review feedback", "Apply the review")).toBe(SAMPLE.replace("- [ ] Apply review feedback", "- [ ] Apply the review"));
    expect(editItem(SAMPLE, 7, "Reproduce the bug locally", "Reproduce it")).toBe(SAMPLE.replace("- [x] Reproduce the bug locally", "- [x] Reproduce it"));
    expect(editItem("# T\n  * [X]   Indented  \n", 1, "Indented", "Moved")).toBe("# T\n  * [X]   Moved\n");
  });
  it("trims the new text", () => {
    expect(editItem("- [ ] a\n", 0, "a", "  b  ")).toBe("- [ ] b\n");
  });
  it("keeps CRLF and every other byte", () => {
    const src = "---\r\ntitle: X\r\n---\r\n- [ ] a\r\n- [x] b\r\n\r\n## Notes\r\nn\r\n";
    expect(editItem(src, 4, "b", "c")).toBe(src.replace("- [x] b", "- [x] c"));
  });
  it("returns null when the line no longer holds that item", () => {
    expect(editItem(SAMPLE, 9, "Something else", "x")).toBeNull();
    expect(editItem(SAMPLE, 8, "Apply review feedback", "x")).toBeNull();
    expect(editItem(SAMPLE, 12, "not an item", "x")).toBeNull();
    expect(editItem(SAMPLE, 99, "Apply review feedback", "x")).toBeNull();
    expect(editItem(SAMPLE, 5, "HBY-347 Payment bug", "x")).toBeNull();
  });
  it("rejects empty, multi-line, control-character and over-long text", () => {
    for (const bad of ["", "   ", "a\nb", "a\rb", "a\u0000b", "a\u0007b", "a\tb", "x".repeat(501), 5, null]) {
      expect(() => editItem(SAMPLE, 9, "Apply review feedback", bad as string)).toThrow(/Item text/);
    }
  });
});

describe("removeItem", () => {
  it("removes only that line", () => {
    expect(removeItem(SAMPLE, 8, "Find root cause: currency rounding")).toBe(SAMPLE.replace("- [x] Find root cause: currency rounding\n", ""));
    expect(removeItem("- [ ] a\n- [ ] a\n", 1, "a")).toBe("- [ ] a\n");
  });
  it("keeps CRLF and every other byte", () => {
    const src = "- [ ] a\r\n- [x] b\r\n- [ ] c\r\n";
    expect(removeItem(src, 1, "b")).toBe("- [ ] a\r\n- [ ] c\r\n");
  });
  it("returns null when the line no longer holds that item", () => {
    expect(removeItem(SAMPLE, 9, "Other")).toBeNull();
    expect(removeItem(SAMPLE, 12, "not an item")).toBeNull();
    expect(removeItem(SAMPLE, -1, "x")).toBeNull();
  });
});

describe("job filters", () => {
  const job = (f: Partial<JobFilterFields>): JobFilterFields => ({
    title: "T", items: [], notes: "", priority: null, sessionStates: [], ...f,
  });
  const none = {text: "", priority: [], status: []};
  const items = (...texts: string[]) => texts.map((text, line) => ({text, done: false, line}));

  it("lets everything through without filters", () => {
    expect(jobMatchesFilters(job({}), none)).toBe(true);
    expect(jobFiltersActive(none)).toBe(false);
    expect(jobFiltersActive({...none, text: "   "})).toBe(false);
    expect(jobFiltersActive({...none, text: "a"})).toBe(true);
    expect(jobFiltersActive({...none, priority: ["none"]})).toBe(true);
    expect(jobFiltersActive({...none, status: ["running"]})).toBe(true);
  });

  it("needs every term to match the title, an item or the notes", () => {
    const j = job({title: "Payment bug", items: items("Write the fix"), notes: "Rounding in currency"});
    expect(jobMatchesFilters(j, {...none, text: "payment"})).toBe(true);
    expect(jobMatchesFilters(j, {...none, text: "FIX"})).toBe(true);
    expect(jobMatchesFilters(j, {...none, text: "rounding"})).toBe(true);
    expect(jobMatchesFilters(j, {...none, text: "  payment   fix  currency "})).toBe(true);
    expect(jobMatchesFilters(j, {...none, text: "payment missing"})).toBe(false);
  });

  it("lowers with Turkish rules and treats I / ı / İ / i alike", () => {
    expect(jobSearchTerms("  İstanbul  ILIK ")).toEqual(["istanbul", "ilik"]);
    expect(jobMatchesFilters(job({title: "İstanbul ofisi"}), {...none, text: "istanbul"})).toBe(true);
    expect(jobMatchesFilters(job({title: "istanbul"}), {...none, text: "İSTANBUL"})).toBe(true);
    expect(jobMatchesFilters(job({title: "ILIK SU"}), {...none, text: "ılık"})).toBe(true);
    expect(jobMatchesFilters(job({title: "Fix ISSUE"}), {...none, text: "issue"})).toBe(true);
    expect(jobMatchesFilters(job({items: items("Şeker ÇAY")}), {...none, text: "çay şeker"})).toBe(true);
  });

  it("filters by priority chips, None meaning no priority", () => {
    const f = (priority: JobFilterFields["priority"], chips: ("high" | "medium" | "low" | "none")[]) =>
      jobMatchesFilters(job({priority}), {...none, priority: chips});
    expect(f("high", ["high"])).toBe(true);
    expect(f("low", ["high", "medium"])).toBe(false);
    expect(f(null, ["none"])).toBe(true);
    expect(f(null, ["high"])).toBe(false);
    expect(f("medium", ["none", "medium"])).toBe(true);
  });

  it("filters by status chips: any linked live session with that status; No session means none linked", () => {
    const f = (sessionStates: JobFilterFields["sessionStates"], chips: ("waiting" | "running" | "unseen" | "paused" | "none")[]) =>
      jobMatchesFilters(job({sessionStates}), {...none, status: chips});
    expect(f(["running", "waiting"], ["waiting"])).toBe(true);
    expect(f(["running", "paused"], ["paused"])).toBe(true);
    expect(f(["unseen"], ["running", "unseen"])).toBe(true);
    expect(f(["running"], ["paused"])).toBe(false);
    expect(f([], ["none"])).toBe(true);
    expect(f([], ["paused"])).toBe(false);
    expect(f(["paused"], ["none"])).toBe(false);
  });

  it("combines text, priority and status with AND", () => {
    const j = job({title: "Deploy", priority: "high", sessionStates: ["running"]});
    expect(jobMatchesFilters(j, {text: "deploy", priority: ["high"], status: ["running"]})).toBe(true);
    expect(jobMatchesFilters(j, {text: "deploy", priority: ["low"], status: ["running"]})).toBe(false);
    expect(jobMatchesFilters(j, {text: "deploy", priority: ["high"], status: ["none"]})).toBe(false);
    expect(jobMatchesFilters(j, {text: "other", priority: ["high"], status: ["running"]})).toBe(false);
  });

  it("maps a session status to its chip like the row label does", () => {
    expect(sessionChip(SessionStatus.WAITING)).toBe("waiting");
    expect(sessionChip(SessionStatus.RUNNING)).toBe("running");
    expect(sessionChip(SessionStatus.DONE)).toBe("unseen");
    expect(sessionChip(undefined)).toBe("paused");
  });

  it("reads stored chips, ignoring unknown values and bad JSON", () => {
    expect(parseJobFilters('{"priority":["high","none","urgent",1],"status":["running","none","x"]}'))
      .toEqual({priority: ["high", "none"], status: ["running", "none"]});
    expect(parseJobFilters('{"priority":["high","high"]}')).toEqual({priority: ["high"], status: []});
    for (const bad of [null, "", "x", "[]", "null", '{"priority":"high"}']) {
      expect(parseJobFilters(bad)).toEqual({priority: [], status: []});
    }
  });
});

describe("jobFilterSummary", () => {
  it("reads Any, the chosen names, or a count when the names would be too long", () => {
    expect(jobFilterSummary("Priority", [])).toBe("Priority: Any");
    expect(jobFilterSummary("Priority", ["High"])).toBe("Priority: High");
    expect(jobFilterSummary("Priority", ["High", "Medium"])).toBe("Priority: High, Medium");
    expect(jobFilterSummary("Priority", ["High", "Medium", "Low"])).toBe("Priority: 3 selected");
    expect(jobFilterSummary("Status", ["Needs approval"])).toBe("Status: Needs approval");
    expect(jobFilterSummary("Status", ["Needs approval", "Running"])).toBe("Status: 2 selected");
    expect(jobFilterSummary("Status", ["Running", "Paused"], 10)).toBe("Status: 2 selected");
  });
});

describe("setTitle", () => {
  it("replaces the title line and a matching H1, keeping every other byte", () => {
    const out = setTitle(SAMPLE, "HBY-347 Rounding fix");
    expect(out).toBe(SAMPLE.replace("title: HBY-347 Payment bug", "title: HBY-347 Rounding fix").replace("# HBY-347 Payment bug", "# HBY-347 Rounding fix"));
    expect(parseJob(out, "").title).toBe("HBY-347 Rounding fix");
  });
  it("leaves an H1 that differs from the old title, and only touches the first H1", () => {
    const src = "---\ntitle: Old\n---\n# Something else\n# Old\n";
    expect(setTitle(src, "New")).toBe("---\ntitle: New\n---\n# Something else\n# Old\n");
    expect(setTitle("---\ntitle: Old\n---\n#   Old\n- [ ] a\n", "New")).toBe("---\ntitle: New\n---\n#   New\n- [ ] a\n");
    expect(setTitle("---\ntitle: Old\n---\nbody\n", "New")).toBe("---\ntitle: New\n---\nbody\n");
  });
  it("inserts a title line when the frontmatter has none, or a frontmatter block when there is none", () => {
    expect(setTitle("---\nsessions: []\n---\n# Old\n", "New")).toBe("---\ntitle: New\nsessions: []\n---\n# New\n");
    expect(setTitle("# Old\n- [ ] a\n", "New")).toBe("---\ntitle: New\n---\n# New\n- [ ] a\n");
    expect(setTitle("- [ ] a\n", "New")).toBe("---\ntitle: New\n---\n- [ ] a\n");
  });
  it("quotes values YAML would misread, and they round-trip through parseJob", () => {
    for (const title of ["HBY-347: payment", "Fix #12", '"quoted" start', "'single", 'Say "hi"', "Ödeme hatası düzeltmesi"]) {
      const out = setTitle("---\ntitle: Old\n---\n# Old\n", title);
      expect(parseJob(out, "").title).toBe(title);
      expect(out).toContain(`\n# ${title}\n`);
    }
    expect(setTitle("---\ntitle: Old\n---\n", "A: b")).toBe('---\ntitle: "A: b"\n---\n');
    expect(setTitle("---\ntitle: Old\n---\n", "Plain")).toBe("---\ntitle: Plain\n---\n");
  });
  it("matches a quoted old title against the H1", () => {
    expect(setTitle('---\ntitle: "A: b"\n---\n# A: b\n', "C")).toBe("---\ntitle: C\n---\n# C\n");
  });
  it("keeps CRLF and a leading BOM", () => {
    expect(setTitle("---\r\ntitle: Old\r\n---\r\n# Old\r\n", "New")).toBe("---\r\ntitle: New\r\n---\r\n# New\r\n");
    expect(setTitle("\uFEFF---\ntitle: Old\n---\n# Old\n", "New")).toBe("\uFEFF---\ntitle: New\n---\n# New\n");
    expect(setTitle("\uFEFF# Old\r\n", "New")).toBe("\uFEFF---\r\ntitle: New\r\n---\r\n# New\r\n");
  });
  it("keeps $ patterns literally", () => {
    expect(setTitle("---\ntitle: Old\n---\n# Old\n", "Cost $1 $& $$")).toBe("---\ntitle: Cost $1 $& $$\n---\n# Cost $1 $& $$\n");
  });
  it("refuses empty, multi-line and control-character titles", () => {
    for (const bad of ["", "   ", "a\nb", "a\rb", "a\tb", "a\u0000b", "x".repeat(201)]) {
      expect(() => setTitle(SAMPLE, bad)).toThrow(/Job title/);
    }
  });
});
