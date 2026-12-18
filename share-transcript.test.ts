import {cleanTranscript, isCompacted, parseJsonl} from "./share-transcript";

const user = (uuid: string, parentUuid: string | null, content: unknown, more = {}) =>
  ({type: "user", uuid, parentUuid, message: {role: "user", content}, ...more});
const assistant = (uuid: string, parentUuid: string | null, content: unknown[], more = {}) =>
  ({type: "assistant", uuid, parentUuid, message: {role: "assistant", id: `msg_${uuid}`, content}, ...more});
const text = (t: string) => ({type: "text", text: t});
const links = (entries: any[]) => entries.map(e => [e.uuid, e.parentUuid]);

describe("parseJsonl", () => {
  it("skips blank and broken lines", () => {
    expect(parseJsonl('{"a":1}\n\n{"b":\n3\n{"c":2}')).toEqual([{a: 1}, {c: 2}]);
  });
});

describe("cleanTranscript", () => {
  it("copies only the named entries, fields and blocks", () => {
    const input = [
      {type: "session-owner", uuid: "o", accountUuid: "LEAK"},
      {type: "attachment", uuid: "x", parentUuid: null, attachment: {email: "LEAK"}},
      user("u1", "x", "hi", {gitBranch: "LEAK", cwd: "LEAK", futureField: "LEAK"}),
      assistant("a1", "u1", [
        {type: "thinking", thinking: "LEAK", signature: "LEAK"},
        {type: "constructor", text: "LEAK"},
        {type: "tool_use", id: "t1", name: "Read", input: {file: "f"}, caller: "LEAK"},
      ], {requestId: "LEAK"}),
      user("u2", "a1", [{type: "tool_result", tool_use_id: "t1", content: [text("ok"), {type: "image", source: "LEAK"}], extra: "LEAK"}], {toolUseResult: "LEAK"}),
      {type: "system", subtype: "informational", uuid: "s", parentUuid: "u2", content: "LEAK"},
      {...assistant("a2", "s", [text("done")]), message: {role: "assistant", content: [text("done")], diagnostics: "LEAK", usage: {input_tokens: 1, output_tokens: 2, service_tier: "LEAK"}}},
    ];
    const before = JSON.stringify(input);
    const out = cleanTranscript(input, true);
    expect(JSON.stringify(out)).not.toContain("LEAK");
    expect(JSON.stringify(input)).toBe(before);
    expect(links(out)).toEqual([["u1", null], ["a1", "u1"], ["u2", "a1"], ["a2", "u2"]]);
    expect(out[1].message?.content).toEqual([{type: "tool_use", id: "t1", name: "Read", input: {file: "f"}}]);
    expect(out[2].message?.content).toEqual([{type: "tool_result", tool_use_id: "t1", content: [text("ok"), text("[image removed]")]}]);
    expect(out[3].message).toEqual({role: "assistant", content: [text("done")], usage: {input_tokens: 1, output_tokens: 2}});
  });

  it("links over an entry that only held thinking, and leaves subagent entries out", () => {
    const out = cleanTranscript([
      user("u1", null, "hi"),
      assistant("a1", "u1", [{type: "thinking", thinking: "x"}]),
      assistant("side", "u1", [text("subagent")], {isSidechain: true}),
      assistant("a2", "a1", [text("yes")]),
    ], true);
    expect(links(out)).toEqual([["u1", null], ["a2", "u1"]]);
  });

  it("survives entries that point at each other", () => {
    const drop = (uuid: string, parentUuid: string) => ({type: "attachment", uuid, parentUuid});
    expect(links(cleanTranscript([drop("x", "y"), drop("y", "x"), user("u1", "x", "hi")], true))).toEqual([["u1", null]]);
  });

  describe("after a compaction", () => {
    const entries = [
      user("old", null, "old question"),
      assistant("recent", "old", [text("recent answer")]),
      {
        type: "system", subtype: "compact_boundary", uuid: "b", parentUuid: null, logicalParentUuid: "recent", content: "Conversation compacted",
        compactMetadata: {trigger: "auto", preTokens: 9, preCompactOrganizations: ["LEAK"], preservedSegment: {headUuid: "recent", anchorUuid: "sum", tailUuid: "recent"}, preservedMessages: {anchorUuid: "sum", uuids: ["recent"]}},
      },
      user("sum", "b", "summary", {isCompactSummary: true}),
      user("u2", "recent", "next"),
    ];

    it("starts at the last compaction but keeps the messages Claude kept", () => {
      const out = cleanTranscript(entries, false);
      expect(links(out)).toEqual([["recent", null], ["b", null], ["sum", "b"], ["u2", "recent"]]);
      expect(out[1].compactMetadata).toEqual({
        trigger: "auto", preTokens: 9,
        preservedSegment: {headUuid: "recent", anchorUuid: "sum", tailUuid: "recent"},
        preservedMessages: {anchorUuid: "sum", uuids: ["recent"]},
      });
    });

    it("keeps everything with the history, and an import copies it unchanged", () => {
      const out = cleanTranscript(entries, true);
      expect(out.map(e => e.uuid)).toEqual(["old", "recent", "b", "sum", "u2"]);
      expect(cleanTranscript(JSON.parse(JSON.stringify(out)), true)).toEqual(out);
      expect(isCompacted(entries)).toBe(true);
      expect(isCompacted(entries.slice(0, 2))).toBe(false);
    });
  });
});
