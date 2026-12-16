import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {MAX_VIEW_BYTES, readViewableFile} from "./file-view";

let base: string;
let root: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "view-"));
  root = path.join(base, "project");
  fs.mkdirSync(path.join(root, "src"), {recursive: true});
  fs.writeFileSync(path.join(root, "src/a.ts"), "const a = 1;\n");
  fs.writeFileSync(path.join(base, "outside.txt"), "secret");
});

afterEach(() => {
  fs.rmSync(base, {recursive: true, force: true});
});

describe("readViewableFile", () => {
  it("reads a text file", async () => {
    expect(await readViewableFile(root, "src/a.ts")).toEqual({kind: "text", content: "const a = 1;\n"});
  });

  it("refuses a path that climbs out of the root", async () => {
    expect(await readViewableFile(root, "../outside.txt")).toEqual({kind: "error", message: "File is outside the project directories"});
  });

  it("refuses a sibling folder that shares the root's name prefix", async () => {
    fs.mkdirSync(`${root}-other`);
    fs.writeFileSync(`${root}-other/x.txt`, "x");
    expect((await readViewableFile(root, "../project-other/x.txt")).kind).toBe("error");
  });

  it("refuses a symlink that leaves the root", async () => {
    fs.symlinkSync(path.join(base, "outside.txt"), path.join(root, "escape.txt"));
    expect((await readViewableFile(root, "escape.txt")).kind).toBe("error");
  });

  it("reports a file over 1 MB without reading it", async () => {
    fs.writeFileSync(path.join(root, "big.txt"), Buffer.alloc(MAX_VIEW_BYTES + 1, 97));
    expect(await readViewableFile(root, "big.txt")).toEqual({kind: "too-large", size: MAX_VIEW_BYTES + 1});
  });

  it("shows a file of exactly 1 MB", async () => {
    fs.writeFileSync(path.join(root, "edge.txt"), Buffer.alloc(MAX_VIEW_BYTES, 97));
    expect((await readViewableFile(root, "edge.txt")).kind).toBe("text");
  });

  it("detects a binary file by a NUL byte", async () => {
    fs.writeFileSync(path.join(root, "img.png"), Buffer.from([0x89, 0x50, 0x00, 0x47]));
    expect(await readViewableFile(root, "img.png")).toEqual({kind: "binary"});
  });

  it("returns an error for a missing file or a folder", async () => {
    expect((await readViewableFile(root, "gone.ts")).kind).toBe("error");
    expect(await readViewableFile(root, "src")).toEqual({kind: "error", message: "Not a file"});
  });
});
