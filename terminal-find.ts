// Find in a session's terminal (Ctrl+Shift+F): the pure parts of the find bar

export interface FindKeyEvent {
  type: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** Ctrl+Shift+F opens the find bar of the active session's terminal */
export function isFindKey(e: FindKeyEvent): boolean {
  return e.type === "keydown" && e.code === "KeyF" && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
}

/**
 * The bar's match count. SearchAddon reports resultIndex -1 with no active match,
 * and resultCount 0 with no match at all (or past its highlight limit).
 */
export function findCountLabel(query: string, resultIndex: number, resultCount: number): string {
  if (!query) return "";
  if (resultCount <= 0) return "No results";
  if (resultIndex < 0) return `?/${resultCount}`;
  return `${resultIndex + 1}/${resultCount}`;
}
