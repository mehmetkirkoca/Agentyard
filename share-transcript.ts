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

const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const isBoundary = (e: any) => e?.type === "system" && e.subtype === "compact_boundary";
const isChainMessage = (e: any) => (e?.type === "user" || e?.type === "assistant") && !!e.uuid && !e.isSidechain;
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

function copyList<T>(list: any[], copy: (item: any, strict: boolean) => T | undefined, strict: boolean): T[] {
  return list.map(item => copy(item, strict)).filter((item): item is NonNullable<typeof item> => item !== undefined);
}

function copyBlock(block: any, strict: boolean): SharedBlock | undefined {
  if (block?.type === "tool_use") {
    if (typeof block.id !== "string" || typeof block.name !== "string") return wrong(strict, "tool_use");
    return {type: "tool_use", id: block.id, name: block.name, input: structuredClone(block.input ?? {})};
  }
  if (block?.type === "tool_result") {
    const {tool_use_id, content = "", is_error} = block;
    if (typeof tool_use_id !== "string") return wrong(strict, "tool_use_id");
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

  const out: SharedMessage = {role, content: isList ? copyList(message.content, copyBlock, strict) : message.content};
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

/**
 * Entries of a received conversation through the same allowlist, in their order and with their
 * uuids; the chain closes over entries left out. Throws when a value has the wrong type.
 */
export function sanitizeEntries(value: unknown): SharedEntry[] {
  if (!Array.isArray(value)) throw new Error("Invalid conversation: not a list of entries");
  const out: SharedEntry[] = [];
  for (const e of value) {
    if (!isObject(e)) throw new Error("Invalid conversation: an entry is not an object");
    const copy = copyEntry(e, true);
    if (!copy) continue;
    if (typeof e.uuid !== "string" || !e.uuid) wrong(true, "uuid");
    if (e.parentUuid !== null && typeof e.parentUuid !== "string") wrong(true, "parentUuid");
    if (hasContent(copy)) out.push({...copy, uuid: e.uuid, parentUuid: out[out.length - 1]?.uuid ?? null});
  }
  return out;
}

// ---- chain ----

function indexByUuid(entries: any[]): Map<string, any> {
  return new Map(entries.filter(e => e?.uuid).map(e => [e.uuid, e]));
}

function lastMessage(entries: any[]): any {
  for (let i = entries.length - 1; i >= 0; i--) if (isChainMessage(entries[i])) return entries[i];
  return undefined;
}

/** From the root (a compact boundary, or the first message) to the entry */
function chainTo(leaf: any, byUuid: Map<string, any>): any[] {
  const chain = new Set<any>();
  for (let e = byUuid.get(leaf.uuid); e && !chain.has(e); e = byUuid.get(e.parentUuid)) {
    chain.add(e);
    if (isBoundary(e)) break;
  }
  return [...chain].reverse();
}

/**
 * The chain that a compaction replaced. Its logicalParentUuid is often missing from the file, or leads
 * back to the boundary itself; then the nearest message written before it that has another root counts.
 */
function chainBefore(boundary: any, entries: any[], byUuid: Map<string, any>, seenRoots: Set<any>): any[] | undefined {
  const linked = byUuid.get(boundary.logicalParentUuid);
  const earlier = entries.slice(0, entries.indexOf(boundary)).filter(isChainMessage).reverse();
  for (const leaf of linked ? [linked, ...earlier] : earlier) {
    const chain = chainTo(leaf, byUuid);
    if (!seenRoots.has(chain[0])) return chain;
  }
  return undefined;
}

/** Whether the conversation was compacted, so older messages exist that Claude no longer has in context. */
export function hasEarlierHistory(entries: any[]): boolean {
  const last = lastMessage(entries);
  return !!last && isBoundary(chainTo(last, indexByUuid(entries))[0]);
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
 * Adds the off-chain entries of messages on the chain: parallel tool calls are written as entries of
 * one API message, and the chain can run past some of them. They go in file order among the entries
 * before the message's first result. An entry that repeats the content of another is not added.
 */
function withMissingCalls(segment: any[], messageEntries: Map<string, any[]>, position: Map<any, number>): any[] {
  const at = (e: any) => position.get(e) ?? 0;
  const contentKey = (e: any) => JSON.stringify(copyEntry(e, false)?.message?.content);
  const present = new Set(segment);
  const before = new Map<any, any[]>();
  const after = new Map<any, any[]>();
  const done = new Set<string>();

  segment.forEach((first, start) => {
    const id = first.type === "assistant" && first.message?.id;
    if (!id || done.has(id)) return;
    done.add(id);
    const siblings = (messageEntries.get(id) ?? []).filter(e => !present.has(e));
    if (!siblings.length) return;

    const ofMessage = (e: any) => e.type === "assistant" && e.message?.id === id;
    const firstResult = segment.findIndex((e, i) => i > start && blocksOf(e).some(b => b?.type === "tool_result"));
    const kept = segment.slice(start, firstResult < 0 ? undefined : firstResult).filter(ofMessage);
    const contents = new Set(segment.filter(ofMessage).map(contentKey));
    for (const e of siblings) {
      const key = contentKey(e);
      if (contents.has(key)) continue;
      contents.add(key);
      const previous = kept.filter(k => at(k) < at(e)).pop();
      const [anchors, anchor] = previous ? [after, previous] : [before, first];
      anchors.set(anchor, [...(anchors.get(anchor) ?? []), e]);
    }
  });
  return segment.flatMap(e => [...(before.get(e) ?? []), e, ...(after.get(e) ?? [])]);
}

/** Adds results of parallel tool calls that are off the chain, behind the message that made the calls */
function withMissingResults(segment: any[], resultEntries: Map<string, any>): any[] {
  const present = new Set(segment);
  const answered = new Set(segment.flatMap(blocksOf).filter(b => b?.type === "tool_result").map(b => b.tool_use_id));
  const lastOfMessage = new Map<string, any>();
  for (const e of segment) if (e.message?.id) lastOfMessage.set(e.message.id, e);

  const insertAfter = new Map<any, any[]>();
  for (const e of segment) {
    for (const block of blocksOf(e)) {
      if (block?.type !== "tool_use" || answered.has(block.id)) continue;
      const found = resultEntries.get(block.id);
      if (!found || present.has(found)) continue;
      present.add(found);
      const anchor = lastOfMessage.get(e.message.id) ?? e;
      insertAfter.set(anchor, [...(insertAfter.get(anchor) ?? []), found]);
    }
  }
  return segment.flatMap(e => [e, ...(insertAfter.get(e) ?? [])]);
}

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

/**
 * The conversation as one linear chain of allowlisted entries under new uuids: what Claude has in
 * context, and with includeHistory also what came before each compaction. Throws when it has no message.
 */
export function cleanTranscript(entries: any[], opts: {includeHistory: boolean; newUuid: () => string}): SharedEntry[] {
  const byUuid = indexByUuid(entries);
  const position = new Map<any, number>(entries.map((e, i) => [e, i]));
  const resultEntries = new Map<string, any>();
  const messageEntries = new Map<string, any[]>();
  for (const e of byUuid.values()) {
    if (!isChainMessage(e)) continue;
    const id = e.type === "assistant" && e.message?.id;
    if (id) messageEntries.set(id, [...(messageEntries.get(id) ?? []), e]);
    for (const block of blocksOf(e)) if (block?.type === "tool_result") resultEntries.set(block.tool_use_id, e);
  }

  const segments: SharedEntry[][] = [];
  const seenRoots = new Set<any>();
  const last = lastMessage(entries);
  let chain = last && chainTo(last, byUuid);
  while (chain) {
    const [root] = chain;
    seenRoots.add(root);
    const inContext = contextOrder(chain, byUuid).filter(e => !e.isSidechain);
    const segment = withMissingResults(withMissingCalls(inContext, messageEntries, position), resultEntries);
    segments.unshift(pairTools(copyList(segment, copyEntry, false)));
    chain = opts.includeHistory && isBoundary(root) ? chainBefore(root, entries, byUuid, seenRoots) : undefined;
  }

  const kept = segments.flat();
  if (!kept.some(e => e.message)) throw new Error("The conversation has no message to share");
  let parentUuid: string | null = null;
  return kept.map(e => {
    const linked: SharedEntry = {...e, uuid: opts.newUuid(), parentUuid};
    parentUuid = linked.uuid;
    return linked;
  });
}
