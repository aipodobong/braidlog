// Batch 5 — the UI and CSP findings (manus-q) as code contracts.
//
// The axe finding and the console errors were observed in a real browser against staging; this
// suite pins the structure that produced them, so the fix cannot be quietly undone:
//   · the search card is a container again, with one focusable door (the title button) instead of
//     a `role="button"` wrapping the edit and drag controls (nested-interactive, serious);
//   · the share modal draws the Remy face from `/avatars/remy.png` with alt text and the 0원 cost,
//     and only a signed-in person asks for the public-post state (the 403 the agent workspace used
//     to log);
//   · Google Fonts is allowed by the policy the Worker sends, and the static `_headers` copy is the
//     same string (the contract suite already compares them character for character).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTENT_SECURITY_POLICY } from "../src/app.js";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("Batch 5 — accessibility and console noise", () => {
  it("the search card container is not an interactive element with focusable children", () => {
    const feed = read("../web/src/components/NoteFeed.tsx");
    const cardStart = feed.indexOf("<article");
    expect(cardStart).toBeGreaterThan(-1);
    const cardEnd = feed.indexOf("</article>", cardStart);
    const card = feed.slice(cardStart, cardEnd);
    const openingTag = card.slice(0, card.indexOf(">"));
    // A role="button" (or tabIndex) on the card made axe report every card as nested-interactive.
    expect(openingTag).not.toContain('role="button"');
    expect(openingTag).not.toContain("tabIndex");
    // The keyboard door is the title button, and it is the same press the card answers to.
    expect(card).toContain("<button");
    // The handler is reached through the card's stable action object (`actionsRef`) so a memoised
    // card still calls the current handler instead of a closure from the render it skipped.
    expect(card).toContain("actions.openDetail(item.id)");
  });

  it("the share modal names Remy, shows the 0원 cost, and does not ask for the post state as an agent", () => {
    const modals = read("../web/src/components/Modals.tsx");
    expect(modals).toContain('src="/avatars/remy.png"');
    expect(modals).toContain('alt={t("seo.remyAlt")}');
    expect(modals).toContain('t("seo.costZero")');
    expect(modals).toContain('t("seo.byRemy")');
    // The public-post call is human-only on the server; an agent workspace must not send it, and
    // the publish button is replaced by a line saying a person's sign-in is needed.
    expect(modals).toContain("if (!shareOpen || !detail?.id || !myName)");
    expect(modals).toContain("{myName ? (");
    expect(modals).toContain('t("share.humanOnly")');
    const korean = read("../web/src/i18n.ts");
    expect(korean).toContain('"seo.costZero": "0원"');
    expect(korean).toContain('"seo.remyAlt": "레미"');
  });

  it("Google Fonts is allowed where the browser connects, and the static policy matches", () => {
    const connect = CONTENT_SECURITY_POLICY.split("; ").find((directive) => directive.startsWith("connect-src"));
    expect(connect).toContain("https://fonts.googleapis.com");
    expect(connect).toContain("https://fonts.gstatic.com");
    const style = CONTENT_SECURITY_POLICY.split("; ").find((directive) => directive.startsWith("style-src"));
    expect(style).toContain("https://fonts.googleapis.com");
    const font = CONTENT_SECURITY_POLICY.split("; ").find((directive) => directive.startsWith("font-src"));
    expect(font).toContain("https://fonts.gstatic.com");
    const headers = read("../web/public/_headers");
    const line = headers.split("\n").find((row) => row.trim().startsWith("Content-Security-Policy:"));
    expect(String(line).trim().replace(/^Content-Security-Policy:\s*/, "")).toBe(CONTENT_SECURITY_POLICY);
  });
});
