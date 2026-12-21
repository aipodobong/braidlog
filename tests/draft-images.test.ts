import { describe, expect, it } from "vitest";
import {
  appendMarkdownImages,
  classifyDraftImageSrc,
  dragCarriesImages,
  extractDraftImages,
  htmlHasImage,
  imageFilesFromDataTransfer,
  imageNameFromUrl,
  imageUrlsFromUriList,
  isEditableTarget,
  isImageFile,
} from "../web/src/lib/draft-images.js";
import { clearPendingPreview, getPendingPreview, registerPendingPreview } from "../web/src/lib/pending-previews.js";
import { insertBlockText, isImageOnlyMarkdown } from "../web/src/lib/editor.js";

/**
 * 2026-12-21 — "붙여넣으면 바로 그림이 보였으면" helpers.
 *
 * The editor textarea can only show `![name](…)`; these pure helpers find those references so the
 * strip under the editor paints them at once, and they carry the clipboard/drag rules used by the
 * read view. The DOM-driven surfaces are rendered in `qa-image-paste-strip.test.tsx`.
 */
describe("draft image references", () => {
  it("finds every Markdown image in order and splits pending:// jobs", () => {
    const md = [
      "intro",
      "![shot.webp](/api/v1/files/abc.webp)",
      "text",
      "![copy](pending://img-1-2)",
      "![remote](https://example.com/pic.png)",
      "![blocked](data:image/png;base64,AAAA)",
      "![rel](./local.png)",
    ].join("\n");
    const images = extractDraftImages(md);
    expect(images.map((img) => img.kind)).toEqual(["attachment", "pending", "external", "local"]);
    expect(images[1].pendingId).toBe("img-1-2");
    expect(images[0].src).toBe("/api/v1/files/abc.webp");
    expect(new Set(images.map((img) => img.key)).size).toBe(images.length);
  });

  it("classifies targets the way the note renderer does", () => {
    expect(classifyDraftImageSrc("/api/v1/files/x.webp")).toBe("attachment");
    expect(classifyDraftImageSrc("blob:https://braidlog.example/1")).toBe("local");
    expect(classifyDraftImageSrc("pending://job")).toBe("pending");
    expect(classifyDraftImageSrc("https://cdn.example.com/a.jpg")).toBe("external");
    expect(classifyDraftImageSrc("//cdn.example.com/a.jpg")).toBe("blocked");
    expect(classifyDraftImageSrc("javascript:alert(1)")).toBe("blocked");
    expect(classifyDraftImageSrc("data:image/png;base64,AAAA")).toBe("blocked");
    expect(classifyDraftImageSrc("")).toBe("blocked");
  });

  it("returns nothing for drafts without pictures", () => {
    expect(extractDraftImages("")).toEqual([]);
    expect(extractDraftImages("plain text [link](https://example.com)")).toEqual([]);
  });
});

describe("appendMarkdownImages", () => {
  it("adds the picture as its own paragraph at the end of the note", () => {
    expect(appendMarkdownImages("hello", ["![a](/api/v1/files/1.webp)"])).toBe(
      "hello\n\n![a](/api/v1/files/1.webp)",
    );
    expect(appendMarkdownImages("hello\n", ["![a](/api/v1/files/1.webp)"])).toBe(
      "hello\n\n![a](/api/v1/files/1.webp)",
    );
    expect(appendMarkdownImages("hello\n\n", ["![a](/api/v1/files/1.webp)"])).toBe(
      "hello\n\n![a](/api/v1/files/1.webp)",
    );
    expect(appendMarkdownImages("", ["![a](/api/v1/files/1.webp)"])).toBe("![a](/api/v1/files/1.webp)");
  });

  it("keeps the existing body untouched and separates several blocks", () => {
    const body = "# 제목\n\n본문 그대로";
    const out = appendMarkdownImages(body, ["![one](/api/v1/files/1.webp)", "![two](/api/v1/files/2.webp)"]);
    expect(out.startsWith(body)).toBe(true);
    expect(out).toBe(`${body}\n\n![one](/api/v1/files/1.webp)\n\n![two](/api/v1/files/2.webp)`);
    expect(appendMarkdownImages(body, [])).toBe(body);
  });
});

describe("clipboard and drop payloads", () => {
  it("reads image files from items and files without duplicating one", () => {
    const fromItems = { type: "image/png", name: "clip.png" };
    const fromFiles = { type: "image/jpeg", name: "drop.jpg" };
    const textFile = { type: "text/plain", name: "a.txt" };
    const picked = imageFilesFromDataTransfer({
      items: [
        { kind: "file", type: "image/png", getAsFile: () => fromItems },
        { kind: "string", type: "text/plain" },
      ],
      files: [fromItems, fromFiles, textFile],
    });
    expect(picked).toEqual([fromItems, fromFiles]);
  });

  it("de-duplicates the same picture exposed through both items and files as two objects", () => {
    const fromItems = { type: "image/png", name: "shot.png", size: 1200, lastModified: 42 };
    const fromFiles = { type: "image/png", name: "shot.png", size: 1200, lastModified: 42 };
    const picked = imageFilesFromDataTransfer({
      items: [{ kind: "file", type: "image/png", getAsFile: () => fromItems }],
      files: [fromFiles],
    });
    expect(picked).toEqual([fromItems]);
  });

  it("accepts an extension-only image file (some OS drags leave type empty)", () => {
    expect(isImageFile({ type: "", name: "photo.PNG" })).toBe(true);
    expect(isImageFile({ type: "application/octet-stream", name: "photo.webp" })).toBe(true);
    expect(isImageFile({ type: "application/pdf", name: "photo.png" })).toBe(false);
    expect(isImageFile({ type: "text/plain", name: "note.txt" })).toBe(false);
    expect(isImageFile(null)).toBe(false);
  });

  it("finds image URLs in a uri-list and ignores comments and non-images", () => {
    const list = ["# comment", "https://cdn.example.com/a.png?w=800", "https://example.com/page", "https://cdn.example.com/b.JPG", "https://cdn.example.com/a.png?w=800"].join("\r\n");
    expect(imageUrlsFromUriList(list)).toEqual(["https://cdn.example.com/a.png?w=800", "https://cdn.example.com/b.JPG"]);
    expect(imageUrlsFromUriList("")).toEqual([]);
  });

  it("recognises drags that may carry a picture", () => {
    expect(dragCarriesImages(["text/plain", "Files"])).toBe(true);
    expect(dragCarriesImages(["text/html", "text/uri-list"])).toBe(true);
    expect(dragCarriesImages(["text/uri-list"])).toBe(true);
    // Selected text also advertises text/html; it must not light up the picture drop zone.
    expect(dragCarriesImages(["text/plain", "text/html"])).toBe(false);
    expect(dragCarriesImages(["text/plain"])).toBe(false);
    expect(dragCarriesImages(null)).toBe(false);
  });

  it("detects an <img> in a clipboard HTML fragment", () => {
    expect(htmlHasImage('<meta charset="utf-8"><img src="https://example.com/a.png">')).toBe(true);
    expect(htmlHasImage("<p>just text</p>")).toBe(false);
    expect(htmlHasImage("<img alt=x>")).toBe(true);
  });

  it("treats inputs, textareas, selects and contenteditable as editable targets", () => {
    expect(isEditableTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTarget({ tagName: "input" })).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV" })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it("names an image from its URL", () => {
    expect(imageNameFromUrl("https://cdn.example.com/pics/photo%201.jpg?w=800")).toBe("photo 1.jpg");
    expect(imageNameFromUrl("data:image/png;base64,AAAA", "image")).toBe("image");
    expect(imageNameFromUrl("https://cdn.example.com/", "image")).toBe("image");
  });
});

describe("image paragraph placement — never inline inside a word", () => {
  const img = "![shot.png](/api/v1/files/a.png)";

  it("breaks a mid-word paste (`연결|이`) into its own paragraph", () => {
    const result = insertBlockText("연결이", 2, 2, img);
    expect(result.text).toBe("연결\n\n![shot.png](/api/v1/files/a.png)\n\n이");
    expect(result.selStart).toBe(result.text.indexOf(img) + img.length);
    expect(insertBlockText("연결이", 0, 0, img).text).toBe(`${img}\n\n연결이`);
    expect(insertBlockText("연결", 2, 2, img).text).toBe(`연결\n\n${img}`);
  });

  it("keeps or completes exactly one blank line around the block", () => {
    expect(insertBlockText("연결\n\n이", 3, 3, img).text).toBe(`연결\n\n${img}\n\n이`);
    expect(insertBlockText("연결\n이", 3, 3, img).text).toBe(`연결\n\n${img}\n\n이`);
    expect(insertBlockText("연결\n", 3, 3, img).text).toBe(`연결\n\n${img}`);
    expect(insertBlockText("", 0, 0, img).text).toBe(img);
    expect(insertBlockText("a\nb", 2, 2, img).text).toBe(`a\n\n${img}\n\nb`);
  });

  it("places several pasted images as separate paragraphs in the same spot", () => {
    const block = `${img}\n\n![two](/api/v1/files/b.png)`;
    expect(insertBlockText("연결이", 2, 2, block).text).toBe(`연결\n\n${block}\n\n이`);
  });

  it("replaces a selected word with the image paragraph", () => {
    expect(insertBlockText("앞 연결이 뒤", 2, 5, img).text).toBe(`앞 \n\n${img}\n\n 뒤`);
  });

  it("recognises an image-only clip so only that gets block placement", () => {
    expect(isImageOnlyMarkdown(img)).toBe(true);
    expect(isImageOnlyMarkdown(`\n\n${img}\n\n![b](/api/v1/files/b.png)\n`)).toBe(true);
    expect(isImageOnlyMarkdown("![a](pending://job-1)")).toBe(true);
    expect(isImageOnlyMarkdown(`앞 글 ${img}`)).toBe(false);
    expect(isImageOnlyMarkdown("plain text")).toBe(false);
  });
});

describe("pending previews for uploads in flight", () => {
  it("registers, reads and clears a job's preview URL", () => {
    registerPendingPreview("job-a", "blob:one");
    expect(getPendingPreview("job-a")).toBe("blob:one");
    clearPendingPreview("job-a");
    expect(getPendingPreview("job-a")).toBeUndefined();
    // clearing an unknown job is a no-op
    clearPendingPreview("never-registered");
  });

  it("replaces a preview URL and ignores empty values", () => {
    registerPendingPreview("job-b", "blob:old");
    registerPendingPreview("job-b", "blob:new");
    expect(getPendingPreview("job-b")).toBe("blob:new");
    registerPendingPreview("job-b", "");
    expect(getPendingPreview("job-b")).toBe("blob:new");
    clearPendingPreview("job-b");
  });
});
