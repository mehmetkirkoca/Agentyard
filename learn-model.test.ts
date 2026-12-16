import {
  assertConceptTitle, assertLearnContent, assertLearnStatus, assertTopicName, conceptTemplate,
  LEARN_STATUSES, MAX_LEARN_LENGTH, parseConcept, setConceptStatus, slugify, STATUS_LABEL,
  STATUS_MARK, taskLineNumbers, toggleCheckbox,
} from "./learn-model";

const FULL = [
  "---",
  "status: studying   # new | studying | learned",
  "session: Debug nginx",
  "project: haberyazilimi",
  "created: 2026-12-08",
  "related: [backlog, tcp-handshake]",
  "---",
  "# accept queue",
  "",
  "## Tanım",
].join("\n");

describe("constants", () => {
  it("lists statuses with labels and marks", () => {
    expect(LEARN_STATUSES).toEqual(["new", "studying", "learned"]);
    expect(STATUS_LABEL).toEqual({new: "New", studying: "Studying", learned: "Learned"});
    expect(STATUS_MARK).toEqual({new: "○", studying: "●", learned: "✓"});
    expect(MAX_LEARN_LENGTH).toBe(1_000_000);
  });
});

describe("parseConcept", () => {
  it("reads every frontmatter field, the title and the body", () => {
    const p = parseConcept(FULL);
    expect(p.meta).toEqual({
      status: "studying", session: "Debug nginx", project: "haberyazilimi",
      created: "2026-12-08", related: ["backlog", "tcp-handshake"],
    });
    expect(p.title).toBe("accept queue");
    expect(p.body).toBe("# accept queue\n\n## Tanım");
  });

  it("ignores headings inside fenced code blocks when picking the title", () => {
    const p = parseConcept("```sh\n# not a title\n```\n# Real\n");
    expect(p.title).toBe("Real");
  });

  it("has no title when there is no heading", () => {
    expect(parseConcept("just text").title).toBeUndefined();
  });

  it.each([
    ["empty", ""],
    ["unclosed frontmatter", "---\nstatus: learned\n# x"],
    ["no frontmatter", "# x\ntext"],
  ])("tolerates %s", (_n, content) => {
    const p = parseConcept(content);
    expect(p.meta.status).toBe("new");
    expect(p.meta.related).toEqual([]);
    expect(p.body).toBe(content);
  });

  it("falls back to new for an unknown status", () => {
    expect(parseConcept("---\nstatus: bitti\n---\nx").meta.status).toBe("new");
  });

  it("treats a non-list related as empty", () => {
    expect(parseConcept("---\nrelated: backlog\n---\nx").meta.related).toEqual([]);
    expect(parseConcept("---\nrelated: []\n---\nx").meta.related).toEqual([]);
  });

  it("keeps # in free-text fields and only strips the comment from status", () => {
    const p = parseConcept([
      "---",
      "session: fix #123 accept queue",
      "project: api #2",
      "created: 2026-12-08",
      "status: studying   # note",
      "related: [a, b]   # other concepts",
      "---",
      "x",
    ].join("\n"));
    expect(p.meta).toEqual({
      status: "studying", session: "fix #123 accept queue", project: "api #2",
      created: "2026-12-08", related: ["a", "b"],
    });
  });

  it("round-trips a template session containing #", () => {
    const t = conceptTemplate({title: "T", created: "2026-12-08", session: "fix #123"});
    expect(parseConcept(t).meta.session).toBe("fix #123");
  });

  it("strips one pair of matching quotes from the values and the related entries", () => {
    const p = parseConcept([
      "---",
      "status: \"studying\"   # note",
      "session: 'fix backlog'",
      "project: \"Agentyard\"",
      "created: '2026-12-08'",
      "related: [\"backlog\", 'tcp-handshake', plain]",
      "---",
      "# T",
    ].join("\n"));
    expect(p.meta).toEqual({
      status: "studying", session: "fix backlog", project: "Agentyard",
      created: "2026-12-08", related: ["backlog", "tcp-handshake", "plain"],
    });
  });

  it("keeps quotes that do not form one matching surrounding pair", () => {
    const p = parseConcept("---\nsession: \"a' \nproject: \"\"x\"\"\nrelated: [\"a', \"]\n---\n");
    expect(p.meta.session).toBe("\"a'");
    expect(p.meta.project).toBe("\"x\"");
    expect(p.meta.related).toEqual(["\"a'", "\""]);
  });

  it("detects the frontmatter after a UTF-8 BOM", () => {
    const p = parseConcept("\uFEFF---\nstatus: learned\n---\n# T\n");
    expect(p.meta.status).toBe("learned");
    expect(p.title).toBe("T");
    expect(p.body).toBe("# T\n");
    expect(parseConcept("\uFEFF# Plain\n").title).toBe("Plain");
  });

  it("reads the first status line when there are several", () => {
    expect(parseConcept("---\nstatus: learned\nstatus: studying\n---\n").meta.status).toBe("learned");
  });

  it("handles CRLF files", () => {
    const p = parseConcept("---\r\nstatus: learned\r\n---\r\n# T\r\n");
    expect(p.meta.status).toBe("learned");
    expect(p.title).toBe("T");
  });
});

describe("setConceptStatus", () => {
  it("replaces the status line and leaves every other byte alone", () => {
    const out = setConceptStatus(FULL, "learned");
    expect(out).toBe(FULL.replace("status: studying   # new | studying | learned", "status: learned"));
  });

  it("does not touch a status-looking line in the body", () => {
    const c = "---\nstatus: new\n---\nstatus: new\n";
    expect(setConceptStatus(c, "learned")).toBe("---\nstatus: learned\n---\nstatus: new\n");
  });

  it("adds a status line when the frontmatter has none", () => {
    const c = "---\ncreated: 2026-12-08\n---\n# T";
    expect(setConceptStatus(c, "studying")).toBe("---\ncreated: 2026-12-08\nstatus: studying\n---\n# T");
  });

  it("adds frontmatter when there is none", () => {
    expect(setConceptStatus("# T", "studying")).toBe("---\nstatus: studying\n---\n# T");
  });

  it("updates the frontmatter of a BOM file in place and keeps the BOM", () => {
    expect(setConceptStatus("\uFEFF---\nstatus: new\n---\n# T", "learned")).toBe("\uFEFF---\nstatus: learned\n---\n# T");
    expect(setConceptStatus("\uFEFF# T", "studying")).toBe("\uFEFF---\nstatus: studying\n---\n# T");
  });

  it("changes the first status line, the one parseConcept reads", () => {
    const c = "---\nstatus: learned\nstatus: studying\n---\n";
    const out = setConceptStatus(c, "new");
    expect(out).toBe("---\nstatus: new\nstatus: studying\n---\n");
    expect(parseConcept(out).meta.status).toBe("new");
  });

  it("round-trips through parseConcept for all input kinds", () => {
    for (const c of [FULL, "---\ncreated: x\n---\nb", "plain", "", "---\nunclosed", "\uFEFF---\nstatus: new\n---\n", "\uFEFFplain", "---\nstatus: learned\nstatus: new\n---\n"]) {
      for (const s of LEARN_STATUSES) {
        expect(parseConcept(setConceptStatus(c, s)).meta.status).toBe(s);
      }
    }
  });
});

describe("toggleCheckbox", () => {
  it("toggles the nth checkbox", () => {
    const c = "- [ ] a\n- [x] b";
    expect(toggleCheckbox(c, 0)).toBe("- [x] a\n- [x] b");
    expect(toggleCheckbox(c, 1)).toBe("- [ ] a\n- [ ] b");
  });

  it("counts *, + and indented items, and uppercase X", () => {
    const c = "* [ ] a\n  + [X] b\n    - [ ] c";
    expect(toggleCheckbox(c, 1)).toBe("* [ ] a\n  + [ ] b\n    - [ ] c");
    expect(toggleCheckbox(c, 2)).toBe("* [ ] a\n  + [X] b\n    - [x] c");
  });

  it("skips fenced blocks", () => {
    const c = "```\n- [ ] code\n```\n~~~\n- [ ] tilde\n~~~\n- [ ] real";
    expect(toggleCheckbox(c, 0)).toBe("```\n- [ ] code\n```\n~~~\n- [ ] tilde\n~~~\n- [x] real");
    expect(toggleCheckbox(c, 1)).toBe(c);
  });

  it("skips the frontmatter of a BOM file", () => {
    const c = "\uFEFF---\n- [ ] in frontmatter\n---\n- [ ] real";
    expect(toggleCheckbox(c, 0)).toBe("\uFEFF---\n- [ ] in frontmatter\n---\n- [x] real");
  });

  it("skips the frontmatter", () => {
    const c = "---\nnote: - [ ] x\n---\n- [ ] real";
    expect(toggleCheckbox(c, 0)).toBe("---\nnote: - [ ] x\n---\n- [x] real");
  });

  it("returns the content unchanged for out-of-range indexes", () => {
    const c = "- [ ] a";
    expect(toggleCheckbox(c, 1)).toBe(c);
    expect(toggleCheckbox(c, -1)).toBe(c);
    expect(toggleCheckbox(c, 0.5)).toBe(c);
  });

  it("ignores lines that are not task items", () => {
    const c = "- [] a\n-[ ] b\n- [ ]c\n- [ ] ok";
    expect(toggleCheckbox(c, 0)).toBe("- [] a\n-[ ] b\n- [ ]c\n- [x] ok");
  });
});

describe("slugify", () => {
  it("slugs ASCII and Turkish titles", () => {
    expect(slugify("Accept Queue")).toBe("accept-queue");
    expect(slugify("Çalışma Kuyruğu: İş/Güç")).toBe("calisma-kuyrugu-is-guc");
    expect(slugify("Öğüt Şİ")).toBe("ogut-si");
  });

  it("returns an empty string when nothing is usable", () => {
    expect(slugify("???")).toBe("");
  });

  it("caps at 80 characters without a trailing dash", () => {
    const s = slugify(`${"a".repeat(79)} bbb`);
    expect(s.length).toBeLessThanOrEqual(80);
    expect(s.endsWith("-")).toBe(false);
    expect(slugify("a".repeat(200))).toHaveLength(80);
  });
});

describe("conceptTemplate", () => {
  it("builds a parseable note with the section headings in order", () => {
    const t = conceptTemplate({title: "accept queue", created: "2026-12-08", session: "S", project: "P"});
    const p = parseConcept(t);
    expect(p.meta).toEqual({status: "new", session: "S", project: "P", created: "2026-12-08", related: []});
    expect(p.title).toBe("accept queue");
    const idx = ["## Tanım", "## Bizde nerede karşıma çıktı", "## Komutlar", "## Kaynaklar", "## Notlarım"]
      .map(h => t.indexOf(h));
    expect(idx.every(i => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it("omits session and project when not given", () => {
    const t = conceptTemplate({title: "x", created: "2026-12-08"});
    expect(t).not.toMatch(/^session:/m);
    expect(t).not.toMatch(/^project:/m);
    expect(t).toContain("related: []");
  });
});

describe("assertTopicName", () => {
  it("trims and accepts normal names", () => {
    expect(assertTopicName("  Linux performance ")).toBe("Linux performance");
    expect(assertTopicName("Ağ temelleri")).toBe("Ağ temelleri");
  });

  it.each([
    ["empty", " "], ["too long", "a".repeat(101)], ["slash", "a/b"], ["backslash", "a\\b"],
    ["leading dot", ".hidden"], ["dotdot", ".."], ["NUL", "a\0b"], ["non-string", 5],
  ])("rejects %s", (_n, v) => {
    expect(() => assertTopicName(v)).toThrow();
  });

  it("accepts exactly 100 characters", () => {
    expect(assertTopicName("a".repeat(100))).toHaveLength(100);
  });
});

describe("assertConceptTitle", () => {
  it("trims and accepts normal titles", () => {
    expect(assertConceptTitle("  accept queue ")).toBe("accept queue");
  });

  it.each([
    ["empty", ""], ["too long", "a".repeat(200)], ["newline", "a\nb"], ["CR", "a\rb"], ["non-string", null],
  ])("rejects %s", (_n, v) => {
    expect(() => assertConceptTitle(v)).toThrow();
  });
});

describe("assertLearnContent", () => {
  it("accepts strings up to the limit", () => {
    expect(assertLearnContent("")).toBe("");
    expect(assertLearnContent("a".repeat(MAX_LEARN_LENGTH))).toHaveLength(MAX_LEARN_LENGTH);
  });

  it("rejects non-strings and oversize content", () => {
    expect(() => assertLearnContent(1)).toThrow();
    expect(() => assertLearnContent("a".repeat(MAX_LEARN_LENGTH + 1))).toThrow();
  });
});

describe("assertLearnStatus", () => {
  it("accepts known statuses only", () => {
    expect(assertLearnStatus("learned")).toBe("learned");
    expect(() => assertLearnStatus("done")).toThrow();
    expect(() => assertLearnStatus(undefined)).toThrow();
  });
});

describe("taskLineNumbers", () => {
  it("lists the lines toggleCheckbox counts, outside fences", () => {
    expect(taskLineNumbers("- [ ] a\n```\n- [ ] b\n```\n  * [x] c\n1. [ ] d\n- [ ]")).toEqual([0, 4]);
  });
});
