/**
 * A conversation rebuilt for a teammate. Everything in the output is copied field by field from an
 * allowlist: what a transcript holds beyond it (session owner, request logs, attachments, thinking,
 * fields of future versions) never gets in.
 */

export interface SharedEntry {
  type: "user" | "assistant" | "system";
  uuid: string;
  parentUuid: string | null;
  timestamp?: string;
  subtype?: "compact_boundary";
  content?: string;
  level?: string;
  compactMetadata?: {trigger?: string; preTokens?: number};
  isMeta?: true;
  isCompactSummary?: true;
  isVisibleInTranscriptOnly?: true;
  message?: {
    role: "user" | "assistant";
    content: string | SharedBlock[];
    id?: string;
    type?: "message";
    model?: string;
    stop_reason?: string | null;
    stop_sequence?: string | null;
    usage?: {input_tokens: number; output_tokens: number};
  };
}

type TextBlock = {type: "text"; text: string};
export type SharedBlock =
  | TextBlock
  | {type: "tool_use"; id: string; name: string; input: unknown}
  | {type: "tool_result"; tool_use_id: string; content: string | TextBlock[]; is_error?: boolean};

type SharedMessage = NonNullable<SharedEntry["message"]>;

const FLAGS = ["isMeta", "isCompactSummary", "isVisibleInTranscriptOnly"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOL_ID = /^[A-Za-z0-9_-]{1,128}$/;

const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const isBoundary = (e: any) => e?.type === "system" && e.subtype === "compact_boundary";
const isChainMessage = (e: any) => (e?.type === "user" || e?.type === "assistant") && !!e.uuid && !e.isSidechain;
const matches = (pattern: RegExp, v: unknown): v is string => typeof v === "string" && pattern.test(v);
const blocksOf = (e: any): any[] => Array.isArray(e?.message?.content) ? e.message.content : [];

/** Transcript entries of a JSONL text; broken lines are skipped. */
export function parseJsonl(text: string): any[] {
  const entries: any[] = [];
  for (const line of text.split("\n")) {
    try {
      const value = JSON.parse(line);
      if (isObject(value)) entries.push(value);
    } catch {
      // blank, or cut off while Claude was writing it
    }
  }
  return entries;
}

// ---- allowlist ----
// strict (import) throws on a value of the wrong type, otherwise (share) that value is left out

function wrong(strict: boolean, what: string): undefined {
  if (strict) throw new Error(`Invalid conversation: wrong or missing ${what}`);
  return undefined;
}

function stringOf(from: Record<string, any>, key: string, strict: boolean): string | undefined {
  const value = from[key];
  return value === undefined || typeof value === "string" ? value : wrong(strict, key);
}

function copyText(block: any, strict: boolean): TextBlock | undefined {
  if (!isObject(block)) return wrong(strict, "block");
  if (block.type === "image") return {type: "text", text: "[image removed]"};
  if (block.type === "document") return {type: "text", text: "[document removed]"};
  if (block.type !== "text") return undefined;
  return typeof block.text === "string" ? {type: "text", text: block.text} : wrong(strict, "text");
}

function copyInput(input: unknown, strict: boolean): unknown {
  if (isObject(input)) {
    try {
      return structuredClone(input);
    } catch {
      // nested deeper than the stack allows
    }
  }
  wrong(strict, "tool_use input");
  return {};
}

function copyList<T>(list: any[], copy: (item: any, strict: boolean) => T | undefined, strict: boolean): T[] {
  return list.map(item => copy(item, strict)).filter((item): item is NonNullable<typeof item> => item !== undefined);
}

function copyBlock(role: SharedMessage["role"], block: any, strict: boolean): SharedBlock | undefined {
  if (block?.type === "tool_use") {
    if (role !== "assistant") return wrong(strict, "role of a tool_use");
    if (!matches(TOOL_ID, block.id) || typeof block.name !== "string") return wrong(strict, "tool_use");
    return {type: "tool_use", id: block.id, name: block.name, input: copyInput(block.input, strict)};
  }
  if (block?.type === "tool_result") {
    if (role !== "user") return wrong(strict, "role of a tool_result");
    const {tool_use_id, content = "", is_error} = block;
    if (!matches(TOOL_ID, tool_use_id)) return wrong(strict, "tool_use_id");
    const isList = Array.isArray(content);
    if (!isList && typeof content !== "string") wrong(strict, "tool_result content");
    if (is_error !== undefined && typeof is_error !== "boolean") wrong(strict, "is_error");
    return {
      type: "tool_result",
      tool_use_id,
      content: isList ? copyList(content, copyText, strict) : typeof content === "string" ? content : "",
      ...(typeof is_error === "boolean" && {is_error}),
    };
  }
  return copyText(block, strict);
}

function copyMessage(role: SharedMessage["role"], message: any, strict: boolean): SharedMessage | undefined {
  if (!isObject(message)) return wrong(strict, "message");
  if (message.role !== role) wrong(strict, "role");
  const isList = Array.isArray(message.content);
  if (!isList && typeof message.content !== "string") return wrong(strict, "content");

  const out: SharedMessage = {
    role,
    content: isList ? copyList(message.content, block => copyBlock(role, block, strict), strict) : message.content,
  };
  for (const key of ["id", "model"] as const) {
    const value = stringOf(message, key, strict);
    if (value !== undefined) out[key] = value;
  }
  if (message.type === "message") out.type = "message";
  else if (message.type !== undefined) wrong(strict, "message type");
  for (const key of ["stop_reason", "stop_sequence"] as const) {
    const value = message[key] === null ? null : stringOf(message, key, strict);
    if (value !== undefined) out[key] = value;
  }
  if (message.usage !== undefined) {
    const {input_tokens, output_tokens} = message.usage ?? {};
    if (typeof input_tokens === "number" && typeof output_tokens === "number") out.usage = {input_tokens, output_tokens};
    else wrong(strict, "usage");
  }
  return out;
}

/** The entry without its links (the caller sets uuid and parentUuid); undefined when it is not shared. */
function copyEntry(e: any, strict: boolean): SharedEntry | undefined {
  const isMessage = e.type === "user" || e.type === "assistant";
  if (!isMessage && !isBoundary(e)) return undefined;

  const out: SharedEntry = {type: e.type, uuid: "", parentUuid: null};
  const timestamp = stringOf(e, "timestamp", strict);
  if (timestamp !== undefined) out.timestamp = timestamp;
  for (const flag of FLAGS) {
    if (e[flag] === true) out[flag] = true;
    else if (e[flag] !== undefined && e[flag] !== false) wrong(strict, flag);
  }
  if (isMessage) {
    const message = copyMessage(e.type, e.message, strict);
    if (!message) return undefined;
    out.message = message;
    return out;
  }

  out.subtype = "compact_boundary";
  for (const key of ["content", "level"] as const) {
    const value = stringOf(e, key, strict);
    if (value !== undefined) out[key] = value;
  }
  if (isObject(e.compactMetadata)) {
    const {preTokens} = e.compactMetadata;
    const trigger = stringOf(e.compactMetadata, "trigger", strict);
    out.compactMetadata = {...(trigger !== undefined && {trigger})};
    if (typeof preTokens === "number") out.compactMetadata.preTokens = preTokens;
    else if (preTokens !== undefined) wrong(strict, "preTokens");
  } else if (e.compactMetadata !== undefined) {
    wrong(strict, "compactMetadata");
  }
  return out;
}

const hasContent = (e: SharedEntry) => !e.message || e.message.content.length > 0;

/** Leaves only tool calls followed by their result, each once: the API refuses anything else */
function pairTools(segment: SharedEntry[]): SharedEntry[] {
  const called = new Set<string>();
  const answered = new Set<string>();
  const filterBlocks = (e: SharedEntry, keep: (b: SharedBlock) => boolean): SharedEntry =>
    e.message && Array.isArray(e.message.content)
      ? {...e, message: {...e.message, content: e.message.content.filter(keep)}}
      : e;
  const addOnce = (set: Set<string>, id: string) => !set.has(id) && !!set.add(id);

  return segment
    .map(e => filterBlocks(e, b => {
      if (b.type === "tool_use") return addOnce(called, b.id);
      if (b.type === "tool_result") return called.has(b.tool_use_id) && addOnce(answered, b.tool_use_id);
      return true;
    }))
    .map(e => filterBlocks(e, b => b.type !== "tool_use" || answered.has(b.id)))
    .filter(hasContent);
}

/** One linear chain: each entry's parent is the one before it */
function linked(entries: SharedEntry[]): SharedEntry[] {
  return entries.map((e, i) => ({...e, parentUuid: i ? entries[i - 1].uuid : null}));
}

/**
 * Entries of a received conversation through the same allowlist and tool pairing, in their order and
 * with their uuids; the chain closes over entries left out. Throws when a value has the wrong type or format.
 */
export function sanitizeEntries(value: unknown): SharedEntry[] {
  if (!Array.isArray(value)) throw new Error("Invalid conversation: not a list of entries");
  const uuids = new Set<string>();
  // With earlier history a tool id may occur again after a boundary, so each segment is paired on its own
  const segments: SharedEntry[][] = [[]];
  for (const e of value) {
    if (!isObject(e)) throw new Error("Invalid conversation: an entry is not an object");
    const copy = copyEntry(e, true);
    if (!copy) continue;
    if (!matches(UUID, e.uuid)) throw new Error("Invalid conversation: wrong or missing uuid");
    if (e.parentUuid !== null && !matches(UUID, e.parentUuid)) wrong(true, "parentUuid");
    if (uuids.has(e.uuid.toLowerCase())) throw new Error("Invalid conversation: a uuid is used twice");
    uuids.add(e.uuid.toLowerCase());
    if (isBoundary(copy)) segments.push([]);
    segments[segments.length - 1].push({...copy, uuid: e.uuid});
  }
  return linked(segments.flatMap(pairTools));
}

// ---- chain ----

function indexByUuid(entries: any[]): Map<string, any> {
  return new Map(entries.filter(e => e?.uuid).map(e => [e.uuid, e]));
}

function lastMessage(entries: any[]): any {
  for (let i = entries.length - 1; i >= 0; i--) if (isChainMessage(entries[i])) return entries[i];
  return undefined;
}

/**
 * From the root (a compact boundary, or the first message) to the entry; undefined when it meets an
 * entry of an earlier walk, as both have the same root. Adds its entries to walked.
 */
function chainTo(leaf: any, byUuid: Map<string, any>, walked: Set<any>): any[] | undefined {
  const chain = new Set<any>();
  let joined = false;
  for (let e = byUuid.get(leaf.uuid); e && !chain.has(e) && !joined; e = isBoundary(e) ? undefined : byUuid.get(e.parentUuid)) {
    joined = walked.has(e);
    chain.add(e);
  }
  for (const e of chain) walked.add(e);
  return joined ? undefined : [...chain].reverse();
}

/**
 * The chain that a compaction replaced. Its logicalParentUuid is often missing from the file, or leads
 * back to the boundary itself; then the nearest message written before it that has another root counts.
 */
function chainBefore(boundary: any, entries: any[], byUuid: Map<string, any>, walked: Set<any>): any[] | undefined {
  const logical = byUuid.get(boundary.logicalParentUuid);
  let chain = logical && chainTo(logical, byUuid, walked);
  for (let i = entries.indexOf(boundary) - 1; i >= 0 && !chain; i--) {
    if (isChainMessage(entries[i])) chain = chainTo(entries[i], byUuid, walked);
  }
  return chain;
}

/** Whether the conversation was compacted, so older messages exist that Claude no longer has in context. */
export function hasEarlierHistory(entries: any[]): boolean {
  const last = lastMessage(entries);
  return !!last && isBoundary(chainTo(last, indexByUuid(entries), new Set())?.[0]);
}

/** The chain in the order Claude has it in context: after a compaction, summary and preserved messages first */
function contextOrder(chain: any[], byUuid: Map<string, any>): any[] {
  const [root] = chain;
  if (!isBoundary(root)) return chain;
  const preserved = root.compactMetadata?.preservedMessages?.uuids;
  return [...new Set([
    root,
    ...chain.filter(e => e.isCompactSummary).slice(0, 1),
    ...(Array.isArray(preserved) ? preserved : []).map(uuid => byUuid.get(uuid)).filter(isChainMessage),
    ...chain,
  ])];
}

/**
 * Puts all entries of an API message together and the results of its tool calls right behind them, as
 * the API requires; what stood in between follows. Claude writes parallel calls and their results as
 * separate entries and the chain runs past some of them: those are added here. An added entry that
 * repeats the content of another one of its message is left out.
 */
function groupMessages(segment: any[], messageEntries: Map<string, any[]>, resultEntries: Map<string, any>): any[] {
  const inSegment = new Set(segment);
  const segmentResults = indexResults(segment);
  const contentKey = (e: any) => JSON.stringify(copyEntry(e, false)?.message?.content);

  const out = new Set<any>();
  for (const e of segment) {
    if (out.has(e)) continue;
    const entries = (e.type === "assistant" && messageEntries.get(e.message?.id)) || [e];
    const contents = new Set(entries.length > 1 ? entries.filter(m => inSegment.has(m)).map(contentKey) : []);
    const message = entries.filter(m => {
      if (inSegment.has(m)) return true;
      const key = contentKey(m);
      return !contents.has(key) && !!contents.add(key);
    });
    for (const m of message) out.add(m);
    for (const block of message.flatMap(blocksOf)) {
      const found = block?.type === "tool_use" && (segmentResults.get(block.id) ?? resultEntries.get(block.id));
      if (found) out.add(found);
    }
  }
  return [...out];
}

/** The user entry that holds the result of each tool call */
function indexResults(entries: any[]): Map<string, any> {
  const results = new Map<string, any>();
  for (const e of entries) {
    if (e.type !== "user") continue;
    for (const block of blocksOf(e)) if (block?.type === "tool_result") results.set(block.tool_use_id, e);
  }
  return results;
}

/**
 * The conversation as one linear chain of allowlisted entries under new uuids: what Claude has in
 * context, and with includeHistory also what came before each compaction. Throws when it has no message.
 */
export function cleanTranscript(entries: any[], opts: {includeHistory: boolean; newUuid: () => string}): SharedEntry[] {
  const byUuid = indexByUuid(entries);
  const messages = entries.filter(e => isChainMessage(e) && byUuid.get(e.uuid) === e);
  const resultEntries = indexResults(messages);
  const messageEntries = new Map<string, any[]>();
  for (const e of messages) {
    const id = e.type === "assistant" && e.message?.id;
    if (!id) continue;
    if (!messageEntries.has(id)) messageEntries.set(id, []);
    messageEntries.get(id)?.push(e);
  }

  const segments: SharedEntry[][] = [];
  const walked = new Set<any>();
  const last = lastMessage(entries);
  let chain = last && chainTo(last, byUuid, walked);
  while (chain) {
    const inContext = contextOrder(chain, byUuid).filter(e => !e.isSidechain);
    segments.push(pairTools(copyList(groupMessages(inContext, messageEntries, resultEntries), copyEntry, false)));
    chain = opts.includeHistory && isBoundary(chain[0]) ? chainBefore(chain[0], entries, byUuid, walked) : undefined;
  }

  const kept = segments.reverse().flat();
  if (!kept.some(e => e.message)) throw new Error("The conversation has no message to share");
  return linked(kept.map(e => ({...e, uuid: opts.newUuid()})));
}
