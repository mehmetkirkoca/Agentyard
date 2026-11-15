import {fileKey, fuzzyScore, rankFiles} from "./fuzzy-match";
import {QuickOpenFile} from "./types";

const f = (root: string, rel: string): QuickOpenFile => ({root, rel});

describe("fuzzyScore", () => {
  it("matches a subsequence case-insensitively", () => {
    expect(fuzzyScore("rnd", "src/renderer.ts")).not.toBeNull();
    expect(fuzzyScore("RND", "src/renderer.ts")).not.toBeNull();
    expect(fuzzyScore("xyz", "src/renderer.ts")).toBeNull();
  });

  it("scores a match in the file name above one only in the path", () => {
    expect(fuzzyScore("main", "src/main.ts")!).toBeGreaterThan(fuzzyScore("main", "main/other.ts")!);
  });

  it("scores consecutive characters above scattered ones", () => {
    expect(fuzzyScore("rend", "renderer.ts")!).toBeGreaterThan(fuzzyScore("rend", "r-e-n-d.ts")!);
  });
});

describe("rankFiles", () => {
  it("returns an empty list for an empty or blank query", () => {
    expect(rankFiles("  ", [f("/a", "x.ts")], [])).toEqual([]);
  });

  it("puts a recent file before an equally scored one", () => {
    const a = f("/p", "a/util.ts");
    const b = f("/p", "b/util.ts");
    expect(rankFiles("util", [a, b], [fileKey(b)])).toEqual([b, a]);
  });

  it("drops files that do not match", () => {
    expect(rankFiles("zzz", [f("/p", "a.ts")], [])).toEqual([]);
  });

  it("caps the result at the limit", () => {
    const many = Array.from({length: 80}, (_, i) => f("/p", `file${i}.ts`));
    expect(rankFiles("file", many, [])).toHaveLength(50);
  });
});
