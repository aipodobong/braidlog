// @vitest-environment jsdom
// Batch 6 follow-up — the SVG hardening as behaviour, not as source text.
//
// 네온's review found that the first pass only looked at `href`/`src`-style attributes: an
// `fill="url(https://evil.example.com/x)"`, a `filter`/`mask`/`clip-path` reference, a CSS
// comment splitting `@import`, a backslash escape spelling `\75rl(`, an `image-set()` URL or an
// `@font-face` source all survived sanitising and let a note tell a third party it was opened.
// These checks drive the real functions in `web/src/lib/svg-block.tsx` through jsdom, so the
// only thing that can satisfy them is markup that no longer carries an external reference.
import { describe, expect, it } from "vitest";
import { hardenSvgMarkup, sanitizeSvgMarkup } from "../web/src/lib/svg-block";

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40">${body}</svg>`;

/** Every way this file could still reach the network. */
function expectNoExternalReference(markup: string) {
  expect(markup).not.toMatch(/evil\.example\.com/i);
  expect(markup).not.toMatch(/https?:\/\/(?!www\.w3\.org)/i);
  expect(markup).not.toMatch(/@import/i);
  expect(markup).not.toMatch(/image-set/i);
  expect(markup).not.toMatch(/\\/);
}

describe("Batch 6 follow-up — an SVG note cannot phone home", () => {
  it("drops a paint reference to another document (fill/stroke/filter/clip-path/mask/markers/cursor)", () => {
    const cleaned = sanitizeSvgMarkup(
      svg(
        [
          `<rect width="10" height="10" fill="url(https://evil.example.com/fill)" />`,
          `<rect width="10" height="10" stroke="url( 'https://evil.example.com/stroke' )" />`,
          `<rect width="10" height="10" filter="url(https://evil.example.com/filter)" />`,
          `<rect width="10" height="10" clip-path="url(https://evil.example.com/clip)" />`,
          `<rect width="10" height="10" mask="url(https://evil.example.com/mask)" />`,
          `<path d="M0 0L1 1" marker-start="url(https://evil.example.com/ms)" marker-mid="url(https://evil.example.com/mm)" marker-end="url(https://evil.example.com/me)" />`,
          `<rect width="10" height="10" cursor="url(https://evil.example.com/cur), auto" />`,
        ].join(""),
      ),
    );
    expectNoExternalReference(cleaned);
    // The elements survive: a diagram is not thrown away because one attribute was hostile.
    expect(cleaned).toContain("<rect");
  });

  it("keeps a same-document reference and a plain colour, so gradients and fills still draw", () => {
    const cleaned = sanitizeSvgMarkup(
      svg(
        [
          `<defs><linearGradient id="g"><stop offset="0" stop-color="#fff" /></linearGradient></defs>`,
          `<rect width="10" height="10" fill="url(#g)" stroke="#123456" />`,
        ].join(""),
      ),
    );
    expect(cleaned).toContain('fill="url(#g)"');
    expect(cleaned).toContain('stroke="#123456"');
    // A fragment href is the one link the hardening pass allows. (DOMPurify itself drops `<use>`
    // with an href, so the rule is checked on the hardening pass alone.)
    expect(hardenSvgMarkup(svg(`<use xlink:href="#g" />`))).toContain('xlink:href="#g"');
    expect(hardenSvgMarkup(svg(`<use xlink:href="https://evil.example.com/u" />`))).not.toContain("href");
  });

  it("closes the CSS bypasses: comments, backslash escapes, image-set() and @font-face sources", () => {
    const cleaned = sanitizeSvgMarkup(
      svg(
        [
          `<style>`,
          `@im/**/port url("https://evil.example.com/a.css");`,
          `.a { fill: \\75rl(https://evil.example.com/escaped); }`,
          `.b { background: image-set("https://evil.example.com/img.png" 1x); }`,
          `@font-face { font-family: x; src: url(https://evil.example.com/f.woff2) format("woff2"); }`,
          `.c { fill: url(#ok); }`,
          `</style>`,
          `<rect class="a" width="10" height="10" style="fill: \\75rl(https://evil.example.com/inline)" />`,
        ].join(""),
      ),
    );
    expectNoExternalReference(cleaned);
    // A same-document gradient inside a stylesheet is still allowed.
    expect(cleaned).toContain("url(#ok)");
    // The escaped keyword was decoded, then neutralised — not left as inert text.
    expect(cleaned).not.toContain("75rl(");
  });

  it("fails closed without a DOM instead of passing unread markup through", () => {
    // `hardenSvgMarkup` is the only pass that knows which references leave the document; with no
    // `document` it cannot look, so it answers "" and the note renders its source instead.
    const scope = globalThis as unknown as { document?: unknown };
    const realDocument = scope.document;
    try {
      delete scope.document;
      expect(hardenSvgMarkup(svg(`<rect fill="url(#g)" />`))).toBe("");
    } finally {
      scope.document = realDocument;
    }
  });
});
