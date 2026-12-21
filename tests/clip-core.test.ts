// Pure helpers behind the rich clipboard, tested without a DOM.
import { describe, expect, it } from "vitest";
import {
  dataUrlToBlob,
  dropDataImages,
  escapeRegExp,
  imagePlaceholder,
  proxyImageUrl,
  replacePendingToken,
  rewriteExternalImagesToProxy,
  supportsImageSrc,
} from "../web/src/lib/clip/clip-core.js";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("rich clip helpers", () => {
  it("accepts http(s), blob and base64 image sources only", () => {
    expect(supportsImageSrc("https://example.com/a.png")).toBe(true);
    expect(supportsImageSrc("http://example.com/a.jpg")).toBe(true);
    expect(supportsImageSrc("blob:https://braidlog/a")).toBe(true);
    expect(supportsImageSrc(PNG)).toBe(true);
    expect(supportsImageSrc("data:text/html;base64,AAAA")).toBe(false);
    expect(supportsImageSrc("/api/v1/files/abc.png")).toBe(false);
    expect(supportsImageSrc("javascript:alert(1)")).toBe(false);
  });

  it("routes hotlinked images through the Worker proxy and leaves relative ones alone", () => {
    const md = "![a](https://cdn.example.com/a.png)\n\n![b](/api/v1/files/b.png)\n\n![c](data:image/png;base64,AAAA)";
    const out = rewriteExternalImagesToProxy(md);
    expect(out).toContain(`![a](${proxyImageUrl("https://cdn.example.com/a.png")})`);
    expect(out).toContain("![b](/api/v1/files/b.png)");
    expect(out).toContain("![c](data:image/png;base64,AAAA)");
    expect(proxyImageUrl("https://x/y.png?z=1")).toBe(`/api/v1/proxy/image?url=${encodeURIComponent("https://x/y.png?z=1")}`);
  });

  it("collapses unstorable data URIs to their alt text", () => {
    expect(dropDataImages(`before ![photo](${PNG}) after`)).toBe("before photo after");
    expect(dropDataImages(`![ ](${PNG})`)).toBe("image");
    expect(dropDataImages("![keep](https://example.com/a.png)")).toBe("![keep](https://example.com/a.png)");
  });

  it("decodes a data: image URI to a Blob without fetch (CSP keeps data: out of connect-src)", async () => {
    const blob = dataUrlToBlob(PNG);
    expect(blob.type).toBe("image/png");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(Array.from(bytes.slice(0, 4))).toEqual([137, 80, 78, 71]);
    const text = dataUrlToBlob("data:image/svg+xml,%3Csvg%3E%3C/svg%3E");
    expect(text.type).toBe("image/svg+xml");
    expect(() => dataUrlToBlob("not-a-data-url")).toThrow();
  });

  it("replaces only the placeholder it was given", () => {
    const first = imagePlaceholder("job-1", "one", 1, 2);
    const second = imagePlaceholder("job-2", "two", 2, 2);
    const md = `${first}\n\n${second}`;
    const out = replacePendingToken(md, "job-1", "![one](/api/v1/files/1.png)");
    expect(out).toContain("![one](/api/v1/files/1.png)");
    expect(out).toContain("pending://job-2");
    expect(out).not.toContain("pending://job-1");
    expect(escapeRegExp("a.b")).toBe("a\\.b");
  });
});
