import {countOf, hide, review, reviewParts, ShareContent} from "./share-review";

const SECRET = "Fake-Pass-123";
const content = (): ShareContent => ({
  texts: {"job.body": `- [ ] change ${SECRET}`},
  sessions: {
    s1: [
      {type: "user", uuid: "u1", parentUuid: null, message: {role: "user", content: "hello"}},
      {type: "assistant", uuid: "a1", parentUuid: "u1", message: {role: "assistant", content: [
        {type: "text", text: "connecting"},
        {type: "tool_use", id: "t1", name: "Bash", input: {env: {[SECRET]: [`x ${SECRET}`, 5, null]}}},
      ]}},
      {type: "user", uuid: "u2", parentUuid: "a1", message: {role: "user", content: [
        {type: "tool_result", tool_use_id: "t1", content: [{type: "text", text: `${SECRET} ${SECRET}`}]},
      ]}},
      {type: "system", uuid: "b", parentUuid: null, content: `about ${SECRET}`},
    ],
  },
});
const answer = (...findings: {value: string; reason: string}[]) => JSON.stringify({structured_output: {findings}});

describe("review", () => {
  it("gives Claude all text and counts what it finds", async () => {
    const parts: string[] = [];
    const found = await review(content(), async part => {
      parts.push(part);
      return answer({value: SECRET, reason: "password"}, {value: "not there", reason: "token"});
    });
    expect(parts).toHaveLength(1);
    expect(parts[0]).toContain("hello");
    expect(found).toEqual([{value: SECRET, reason: "password", count: 6}, {value: "not there", reason: "token", count: 0}]);
  });

  it("splits long text with an overlap and joins the findings", async () => {
    const long: ShareContent = {texts: {body: "a".repeat(299_995) + SECRET + "b".repeat(300_000)}, sessions: {}};
    const parts = reviewParts(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.some(p => p.includes(SECRET))).toBe(true);
    const found = await review(long, async () => answer({value: SECRET, reason: "password"}));
    expect(found).toEqual([{value: SECRET, reason: "password", count: 1}]);
  });

  it("reads past what a shell profile prints", async () => {
    expect(await review(content(), async () => `Welcome\n${answer({value: SECRET, reason: "password"})}\n`)).toHaveLength(1);
  });

  it("fails when an answer cannot be read, without quoting it", async () => {
    await expect(review(content(), async () => `oops ${SECRET}`)).rejects.toThrow(/^Claude's review could not be read$/);
    await expect(review(content(), async () => "{}")).rejects.toThrow("could not be read");
    await expect(review(content(), async () => { throw new Error("exit code 1"); })).rejects.toThrow("exit code 1");
  });
});

describe("hide", () => {
  it("masks a value everywhere, object keys included, and leaves the input unchanged", () => {
    const input = content();
    const out = hide(input, [{value: SECRET, action: "mask"}]);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(out.texts["job.body"]).toBe("- [ ] change [MASKED_1]");
    expect(out.sessions.s1[1].message?.content[1]).toMatchObject({id: "t1", input: {env: {"[MASKED_1]": ["x [MASKED_1]", 5, null]}}});
    expect(input).toEqual(content());
  });

  it("removes whole messages that hold the value but keeps the tool call and its result", () => {
    const out = hide(content(), [{value: SECRET, action: "remove"}]);
    const removed = "[message removed before sharing]";
    expect(out.sessions.s1[0]).toEqual(content().sessions.s1[0]);
    expect(out.sessions.s1[1].message?.content).toEqual([{type: "text", text: removed}, {type: "tool_use", id: "t1", name: "Bash", input: {}}]);
    expect(out.sessions.s1[2].message?.content).toEqual([{type: "tool_result", tool_use_id: "t1", content: [{type: "text", text: removed}]}]);
    expect(out.texts["job.body"]).toBe("- [ ] change [MASKED_1]");
  });

  it("hides the longer value first and keeps what the user keeps", () => {
    const out = hide({texts: {t: "abc-def abc ghi"}, sessions: {}}, [
      {value: "abc", action: "mask"}, {value: "abc-def", action: "mask"}, {value: "ghi", action: "keep"},
    ]);
    expect(out.texts.t).toBe("[MASKED_1] [MASKED_2] ghi");
  });

  it("masks overlapping values as one", () => {
    const out = hide({texts: {t: "to postgres://u:pw@db.fake.internal now"}, sessions: {}}, [
      {value: "postgres://u:pw@db", action: "mask"}, {value: "pw@db.fake.internal", action: "mask"},
    ]);
    expect(out.texts.t).toBe("to [MASKED_1] now");
  });

  it.each(["mask", "remove"] as const)("covers numbers and tool names (%s)", action => {
    const input: ShareContent = {texts: {}, sessions: {s: [{type: "assistant", uuid: "a", parentUuid: null, message: {role: "assistant", content: [
      {type: "tool_use", id: "t", name: "mcp__acmefake__query", input: {pin: 987654, limit: 10}},
    ]}}]}};
    expect(reviewParts(input)[0]).toMatch(/acmefake[\s\S]*987654/);
    const [block] = hide(input, [{value: "acmefake", action}, {value: "987654", action}]).sessions.s[0].message!.content as any[];
    expect(block).toEqual({type: "tool_use", id: "t", name: "mcp___MASKED_1___query", input: action === "mask" ? {pin: "[MASKED_2]", limit: 10} : {}});
  });

  it("refuses when a value would still be there", () => {
    expect(() => hide({texts: {t: "a secret"}, sessions: {}}, [{value: "secret", action: "mask"}, {value: "MASKED", action: "mask"}])).toThrow("Nothing was saved");
  });

  it("counts overlapping places once", () => {
    expect(countOf({texts: {t: "aaaa"}, sessions: {}}, "aa")).toBe(2);
  });
});
