import * as fs from "fs";
import * as path from "path";

const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;
const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");

describe("interface language", () => {
  it("index.html has no Turkish interface text", () => {
    expect(html).not.toMatch(TURKISH);
  });

  // file-view.ts returns its error messages to the Quick Open viewer as interface text
  it.each(["renderer.ts", "file-view.ts"])("%s string literals have no Turkish interface text", (file) => {
    const src = fs.readFileSync(path.join(__dirname, file), "utf8");
    const literals = src.match(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];
    expect(literals.filter(l => TURKISH.test(l))).toEqual([]);
  });

  it("uses English for the Notes modal", () => {
    expect(html).toContain("+ New note");
    expect(html).not.toMatch(/Yeni not|Not yok|Notunu yaz|>Sil<|Kapat/);
  });
});
