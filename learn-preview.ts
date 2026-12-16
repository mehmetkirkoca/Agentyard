import MarkdownIt from "markdown-it";
import {taskLineNumbers} from "./learn-model";

// Renders the Markdown body of a Learn note to HTML for the preview. Raw HTML in the note stays
// text (html: false) and markdown-it's default validateLink refuses javascript:, vbscript:, file:
// and data: targets, so the result is safe for innerHTML under the app's CSP.
//
// Task items become <input type="checkbox" data-task-index="N">. N is the index toggleCheckbox
// (learn-model.ts) uses: a list item gets a checkbox only when its source line is one of the lines
// toggleCheckbox counts (taskLineNumbers), and N is the position of that line in that list. So a
// checkbox never points at another line; items toggleCheckbox cannot change (ordered lists,
// blockquotes, "- [ ]" with nothing after it) simply render as plain text.
const md = new MarkdownIt({html: false, linkify: true});

const TASK_MARK = /^\[([ xX])\](?:\s+|$)/;

md.core.ruler.push("learn_task_checkbox", (state) => {
  const body = state.env.learnBody as string | undefined;
  // markdown-it normalizes a lone CR into a line break, which would shift its line numbers
  if (body === undefined || /\r(?!\n)/.test(body)) return;
  const indexByLine = new Map<number, number>();
  taskLineNumbers(body).forEach((line, n) => indexByLine.set(line, n));
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    if (open.type !== "list_item_open" || !open.map) continue;
    const index = indexByLine.get(open.map[0]);
    if (index === undefined) continue;
    // The item's first inline token is the first line of the item, directly or inside a paragraph
    let inline = tokens[i + 1];
    if (inline?.type === "paragraph_open") inline = tokens[i + 2];
    if (inline?.type !== "inline" || !inline.children) continue;
    const first = inline.children[0];
    const m = first?.type === "text" ? TASK_MARK.exec(first.content) : null;
    if (!m) continue;
    first.content = first.content.slice(m[0].length);
    const box = new state.Token("learn_checkbox", "input", 0);
    box.meta = {index, checked: m[1] !== " "};
    inline.children.unshift(box);
  }
});

md.renderer.rules.learn_checkbox = (tokens, idx) => {
  const {index, checked} = tokens[idx].meta as {index: number; checked: boolean};
  return `<input type="checkbox" class="learn-task" data-task-index="${index}"${checked ? " checked" : ""}> `;
};

// A Markdown image never becomes an <img>: a remote URL would be a tracking request (only the CSP
// stops it today) and a relative or absolute path would resolve against file://. The alt text and
// the target are shown as plain text instead.
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const alt = self.renderInlineAsText(token.children ?? [], options, env);
  const src = token.attrGet("src") ?? "";
  return md.utils.escapeHtml(`[image: ${alt}] (${src})`);
};

// Above this many characters a note is shown as plain text: rendering it would freeze the window.
export const LEARN_PREVIEW_MAX_CHARS = 200_000;

export function learnPreviewMode(body: string): "markdown" | "plain" {
  return body.length > LEARN_PREVIEW_MAX_CHARS ? "plain" : "markdown";
}

export function renderLearnMarkdown(body: string): string {
  return md.render(body, {learnBody: body});
}
