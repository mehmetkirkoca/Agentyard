import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {conceptTemplate, MAX_LEARN_LENGTH, parseConcept} from "./learn-model";
import {
  createConcept,
  deleteConcept,
  ensureLearnDir,
  INSTRUCTIONS_FILE,
  learnSignature,
  listLearn,
  READING_LIST_FILE,
  readLearnFile,
  resolveLearnPath,
  saveLearnFile,
} from "./learn-store";

// A plain copy of fs, so individual functions can be spied on.
jest.mock("fs", () => ({...jest.requireActual("fs")}));
const fsSpy = jest.requireMock("fs") as typeof fs;

describe("learn store", () => {
  let tmp: string;
  let dir: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
    dir = path.join(tmp, "learn");
  });
  afterEach(() => {
    fs.rmSync(tmp, {recursive: true, force: true});
  });

  const write = (rel: string, content = "x") => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), {recursive: true});
    fs.writeFileSync(p, content);
  };

  describe("ensureLearnDir", () => {
    it("creates the folder with the reading list and the instructions", () => {
      ensureLearnDir(dir, "Talimat");
      expect(fs.readFileSync(path.join(dir, READING_LIST_FILE), "utf8")).toBe("# Reading list\n\n");
      expect(fs.readFileSync(path.join(dir, INSTRUCTIONS_FILE), "utf8")).toBe("Talimat");
    });

    it("keeps hand-edited files on the second call", () => {
      ensureLearnDir(dir, "Talimat");
      fs.writeFileSync(path.join(dir, READING_LIST_FILE), "mine");
      fs.writeFileSync(path.join(dir, INSTRUCTIONS_FILE), "mine too");
      ensureLearnDir(dir, "Talimat");
      expect(fs.readFileSync(path.join(dir, READING_LIST_FILE), "utf8")).toBe("mine");
      expect(fs.readFileSync(path.join(dir, INSTRUCTIONS_FILE), "utf8")).toBe("mine too");
    });
  });

  describe("listLearn", () => {
    it("returns [] when the root does not exist", () => {
      expect(listLearn(dir)).toEqual([]);
    });

    it("lists topics by name and concepts by title", () => {
      write("Zeta/a.md", "# Banana\n");
      write("Zeta/b.md", "---\nstatus: learned\n---\n# Apple\n");
      write("Alpha/no-title.md", "just text");
      write("Alpha/empty-topic-file.txt", "ignored");
      fs.mkdirSync(path.join(dir, "Empty"));
      const topics = listLearn(dir);
      expect(topics.map(t => t.name)).toEqual(["Alpha", "Empty", "Zeta"]);
      expect(topics[0].concepts).toHaveLength(1);
      expect(topics[0].concepts[0]).toMatchObject({rel: "Alpha/no-title.md", slug: "no-title", title: "no-title", status: "new"});
      expect(topics[1].concepts).toEqual([]);
      expect(topics[2].concepts.map(c => c.title)).toEqual(["Apple", "Banana"]);
      expect(topics[2].concepts[0]).toMatchObject({rel: "Zeta/b.md", slug: "b", status: "learned"});
      expect(typeof topics[2].concepts[0].mtimeMs).toBe("number");
    });

    it("ignores root files, hidden folders and symlinks", () => {
      ensureLearnDir(dir, "i");
      write(".hidden/x.md", "# X");
      write("T/ok.md", "# Ok");
      write("T/.tmp.md", "# Tmp");
      const outside = path.join(tmp, "outside");
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, "o.md"), "# O");
      fs.symlinkSync(outside, path.join(dir, "Link"));
      fs.symlinkSync(path.join(outside, "o.md"), path.join(dir, "T", "link.md"));
      const topics = listLearn(dir);
      expect(topics.map(t => t.name)).toEqual(["T"]);
      expect(topics[0].concepts.map(c => c.rel)).toEqual(["T/ok.md"]);
    });

    it("does not throw on an unreadable file and lists it as new", () => {
      write("T/bad.md", "---\nstatus: learned\n---\n# Bad");
      write("T/good.md", "# Good");
      const real = fs.openSync;
      const spy = jest.spyOn(fsSpy, "openSync").mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
        if (String(p).endsWith("bad.md")) throw new Error("EIO");
        return (real as (...a: unknown[]) => unknown)(p, ...rest);
      }) as typeof fs.openSync);
      try {
        const topics = listLearn(dir);
        expect(topics[0].concepts.find(c => c.slug === "bad")).toMatchObject({title: "bad", status: "new"});
        expect(topics[0].concepts.find(c => c.slug === "good")?.title).toBe("Good");
      } finally {
        spy.mockRestore();
      }
    });

    it("reads only the head of each file: status and title come from the first 8 KB", () => {
      write("T/big.md", `---\nstatus: learned\n---\n# Big\n${"x".repeat(2_000_000)}\n`);
      write("T/late-title.md", `${"y\n".repeat(5000)}# Too late\n`);
      const spy = jest.spyOn(fsSpy, "readFileSync");
      try {
        const concepts = listLearn(dir)[0].concepts;
        expect(concepts.find(c => c.slug === "big")).toMatchObject({title: "Big", status: "learned"});
        expect(concepts.find(c => c.slug === "late-title")).toMatchObject({title: "late-title", status: "new"});
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it("does not take a heading cut off at the end of the head as the title", () => {
      const head = "z".repeat(8192 - 6);
      write("T/cut.md", `${head}\n# Long heading that runs past the head\n`);
      expect(listLearn(dir)[0].concepts[0].title).toBe("cut");
    });

    it("ignores leftover temp files", () => {
      write("T/a.md", "# A");
      const before = learnSignature(dir);
      write("T/.x.tmp", "partial");
      write("T/.a.md.1.0.tmp", "partial");
      expect(listLearn(dir)[0].concepts.map(c => c.rel)).toEqual(["T/a.md"]);
      expect(learnSignature(dir)).toBe(before);
    });
  });

  describe("resolveLearnPath", () => {
    beforeEach(() => ensureLearnDir(dir, "i"));

    it("accepts valid paths", () => {
      expect(resolveLearnPath(dir, "reading-list.md")).toBe(path.join(dir, "reading-list.md"));
      expect(resolveLearnPath(dir, "Linux performance/accept-queue.md")).toBe(path.join(dir, "Linux performance", "accept-queue.md"));
      expect(resolveLearnPath(dir, "a/assistant-instructions.md")).toBe(path.join(dir, "a", "assistant-instructions.md"));
    });

    it("rejects invalid paths", () => {
      for (const bad of [
        "../x.md", "a/../../x.md", "/etc/passwd", "a/b/c.md", "a/x.txt", "", 5, null, undefined,
        "a/\0.md", "assistant-instructions.md", "other.md", "a/.md.md", "./a.md", "a//b.md", "a\\b.md", ".hidden/x.md", "a/",
      ]) {
        expect(() => resolveLearnPath(dir, bad as unknown)).toThrow();
      }
    });

    it("rejects a symlinked topic folder or file pointing outside", () => {
      const outside = path.join(tmp, "outside");
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, "o.md"), "# O");
      fs.symlinkSync(outside, path.join(dir, "Link"));
      expect(() => resolveLearnPath(dir, "Link/o.md")).toThrow();
      fs.mkdirSync(path.join(dir, "T"));
      fs.symlinkSync(path.join(outside, "o.md"), path.join(dir, "T", "l.md"));
      expect(() => resolveLearnPath(dir, "T/l.md")).toThrow();
      fs.rmSync(path.join(dir, "reading-list.md"));
      fs.symlinkSync(path.join(outside, "o.md"), path.join(dir, "reading-list.md"));
      expect(() => resolveLearnPath(dir, "reading-list.md")).toThrow();
    });
  });

  describe("readLearnFile and saveLearnFile", () => {
    beforeEach(() => ensureLearnDir(dir, "i"));

    it("reads content with mtime", () => {
      write("T/a.md", "hello");
      const r = readLearnFile(dir, "T/a.md");
      expect(r.content).toBe("hello");
      expect(r.mtimeMs).toBeGreaterThan(0);
    });

    it("overwrites an existing file and leaves no temp files", () => {
      write("T/a.md", "old");
      const r = saveLearnFile(dir, "T/a.md", "new");
      expect(fs.readFileSync(path.join(dir, "T", "a.md"), "utf8")).toBe("new");
      expect(r).toEqual({ok: true, mtimeMs: expect.any(Number)});
      expect(r.mtimeMs).toBeGreaterThan(0);
      expect(fs.readdirSync(path.join(dir, "T"))).toEqual(["a.md"]);
    });

    it("refuses to create a missing concept", () => {
      expect(() => saveLearnFile(dir, "T/missing.md", "x")).toThrow();
      write("T/a.md");
      expect(() => saveLearnFile(dir, "T/missing.md", "x")).toThrow();
    });

    it("creates the reading list when missing", () => {
      fs.rmSync(path.join(dir, READING_LIST_FILE));
      saveLearnFile(dir, READING_LIST_FILE, "# List\n");
      expect(fs.readFileSync(path.join(dir, READING_LIST_FILE), "utf8")).toBe("# List\n");
    });

    it("writes when the expected mtime matches", () => {
      write("T/a.md", "old");
      const {mtimeMs} = readLearnFile(dir, "T/a.md");
      const r = saveLearnFile(dir, "T/a.md", "new", mtimeMs);
      expect(r.ok).toBe(true);
      expect(fs.readFileSync(path.join(dir, "T", "a.md"), "utf8")).toBe("new");
    });

    it("refuses a stale expected mtime and leaves the disk content intact", () => {
      write("T/a.md", "assistant text");
      const {mtimeMs} = readLearnFile(dir, "T/a.md");
      const r = saveLearnFile(dir, "T/a.md", "local text", mtimeMs - 1000);
      expect(r).toEqual({ok: false, conflict: true, mtimeMs});
      expect(fs.readFileSync(path.join(dir, "T", "a.md"), "utf8")).toBe("assistant text");
    });

    it("refuses an expected mtime when the file is gone", () => {
      const r = saveLearnFile(dir, "T/gone.md", "x", 123);
      expect(r).toEqual({ok: false, conflict: true, mtimeMs: null});
      expect(fs.existsSync(path.join(dir, "T", "gone.md"))).toBe(false);
      expect(fs.existsSync(path.join(dir, READING_LIST_FILE))).toBe(true);
      fs.rmSync(path.join(dir, READING_LIST_FILE));
      expect(saveLearnFile(dir, READING_LIST_FILE, "x", 123)).toEqual({ok: false, conflict: true, mtimeMs: null});
      expect(fs.existsSync(path.join(dir, READING_LIST_FILE))).toBe(false);
    });

    it("treats a null expectation like none", () => {
      fs.rmSync(path.join(dir, READING_LIST_FILE));
      expect(saveLearnFile(dir, READING_LIST_FILE, "# L\n", null).ok).toBe(true);
    });

    it("refuses to open a file over the character limit, which could never be saved", () => {
      write("T/huge.md", "a".repeat(MAX_LEARN_LENGTH + 1));
      expect(() => readLearnFile(dir, "T/huge.md"))
        .toThrow("\"T/huge.md\" is larger than the 1,000,000 character limit and cannot be opened here");
      write("T/huger.md", "a".repeat(MAX_LEARN_LENGTH * 4 + 1));
      const spy = jest.spyOn(fsSpy, "readFileSync");
      try {
        expect(() => readLearnFile(dir, "T/huger.md")).toThrow("character limit");
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
      write("T/edge.md", "ç".repeat(MAX_LEARN_LENGTH));
      expect(readLearnFile(dir, "T/edge.md").content).toHaveLength(MAX_LEARN_LENGTH);
    });

    it("rejects oversized or non-string content", () => {
      write("T/a.md");
      expect(() => saveLearnFile(dir, "T/a.md", "x".repeat(MAX_LEARN_LENGTH + 1))).toThrow();
      expect(() => saveLearnFile(dir, "T/a.md", 5)).toThrow();
    });
  });

  describe("createConcept", () => {
    beforeEach(() => ensureLearnDir(dir, "i"));

    it("creates the concept from the template", () => {
      const r = createConcept(dir, "Linux performance", "Accept Queue", "2026-12-08", {session: "s", project: "p"});
      expect(r).toEqual({rel: "Linux performance/accept-queue.md"});
      expect(fs.readFileSync(path.join(dir, r.rel), "utf8")).toBe(
        conceptTemplate({title: "Accept Queue", created: "2026-12-08", session: "s", project: "p"}),
      );
    });

    it("writes the source session and project into the frontmatter (the learn-create path)", () => {
      const r = createConcept(dir, "T", "Backlog", "2026-12-08", {session: "fix backlog", project: "Agentyard"});
      const content = fs.readFileSync(path.join(dir, r.rel), "utf8");
      expect(content).toMatch(/^session: fix backlog$/m);
      expect(content).toMatch(/^project: Agentyard$/m);
      expect(parseConcept(content).meta).toMatchObject({session: "fix backlog", project: "Agentyard", created: "2026-12-08"});
    });

    it("rejects a duplicate slug and keeps the existing file", () => {
      createConcept(dir, "T", "Accept Queue", "2026-12-08");
      fs.appendFileSync(path.join(dir, "T", "accept-queue.md"), "mine");
      const before = fs.readFileSync(path.join(dir, "T", "accept-queue.md"), "utf8");
      expect(() => createConcept(dir, "T", "accept queue", "2026-12-08"))
        .toThrow("A concept named \"accept-queue\" already exists in this topic");
      expect(fs.readFileSync(path.join(dir, "T", "accept-queue.md"), "utf8")).toBe(before);
    });

    it("rejects a title without letters or digits and bad topics", () => {
      expect(() => createConcept(dir, "T", "???", "2026-12-08")).toThrow("Concept title must contain letters or digits");
      expect(() => createConcept(dir, "../x", "A", "2026-12-08")).toThrow();
      expect(() => createConcept(dir, "T", 5, "2026-12-08")).toThrow();
    });
  });

  describe("deleteConcept", () => {
    beforeEach(() => ensureLearnDir(dir, "i"));

    it("removes the file and the then-empty topic folder", () => {
      write("T/a.md");
      deleteConcept(dir, "T/a.md");
      expect(fs.existsSync(path.join(dir, "T"))).toBe(false);
    });

    it("keeps a topic folder that still has files", () => {
      write("T/a.md");
      write("T/b.md");
      deleteConcept(dir, "T/a.md");
      expect(fs.existsSync(path.join(dir, "T", "b.md"))).toBe(true);
    });

    it("refuses to delete the reading list", () => {
      expect(() => deleteConcept(dir, READING_LIST_FILE)).toThrow();
      expect(fs.existsSync(path.join(dir, READING_LIST_FILE))).toBe(true);
    });
  });

  describe("learnSignature", () => {
    it("is stable without changes and differs after edits, adds and removals", () => {
      ensureLearnDir(dir, "i");
      write("T/a.md", "one");
      const s1 = learnSignature(dir);
      expect(learnSignature(dir)).toBe(s1);
      fs.writeFileSync(path.join(dir, "T", "a.md"), "three");
      const s2 = learnSignature(dir);
      expect(s2).not.toBe(s1);
      write("T/b.md", "x");
      const s3 = learnSignature(dir);
      expect(s3).not.toBe(s2);
      fs.rmSync(path.join(dir, "T", "b.md"));
      expect(learnSignature(dir)).not.toBe(s3);
    });

    it("returns an empty string for a missing root", () => {
      expect(learnSignature(dir)).toBe("");
    });
  });

  describe("concurrent creation and failed writes", () => {
    afterEach(() => jest.restoreAllMocks());
    const noTmp = (p: string) => expect(fs.readdirSync(p).filter(n => n.endsWith(".tmp"))).toEqual([]);

    it("createConcept never overwrites a file created after the existence check", () => {
      ensureLearnDir(dir, "i");
      write("T/accept-queue.md", "assistant wrote this");
      jest.spyOn(fsSpy, "existsSync").mockReturnValueOnce(false);
      expect(() => createConcept(dir, "T", "Accept Queue", "2026-12-08"))
        .toThrow("A concept named \"accept-queue\" already exists in this topic");
      jest.restoreAllMocks();
      expect(fs.readFileSync(path.join(dir, "T", "accept-queue.md"), "utf8")).toBe("assistant wrote this");
      noTmp(path.join(dir, "T"));
    });

    it("ensureLearnDir leaves a file created after the existence check alone", () => {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, READING_LIST_FILE), "mine");
      fs.writeFileSync(path.join(dir, INSTRUCTIONS_FILE), "mine too");
      jest.spyOn(fsSpy, "existsSync").mockReturnValue(false);
      expect(() => ensureLearnDir(dir, "Talimat")).not.toThrow();
      jest.restoreAllMocks();
      expect(fs.readFileSync(path.join(dir, READING_LIST_FILE), "utf8")).toBe("mine");
      expect(fs.readFileSync(path.join(dir, INSTRUCTIONS_FILE), "utf8")).toBe("mine too");
      noTmp(dir);
    });

    it("leaves no temp file when rename fails", () => {
      ensureLearnDir(dir, "i");
      write("T/a.md", "old");
      jest.spyOn(fsSpy, "renameSync").mockImplementation(() => { throw new Error("EXDEV"); });
      expect(() => saveLearnFile(dir, "T/a.md", "new")).toThrow(/EXDEV/);
      jest.restoreAllMocks();
      expect(fs.readFileSync(path.join(dir, "T", "a.md"), "utf8")).toBe("old");
      noTmp(path.join(dir, "T"));
    });

    it("leaves no temp file when link fails", () => {
      ensureLearnDir(dir, "i");
      jest.spyOn(fsSpy, "linkSync").mockImplementation(() => { throw new Error("EPERM"); });
      expect(() => createConcept(dir, "T", "A", "2026-12-08")).toThrow(/EPERM/);
      jest.restoreAllMocks();
      noTmp(path.join(dir, "T"));
    });

    it("uses distinct temp names for overlapping writes", () => {
      ensureLearnDir(dir, "i");
      write("T/a.md", "old");
      const names: string[] = [];
      const real = fs.writeFileSync;
      jest.spyOn(fsSpy, "writeFileSync").mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        names.push(String(p));
        return (real as (...a: unknown[]) => unknown)(p, ...rest);
      }) as typeof fs.writeFileSync);
      saveLearnFile(dir, "T/a.md", "1");
      saveLearnFile(dir, "T/a.md", "2");
      expect(new Set(names).size).toBe(2);
    });
  });
});
