export type LearnStatus = "new" | "studying" | "learned";

export const LEARN_STATUSES: readonly LearnStatus[] = ["new", "studying", "learned"];
export const STATUS_LABEL: Record<LearnStatus, string> = {new: "New", studying: "Studying", learned: "Learned"};
export const STATUS_MARK: Record<LearnStatus, string> = {new: "○", studying: "●", learned: "✓"};
export const MAX_LEARN_LENGTH = 1_000_000;

const MAX_TOPIC_LENGTH = 100;
const MAX_TITLE_LENGTH = 200;
const MAX_SLUG_LENGTH = 80;

export interface ConceptMeta {
  status: LearnStatus;
  session?: string;
  project?: string;
  created?: string;
  related: string[];
}

export interface ParsedConcept {
  meta: ConceptMeta;
  title?: string;
  body: string;
}

const isStatus = (v: unknown): v is LearnStatus => LEARN_STATUSES.includes(v as LearnStatus);

const BOM = "\uFEFF";

// Index of the closing "---" line when the content starts with a frontmatter block, else -1.
// A leading UTF-8 BOM (some editors write one) does not hide the opening "---".
function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.replace(/^\uFEFF/, "").trimEnd() !== "---") return -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trimEnd() === "---") return i;
  }
  return -1;
}

// Only the status value carries a trailing "# ..." comment; session/project are free text.
function stripComment(value: string): string {
  return value.replace(/(^|\s)#.*$/, "").trim();
}

// One pair of matching surrounding quotes is removed: an assistant may write YAML-style "value".
function unquote(value: string): string {
  const m = /^(["'])(.*)\1$/.exec(value);
  return m ? m[2] : value;
}

// Anything after the closing bracket (a trailing comment) is ignored.
function parseRelated(value: string): string[] {
  const m = /^\[([^\]]*)\]/.exec(value);
  if (!m) return [];
  return m[1].split(",").map(s => unquote(s.trim())).filter(Boolean);
}

// Calls fn for each line outside fenced code blocks (``` or ~~~); fn returns true to stop.
function scanOutsideFences(lines: string[], start: number, fn: (line: string, i: number) => boolean | void): void {
  let fence = "";
  for (let i = start; i < lines.length; i++) {
    const m = /^\s*(```|~~~)/.exec(lines[i]);
    if (m) {
      if (!fence) fence = m[1];
      else if (fence === m[1]) fence = "";
      continue;
    }
    if (fence) continue;
    if (fn(lines[i], i)) return;
  }
}

// A file with several `status:` lines is read and written at the first one, by parseConcept and
// setConceptStatus alike, so a status change always shows up as the status the list reads.
const STATUS_LINE = /^status:/;

export function parseConcept(content: string): ParsedConcept {
  const lines = (content.startsWith(BOM) ? content.slice(BOM.length) : content).split("\n");
  const end = frontmatterEnd(lines);
  const meta: ConceptMeta = {status: "new", related: []};
  let bodyLines = lines;
  if (end > 0) {
    let statusSeen = false;
    for (const line of lines.slice(1, end)) {
      const m = /^([A-Za-z_]+):(.*)$/.exec(line.trimEnd());
      if (!m) continue;
      const value = unquote(m[2].trim());
      switch (m[1]) {
        case "status": {
          if (statusSeen) break;
          statusSeen = true;
          const status = unquote(stripComment(m[2]));
          if (isStatus(status)) meta.status = status;
          break;
        }
        case "session": if (value) meta.session = value; break;
        case "project": if (value) meta.project = value; break;
        case "created": if (value) meta.created = value; break;
        case "related": meta.related = parseRelated(value); break;
      }
    }
    bodyLines = lines.slice(end + 1);
  }
  let title: string | undefined;
  scanOutsideFences(bodyLines, 0, line => {
    const m = /^#[ \t]+(.+?)\s*$/.exec(line);
    if (!m) return false;
    title = m[1];
    return true;
  });
  return {meta, title, body: bodyLines.join("\n")};
}

export function setConceptStatus(content: string, status: LearnStatus): string {
  const bom = content.startsWith(BOM) ? BOM : "";
  const rest = content.slice(bom.length);
  const lines = rest.split("\n");
  const end = frontmatterEnd(lines);
  if (end < 0) return `${bom}---\nstatus: ${status}\n---\n${rest}`;
  for (let i = 1; i < end; i++) {
    if (STATUS_LINE.test(lines[i])) {
      lines[i] = `status: ${status}${lines[i].endsWith("\r") ? "\r" : ""}`;
      return bom + lines.join("\n");
    }
  }
  lines.splice(end, 0, `status: ${status}${lines[end].endsWith("\r") ? "\r" : ""}`);
  return bom + lines.join("\n");
}

const TASK_LINE = /^(\s*[-*+] \[)([ xX])(\] )/;

// Line numbers (0-based) of the task lines toggleCheckbox counts in `body`, in order: the body of
// a concept has no frontmatter left, so the scan starts at line 0 and the N-th entry is the line
// toggleCheckbox(content, N) changes.
export function taskLineNumbers(body: string): number[] {
  const result: number[] = [];
  scanOutsideFences(body.split("\n"), 0, (line, i) => {
    if (TASK_LINE.test(line)) result.push(i);
  });
  return result;
}

export function toggleCheckbox(content: string, index: number): string {
  if (!Number.isInteger(index) || index < 0) return content;
  const lines = content.split("\n");
  const end = frontmatterEnd(lines);
  let count = 0;
  let found = false;
  scanOutsideFences(lines, end + 1, (line, i) => {
    const m = TASK_LINE.exec(line);
    if (!m) return false;
    if (count++ !== index) return false;
    lines[i] = `${m[1]}${m[2] === " " ? "x" : " "}${line.slice(m[0].length - m[3].length)}`;
    found = true;
    return true;
  });
  return found ? lines.join("\n") : content;
}

export function slugify(title: string): string {
  return title
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
}

export function conceptTemplate(opts: {title: string; created: string; session?: string; project?: string}): string {
  const head = ["---", "status: new"];
  if (opts.session) head.push(`session: ${opts.session}`);
  if (opts.project) head.push(`project: ${opts.project}`);
  head.push(`created: ${opts.created}`, "related: []", "---");
  return [
    ...head,
    `# ${opts.title}`,
    "",
    "## Tanım",
    "",
    "## Bizde nerede karşıma çıktı",
    "",
    "## Komutlar",
    "",
    "## Kaynaklar",
    "",
    "## Notlarım",
    "",
  ].join("\n");
}

export function assertTopicName(v: unknown): string {
  if (typeof v !== "string") throw new Error("Topic name must be a string");
  const name = v.trim();
  if (!name) throw new Error("Topic name must not be empty");
  if (name.length > MAX_TOPIC_LENGTH) throw new Error(`Topic name must be at most ${MAX_TOPIC_LENGTH} characters`);
  if (/[/\\\0]/.test(name)) throw new Error("Topic name must not contain path separators or NUL");
  if (name.startsWith(".")) throw new Error("Topic name must not start with a dot");
  return name;
}

export function assertConceptTitle(v: unknown): string {
  if (typeof v !== "string") throw new Error("Concept title must be a string");
  const title = v.trim();
  if (!title) throw new Error("Concept title must not be empty");
  if (title.length >= MAX_TITLE_LENGTH) throw new Error(`Concept title must be shorter than ${MAX_TITLE_LENGTH} characters`);
  if (/[\r\n]/.test(title)) throw new Error("Concept title must be a single line");
  return title;
}

export function assertLearnContent(v: unknown): string {
  if (typeof v !== "string") throw new Error("Learn content must be a string");
  if (v.length > MAX_LEARN_LENGTH) throw new Error(`Learn content must be at most ${MAX_LEARN_LENGTH} characters`);
  return v;
}

export function assertLearnStatus(v: unknown): LearnStatus {
  if (!isStatus(v)) throw new Error(`Learn status must be one of ${LEARN_STATUSES.join(", ")}`);
  return v;
}
