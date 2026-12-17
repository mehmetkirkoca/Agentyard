import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  addJobItem, createJob, deleteJob, editJobItem, ensureJobsDir, jobOfSession, jobsSignature, linkSession, listJobs, removeJobItem, setJobPriority, setJobTitle, toggleJobItem, unlinkSession,
} from "./jobs-store";
import {jobsDir} from "./claude-paths";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-store-")); });
afterEach(() => { fs.rmSync(dir, {recursive: true, force: true}); });

const read = (slug: string) => fs.readFileSync(path.join(dir, `${slug}.md`), "utf8");

describe("jobsDir", () => {
  it("lives under the app home", () => {
    expect(jobsDir("/h")).toBe(path.join("/h", ".agentyard", "jobs"));
  });
});

describe("ensureJobsDir", () => {
  it("creates the folder recursively", () => {
    const nested = path.join(dir, "a", "jobs");
    ensureJobsDir(nested);
    expect(fs.statSync(nested).isDirectory()).toBe(true);
  });
});

describe("createJob", () => {
  it("writes a slugged file and suffixes duplicates", () => {
    const a = createJob(dir, "HBY-347 Payment bug", "2026-12-16");
    expect(a.slug).toBe("hby-347-payment-bug");
    expect(fs.existsSync(path.join(dir, "hby-347-payment-bug.md"))).toBe(true);
    const b = createJob(dir, "HBY-347 Payment bug", "2026-12-16");
    expect(b.slug).toBe("hby-347-payment-bug-2");
    expect(createJob(dir, "HBY-347 Payment bug", "2026-12-16").slug).toBe("hby-347-payment-bug-3");
    expect(a.title).toBe("HBY-347 Payment bug");
  });
  it("rejects an empty title", () => {
    expect(() => createJob(dir, "  ", "2026-12-16")).toThrow();
  });
});

describe("listJobs", () => {
  it("carries the notes of each job", () => {
    createJob(dir, "Alpha", "2026-12-16");
    fs.appendFileSync(path.join(dir, "alpha.md"), "Remember the flag\n");
    createJob(dir, "Beta", "2026-12-16");
    const byslug = Object.fromEntries(listJobs(dir).map(j => [j.slug, j.notes]));
    expect(byslug).toEqual({alpha: "Remember the flag", beta: ""});
  });

  it("skips dotfiles and non-md files, sorted by slug", () => {
    createJob(dir, "Zed", "2026-12-16");
    createJob(dir, "Alpha", "2026-12-16");
    fs.writeFileSync(path.join(dir, ".x.md"), "# hidden");
    fs.writeFileSync(path.join(dir, "notes.txt"), "x");
    addJobItem(dir, "alpha", "First");
    const jobs = listJobs(dir);
    expect(jobs.map(j => j.slug)).toEqual(["alpha", "zed"]);
    expect(jobs[0].items.map(i => i.text)).toEqual(["First"]);
    expect(jobs[0].mtimeMs).toBeGreaterThan(0);
    expect(jobs[0].file).toBe(path.join(dir, "alpha.md"));
  });
  it("returns [] when the folder is missing", () => {
    expect(listJobs(path.join(dir, "nope"))).toEqual([]);
  });
});

describe("hand-made job files", () => {
  it("lists and toggles files whose names are not slugs, Turkish included", () => {
    for (const name of ["HBY-347", "payment_bug", "Ödeme hatası"]) {
      fs.writeFileSync(path.join(dir, `${name}.md`), `# ${name}\n\n- [ ] Step\n`);
    }
    expect(listJobs(dir).map(j => j.slug).sort()).toEqual(["HBY-347", "payment_bug", "Ödeme hatası"].sort());
    for (const id of ["HBY-347", "payment_bug", "Ödeme hatası"]) {
      expect(toggleJobItem(dir, id, "Step", true)).toEqual({ok: true});
      expect(read(id)).toContain("- [x] Step");
    }
    expect(listJobs(dir).find(j => j.slug === "Ödeme hatası")!.title).toBe("Ödeme hatası");
    expect(jobsSignature(dir)).toContain("HBY-347");
  });
  it("rejects ids that leave the folder, are hidden or hold control characters", () => {
    fs.writeFileSync(path.join(dir, "ok.md"), "- [ ] Step\n");
    for (const bad of ["../x", ".hidden", "a/b", "a\\b", "", "a\u0000b", "a\nb", "x".repeat(121)]) {
      expect(() => toggleJobItem(dir, bad, "Step", true)).toThrow();
      expect(() => addJobItem(dir, bad, "Step")).toThrow();
      expect(() => linkSession(dir, bad, "s1")).toThrow();
    }
    expect(() => toggleJobItem(dir, "x".repeat(120), "Step", true)).toThrow(/Could not read/);
  });
});

describe("toggleJobItem", () => {
  it("lands on the right line after an outside edit, and asks to reload when the item is gone", () => {
    const {slug} = createJob(dir, "Fix", "2026-12-16");
    addJobItem(dir, slug, "Write the fix");
    const file = path.join(dir, `${slug}.md`);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("- [ ] Write the fix", "- [ ] Other\n- [ ] Write the fix"));
    expect(toggleJobItem(dir, slug, "Write the fix", true)).toEqual({ok: true});
    expect(read(slug)).toContain("- [ ] Other\n- [x] Write the fix");
    const gone = read(slug).replace(/- \[x\] Write the fix\n/, "");
    fs.writeFileSync(file, gone);
    expect(toggleJobItem(dir, slug, "Write the fix", true)).toEqual({ok: false, reload: true});
    expect(read(slug)).toBe(gone);
  });
  it("ticks the duplicate the user clicked, by line", () => {
    const file = path.join(dir, "dup.md");
    fs.writeFileSync(file, "# Dup\n- [ ] Run tests\n- [ ] Run tests\n");
    const second = listJobs(dir)[0].items[1];
    expect(toggleJobItem(dir, "dup", second.text, true, second.line)).toEqual({ok: true});
    expect(read("dup")).toBe("# Dup\n- [ ] Run tests\n- [x] Run tests\n");
    expect(() => toggleJobItem(dir, "dup", "Run tests", true, -1)).toThrow(/line/);
    expect(() => toggleJobItem(dir, "dup", "Run tests", true, "2")).toThrow(/line/);
  });
  it("toggles agent-written items that adding would reject", () => {
    const long = "x".repeat(800);
    const file = path.join(dir, "agent.md");
    fs.writeFileSync(file, `# Agent\n- [ ] ${long}\n- [ ] \n`);
    expect(toggleJobItem(dir, "agent", long, true)).toEqual({ok: true});
    expect(toggleJobItem(dir, "agent", "", true)).toEqual({ok: true});
    expect(read("agent")).toBe(`# Agent\n- [x] ${long}\n- [x] \n`);
    expect(() => toggleJobItem(dir, "agent", "y".repeat(10001), true)).toThrow();
    expect(() => toggleJobItem(dir, "agent", 5, true)).toThrow();
    expect(() => addJobItem(dir, "agent", long)).toThrow();
  });
  it("requires a boolean done", () => {
    const {slug} = createJob(dir, "Fix", "2026-12-16");
    addJobItem(dir, slug, "A");
    expect(() => toggleJobItem(dir, slug, "A", "yes")).toThrow(/boolean/);
  });
});

describe("addJobItem and slug validation", () => {
  it("appends an item", () => {
    const {slug} = createJob(dir, "Fix", "2026-12-16");
    addJobItem(dir, slug, "One");
    addJobItem(dir, slug, "Two");
    expect(listJobs(dir)[0].items.map(i => i.text)).toEqual(["One", "Two"]);
  });
  it("rejects bad slugs and item text", () => {
    expect(() => addJobItem(dir, "../x", "a")).toThrow();
    expect(() => addJobItem(dir, "A", "a")).toThrow();
    expect(() => addJobItem(dir, 5, "a")).toThrow();
    const {slug} = createJob(dir, "Fix", "2026-12-16");
    expect(() => addJobItem(dir, slug, "a\nb")).toThrow();
  });
  it("fails with a readable message for a missing job", () => {
    expect(() => addJobItem(dir, "missing", "a")).toThrow(/Could not read/);
  });
});

describe("sessions", () => {
  it("moves a session between jobs and keeps one entry", () => {
    const a = createJob(dir, "Job A", "2026-12-16");
    const b = createJob(dir, "Job B", "2026-12-16");
    linkSession(dir, a.slug, "s1");
    expect(jobOfSession(dir, "s1")?.slug).toBe("job-a");
    linkSession(dir, b.slug, "s1");
    linkSession(dir, b.slug, "s1");
    const jobs = listJobs(dir);
    expect(jobs.find(j => j.slug === "job-a")!.sessions).toEqual([]);
    expect(jobs.find(j => j.slug === "job-b")!.sessions).toEqual(["s1"]);
    expect(jobOfSession(dir, "s1")?.slug).toBe("job-b");
    unlinkSession(dir, "s1");
    expect(jobOfSession(dir, "s1")).toBeNull();
    expect(listJobs(dir).every(j => j.sessions.length === 0)).toBe(true);
  });
  it("rejects invalid session ids", () => {
    const a = createJob(dir, "Job A", "2026-12-16");
    expect(() => linkSession(dir, a.slug, "a,b")).toThrow();
    expect(() => linkSession(dir, a.slug, "a]")).toThrow();
    expect(() => linkSession(dir, a.slug, "")).toThrow();
    expect(() => unlinkSession(dir, "a b")).toThrow();
    expect(() => jobOfSession(dir, "x/y")).toThrow();
  });
});

describe("robustness", () => {
  it("does not list files with an upper-case .MD extension", () => {
    fs.writeFileSync(path.join(dir, "foo.MD"), "# Foo");
    createJob(dir, "Real", "2026-12-16");
    expect(listJobs(dir).map(j => j.slug)).toEqual(["real"]);
    expect(jobsSignature(dir)).not.toContain("foo");
  });
  const itNotRoot = process.getuid?.() === 0 ? it.skip : it;
  itNotRoot("unlinkSession skips a job file it cannot read", () => {
    const a = createJob(dir, "Job A", "2026-12-16");
    const b = createJob(dir, "Job B", "2026-12-16");
    linkSession(dir, a.slug, "s1");
    fs.chmodSync(b.file, 0o000);
    try {
      expect(() => unlinkSession(dir, "s1")).not.toThrow();
    } finally {
      fs.chmodSync(b.file, 0o644);
    }
    expect(listJobs(dir).find(j => j.slug === "job-a")!.sessions).toEqual([]);
  });
  itNotRoot("linkSession still links the target when another job is unreadable", () => {
    const a = createJob(dir, "Job A", "2026-12-16");
    const b = createJob(dir, "Job B", "2026-12-16");
    fs.chmodSync(a.file, 0o000);
    try {
      linkSession(dir, b.slug, "s1");
    } finally {
      fs.chmodSync(a.file, 0o644);
    }
    expect(jobOfSession(dir, "s1")?.slug).toBe("job-b");
  });
});

describe("jobsSignature", () => {
  it("changes after an item is added", () => {
    const {slug} = createJob(dir, "Fix", "2026-12-16");
    const before = jobsSignature(dir);
    addJobItem(dir, slug, "More");
    expect(jobsSignature(dir)).not.toBe(before);
  });
});

describe("setJobPriority", () => {
  it("writes, replaces and removes the priority, and listJobs carries it", () => {
    const job = createJob(dir, "Prio", "2026-12-16");
    expect(listJobs(dir)[0].priority).toBeNull();
    setJobPriority(dir, job.slug, "high");
    expect(read(job.slug)).toMatch(/^priority: high$/m);
    expect(listJobs(dir)[0].priority).toBe("high");
    setJobPriority(dir, job.slug, "low");
    expect(read(job.slug).match(/^priority:/gm)).toHaveLength(1);
    expect(listJobs(dir)[0].priority).toBe("low");
    setJobPriority(dir, job.slug, null);
    expect(read(job.slug)).not.toMatch(/priority/);
    expect(listJobs(dir)[0].priority).toBeNull();
  });

  it("re-reads the file, so an outside edit is kept", () => {
    const job = createJob(dir, "Prio", "2026-12-16");
    fs.appendFileSync(path.join(dir, `${job.slug}.md`), "- [ ] Outside item\n");
    setJobPriority(dir, job.slug, "medium");
    expect(read(job.slug)).toContain("- [ ] Outside item");
    expect(read(job.slug)).toMatch(/^priority: medium$/m);
  });

  it("rejects a bad value without touching the file", () => {
    const job = createJob(dir, "Prio", "2026-12-16");
    const before = read(job.slug);
    for (const bad of ["HIGH", "urgent", "", undefined, 1, {}, "high\n"]) {
      expect(() => setJobPriority(dir, job.slug, bad)).toThrow(/Priority/);
    }
    expect(read(job.slug)).toBe(before);
  });

  it("rejects bad ids and fails readably for a missing job", () => {
    for (const bad of ["../x", ".hidden", "a/b", "a\\b", "", "a\u0000b", "x".repeat(121), 5]) {
      expect(() => setJobPriority(dir, bad, "high")).toThrow();
    }
    expect(() => setJobPriority(dir, "missing", "high")).toThrow(/Could not read "missing"/);
    expect(fs.existsSync(path.join(dir, "missing.md"))).toBe(false);
  });
});

describe("deleteJob", () => {
  it("removes only that job's file", () => {
    const a = createJob(dir, "Keep me", "2026-12-17");
    const b = createJob(dir, "Remove me", "2026-12-17");
    fs.writeFileSync(path.join(dir, "notes.txt"), "x");
    deleteJob(dir, b.slug);
    expect(fs.existsSync(path.join(dir, `${b.slug}.md`))).toBe(false);
    expect(listJobs(dir).map(j => j.slug)).toEqual([a.slug]);
    expect(fs.readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("x");
  });

  it("deletes hand-made files whose names are not slugs", () => {
    fs.writeFileSync(path.join(dir, "HBY-347 Ödeme.md"), "- [ ] Step\n");
    deleteJob(dir, "HBY-347 Ödeme");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("refuses a missing job readably", () => {
    expect(() => deleteJob(dir, "missing")).toThrow(/Could not delete "missing"/);
  });

  it("rejects bad ids and never leaves the folder", () => {
    const outside = path.join(path.dirname(dir), `${path.basename(dir)}-outside.md`);
    fs.writeFileSync(outside, "keep");
    fs.writeFileSync(path.join(dir, "ok.md"), "keep");
    try {
      for (const bad of ["../x", `../${path.basename(dir)}-outside`, ".hidden", "a/b", "a\\b", "", "a\u0000b", "x".repeat(121), 5, null]) {
        expect(() => deleteJob(dir, bad)).toThrow();
      }
      expect(fs.readFileSync(outside, "utf8")).toBe("keep");
      expect(read("ok")).toBe("keep");
    } finally {
      fs.rmSync(outside, {force: true});
    }
  });

  it("refuses a folder named like a job and leaves it in place", () => {
    fs.mkdirSync(path.join(dir, "folder.md"));
    fs.writeFileSync(path.join(dir, "folder.md", "inner.md"), "keep");
    expect(() => deleteJob(dir, "folder")).toThrow(/not a file/);
    expect(fs.readFileSync(path.join(dir, "folder.md", "inner.md"), "utf8")).toBe("keep");
  });
});

describe("editJobItem and removeJobItem", () => {
  const src = "---\ntitle: T\n---\n# T\n- [x] First\n- [ ] Second\n- [ ] Third\n\n## Notes\nkeep\n";
  beforeEach(() => { fs.writeFileSync(path.join(dir, "t.md"), src); });

  it("edits the item's text in place, keeping its state", () => {
    editJobItem(dir, "t", 4, "First", "First, edited");
    expect(read("t")).toBe(src.replace("- [x] First", "- [x] First, edited"));
  });

  it("removes the item's line only", () => {
    removeJobItem(dir, "t", 5, "Second");
    expect(read("t")).toBe(src.replace("- [ ] Second\n", ""));
    expect(listJobs(dir)[0].items.map(i => i.text)).toEqual(["First", "Third"]);
  });

  it("re-reads the file: an outside edit that moved or changed the item is refused, not overwritten", () => {
    fs.writeFileSync(path.join(dir, "t.md"), src.replace("- [x] First\n", "- [ ] Inserted\n- [x] First\n"));
    const before = read("t");
    expect(() => editJobItem(dir, "t", 4, "First", "x")).toThrow("The item changed on disk; refresh and try again.");
    expect(() => removeJobItem(dir, "t", 5, "Second")).toThrow("The item changed on disk; refresh and try again.");
    expect(read("t")).toBe(before);
    removeJobItem(dir, "t", 6, "Second");
    expect(read("t")).not.toContain("Second");
  });

  it("rejects bad text, lines and ids without writing", () => {
    for (const bad of ["", "a\nb", "a\u0001b", 3]) expect(() => editJobItem(dir, "t", 4, "First", bad)).toThrow(/Item text/);
    for (const line of [-1, 1.5, "4", null]) {
      expect(() => editJobItem(dir, "t", line, "First", "x")).toThrow(/line/);
      expect(() => removeJobItem(dir, "t", line, "First")).toThrow(/line/);
    }
    for (const bad of ["../t", ".hidden", "a/b", "", 5]) {
      expect(() => editJobItem(dir, bad, 4, "First", "x")).toThrow();
      expect(() => removeJobItem(dir, bad, 4, "First")).toThrow();
    }
    expect(() => removeJobItem(dir, "missing", 4, "First")).toThrow(/Could not read "missing"/);
    expect(read("t")).toBe(src);
  });
});

describe("setJobTitle", () => {
  it("renames the job in the file only: same file name, sessions kept", () => {
    const job = createJob(dir, "Ödeme hatası", "2026-12-17");
    linkSession(dir, job.slug, "s1");
    setJobTitle(dir, job.slug, "  Ödeme: yuvarlama  ");
    expect(fs.readdirSync(dir)).toEqual([`${job.slug}.md`]);
    const [listed] = listJobs(dir);
    expect(listed.title).toBe("Ödeme: yuvarlama");
    expect(listed.sessions).toEqual(["s1"]);
    expect(read(job.slug)).toContain('title: "Ödeme: yuvarlama"');
    expect(read(job.slug)).toContain("# Ödeme: yuvarlama");
  });

  it("re-reads the file so an outside edit is kept", () => {
    const job = createJob(dir, "Old", "2026-12-17");
    fs.appendFileSync(path.join(dir, `${job.slug}.md`), "- [ ] Outside\n");
    setJobTitle(dir, job.slug, "New");
    expect(read(job.slug)).toContain("- [ ] Outside");
    expect(listJobs(dir)[0].title).toBe("New");
  });

  it("rejects bad titles and ids without writing", () => {
    const job = createJob(dir, "Old", "2026-12-17");
    const before = read(job.slug);
    for (const bad of ["", "   ", "a\nb", "a\tb", "x".repeat(201), 5, null]) {
      expect(() => setJobTitle(dir, job.slug, bad)).toThrow(/Job title/);
    }
    for (const bad of ["../x", ".hidden", "a/b", "", 5]) expect(() => setJobTitle(dir, bad, "New")).toThrow();
    expect(() => setJobTitle(dir, "missing", "New")).toThrow(/Could not read "missing"/);
    expect(read(job.slug)).toBe(before);
  });
});
