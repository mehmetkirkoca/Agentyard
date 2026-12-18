import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {claudeProjectFolder} from "./claude-paths";
import {listJobs} from "./jobs-store";
import {importShare, ImportTarget} from "./share-import";
import {SharePackage} from "./share-package";
import {PersistedSession} from "./types";

let root: string;
let app: string;
let saved: PersistedSession[];
let target: ImportTarget;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "import-"));
  app = path.join(root, "Yeni Klasör");
  fs.mkdirSync(app);
  saved = [];
  target = {jobsDir: path.join(root, "jobs"), home: root, created: "2026-12-18", firstNumber: 7, save: s => { saved = s; }};
});
afterEach(() => fs.rmSync(root, {recursive: true, force: true}));

const pkg = (): SharePackage => ({
  format: "agentyard-job", version: 1,
  job: {title: "Ödeme: iade", priority: "high", body: "# Ödeme: iade\n\n- [x] a\n- [ ] b\n\n## Notes\nsee {{AGENTYARD_JOB_FILE}}\n\n## More\ntext\n---\nend\n"},
  folders: [{name: "app", branch: "fix/x"}],
  sessions: ["One", "Two"].map(name => ({name, folder: 0, entries: [
    {type: "user", uuid: "u1", parentUuid: null, message: {role: "user", content: "in {{AGENTYARD_PROJECT_DIR}} for {{AGENTYARD_JOB_FILE}}, log {{AGENTYARD_TRANSCRIPT}}"}},
  ]})),
});
const files = () => fs.readdirSync(root, {recursive: true, withFileTypes: true}).filter(f => f.isFile()).map(f => f.name);

it("adds the job with its sessions, closed and without skipping permissions", () => {
  const {file} = importShare(pkg(), [app], target);
  const [job] = listJobs(target.jobsDir);
  expect(job).toMatchObject({title: "Ödeme: iade", priority: "high", created: "2026-12-18", sessions: saved.map(s => s.id)});
  expect(job.items.map(i => i.done)).toEqual([true, false]);
  expect(fs.readFileSync(file, "utf8")).toContain(`see ${file}\n\n## More\ntext\n---\nend\n`);

  expect(saved.map(s => [s.number, s.name, s.status])).toEqual([[7, "One", undefined], [8, "Two", undefined]]);
  expect(saved[0].config).toEqual({projectDir: app, sessionType: "local", codingAgent: "claude", skipPermissions: false});
  expect(new Set(saved.flatMap(s => [s.id, s.sessionUuid])).size).toBe(4);
  const transcript = path.join(claudeProjectFolder(app, root), `${saved[0].sessionUuid}.jsonl`);
  expect(JSON.parse(fs.readFileSync(transcript, "utf8"))).toMatchObject({
    sessionId: saved[0].sessionUuid, cwd: app, message: {content: `in ${app} for ${file}, log ${transcript}`},
  });
});

it("gives a second import its own job file and sessions", () => {
  const first = importShare(pkg(), [app], target);
  const before = fs.readFileSync(first.file, "utf8");
  const ids = saved.map(s => s.id);
  const second = importShare(pkg(), [app], target);
  expect(second.slug).toBe(`${first.slug}-2`);
  expect(fs.readFileSync(first.file, "utf8")).toBe(before);
  expect(saved.some(s => ids.includes(s.id))).toBe(false);
});

it("refuses a missing folder before it writes anything", () => {
  expect(() => importShare(pkg(), [path.join(root, "none")], target)).toThrow('Choose an existing folder for "app"');
  expect(() => importShare(pkg(), [], target)).toThrow("Choose an existing folder");
  expect(files()).toEqual([]);
});

it("leaves nothing behind when a conversation or the sessions cannot be saved", () => {
  const broken = pkg();
  broken.sessions[1].entries = null as any;
  expect(() => importShare(broken, [app], target)).toThrow();
  expect(() => importShare(pkg(), [app], {...target, save: () => { throw new Error("disk full"); }})).toThrow("disk full");
  expect(files()).toEqual([]);
  expect(saved).toEqual([]);
});
