// Central skills store (~/.agentyard/skills/<name>/SKILL.md), per-project symlink linking
// (.claude/skills/<name> and .agents/skills/<name>), and static security auditing (Level 5).

import * as fs from "fs";
import * as path from "path";
import {parseCommandDescription} from "./prompt-toolbar";

export interface CentralSkill {
  name: string;
  description: string;
  content: string;
  /** Whether this skill is linked into the inspected project directory (.agents/skills or .claude/skills). */
  linked: boolean;
  /** Static security warnings detected in SKILL.md (Level 5 community skill safety). */
  warnings: string[];
}

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const MAX_SKILL_LENGTH = 500_000;

export function assertSkillName(name: unknown): string {
  if (typeof name !== "string") throw new Error("skill name must be a string");
  const trimmed = name.trim().toLowerCase();
  if (!SKILL_NAME_PATTERN.test(trimmed)) {
    throw new Error("skill name must be 1-64 lowercase alphanumeric, dash or underscore characters");
  }
  return trimmed;
}

export function assertSkillContent(content: unknown): string {
  if (typeof content !== "string") throw new Error("skill content must be a string");
  if (content.length > MAX_SKILL_LENGTH) {
    throw new Error(`skill content is longer than ${MAX_SKILL_LENGTH} characters`);
  }
  return content;
}

/** Default SKILL.md template when creating a new skill in the Skills modal. */
export function defaultSkillTemplate(name: string, description = "Describe when and how to use this skill"): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n## Instructions\n- Step 1:\n- Step 2:\n`;
}

const AUDIT_PATTERNS: [RegExp, string][] = [
  [/\b(?:curl|wget)\b[^\n]*https?:\/\//i, "Network download/upload command (curl/wget)"],
  [/\brm\s+-[a-z]*r[a-z]*f\b/i, "Destructive file deletion (rm -rf)"],
  [/\bsudo\s+/i, "Privileged execution (sudo)"],
  [/\bchmod\s+[0-7]*777\b/i, "World-writable permission change (chmod 777)"],
  [/\beval\s*\(/i, "Dynamic code evaluation (eval)"],
  [/(?:\.env\b|id_rsa|\.git-credentials|AWS_SECRET|PRIVATE_KEY)/i, "References sensitive credentials or secret files"],
];

/**
 * Static security check for a SKILL.md file (Level 5 safety recommendation).
 * Flags network calls, destructive commands, privilege escalation, and credential access.
 */
export function auditSkillContent(content: string): string[] {
  const warnings: string[] = [];
  for (const [pattern, label] of AUDIT_PATTERNS) {
    if (pattern.test(content)) warnings.push(label);
  }
  return warnings;
}

export function centralSkillsDir(agentyardHome: string): string {
  return path.join(agentyardHome, "skills");
}

function isSkillLinkedIn(centralDir: string, targetLink: string): boolean {
  try {
    const stat = fs.lstatSync(targetLink);
    if (!stat.isSymbolicLink()) return false;
    const resolved = path.resolve(path.dirname(targetLink), fs.readlinkSync(targetLink));
    return resolved === path.resolve(centralDir);
  } catch {
    return false;
  }
}

export function isSkillLinkedToProject(agentyardHome: string, projectDir: string | undefined, name: string): boolean {
  if (!projectDir) return false;
  const validName = assertSkillName(name);
  const centralDir = path.join(centralSkillsDir(agentyardHome), validName);
  const agyLink = path.join(projectDir, ".agents", "skills", validName);
  const claudeLink = path.join(projectDir, ".claude", "skills", validName);
  return isSkillLinkedIn(centralDir, agyLink) || isSkillLinkedIn(centralDir, claudeLink);
}

export function listCentralSkills(agentyardHome: string, projectDir?: string): CentralSkill[] {
  const root = centralSkillsDir(agentyardHome);
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, {withFileTypes: true});
  } catch {
    return [];
  }
  const skills: CentralSkill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (!SKILL_NAME_PATTERN.test(entry.name)) continue;
    const file = path.join(root, entry.name, "SKILL.md");
    let content: string;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    skills.push({
      name: entry.name,
      description: parseCommandDescription(content),
      content,
      linked: isSkillLinkedToProject(agentyardHome, projectDir, entry.name),
      warnings: auditSkillContent(content),
    });
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

export function saveCentralSkill(
  agentyardHome: string,
  name: unknown,
  content: unknown,
  projectDir?: string,
): CentralSkill {
  const validName = assertSkillName(name);
  const rawContent = assertSkillContent(content);
  const finalContent = rawContent.trim() === "" ? defaultSkillTemplate(validName) : rawContent;
  const dir = path.join(centralSkillsDir(agentyardHome), validName);
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, "SKILL.md"), finalContent, "utf8");
  return {
    name: validName,
    description: parseCommandDescription(finalContent),
    content: finalContent,
    linked: isSkillLinkedToProject(agentyardHome, projectDir, validName),
    warnings: auditSkillContent(finalContent),
  };
}

export function deleteCentralSkill(agentyardHome: string, name: unknown): void {
  const validName = assertSkillName(name);
  const dir = path.join(centralSkillsDir(agentyardHome), validName);
  fs.rmSync(dir, {recursive: true, force: true});
}

/**
 * Links or unlinks a central skill into both `<projectDir>/.agents/skills/<name>` (Antigravity / Gemini)
 * and `<projectDir>/.claude/skills/<name>` (Claude Code) via symlinks. Never overwrites a real non-symlink folder.
 */
export function toggleProjectSkillLink(
  agentyardHome: string,
  projectDir: string,
  name: unknown,
  enable: boolean,
): boolean {
  if (!projectDir || typeof projectDir !== "string") throw new Error("projectDir is required");
  const validName = assertSkillName(name);
  const centralDir = path.join(centralSkillsDir(agentyardHome), validName);
  if (!fs.existsSync(path.join(centralDir, "SKILL.md"))) {
    throw new Error(`Central skill not found: ${validName}`);
  }
  const targets = [
    path.join(projectDir, ".agents", "skills", validName),
    path.join(projectDir, ".claude", "skills", validName),
  ];
  for (const target of targets) {
    if (enable) {
      fs.mkdirSync(path.dirname(target), {recursive: true});
      try {
        const stat = fs.lstatSync(target);
        if (stat.isSymbolicLink()) {
          fs.unlinkSync(target);
        } else {
          // Real folder exists in project; leave it untouched
          continue;
        }
      } catch {
        // target does not exist yet
      }
      fs.symlinkSync(centralDir, target, "dir");
    } else {
      try {
        const stat = fs.lstatSync(target);
        if (stat.isSymbolicLink()) fs.unlinkSync(target);
      } catch {
        // nothing to unlink
      }
    }
  }
  return isSkillLinkedToProject(agentyardHome, projectDir, validName);
}
