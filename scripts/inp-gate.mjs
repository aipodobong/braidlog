#!/usr/bin/env node
/**
 * The INP gate (`npm run inp:gate`) — the one number Batch 8 could not measure without a browser.
 *
 * It boots the built server with a corpus, opens it in Chromium at 390×844 with CPU throttled 4×
 * (the gate's own conditions), and reads **Event Timing** entries for the three interactions a
 * phone actually waits on: open a note, come back to the list, type one character into search.
 *
 * The budget is the Phase 2 gate: INP p95 < 200 ms. A machine without a browser is not a pass:
 * the script exits 1 with `browser_missing` so a CI job cannot claim the gate while skipping it.
 */
import { startServer, BUDGETS, PERF_CORPUS, ADMIN_TOKEN } from "./gate-lib.mjs";

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.error("browser_missing: `npm i -D playwright && npx playwright install chromium`");
  process.exit(1);
}

const percentile = (values, p) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};

// A build machine may already carry a Chromium that is not the exact revision this Playwright
// expects (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` setups): use it when the path is given.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

const server = await startServer({ seed: PERF_CORPUS });
const browser = await chromium.launch({ args: ["--no-sandbox"], ...(executablePath ? { executablePath } : {}) });
const samples = [];
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: "ko-KR",
  });
  await context.addInitScript((token) => {
    window.localStorage.setItem("sn2.token", token);
    // A deterministic theme keeps a first-paint style recalculation out of the samples.
    window.localStorage.setItem("sn2.theme", "light");
  }, ADMIN_TOKEN);

  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

  const load = async () => {
    await page.goto(server.base, { waitUntil: "load" });
    await page.waitForSelector("article", { timeout: 20_000 });
    await page.evaluate(() => {
      window.__eventTiming = [];
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            window.__eventTiming.push({ name: entry.name, duration: entry.duration, interactionId: entry.interactionId ?? 0 });
          }
        }).observe({ type: "event", durationThreshold: 16, buffered: true });
      } catch {
        // A browser without Event Timing: the samples stay empty and the gate reports it.
      }
    });
  };

  const drain = async () => {
    const entries = await page.evaluate(() => {
      const out = window.__eventTiming ?? [];
      window.__eventTiming = [];
      return out;
    });
    // Only real interactions count: a keyboard event delivered to nothing has no interaction id.
    const durations = entries.filter((entry) => entry.interactionId > 0).map((entry) => entry.duration);
    if (durations.length > 0) samples.push(Math.max(...durations));
    return durations;
  };

  const rounds = 3;
  for (let round = 0; round < rounds; round += 1) {
    // 1 — open a note.
    await load();
    await page.locator("article").first().click();
    await page.waitForSelector("h1", { timeout: 10_000 });
    await page.waitForTimeout(600);
    const open = await drain();

    // 2 — back to the list.
    await page.getByRole("button", { name: /뒤로|back/i }).first().click();
    await page.waitForSelector("article", { timeout: 10_000 });
    await page.waitForTimeout(600);
    const back = await drain();

    // 3 — one search keystroke.
    const search = page.locator('input[type="search"], input[placeholder]').first();
    await search.click();
    await search.type("노", { delay: 30 });
    await page.waitForTimeout(600);
    const typed = await drain();

    console.log(
      `round ${round + 1}: open ${open.length ? Math.max(...open).toFixed(0) : "–"} ms · back ${
        back.length ? Math.max(...back).toFixed(0) : "–"
      } ms · search ${typed.length ? Math.max(...typed).toFixed(0) : "–"} ms`,
    );
  }

  if (samples.length === 0) {
    console.error("no_interaction_samples: the browser answered no Event Timing entries");
    process.exit(1);
  }
  const p95 = Math.round(percentile(samples, 95));
  const max = Math.round(Math.max(...samples));
  const ok = p95 <= BUDGETS.inpP95Ms;
  console.log(`\nINP p95 ${p95} ms (max ${max} ms, ${samples.length} interactions, 390×844, CPU 4×) — budget ${BUDGETS.inpP95Ms} ms`);
  console.log(ok ? "PASS  inp" : "FAIL  inp");
  process.exit(ok ? 0 : 1);
} finally {
  await browser.close();
  await server.stop();
}
