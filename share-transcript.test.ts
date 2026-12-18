import {cleanTranscript, hasEarlierHistory, parseJsonl, sanitizeEntries, SharedEntry} from "./share-transcript";

const SESSION = "11111111-1111-4111-8111-111111111111";

const entry = (type: string, uuid: string, parentUuid: string | null, extra: object = {}): any =>
  ({type, uuid, parentUuid, sessionId: SESSION, timestamp: `t-${uuid}`, ...extra});
const user = (uuid: string, parentUuid: string | null, content: unknown = uuid, extra: object = {}) =>
  entry("user", uuid, parentUuid, {message: {role: "user", content}, ...extra});
const assistant = (uuid: string, parentUuid: string | null, content: unknown = [text(uuid)], id = `msg-${uuid}`) =>
  entry("assistant", uuid, parentUuid, {message: {role: "assistant", id, content}});
const text = (value: string) => ({type: "text", text: value});
const use = (id: string) => ({type: "tool_use", id, name: "Bash", input: {command: id}});
const result = (id: string) => ({type: "tool_result", tool_use_id: id, content: `out ${id}`});
const boundary = (uuid: string, logicalParentUuid: string, preserved: string[] = []) =>
  entry("system", uuid, null, {
    subtype: "compact_boundary", logicalParentUuid, content: "Conversation compacted", level: "info",
    compactMetadata: {trigger: "auto", preTokens: 9, preservedMessages: {uuids: preserved}},
  });
const summary = (uuid: string, parentUuid: string) => user(uuid, parentUuid, uuid, {isCompactSummary: true});

let counter = 0;
const newUuid = () => `new-${++counter}`;
const clean = (entries: any[], includeHistory = false) => cleanTranscript(entries, {includeHistory, newUuid});

/** Each entry as its text, or its block ids: "a1", "use:t1", "result:t1", "boundary" */
const outline = (out: SharedEntry[]) => out.map(e => {
  const content = e.message?.content;
  if (content === undefined) return "boundary";
  if (typeof content === "string") return content;
  return content.map(b => b.type === "text" ? b.text : b.type === "tool_use" ? `use:${b.id}` : `result:${b.tool_use_id}`).join("+");
});
const expectLinear = (out: SharedEntry[]) =>
  expect(out.map(e => e.parentUuid)).toEqual([null, ...out.slice(0, -1).map(e => e.uuid)]);
/** Entries of one message stand together, and every tool_use has its result right behind them */
const expectToolsAdjacent = (out: SharedEntry[]) => {
  const resultIds = (e?: SharedEntry) => Array.isArray(e?.message?.content)
    ? e.message.content.flatMap(b => b.type === "tool_result" ? [b.tool_use_id] : []) : [];
  let segment = 0;
  const runs = out.map(e => `${e.subtype ? ++segment : segment} ${e.message?.id ?? ""}`)
    .filter((run, i, all) => !run.endsWith(" ") && run !== all[i - 1]);
  expect(new Set(runs).size).toBe(runs.length);

  let paired = 0;
  out.forEach((e, i) => {
    if (e.type !== "assistant" || !Array.isArray(e.message?.content)) return;
    let next = i + 1;
    while (out[next]?.type === "assistant" && out[next].message?.id === e.message.id) next++;
    const behind: string[] = [];
    for (; resultIds(out[next]).length; next++) behind.push(...resultIds(out[next]));
    const calls = e.message.content.flatMap(b => b.type === "tool_use" ? [b.id] : []);
    expect(behind).toEqual(expect.arrayContaining(calls));
    paired += calls.length;
  });
  expect(out.flatMap(resultIds)).toHaveLength(paired);
};

beforeEach(() => {
  counter = 0;
});

describe("parseJsonl", () => {
  it("skips blank and broken lines and values that are not objects", () => {
    expect(parseJsonl('{"a":1}\n\n{"b":\nnull\n3\n{"c":2}\r\n')).toEqual([{a: 1}, {c: 2}]);
  });
});

describe("cleanTranscript", () => {
  it("keeps only allowlisted types, fields and blocks", () => {
    const entries = [
      {type: "session-owner", email: "LEAK-owner"},
      user("u1", null, [text("soru"), {type: "future_block", data: "LEAK-block"}], {
        toolUseResult: "LEAK-result", cwd: "LEAK-cwd", gitBranch: "LEAK-branch", futureField: "LEAK-field",
      }),
      entry("api-request-blob", "x1", "u1", {body: "LEAK-request"}),
      entry("attachment", "x2", "x1", {attachment: {content: "LEAK-attachment"}}),
      entry("system", "x3", "x2", {subtype: "local_command", content: "LEAK-system"}),
      entry("assistant", "a1", "x3", {
        requestId: "LEAK-request-id",
        message: {
          role: "assistant", id: "m1", type: "message", model: "claude", stop_reason: "tool_use", stop_sequence: null,
          container: "LEAK-message",
          usage: {input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 5, inference_geo: "LEAK-usage"},
          content: [
            {type: "thinking", thinking: "LEAK-thinking", signature: "LEAK-signature"},
            {...text("cevap"), citations: ["LEAK-citation"]},
            {...use("t1"), caller: "LEAK-caller"},
          ],
        },
      }),
      user("u2", "a1", [{
        type: "tool_result", tool_use_id: "t1", is_error: false, cache_control: "LEAK-cache",
        content: [{...text("çıktı"), extra: "LEAK-inner-field"}, {type: "tool_reference", tool_name: "LEAK-inner-block"}],
      }]),
    ];
    const out = clean(entries);
    expect(JSON.stringify(out)).not.toContain("LEAK");
    expect(out).toEqual([
      {type: "user", uuid: "new-1", parentUuid: null, timestamp: "t-u1", message: {role: "user", content: [text("soru")]}},
      {
        type: "assistant", uuid: "new-2", parentUuid: "new-1", timestamp: "t-a1",
        message: {
          role: "assistant", id: "m1", type: "message", model: "claude", stop_reason: "tool_use", stop_sequence: null,
          usage: {input_tokens: 3, output_tokens: 4}, content: [text("cevap"), use("t1")],
        },
      },
      {
        type: "user", uuid: "new-3", parentUuid: "new-2", timestamp: "t-u2",
        message: {role: "user", content: [{type: "tool_result", tool_use_id: "t1", content: [text("çıktı")], is_error: false}]},
      },
    ]);
  });

  it("keeps only allowlisted fields of a compaction", () => {
    const b = boundary("b1", "yok");
    b.compactMetadata.preCompactOrganizations = ["LEAK-organization"];
    const out = clean([b, {...summary("s1", "b1"), isVisibleInTranscriptOnly: true, isMeta: false}]);
    expect(out).toEqual([
      {
        type: "system", subtype: "compact_boundary", uuid: "new-1", parentUuid: null, timestamp: "t-b1",
        content: "Conversation compacted", level: "info", compactMetadata: {trigger: "auto", preTokens: 9},
      },
      {
        type: "user", uuid: "new-2", parentUuid: "new-1", timestamp: "t-s1", isCompactSummary: true,
        isVisibleInTranscriptOnly: true, message: {role: "user", content: "s1"},
      },
    ]);
  });

  it("drops an allowlisted field that holds another type", () => {
    const e = assistant("a1", null);
    Object.assign(e.message, {model: {secret: "LEAK"}, stop_reason: ["LEAK"], usage: {input_tokens: "LEAK", output_tokens: 1}});
    e.message.content.push({type: "text", text: {secret: "LEAK"}});
    const out = clean([{...e, timestamp: {secret: "LEAK"}}]);
    expect(out).toEqual([{
      type: "assistant", uuid: "new-1", parentUuid: null, message: {role: "assistant", id: "msg-a1", content: [text("a1")]},
    }]);
  });

  it("bridges dropped entries into one linear chain", () => {
    const out = clean([
      user("u1", null),
      entry("progress", "p1", "u1"),
      assistant("a1", "p1", [{type: "thinking", thinking: "x"}]),
      assistant("a2", "a1"),
      entry("system", "s1", "a2", {subtype: "turn_duration"}),
      user("u2", "s1"),
      entry("system", "s2", "u2", {subtype: "turn_duration"}),
    ]);
    expect(outline(out)).toEqual(["u1", "a2", "u2"]);
    expectLinear(out);
  });

  it("leaves out an abandoned branch", () => {
    expect(outline(clean([user("u1", null), assistant("old", "u1"), assistant("a1", "u1")]))).toEqual(["u1", "a1"]);
  });

  it("replaces images and documents, also inside tool_result", () => {
    const media = [{type: "image", source: {data: "LEAK"}}, {type: "document", source: {data: "LEAK"}, title: "LEAK"}];
    const out = clean([
      user("u1", null, media),
      assistant("a1", "u1", [use("t1")]),
      user("u2", "a1", [{type: "tool_result", tool_use_id: "t1", content: media}]),
    ]);
    const replaced = [text("[image removed]"), text("[document removed]")];
    expect(out[0].message?.content).toEqual(replaced);
    expect(out[2].message?.content).toEqual([{type: "tool_result", tool_use_id: "t1", content: replaced}]);
    expect(JSON.stringify(out)).not.toContain("LEAK");
  });

  // u1 → a1 → u2 → a2, compacted with u2 and a2 preserved, then s1 → u3 → a3
  const compacted = (logicalParentUuid = "a2") => [
    user("u1", null), assistant("a1", "u1"), user("u2", "a1"), assistant("a2", "u2"),
    boundary("b1", logicalParentUuid, ["u2", "a2", "missing", "u3"]),
    entry("attachment", "x1", "b1"), summary("s1", "x1"),
    assistant("a3", "s1"), user("u3", "a3"), assistant("a4", "u3"),
  ];

  it("keeps messages preserved by compaction, after the summary", () => {
    const out = clean(compacted());
    expect(outline(out)).toEqual(["boundary", "s1", "u2", "a2", "u3", "a3", "a4"]);
    expectLinear(out);
  });

  it("without history nothing older than the boundary except the preserved messages", () => {
    const out = outline(clean(compacted()));
    expect(out).not.toContain("u1");
    expect(out).not.toContain("a1");
  });

  it("with history prepends every earlier segment, also when logicalParentUuid is missing", () => {
    const entries = [
      ...compacted(),
      entry("system", "x2", "a4", {subtype: "turn_duration"}),
      boundary("b2", "missing", ["a4"]), summary("s2", "b2"), user("u4", "s2"),
    ];
    const out = clean(entries, true);
    expect(outline(out)).toEqual([
      "u1", "a1", "u2", "a2",
      "boundary", "s1", "u2", "a2", "u3", "a3", "a4",
      "boundary", "s2", "a4", "u4",
    ]);
    expectLinear(out);
    expect(new Set(out.map(e => e.uuid)).size).toBe(out.length);
  });

  it("looks further back when the message before a boundary already belongs to it", () => {
    const out = clean([
      user("u1", null), assistant("a1", "u1"),
      user("late", "s1"), // written before the boundary it hangs on
      boundary("b1", "missing"), summary("s1", "b1"), user("u2", "s1"),
    ], true);
    expect(outline(out)).toEqual(["u1", "a1", "boundary", "s1", "u2"]);
  });

  it("stops when the link before a boundary leads back to it", () => {
    expect(outline(clean([boundary("b1", "s1"), summary("s1", "b1")], true))).toEqual(["boundary", "s1"]);
  });

  it("keeps a parallel tool result that is off the chain", () => {
    const out = clean([
      user("u1", null),
      assistant("a1", "u1", [use("t1")], "m1"),
      assistant("a2", "a1", [use("t2")], "m1"),
      user("r1", "a1", [result("t1")]),
      user("r2", "a2", [result("t2")]),
      assistant("a3", "r2"),
    ]);
    expect(outline(out)).toEqual(["u1", "use:t1", "use:t2", "result:t1", "result:t2", "a3"]);
    expectLinear(out);
    expectToolsAdjacent(out);
  });

  it("inserts an off-chain entry once when it answers several tools", () => {
    const out = clean([
      assistant("a1", null, [use("t1"), use("t2")]),
      user("r1", "a1", [result("t1"), result("t2")]),
      assistant("a2", "a1"),
    ]);
    expect(outline(out)).toEqual(["use:t1+use:t2", "result:t1+result:t2", "a2"]);
    expectToolsAdjacent(out);
  });

  it("keeps a parallel tool call that is off the chain, with its result", () => {
    const out = clean([
      user("u1", null),
      assistant("a0", "u1", [text("a0")], "m1"),
      assistant("a1", "u1", [use("t1")], "m1"),
      assistant("a2", "a1", [use("t2")], "m1"),
      user("r2", "a2", [result("t2")]),
      user("r1", "a1", [result("t1")]),
      assistant("a3", "r1"),
      {...assistant("side", "a1", [text("side")], "m1"), isSidechain: true},
      assistant("a4", "a3"),
    ]);
    expect(outline(out)).toEqual(["u1", "a0", "use:t1", "use:t2", "result:t1", "result:t2", "a3", "a4"]);
    expectLinear(out);
    expectToolsAdjacent(out);
  });

  it("puts a message that goes on after a result together, with all results behind it", () => {
    const out = clean([
      assistant("a1", null, [use("t1")], "m1"),
      user("r1", "a1", [result("t1")]),
      assistant("a2", "a1", [use("t2")], "m1"),
      user("r2", "a2", [result("t2")]),
      assistant("a3", "r1", [text("a3")], "m1"),
    ]);
    expect(outline(out)).toEqual(["use:t1", "use:t2", "a3", "result:t1", "result:t2"]);
    expectToolsAdjacent(out);
  });

  // one message that calls t1 to t3 while results and a user text come in between; r1 is off the chain
  const interleaved = (parentUuid: string | null) => [
    assistant("c1", parentUuid, [use("t1")], "m1"),
    user("r1", "c1", [result("t1")]),
    assistant("c2", "c1", [use("t2")], "m1"),
    user("r2", "c2", [result("t2")]),
    user("note", "r2"),
    assistant("c3", "note", [use("t3")], "m1"),
    user("r3", "c3", [result("t3")]),
  ];
  const grouped = ["use:t1", "use:t2", "use:t3", "result:t1", "result:t2", "result:t3", "note"];

  it("gathers interleaved calls of one message, then their results, then what stood in between", () => {
    const out = clean([...interleaved(null), assistant("a2", "r3")]);
    expect(outline(out)).toEqual([...grouped, "a2"]);
    expectLinear(out);
    expectToolsAdjacent(out);
  });

  it("gathers preserved messages after a summary the same way", () => {
    const out = clean([
      user("u1", null), ...interleaved("u1"),
      boundary("b1", "r3", ["c1", "c2", "r2", "note", "c3", "r3"]), summary("s1", "b1"), user("u2", "s1"),
    ], true);
    expect(outline(out)).toEqual(["u1", ...grouped, "boundary", "s1", ...grouped, "u2"]);
    expectToolsAdjacent(out);
  });

  it("puts {} for a tool input that is not an object", () => {
    const out = clean([
      assistant("a1", null, [{...use("t1"), input: ["x"]}, {...use("t2"), input: "x"}, {...use("t3"), input: undefined}]),
      user("r1", "a1", [result("t1"), result("t2"), result("t3")]),
    ]);
    expect((out[0].message?.content as any[]).map(b => b.input)).toEqual([{}, {}, {}]);
    expectToolsAdjacent(out);
  });

  it("finds the history of a long conversation in reasonable time", () => {
    const n = 20000;
    const chain = (prefix: string, root: string) => Array.from({length: n}, (_, i) =>
      user(`${prefix}${i}`, i ? `${prefix}${i - 1}` : root));
    // every message before the boundary hangs on it, except the very first one
    const entries = [user("u1", null), ...chain("late", "b1"), boundary("b1", "missing"), user("end", "b1")];
    const calls = Array.from({length: n}, (_, i) => [
      assistant(`c${i}`, i ? `c${i - 1}` : null, [use(`t${i}`)], `m${i}`),
      assistant(`d${i}`, `c${i}`, [use(`s${i}`)], `m${i}`),
      user(`r${i}`, `d${i}`, [result(`t${i}`), result(`s${i}`)]),
    ]).flat();
    const start = Date.now();
    expect(outline(clean(entries, true))).toEqual(["u1", "boundary", "end"]);
    expect(clean([...calls, assistant("last", `c${n - 1}`)])).toHaveLength(3 * n + 1);
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it("drops a recovered call without a result", () => {
    const out = clean([
      assistant("a1", null, [use("t1")], "m1"),
      assistant("a2", "a1", [use("t2")], "m1"),
      user("r1", "a1", [result("t1")]),
    ]);
    expect(outline(out)).toEqual(["use:t1", "result:t1"]);
    expectToolsAdjacent(out);
  });

  it("keeps one of several entries that hold the same block", () => {
    const out = clean([
      assistant("a1", null, [text("a1")], "m1"),
      assistant("a1-copy", null, [text("a1")], "m1"),
      assistant("a2", "a1", [use("t1")], "m1"),
      assistant("a2-copy", "a1-copy", [{...use("t1"), caller: {type: "direct"}}], "m1"),
      user("r1", "a2", [result("t1")]),
    ]);
    expect(outline(out)).toEqual(["a1", "use:t1", "result:t1"]);
    expectToolsAdjacent(out);
  });

  it("without history brings in the parallel call of a preserved message and nothing else older", () => {
    const entries = [
      user("u1", null),
      assistant("a1", "u1", [use("t1")], "m1"),
      assistant("a2", "a1", [use("t2")], "m1"),
      user("r1", "a1", [result("t1")]),
      user("r2", "a2", [result("t2")]),
      assistant("a3", "r2"),
      boundary("b1", "a3", ["a1", "r1"]), summary("s1", "b1"), user("u2", "s1"),
    ];
    const out = clean(entries);
    expect(outline(out)).toEqual(["boundary", "s1", "use:t1", "use:t2", "result:t1", "result:t2", "u2"]);
    expectToolsAdjacent(out);
  });

  it("finds the result of a preserved tool_use before the boundary", () => {
    const out = clean([
      assistant("a1", null, [use("t1")]), user("r1", "a1", [result("t1")]),
      boundary("b1", "r1", ["a1"]), summary("s1", "b1"),
    ]);
    expect(outline(out)).toEqual(["boundary", "s1", "use:t1", "result:t1"]);
    expectToolsAdjacent(out);
  });

  it("drops unanswered tool_use and orphan tool_result", () => {
    const out = clean([
      user("r0", null, [result("t0")]),
      user("u1", "r0", [text("u1"), result("t9")]),
      assistant("a1", "u1", [text("a1"), use("t1")]),
      assistant("a2", "a1", [use("t2")]),
      user("u2", "a2"),
    ]);
    expect(outline(out)).toEqual(["u1", "a1", "u2"]);
    expectLinear(out);
    expectToolsAdjacent(out);
  });

  it("drops a tool_result that comes before its tool_use", () => {
    expect(outline(clean([
      user("r1", null, [result("t1")]), assistant("a1", "r1", [use("t1")]), user("u1", "a1"),
    ]))).toEqual(["u1"]);
  });

  it("ignores sidechain entries", () => {
    const side = {isSidechain: true};
    const out = clean([
      user("u1", null),
      assistant("a1", "u1", [text("a1"), use("t1")]),
      {...user("r1", "a1", [result("t1")]), ...side},
      {...assistant("a2", "a1"), ...side},
    ]);
    expect(outline(out)).toEqual(["u1", "a1"]);
  });

  it("survives a parent cycle", () => {
    expect(outline(clean([user("u1", "a1"), assistant("a1", "u1")], true))).toEqual(["u1", "a1"]);
  });

  it("throws when there is no message", () => {
    expect(() => clean([])).toThrow(/no message/i);
    expect(() => clean([entry("system", "s1", null), {type: "mode"}])).toThrow(/no message/i);
    expect(() => clean([assistant("a1", null, [use("t1")])])).toThrow(/no message/i);
  });

  it("gives every entry a new uuid and leaves the input unchanged", () => {
    const entries = [...compacted(), assistant("a5", "a4", [use("t1")]), user("r1", "a5", [result("t1")])];
    const before = JSON.parse(JSON.stringify(entries));
    const out = clean(entries, true);
    expect(out.every(e => e.uuid.startsWith("new-"))).toBe(true);
    const block: any = out[out.length - 2].message?.content[0];
    block.input.command = "changed";
    expect(entries).toEqual(before);
  });
});

describe("hasEarlierHistory", () => {
  it("is true only when the conversation goes back to a boundary", () => {
    expect(hasEarlierHistory([boundary("b1", "yok"), summary("s1", "b1"), user("u1", "s1")])).toBe(true);
    expect(hasEarlierHistory([boundary("b1", "yok"), summary("s1", "b1"), user("u1", null)])).toBe(false);
    expect(hasEarlierHistory([])).toBe(false);
  });
});

describe("sanitizeEntries", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const one = (content: unknown, extra: object = {}) => [{...user(id(1), null, content), ...extra}];
  const call = (block: object) => [assistant(id(1), null, [{...use("t1"), ...block}]), user(id(2), id(1), [result("t1")])];
  const nested = (depth: number) => {
    let value: any = {};
    for (let i = 0; i < depth; i++) value = {value};
    return value;
  };

  it("returns what cleanTranscript made unchanged, also with the same tool id in two segments", () => {
    const out = cleanTranscript([
      user("u1", null), assistant("a1", "u1", [use("t1")]), user("r1", "a1", [result("t1")]),
      boundary("b1", "r1", ["a1", "r1"]), summary("s1", "b1"),
    ], {includeHistory: true, newUuid: () => id(++counter)});
    expect(out).toHaveLength(7);
    expect(sanitizeEntries(JSON.parse(JSON.stringify(out)))).toEqual(out);
  });

  it("leaves out unknown types, fields and blocks and closes the chain over them", () => {
    const out = sanitizeEntries([
      user(id(1), null, "soru", {cwd: "LEAK"}),
      entry("attachment", id(2), id(1), {attachment: "LEAK"}),
      assistant(id(3), id(2), [{type: "thinking", thinking: "LEAK"}, text("cevap")]),
    ]);
    expect(outline(out)).toEqual(["soru", "cevap"]);
    expect(out.map(e => e.uuid)).toEqual([id(1), id(3)]);
    expectLinear(out);
    expect(JSON.stringify(out)).not.toContain("LEAK");
  });

  it("drops unpaired tool calls and results", () => {
    const out = sanitizeEntries([
      user(id(1), null, [text("soru"), result("t0")]),
      assistant(id(2), id(1), [use("t1")]),
      assistant(id(3), id(2), [use("t2")]),
      user(id(4), id(3), [result("t2")]),
      boundary(id(5), id(4)),
      user(id(6), id(5), [text("devam"), result("t2")]),
    ]);
    expect(outline(out)).toEqual(["soru", "use:t2", "result:t2", "boundary", "devam"]);
    expectLinear(out);
    expectToolsAdjacent(out);
  });

  it.each<[string, unknown]>([
    ["no list", {}],
    ["an entry that is no object", [null]],
    ["a uuid that is no string", one("x", {uuid: 5})],
    ["a missing uuid", one("x", {uuid: undefined})],
    ["a uuid of another format", one("x", {uuid: "../../etc"})],
    ["a uuid followed by a line break", one("x", {uuid: `${id(1)}\n`})],
    ["a uuid used twice", [...one("x"), user(id(1), id(1))]],
    ["a uuid used twice, in another case", [user(id(1).replace("4000", "400a"), null), user(id(1).replace("4000", "400A"), null)]],
    ["a parentUuid that is no string", one("x", {parentUuid: 5})],
    ["a parentUuid of another format", one("x", {parentUuid: "x"})],
    ["a flag that is no boolean", one("x", {isMeta: "yes"})],
    ["a missing message", one("x", {message: undefined})],
    ["a role that is not the entry's", one("x", {message: {role: "assistant", content: "x"}})],
    ["content that is no string or list", one({text: "x"})],
    ["a block that is no object", one(["x"])],
    ["text that is no string", one([{type: "text", text: 5}])],
    ["a tool_use without id", call({id: undefined})],
    ["a tool id of another format", call({id: "t 1"})],
    ["a tool id that is too long", call({id: "t".repeat(129)})],
    ["a result's tool id of another format", one([result("t/1")])],
    ["a tool_use without input", call({input: undefined})],
    ["a tool_use with a list as input", call({input: []})],
    ["a tool_use with a text as input", call({input: "x"})],
    ["input nested too deeply", call({input: nested(200000)})],
    ["a tool_use in a user message", one([use("t1")])],
    ["a tool_result in an assistant message", [assistant(id(1), null, [result("t1")])]],
    ["tool_result content of another type", one([{...result("t1"), content: 5}])],
    ["usage of another type", one("x", {message: {role: "user", content: "x", usage: {input_tokens: "1"}}})],
    ["compactMetadata of another type", [{...boundary(id(1), "x"), compactMetadata: "x"}]],
  ])("throws on %s", (_name, value) => {
    expect(() => sanitizeEntries(value)).toThrow(/^Invalid conversation/);
  });
});
