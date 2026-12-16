import {parseConcept, toggleCheckbox} from "./learn-model";
import {LEARN_PREVIEW_MAX_CHARS, learnPreviewMode, renderLearnMarkdown} from "./learn-preview";

const boxes = (html: string) => [...html.matchAll(/<input type="checkbox"[^>]*>/g)].map(m => m[0]);
const indexes = (html: string) => boxes(html).map(b => /data-task-index="(\d+)"/.exec(b)![1]);

describe("renderLearnMarkdown", () => {
  it("renders headings, nested lists, tables and fenced code", () => {
    const html = renderLearnMarkdown("# Title\n\n- a\n  - b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1;\n```\n");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toMatch(/<ul>\s*<li>a\s*<ul>\s*<li>b<\/li>/);
    expect(html).toContain("<table>");
    expect(html).toContain("<pre><code");
  });

  it("escapes raw HTML", () => {
    const html = renderLearnMarkdown("<script>alert(1)</script>\n\n<img src=x onerror=y>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=y&gt;");
    expect(html).not.toMatch(/<script|<img/);
  });

  it("produces no link for javascript:, data: and vbscript: targets", () => {
    for (const target of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x"]) {
      expect(renderLearnMarkdown(`[x](${target})`)).not.toContain("<a ");
    }
  });

  it("does not autolink a bare javascript: text", () => {
    expect(renderLearnMarkdown("javascript:alert(1)")).not.toContain("<a ");
    expect(renderLearnMarkdown("<javascript:alert(1)>")).not.toContain("<a ");
  });

  it("links http(s) URLs, written out or bare", () => {
    expect(renderLearnMarkdown("[x](https://example.com/a)")).toContain('<a href="https://example.com/a">x</a>');
    expect(renderLearnMarkdown("see https://example.com")).toContain('<a href="https://example.com">');
  });

  it("renders task items as checkboxes numbered in order", () => {
    const html = renderLearnMarkdown("- [ ] a\n- [x] b");
    expect(indexes(html)).toEqual(["0", "1"]);
    const [first, second] = boxes(html);
    expect(first).not.toContain("checked");
    expect(second).toContain("checked");
    expect(html).toMatch(/<\/li>/);
    expect(html).not.toContain("[ ]");
    expect(html).not.toContain("[x]");
  });

  it("does not render or number a task line inside a fenced block", () => {
    const html = renderLearnMarkdown("- [ ] a\n\n```\n- [ ] c\n```\n\n- [ ] d");
    expect(indexes(html)).toEqual(["0", "1"]);
    expect(html).toContain("- [ ] c");
  });

  it("renders task items in loose lists", () => {
    expect(indexes(renderLearnMarkdown("- [ ] a\n\n- [x] b"))).toEqual(["0", "1"]);
  });

  it("keeps inline formatting after the checkbox", () => {
    const html = renderLearnMarkdown("- [ ] read **this** and [link](https://example.com)");
    expect(html).toContain("<strong>this</strong>");
    expect(html).toContain('<a href="https://example.com">link</a>');
  });

  it("renders a normal bracket text that is not a task", () => {
    expect(boxes(renderLearnMarkdown("- [a] x\n- [] y\n- [ ]z"))).toEqual([]);
  });
});

// The N-th checkbox of the preview must be the line toggleCheckbox(content, N) changes.
describe("preview checkboxes agree with toggleCheckbox", () => {
  // returns [data-task-index, text of the changed line] per rendered checkbox
  function pairs(content: string): Array<{n: number; changed: string}> {
    const html = renderLearnMarkdown(parseConcept(content).body);
    const before = content.split("\n");
    return indexes(html).map(i => {
      const after = toggleCheckbox(content, Number(i)).split("\n");
      const changed = before.filter((line, k) => line !== after[k]);
      expect(changed).toHaveLength(1);
      return {n: Number(i), changed: changed[0]};
    });
  }
  const labelsInOrder = (html: string) => [...html.matchAll(/<input type="checkbox"[^>]*> ?([^<\n]*)/g)].map(m => m[1].trim());

  function agree(content: string, expected: string[]) {
    const html = renderLearnMarkdown(parseConcept(content).body);
    expect(labelsInOrder(html)).toEqual(expected);
    const changed = pairs(content).map(p => p.changed.replace(/^\s*[-*+] \[[ xX]\] /, "").trim());
    expect(changed).toEqual(expected);
  }

  it("mixed indentation, markers and a fenced block, with frontmatter", () => {
    const content = [
      "---", "status: new", "related: []", "---",
      "# T", "", "- [ ] one", "  - [x] two", "* [ ] three", "+ [X] four",
      "", "```", "- [ ] hidden", "```", "", "- [ ] five", "",
    ].join("\n");
    agree(content, ["one", "two", "three", "four", "five"]);
  });

  it("a task line inside frontmatter is not counted", () => {
    const content = "---\nstatus: new\nnote: x\n---\n- [ ] only";
    agree(content, ["only"]);
  });

  it("ordered list items get no checkbox", () => {
    agree("1. [ ] ordered\n- [ ] bullet", ["bullet"]);
  });

  it("a task line in a blockquote gets no checkbox", () => {
    agree("> - [ ] quoted\n- [ ] plain", ["plain"]);
  });

  it("an indented code block with a task line gets no checkbox", () => {
    agree("para\n\n    - [ ] code\n\n- [ ] real", ["real"]);
  });

  it("a longer fence that contains a shorter fence line", () => {
    agree("````\n```\n- [ ] inside\n```\n````\n\n- [ ] after", ["after"]);
  });

  it("an empty task item gets no checkbox", () => {
    agree("- [ ]\n- [ ] x", ["x"]);
  });

  it("CRLF content", () => {
    agree("---\r\nstatus: new\r\n---\r\n- [ ] a\r\n- [x] b\r\n", ["a", "b"]);
  });

  it("a body that starts with a thematic break after the frontmatter", () => {
    agree("---\nstatus: new\n---\n---\ntext\n---\n- [ ] a", ["a"]);
  });

  it("a lone CR in the text renders no checkbox", () => {
    expect(boxes(renderLearnMarkdown("a\rb\n- [ ] x"))).toEqual([]);
  });
});

describe("images", () => {
  it.each([
    ["remote", "![logo](https://example.com/a.png)", "https://example.com/a.png"],
    ["relative", "![logo](img/a.png)", "img/a.png"],
    ["absolute path", "![logo](/etc/passwd)", "/etc/passwd"],
    ["data:", "![logo](data:image/png;base64,AAAA)", "data:image/png;base64,AAAA"],
  ])("renders a %s image as text, never as <img", (_name, md, url) => {
    const html = renderLearnMarkdown(md);
    expect(html).not.toContain("<img");
    expect(html).toContain("[image: logo]");
    expect(html).toContain(url);
  });

  it("escapes markup in the alt text and the target", () => {
    const html = renderLearnMarkdown("![a<b>](x\"y)");
    expect(html).not.toMatch(/<b>|<img/);
  });
});

describe("learnPreviewMode", () => {
  it("renders Markdown up to the limit and plain text above it", () => {
    expect(LEARN_PREVIEW_MAX_CHARS).toBe(200_000);
    expect(learnPreviewMode("x".repeat(LEARN_PREVIEW_MAX_CHARS))).toBe("markdown");
    expect(learnPreviewMode("x".repeat(LEARN_PREVIEW_MAX_CHARS + 1))).toBe("plain");
    expect(learnPreviewMode("")).toBe("markdown");
  });
});
