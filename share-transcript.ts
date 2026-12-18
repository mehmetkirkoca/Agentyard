/**
 * A conversation copied for a teammate. Only the entries, fields and blocks named here are copied:
 * account ids, request logs, attachments and thinking never get in. Order, uuids and links stay as
 * Claude Code wrote them, so it reads the copy like its own file. An import goes through the same copy.
 */

export interface SharedEntry {
  type: "user" | "assistant" | "system";
  uuid: string;
  parentUuid: string | null;
  content?: string;
  message?: {role: string; content: string | SharedBlock[]};
  [field: string]: unknown;
}

export type SharedBlock =
  | {type: "text"; text: string}
  | {type: "tool_use"; id: string; name: string; input: unknown}
  | {type: "tool_result"; tool_use_id: string; content?: string | SharedBlock[]; is_error?: boolean};

const ENTRY_FIELDS = ["type", "subtype", "uuid", "timestamp", "logicalParentUuid", "isMeta", "isCompactSummary", "isVisibleInTranscriptOnly"];
const MESSAGE_FIELDS = ["role", "id", "type", "model", "stop_reason", "stop_sequence"];
const BLOCK_FIELDS = new Map([
  ["text", ["type", "text"]],
  ["tool_use", ["type", "id", "name", "input"]],
  ["tool_result", ["type", "tool_use_id", "is_error"]],
]);

function pick(from: any, fields: string[]): any {
  return Object.fromEntries(fields.filter(f => from?.[f] !== undefined).map(f => [f, from[f]]));
}

const isBoundary = (e: any) => e.type === "system" && e.subtype === "compact_boundary";

/** Entries of a JSONL text; a broken line is skipped, as Claude Code does. */
export function parseJsonl(text: string): any[] {
  return text.split("\n").flatMap(line => {
    try {
      const entry = JSON.parse(line);
      return entry && typeof entry === "object" ? [entry] : [];
    } catch {
      return [];
    }
  });
}

/** Whether older messages exist that Claude no longer has in context. */
export function isCompacted(entries: any[]): boolean {
  return entries.some(isBoundary);
}

function copyContent(content: unknown): string | SharedBlock[] {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content.flatMap((block): any[] => {
    if (block?.type === "image" || block?.type === "document") return [{type: "text", text: `[${block.type} removed]`}];
    const fields = BLOCK_FIELDS.get(block?.type);
    if (!fields) return [];
    return [{...pick(block, fields), ...(block.type === "tool_result" && {content: copyContent(block.content)})}];
  });
}

function copyEntry(e: any): any {
  const out = pick(e, ENTRY_FIELDS);
  if (isBoundary(e)) {
    const {preservedSegment, preservedMessages, ...meta} = pick(e.compactMetadata, ["trigger", "preTokens", "preservedSegment", "preservedMessages"]);
    return {
      ...out,
      ...pick(e, ["content", "level"]),
      compactMetadata: {
        ...meta,
        ...(preservedSegment && {preservedSegment: pick(preservedSegment, ["headUuid", "anchorUuid", "tailUuid"])}),
        ...(preservedMessages && {preservedMessages: pick(preservedMessages, ["anchorUuid", "uuids", "allUuids"])}),
      },
    };
  }
  if (e.type !== "user" && e.type !== "assistant") return undefined;
  const content = copyContent(e.message?.content);
  if (!content.length) return undefined;
  const usage = e.message.usage && {usage: pick(e.message.usage, ["input_tokens", "output_tokens"])};
  return {...out, message: {...pick(e.message, MESSAGE_FIELDS), content, ...usage}};
}

/**
 * The shared copy. Without includeHistory it starts at the last compaction; the messages that Claude
 * kept word for word stand before it in the file and stay.
 */
export function cleanTranscript(entries: any[], includeHistory: boolean): SharedEntry[] {
  const start = includeHistory ? -1 : entries.map(isBoundary).lastIndexOf(true);
  const preserved = new Set(start < 0 ? [] : entries[start].compactMetadata?.preservedMessages?.uuids);
  const parents = new Map<string, string | null>();
  const kept = new Map<string, SharedEntry>();
  entries.forEach((e, i) => {
    if (!e.uuid) return;
    parents.set(e.uuid, e.parentUuid ?? null);
    const copy = !e.isSidechain && (i >= start || preserved.has(e.uuid)) && copyEntry(e);
    if (copy) kept.set(e.uuid, copy);
  });
  for (const entry of kept.values()) {
    // The nearest ancestor that was kept
    const seen = new Set<string>();
    let parent = parents.get(entry.uuid) ?? null;
    while (parent && !kept.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      parent = parents.get(parent) ?? null;
    }
    entry.parentUuid = parent && kept.has(parent) ? parent : null;
  }
  return [...kept.values()];
}
