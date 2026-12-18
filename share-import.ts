import {randomUUID} from "crypto";
import * as fs from "fs";
import * as path from "path";
import {claudeProjectFolder} from "./claude-paths";
import {setPriority, setSessions} from "./jobs-model";
import {createJob, JobSummary} from "./jobs-store";
import {restorePaths, SharePackage, transcriptFor} from "./share-package";
import {PersistedSession, SessionType} from "./types";

export interface ImportTarget {
  jobsDir: string;
  home: string;
  /** today, YYYY-MM-DD */
  created: string;
  /** number of the first imported session */
  firstNumber: number;
  /** stores the new sessions; the last step, so a failure before it leaves no session behind */
  save: (sessions: PersistedSession[]) => void;
}

/**
 * Adds a shared job: a new job file, and for each conversation a transcript in the chosen folder and a
 * closed session. Nothing existing is overwritten, and what was created is removed again on an error.
 * Sessions never skip permissions, whatever the importing user's own defaults are.
 */
export function importShare(pkg: SharePackage, dirs: string[], target: ImportTarget): JobSummary {
  pkg.folders.forEach((folder, i) => {
    if (!dirs[i] || !path.isAbsolute(dirs[i]) || !fs.statSync(dirs[i], {throwIfNoEntry: false})?.isDirectory()) {
      throw new Error(`Choose an existing folder for "${folder.name}"`);
    }
  });

  const created: string[] = [];
  try {
    const job = createJob(target.jobsDir, pkg.job.title, target.created);
    created.push(job.file);
    const now = Date.now();
    const sessions = pkg.sessions.map((shared, i): PersistedSession => {
      const sessionUuid = randomUUID();
      const projectDir = dirs[shared.folder];
      const folder = claudeProjectFolder(projectDir, target.home);
      const transcript = path.join(folder, `${sessionUuid}.jsonl`);
      fs.mkdirSync(folder, {recursive: true});
      created.push(transcript);
      fs.writeFileSync(transcript, transcriptFor(shared.entries, {sessionUuid, projectDir, jobFile: job.file, transcript}), {flag: "wx", mode: 0o600});
      return {
        id: `session-${randomUUID()}`,
        number: target.firstNumber + i,
        name: shared.name,
        config: {projectDir, sessionType: SessionType.LOCAL, codingAgent: "claude", skipPermissions: false},
        createdAt: now,
        lastActivity: now,
        sessionUuid,
        origin: "agentyard",
        manualName: true,
        linkedDir: projectDir,
      };
    });

    // The new file's own frontmatter, then the shared text as it is
    const frontmatter = fs.readFileSync(job.file, "utf8").split("\n---\n")[0] + "\n---\n";
    const content = frontmatter + restorePaths(pkg.job.body, {jobFile: job.file});
    fs.writeFileSync(job.file, setPriority(setSessions(content, sessions.map(s => s.id)), pkg.job.priority));
    target.save(sessions);
    return job;
  } catch (error) {
    for (const file of created) fs.rmSync(file, {force: true});
    throw error;
  }
}
