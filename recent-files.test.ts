import {addRecent, MAX_RECENT_FILES, parseStoredRecent, priorityDirs, removeRecent} from "./recent-files";
import {QuickOpenFile} from "./types";

const f = (root: string, rel: string): QuickOpenFile => ({root, rel});

describe("addRecent", () => {
  it("adds to the front, removes a duplicate and caps at 20", () => {
    const list = Array.from({length: MAX_RECENT_FILES}, (_, i) => f("/p", `f${i}.ts`));
    const next = addRecent(list, f("/p", "f5.ts"));
    expect(next[0]).toEqual(f("/p", "f5.ts"));
    expect(next).toHaveLength(20);
    expect(next.filter(x => x.rel === "f5.ts")).toHaveLength(1);
    const added = addRecent(list, f("/p", "new.ts"));
    expect(added).toHaveLength(20);
    expect(added[0]).toEqual(f("/p", "new.ts"));
  });

  it("does not mutate the input", () => {
    const list = [f("/p", "a.ts")];
    addRecent(list, f("/p", "b.ts"));
    expect(list).toEqual([f("/p", "a.ts")]);
  });

  it("treats the same rel under another root as a different file", () => {
    expect(addRecent([f("/p", "a.ts")], f("/q", "a.ts"))).toEqual([f("/q", "a.ts"), f("/p", "a.ts")]);
  });
});

describe("parseStoredRecent", () => {
  it("drops malformed stored entries", () => {
    expect(parseStoredRecent({p1: [{root: "/a", rel: "x"}, {root: 1}, "bad"], p2: "bad"}))
      .toEqual({p1: [{root: "/a", rel: "x"}]});
  });

  it("returns an empty store for a missing or non-object value", () => {
    expect(parseStoredRecent(undefined)).toEqual({});
    expect(parseStoredRecent([1, 2])).toEqual({});
  });
});

describe("priorityDirs", () => {
  it("lists folders of a root's recent files, newest first, without duplicates", () => {
    const list = [f("/p", "src/a.ts"), f("/q", "x/b.ts"), f("/p", "lib/c.ts"), f("/p", "src/d.ts")];
    expect(priorityDirs(list, "/p")).toEqual(["/p/src", "/p/lib"]);
  });
});

describe("removeRecent", () => {
  it("removes only the given file and keeps the order", () => {
    const list = [f("/p", "a.ts"), f("/q", "a.ts"), f("/p", "b.ts")];
    expect(removeRecent(list, f("/p", "a.ts"))).toEqual([f("/q", "a.ts"), f("/p", "b.ts")]);
    expect(list).toHaveLength(3);
  });
});
