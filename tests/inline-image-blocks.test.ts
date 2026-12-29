import { describe, expect, it } from "vitest";
import {
  blocksHaveImages,
  isExternalImageSrc,
  isRenderableImageSrc,
  joinBlocks,
  locateCaret,
  parseBlocks,
  removeImageBlock,
  replaceImageCaption,
  replaceImageRaw,
  replaceImageSrc,
  replaceTextBlock,
} from "../web/src/lib/inline-image-blocks.js";

/**
 * 2026-12-29 — the block model behind the inline-image editor.
 *
 * The edit screen now paints a standalone `![alt](url)` line as a real picture card in place.
 * These pure rules guarantee the one thing that must never regress: what is saved is exactly the
 * Markdown the writer had (round trip), code blocks never get shredded into pictures, and an
 * unsafe target never becomes a card.
 */

const IMG = "/api/v1/files/ad37308d-6284-4403-99f8-4ca1429bf7f2-diagram.jpg";

describe("parseBlocks / joinBlocks — lossless round trip", () => {
  const samples: Array<[string, string]> = [
    ["empty body", ""],
    ["plain text", "그냥 평범한 메모입니다.\n\n두 번째 문단."],
    ["paragraph, image, paragraph", `# 제목\n\n![구성도](${IMG})\n\n아래 설명.\n`],
    ["leading blank lines before the image", `\n\n![구성도](${IMG})\ntext`],
    ["image at the very start", `![구성도](${IMG})\n\ntext`],
    ["image at the very end", `text\n\n![구성도](${IMG})`],
    ["image on its own with no newline", `![구성도](${IMG})`],
    ["back-to-back images", `![하나](${IMG})\n![둘](${IMG})`],
    ["back-to-back images with blank lines", `![하나](${IMG})\n\n![둘](${IMG})\n\nend`],
    ["single newlines around image", `text\n![구성도](${IMG})\ntext2`],
    ["trailing newlines after text", `text\n\n\n`],
    ["CRLF body", `text\r\n\r\n![구성도](${IMG})\r\n\r\noutro\r\n`],
    ["image between two images and text", `a\n\n![1](${IMG})\n\nb\n\n![2](${IMG})\n\nc`],
  ];

  for (const [name, body] of samples) {
    it(`keeps the body byte-for-byte: ${name}`, () => {
      const blocks = parseBlocks(body);
      expect(joinBlocks(blocks)).toBe(body);
    });
  }

  it("splits text and image lines so the picture sits where the line sits", () => {
    const blocks = parseBlocks(`intro\n\n![구성도](${IMG})\n\noutro`);
    expect(blocks.map((b) => b.type)).toEqual(["text", "image", "text"]);
    const img = blocks[1];
    expect(img.type).toBe("image");
    if (img.type === "image") {
      expect(img.alt).toBe("구성도");
      expect(img.src).toBe(IMG);
      expect(img.raw).toBe(`![구성도](${IMG})`);
      expect(img.before).toBe("\n\n");
      expect(img.after).toBe("\n\n");
      // The blank lines around the picture belong to the card, not to the textareas.
      expect(blocks[0].type === "text" && blocks[0].text).toBe("intro");
      expect(blocks[2].type === "text" && blocks[2].text).toBe("outro");
    }
  });

  it("keeps a plain note as one text block (no image overhead)", () => {
    const blocks = parseBlocks("plain body");
    expect(blocks).toHaveLength(1);
    expect(blocksHaveImages(blocks)).toBe(false);
  });

  it("never splits an image line inside a fenced code block", () => {
    const body = "```md\n![예시](/api/v1/files/example.png)\n```\n\n![진짜](" + IMG + ")";
    const blocks = parseBlocks(body);
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(1);
    expect(blocks.map((b) => b.type)).toEqual(["text", "image"]);
    expect(joinBlocks(blocks)).toBe(body);
    const first = blocks[0];
    expect(first.type === "text" && first.text.includes("![예시]")).toBe(true);
  });

  it("keeps a tilde fence closed properly before a real image", () => {
    const body = "~~~\n![in fence](" + IMG + ")\n~~~\n![out](" + IMG + ")";
    const blocks = parseBlocks(body);
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(1);
    expect(joinBlocks(blocks)).toBe(body);
  });

  it("does not split an image placed inside a sentence", () => {
    const body = `그림 ![inline](${IMG}) 그리고 글`;
    const blocks = parseBlocks(body);
    expect(blocksHaveImages(blocks)).toBe(false);
    expect(joinBlocks(blocks)).toBe(body);
  });
});

describe("which image lines become cards", () => {
  it("accepts same-origin attachment paths and http(s) URLs", () => {
    expect(isRenderableImageSrc(IMG)).toBe(true);
    expect(isRenderableImageSrc("https://cdn.example.com/pic.png")).toBe(true);
    expect(isRenderableImageSrc("/logo.png")).toBe(true);
  });

  it("refuses javascript:, data: and protocol-relative targets", () => {
    expect(isRenderableImageSrc("javascript:alert(1)")).toBe(false);
    expect(isRenderableImageSrc("data:image/png;base64,AAAA")).toBe(false);
    expect(isRenderableImageSrc("//evil.example/x.png")).toBe(false);
  });

  it("does not turn an unsafe image line into a card — it stays plain text", () => {
    for (const src of ["javascript:alert(1)", "data:image/png;base64,AAAA"]) {
      const body = `before\n\n![x](${src})\n\nafter`;
      const blocks = parseBlocks(body);
      expect(blocksHaveImages(blocks)).toBe(false);
      expect(joinBlocks(blocks)).toBe(body);
    }
  });

  it("treats a previewable document as text, not a picture", () => {
    const body = `![보고서](/api/v1/files/report.pdf)`;
    const blocks = parseBlocks(body);
    expect(blocksHaveImages(blocks)).toBe(false);
    expect(joinBlocks(blocks)).toBe(body);
  });

  it("flags a third-party picture as external, but not a same-origin attachment", () => {
    expect(isExternalImageSrc("https://cdn.example.com/pic.png", "https://app.example.com")).toBe(true);
    expect(isExternalImageSrc("https://app.example.com/api/v1/files/x.png", "https://app.example.com")).toBe(false);
    expect(isExternalImageSrc(IMG, "https://app.example.com")).toBe(false);
    expect(isExternalImageSrc("//evil.example/x.png", "https://app.example.com")).toBe(true);
  });
});

describe("editing blocks", () => {
  const body = `intro\n\n![구성도](${IMG})\n\noutro`;

  it("removing the image rejoins the paragraphs with one blank line", () => {
    const blocks = parseBlocks(body);
    const removed = removeImageBlock(blocks, 1);
    expect(joinBlocks(removed)).toBe("intro\n\noutro");
  });

  it("removing a wedged image (single newlines) rejoins with a single newline", () => {
    const wedged = `text\n![구성도](${IMG})\ntext2`;
    const blocks = parseBlocks(wedged);
    expect(joinBlocks(removeImageBlock(blocks, 1))).toBe("text\ntext2");
  });

  it("removing the only image leaves an empty body", () => {
    const blocks = parseBlocks(`![구성도](${IMG})`);
    expect(joinBlocks(removeImageBlock(blocks, 0))).toBe("");
  });

  it("removing an image at the end drops the trailing blank lines", () => {
    const blocks = parseBlocks(`text\n\n![구성도](${IMG})`);
    expect(joinBlocks(removeImageBlock(blocks, 1))).toBe("text");
  });

  it("editing a caption rewrites only the alt text and keeps the URL", () => {
    const blocks = parseBlocks(body);
    const next = replaceImageCaption(blocks, 1, "새 구성도");
    expect(joinBlocks(next)).toBe(`intro\n\n![새 구성도](${IMG})\n\noutro`);
  });

  it("strips brackets and newlines from a caption so the Markdown stays valid", () => {
    const blocks = parseBlocks(body);
    const next = replaceImageCaption(blocks, 1, "a]b\nc");
    expect(joinBlocks(next)).toBe(`intro\n\n![abc](${IMG})\n\noutro`);
    expect(parseBlocks(joinBlocks(next)).filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("replacing a picture swaps the URL and keeps the caption", () => {
    const blocks = parseBlocks(body);
    const next = replaceImageSrc(blocks, 1, "/api/v1/files/new.webp");
    expect(joinBlocks(next)).toBe("intro\n\n![구성도](/api/v1/files/new.webp)\n\noutro");
  });

  it("raw-source editing writes the exact line back", () => {
    const blocks = parseBlocks(body);
    const next = replaceImageRaw(blocks, 1, "![바뀐 캡션](https://cdn.example.com/a.png)");
    expect(joinBlocks(next)).toBe("intro\n\n![바뀐 캡션](https://cdn.example.com/a.png)\n\noutro");
    const reparsed = parseBlocks(joinBlocks(next));
    const img = reparsed.find((b) => b.type === "image");
    expect(img && img.type === "image" && img.src).toBe("https://cdn.example.com/a.png");
  });

  it("editing a text chunk changes only that chunk of the body", () => {
    const blocks = parseBlocks(body);
    const next = replaceTextBlock(blocks, 2, "바뀐 outro");
    expect(joinBlocks(next)).toBe(`intro\n\n![구성도](${IMG})\n\n바뀐 outro`);
  });
});

describe("locateCaret — whole-body offset to the textarea that holds it", () => {
  const body = `intro\n\n![구성도](${IMG})\n\noutro`;
  const blocks = parseBlocks(body);

  it("maps an offset inside a text block to its local caret", () => {
    expect(locateCaret(blocks, 2)).toEqual({ blockIndex: 0, local: 2 });
    const start = body.indexOf("outro");
    expect(locateCaret(blocks, start + 3)).toEqual({ blockIndex: 2, local: 3 });
  });

  it("maps an offset on the image line to the end of the text before it", () => {
    expect(locateCaret(blocks, body.indexOf("!["))).toEqual({ blockIndex: 0, local: 5 });
  });

  it("maps an offset at the very start of the following text block exactly", () => {
    const start = body.indexOf("outro");
    expect(locateCaret(blocks, start)).toEqual({ blockIndex: 2, local: 0 });
  });

  it("returns null when there is no text block at all", () => {
    const onlyImage = parseBlocks(`![구성도](${IMG})`);
    expect(locateCaret(onlyImage, 0)).toBeNull();
  });
});
