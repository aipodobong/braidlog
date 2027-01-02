/**
 * From the repo root, build the web app (cd web && npx vite build), then run
 * node tests/ui/mobile-390-audit.mjs with Playwright and Chromium installed externally.
 * Optional PLAYWRIGHT_MODULE (file URL), BROWSER_EXECUTABLE_PATH and AUDIT_DIST.
 * All requests are intercepted. No running server, account or writes required.
 */
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { existsSync } from "node:fs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const dist = resolve(process.env.AUDIT_DIST || "dist-web");
assert.ok(existsSync(resolve(dist, "index.html")), "Build web first");
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE_PATH });
try {
  for (const width of [360, 390, 412]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true,
      hasTouch: true, deviceScaleFactor: 3, serviceWorkers: "block" });
    await page.addInitScript(() => {
      sessionStorage.setItem("sn2.token", crypto.randomUUID());
      localStorage.setItem("sn2.locale", "ko");
    });
    let note;
    await page.route("**/*", route => {
      const { pathname, origin } = new URL(route.request().url());
      if (origin !== "http://localhost") return route.abort();
      if (pathname.startsWith("/api/")) {
        const json = pathname === "/api/v1/pages/a" ? note
          : pathname.endsWith("/auth/me") ? { role: "admin", username: "audit" }
          : { ok: true, items: pathname.endsWith("/query") ? [note] : [], paths: [],
              tags: [], actors: [], total: 1, avatars: {}, notes: 1 };
        return route.fulfill({ json });
      }
      const path = resolve(dist, pathname === "/memo/a" ? "index.html" : "." + pathname);
      return path.startsWith(dist + sep) && existsSync(path) ? route.fulfill({ path }) : route.abort();
    });
    let baseline;
    for (const state of ["public", "private", "unknown"]) {
      const photo = state === "unknown";
      note = { id: "a", version: 1, title: photo ? "![](/logo.png)" : "Sample", last_actor: "audit", folder: "",
        updated_at: new Date().toISOString(), status: "normal", pinned: false, tags_json: "[]",
        content_md: photo ? "![](/logo.png)" : "# Sample\n\n" + "long text ".repeat(3000),
        shared: photo ? null : state === "public", share_state: state };
      await page.goto("http://localhost/memo/a");
      const share = page.locator(`button[data-share-state="${state}"]`);
      await share.waitFor({ timeout: 10000 });
      await page.waitForFunction(() => !document.querySelector('[data-toolbar-primary="copy"]')?.disabled);
      if (photo) assert.equal(await page.locator("[data-detail-title]").innerText(), "사진 메모");
      await page.evaluate(() => document.fonts.ready);
      await share.evaluate(async btn => {
        const motions = document.getAnimations().filter(a =>
          a.effect?.target?.contains(btn) && a.effect.getTiming().iterations !== Infinity);
        await Promise.allSettled(motions.map(a => a.finished));
      });
      const buttons = share.locator("..").locator("button");
      const { rects, scroll, row, color, glyph, label } = await share.evaluate(btn => {
        const parent = btn.parentElement;
        const rects = [...parent.querySelectorAll("button")].map(b => {
          const { x, y, width, height } = b.getBoundingClientRect();
          return { x, y, width, height };
        });
        const probe = document.createElement("span");
        probe.style.color = btn.dataset.shareState === "public" ? "var(--success-text)" : "var(--muted)";
        parent.append(probe);
        const color = getComputedStyle(probe).color === getComputedStyle(btn.querySelector("svg")).color;
        probe.remove();
        return { rects, scroll: Math.max(parent.scrollWidth - parent.clientWidth,
          document.documentElement.scrollWidth - innerWidth), row: parent.clientWidth,
          color, glyph: btn.textContent, label: btn.ariaLabel };
      });
      assert.equal(rects.length, 9);
      assert.ok(row >= 36 * 9 && scroll === 0, JSON.stringify({ width, row, scroll, rects }));
      assert.equal(color, true);
      assert.equal(glyph, photo ? "?" : "");
      assert.equal(label, photo ? "공유 상태 미확인 · 공유 설정" : state === "public" ? "공유 링크 공개 중 · 공유" : "공유");
      for (const [i, r] of rects.entries()) {
        assert.ok(r.width === 36 && r.height === 36 && r.y === rects[0].y && r.x >= 0 && r.x + 36 <= width, JSON.stringify({ width, row, rects }));
        if (i) {
          assert.ok(r.x >= rects[i - 1].x + 36);
          await page.keyboard.press("Tab");
        } else await buttons.first().focus();
        assert.ok(await buttons.nth(i).evaluate(b => b === document.activeElement && !!b.ariaLabel));
      }
      baseline ??= rects;
      assert.deepEqual(rects, baseline);
      console.log(width, state, "PASS", row - 9 * 36, "px free");
    }
    await page.close();
  }
} finally {
  await browser.close();
}
