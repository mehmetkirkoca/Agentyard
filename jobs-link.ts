import {buildTextPaste} from "./attach-paste";
import {linkNotice} from "./jobs-model";
import {JobSummary, linkSession} from "./jobs-store";
import {SessionStatus} from "./types";

export const JOBS_SKILL = "agentyard-jobs";

// Side effects are injected so the linking flow is testable without a PTY or the skills folder.
export interface LinkDeps {
  linkSkill(projectDir: string): void;
  writeToPty(sessionId: string, data: string): boolean;
}

export interface LinkResult {
  job: JobSummary;
  skillLinked: boolean;
  skillError?: string;
  notified: boolean;
}

// Saves the link first (the part that must not fail silently), then best-effort side effects:
// symlink the jobs skill into the project and paste a notice into the running agent (never Enter).
// No notice while the agent shows an approval prompt: the paste could answer or be swallowed by it.
export function linkSessionToJob(
  dir: string,
  slug: unknown,
  session: {id: string; projectDir?: string; status?: SessionStatus},
  deps: LinkDeps,
): LinkResult {
  const job = linkSession(dir, slug, session.id);
  let skillLinked = false;
  let skillError: string | undefined;
  if (session.projectDir) {
    try {
      deps.linkSkill(session.projectDir);
      skillLinked = true;
    } catch (error) {
      skillError = error instanceof Error ? error.message : String(error);
    }
  }
  let notified = false;
  if (session.status !== SessionStatus.WAITING) {
    try {
      notified = deps.writeToPty(session.id, buildTextPaste(linkNotice(job.title, job.file)));
    } catch (error) {
      console.error(`Notifying session ${session.id} about job ${job.slug} failed:`, error);
    }
  }
  return {job, skillLinked, skillError, notified};
}
