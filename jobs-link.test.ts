import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {createJob, jobOfSession} from "./jobs-store";
import {linkNotice} from "./jobs-model";
import {buildTextPaste} from "./attach-paste";
import {SessionStatus} from "./types";
import {JOBS_SKILL, LinkDeps, linkSessionToJob} from "./jobs-link";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-link-")); });
afterEach(() => { fs.rmSync(dir, {recursive: true, force: true}); });

const fakeDeps = (over: Partial<LinkDeps> = {}) => {
  const linkSkill = jest.fn();
  const writeToPty = jest.fn(() => true);
  return {linkSkill, writeToPty, deps: {linkSkill, writeToPty, ...over} as LinkDeps};
};

describe("linkSessionToJob", () => {
  it("links the skill and pastes the notice once without Enter", () => {
    const job = createJob(dir, "Ship it", "2026-12-16");
    const {deps, linkSkill, writeToPty} = fakeDeps();
    const result = linkSessionToJob(dir, job.slug, {id: "session-1", projectDir: "/p"}, deps);
    expect(JOBS_SKILL).toBe("agentyard-jobs");
    expect(linkSkill).toHaveBeenCalledWith("/p");
    expect(writeToPty).toHaveBeenCalledTimes(1);
    const [id, data] = writeToPty.mock.calls[0] as unknown as [string, string];
    expect(id).toBe("session-1");
    expect(data).toBe(buildTextPaste(linkNotice("Ship it", job.file)));
    expect(data.endsWith("\x1b[201~")).toBe(true);
    expect(data).not.toContain("\r");
    expect(result).toMatchObject({skillLinked: true, notified: true});
    expect(result.job.sessions).toContain("session-1");
  });

  it("still saves the link when there is no live PTY", () => {
    const job = createJob(dir, "A", "2026-12-16");
    const {deps} = fakeDeps({writeToPty: () => false});
    const result = linkSessionToJob(dir, job.slug, {id: "session-2", projectDir: "/p"}, deps);
    expect(result.notified).toBe(false);
    expect(jobOfSession(dir, "session-2")?.slug).toBe(job.slug);
  });

  it("reports a skill failure without throwing and keeps the link", () => {
    const job = createJob(dir, "A", "2026-12-16");
    const {deps} = fakeDeps({linkSkill: () => { throw new Error("central skill missing"); }});
    const result = linkSessionToJob(dir, job.slug, {id: "session-3", projectDir: "/p"}, deps);
    expect(result.skillLinked).toBe(false);
    expect(result.skillError).toContain("central skill missing");
    expect(result.notified).toBe(true);
    expect(jobOfSession(dir, "session-3")?.slug).toBe(job.slug);
  });

  it("skips the skill when the session has no project directory", () => {
    const job = createJob(dir, "A", "2026-12-16");
    const {deps, linkSkill} = fakeDeps();
    const result = linkSessionToJob(dir, job.slug, {id: "session-4"}, deps);
    expect(linkSkill).not.toHaveBeenCalled();
    expect(result.skillLinked).toBe(false);
    expect(result.skillError).toBeUndefined();
  });

  it("does not paste the notice while the agent waits for an approval", () => {
    const job = createJob(dir, "A", "2026-12-16");
    const {deps, writeToPty, linkSkill} = fakeDeps();
    const result = linkSessionToJob(dir, job.slug, {id: "session-5", projectDir: "/p", status: SessionStatus.WAITING}, deps);
    expect(writeToPty).not.toHaveBeenCalled();
    expect(result.notified).toBe(false);
    expect(linkSkill).toHaveBeenCalledWith("/p");
    expect(jobOfSession(dir, "session-5")?.slug).toBe(job.slug);
  });

  it("pastes the notice for a running or idle session", () => {
    const job = createJob(dir, "A", "2026-12-16");
    for (const status of [SessionStatus.RUNNING, SessionStatus.IDLE, SessionStatus.DONE]) {
      const {deps, writeToPty} = fakeDeps();
      expect(linkSessionToJob(dir, job.slug, {id: "session-6", status}, deps).notified).toBe(true);
      expect(writeToPty).toHaveBeenCalledTimes(1);
    }
  });
});
