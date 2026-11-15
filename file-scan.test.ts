import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {IGNORED_DIRS, MAX_FILES_PER_ROOT, scanRoot} from "./file-scan";

let root: string;

function touch(rel: string, content = "") {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, content);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "scan-"));
});

afterEach(() => {
  const locked = path.join(root, "locked");
  if (fs.existsSync(locked)) fs.chmodSync(locked, 0o755);
  fs.rmSync(root, {recursive: true, force: true});
});

describe("scanRoot", () => {
  it("lists files recursively with forward-slash relative paths", async () => {
    touch("a.ts");
    touch("src/b.ts");
    touch("src/deep/c.ts");
    expect((await scanRoot(root, {})).files.sort()).toEqual(["a.ts", "src/b.ts", "src/deep/c.ts"]);
  });

  it("never enters ignored directories", async () => {
    touch("vendor/x.php");
    touch("node_modules/y.js");
    touch(".git/HEAD");
    touch("src/vendor/z.php");
    touch("src/ok.ts");
    expect((await scanRoot(root, {})).files).toEqual(["src/ok.ts"]);
  });

  it("uses the agreed ignore list and limit", () => {
    expect([...IGNORED_DIRS].sort()).toEqual([
      ".cache", ".git", ".idea", ".next", ".nuxt", ".superpowers", ".venv", ".vscode", "__pycache__",
      "build", "coverage", "dist", "node_modules", "out", "target", "vendor", "venv",
    ]);
    expect(MAX_FILES_PER_ROOT).toBe(20000);
  });

  it("skips symlinks", async () => {
    touch("a.ts");
    touch("src/b.ts");
    fs.symlinkSync(path.join(root, "a.ts"), path.join(root, "link.ts"));
    fs.symlinkSync(path.join(root, "src"), path.join(root, "linkdir"));
    expect((await scanRoot(root, {})).files.sort()).toEqual(["a.ts", "src/b.ts"]);
  });

  it("scans priority dirs first without listing a file twice", async () => {
    for (const d of ["a", "b", "m", "z"]) touch(`${d}/1.ts`);
    touch("z/inner/2.ts");
    const r = await scanRoot(root, {priorityDirs: [path.join(root, "z")]});
    expect(r.files.slice(0, 2).sort()).toEqual(["z/1.ts", "z/inner/2.ts"]);
    expect(r.files).toHaveLength(5);
    expect(new Set(r.files).size).toBe(r.files.length);
  });

  it("ignores a priority dir that is missing, ignored or outside the root", async () => {
    touch("a.ts");
    touch("src/b.ts");
    touch("vendor/v.php");
    const r = await scanRoot(root, {priorityDirs: [path.join(root, "gone"), path.join(root, "vendor"), os.tmpdir(), `${root}-sibling`]});
    expect(r.files.sort()).toEqual(["a.ts", "src/b.ts"]);
  });

  it("truncates at maxFiles", async () => {
    for (let i = 0; i < 5; i++) touch(`f${i}.ts`);
    const r = await scanRoot(root, {maxFiles: 3});
    expect(r.truncated).toBe(true);
    expect(r.files).toHaveLength(3);
    expect((await scanRoot(root, {maxFiles: 5})).truncated).toBe(false);
  });

  it("reports files in batches", async () => {
    for (let i = 0; i < 5; i++) touch(`f${i}.ts`);
    const batches: string[][] = [];
    const r = await scanRoot(root, {batchSize: 2, onBatch: b => batches.push(b)});
    expect(batches.length).toBeGreaterThanOrEqual(3);
    expect(batches.flat().sort()).toEqual(r.files.sort());
  });

  it("skips an unreadable folder without throwing", async () => {
    if (process.getuid?.() === 0) return;
    touch("ok.ts");
    touch("locked/secret.ts");
    fs.chmodSync(path.join(root, "locked"), 0o000);
    expect((await scanRoot(root, {})).files).toEqual(["ok.ts"]);
  });

  it("returns nothing for a missing root", async () => {
    expect(await scanRoot(path.join(root, "nope"), {})).toEqual({files: [], truncated: false});
  });
});

describe("scanRoot on a symlinked root", () => {
  it("scans a project directory that is itself a symlink", async () => {
    touch("real/a.ts");
    const link = path.join(root, "link-root");
    fs.symlinkSync(path.join(root, "real"), link);
    expect(await scanRoot(link, {})).toEqual({files: ["a.ts"], truncated: false});
  });
});
