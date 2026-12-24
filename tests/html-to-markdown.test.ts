// @vitest-environment jsdom
// The rich-clip converter is DOM-bound (DOMPurify + turndown), so it runs here in jsdom
// instead of the Node environment the rest of the suite uses.
import { describe, expect, it } from "vitest";
import { convertHtmlToMarkdown } from "../web/src/lib/clip/html-to-markdown.js";
import { wrapHtmlAsSandboxBlock } from "../web/src/lib/html-sandbox-core.js";

describe("html-to-markdown", () => {
  it("turns a copied article into Markdown and keeps image sources in order", async () => {
    const html = `
      <h2>Paste test</h2>
      <p>Some <strong>bold</strong> text with <a href="https://example.com/x">a link</a>.</p>
      <ul><li>one</li><li>two</li></ul>
      <pre><code class="language-ts">const x = 1;</code></pre>
      <img src="https://cdn.example.com/a.png" alt="first" data-src="https://cdn.example.com/lazy.png">
      <script>alert(1)</script>
    `;
    const { markdown, imageSources } = await convertHtmlToMarkdown(html);
    expect(markdown).toContain("## Paste test");
    expect(markdown).toContain("**bold**");
    expect(markdown).toContain("[a link](https://example.com/x)");
    expect(markdown).toContain("-   one");
    expect(markdown).toContain("```ts");
    expect(markdown).toContain("![first](https://cdn.example.com/a.png)");
    expect(markdown).not.toContain("alert(1)");
    expect(imageSources).toEqual(["https://cdn.example.com/a.png"]);
  });

  it("strips javascript: links and inline styles instead of carrying them into the note", async () => {
    const { markdown } = await convertHtmlToMarkdown(
      '<p style="color:red">safe <a href="javascript:alert(1)">bad</a></p>',
    );
    expect(markdown).toContain("safe");
    expect(markdown).not.toContain("javascript:");
  });

  it("wraps dropped HTML files in a fenced html sandbox block without backtick collisions", () => {
    expect(wrapHtmlAsSandboxBlock("<div>Hello</div>")).toBe("```html\n<div>Hello</div>\n```");
    expect(wrapHtmlAsSandboxBlock("\uFEFF<pre>```js\n1\n```</pre>")).toBe(
      "````html\n<pre>```js\n1\n```</pre>\n````",
    );
    expect(wrapHtmlAsSandboxBlock("   ")).toBe("");
  });
describe("html-to-markdown — Google clipboard image shapes", () => {
  it("normalises a protocol-relative <img src> to https instead of dropping it", async () => {
    const { markdown, imageSources } = await convertHtmlToMarkdown(
      '<img src="//encrypted-tbn0.gstatic.com/images?q=tbn:abc&amp;s=10" alt="cat">',
    );
    expect(imageSources).toEqual(["https://encrypted-tbn0.gstatic.com/images?q=tbn:abc&s=10"]);
    expect(markdown).toContain("![cat](https://encrypted-tbn0.gstatic.com/images?q=tbn:abc&s=10)");
  });

  it("falls back to the widest srcset candidate and flattens a multi-line alt", async () => {
    const { markdown, imageSources } = await convertHtmlToMarkdown(
      '<img srcset="https://cdn.example.com/s.jpg 300w, https://cdn.example.com/l.jpg 1200w" alt="long\n  alt text">',
    );
    expect(imageSources).toEqual(["https://cdn.example.com/l.jpg"]);
    expect(markdown).toContain("![long alt text](https://cdn.example.com/l.jpg)");
  });

  it("drops a root-relative src it cannot resolve but keeps the data: thumbnail", async () => {
    const src = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
    const rootRelative = await convertHtmlToMarkdown('<img src="/images/local.jpg" alt="local">');
    expect(rootRelative.imageSources).toEqual([]);
    const dataUri = await convertHtmlToMarkdown(`<img src="${src}" alt="thumb">`);
    expect(dataUri.imageSources).toEqual([src]);
    expect(dataUri.markdown).toContain(`![thumb](${src})`);
  });
});
});
