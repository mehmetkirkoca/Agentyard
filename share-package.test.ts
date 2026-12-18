import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {gzipSync} from "zlib";
import {packShare, readShare, ShareSource, transcriptFor, unpackShare} from "./share-package";

const HOME = "/home/ayşe";
const UUID = "11111111-2222-4333-8444-555555555555";
let dir: string;
let jobFile: string;
let source: ShareSource;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-"));
  jobFile = path.join(dir, "odeme.md");
  fs.writeFileSync(jobFile, `---\ntitle: Ödeme\npriority: high\nsessions: [session-1]\n---\n# Ödeme\n\n- [x] ${HOME}/app/a.ts\n\n## Notes\nprivate note\n`);
  const transcriptFile = path.join(dir, "t.jsonl");
  fs.writeFileSync(transcriptFile, [
    {type: "user", uuid: "u1", parentUuid: null, message: {role: "user", content: `${HOME}/app/a.ts ${HOME}/app2/b ${HOME}/app. ${HOME}/app.bak ${HOME}/main/x`}},
    {type: "assistant", uuid: "a1", parentUuid: "u1", message: {role: "assistant", content: [{type: "tool_use", id: "t", name: "Read", input: {[`${HOME}/app`]: `${HOME}/.claude/projects/-home-ay-e-app/${UUID}.jsonl`}}]}},
    {type: "user", uuid: "u2", parentUuid: "a1", message: {role: "user", content: `job ${jobFile} in -home-ay-e-other`}},
  ].map(e => JSON.stringify(e)).join("\n"));
  source = {name: "Ödeme session", sessionUuid: UUID, transcriptFile, includeHistory: false, dir: `${HOME}/app`, repoDir: `${HOME}/main`, branch: "fix/x"};
});
afterEach(() => fs.rmSync(dir, {recursive: true, force: true}));

const share = (sources = [source], notes = true) => unpackShare(packShare(readShare(jobFile, sources, notes, HOME), jobFile, sources));

it("goes out without this computer's paths and comes back with the other one's", () => {
  const before = fs.readFileSync(source.transcriptFile, "utf8");
  const pkg = share();
  expect(JSON.stringify(pkg)).not.toMatch(/ayşe|ay-e|share-/);
  expect(pkg.job).toMatchObject({title: "Ödeme", priority: "high"});
  expect(pkg.job.body).not.toContain("sessions:");
  expect(pkg.folders).toEqual([{name: "app", branch: "fix/x"}]);

  const to = {sessionUuid: "new", projectDir: "/Users/can/Yeni Klasör", jobFile: "/j/odeme-2.md", transcript: "/t/new.jsonl"};
  const [u1, a1, u2] = transcriptFor(pkg.sessions[0].entries, to).trim().split("\n").map(l => JSON.parse(l));
  expect(u1.message.content).toBe(`${to.projectDir}/a.ts ~/app2/b ${to.projectDir}. ~/app.bak ${to.projectDir}/x`);
  expect(a1.message.content[0].input).toEqual({[to.projectDir]: "/t/new.jsonl"});
  expect(u2.message.content).toBe("job /j/odeme-2.md in -home-user-other");
  expect(u2).toMatchObject({sessionId: "new", cwd: to.projectDir, parentUuid: "a1"});
  expect(fs.readFileSync(source.transcriptFile, "utf8")).toBe(before);
});

it("leaves the notes out on request and shares a job without sessions", () => {
  const pkg = share([], false);
  expect(pkg.job.body).toContain("- [x]");
  expect(pkg.job.body).not.toContain("private note");
  expect(pkg.sessions).toEqual([]);
});

it("lists a folder once for the sessions that ran in it", () => {
  const pkg = share([source, {...source, name: "Second"}, {...source, dir: `${HOME}/other`, branch: "main"}]);
  expect(pkg.folders).toEqual([{name: "app", branch: "fix/x"}, {name: "other", branch: "main"}]);
  expect(pkg.sessions.map(s => s.folder)).toEqual([0, 0, 1]);
});

it("takes only known fields from a received file and refuses others", () => {
  const pack = (v: unknown) => gzipSync(JSON.stringify(v));
  const pkg = unpackShare(pack({
    format: "agentyard-job", version: 1, command: "BAD",
    job: {title: "a\nb", priority: "urgent", body: "x", sessions: ["BAD"]},
    folders: [{name: "app", branch: "main", dir: "BAD"}],
    sessions: [{name: "s", folder: 0, skipPermissions: "BAD", entries: [null, {type: "user", uuid: "u", hooks: "BAD", message: {role: "user", content: "hi"}}]}, {name: "no folder", folder: 7}],
  }));
  expect(JSON.stringify(pkg)).not.toContain("BAD");
  expect(pkg.job).toEqual({title: "a b", priority: null, body: "x"});
  expect(pkg.sessions).toHaveLength(1);
  expect(pkg.sessions[0].entries).toHaveLength(1);
  expect(() => unpackShare(Buffer.from("nope"))).toThrow("not a valid Agentyard job file");
  expect(() => unpackShare(pack({a: 1}))).toThrow("not a valid Agentyard job file");
  expect(() => unpackShare(pack({format: "agentyard-job", version: 2}))).toThrow("newer Agentyard");
});
