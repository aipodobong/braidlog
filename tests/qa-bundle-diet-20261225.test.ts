// 2026-12-25 — the remaining roadmap backlogs, pinned as source/contract checks:
//   · first-screen bundle diet: ja/zh/es locale chunks + lazy voice-memo modals;
//   · sidebar numbers wait for a fresh answer (no cached-count flicker) + search chip pending;
//   · attach button optimistic while /health answers;
//   · background resume (visibilitychange / pageshow) revalidation;
//   · work badge in the note pane, stats-token caption, privacy retention copy.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTranslator, loadLocale } from "../web/src/i18n.js";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");
const I18N_ALL = ["i18n.ts", "i18n.ja.ts", "i18n.zh.ts", "i18n.es.ts"]
  .map((file) => read(`../web/src/${file}`))
  .join("\n");

describe("first-screen bundle diet (2026-12-25)", () => {
  it("keeps only en + ko in i18n.ts and loads ja/zh/es as lazy locale chunks", async () => {
    const main = read("../web/src/i18n.ts");
    expect(main).toContain("const EN = {");
    expect(main).toContain("const KO");
    // The three other tables moved out of the entry file.
    expect(main).not.toContain("const JA:");
    expect(main).not.toContain("const ZH:");
    expect(main).not.toContain("const ES:");
    expect(main).toContain('import("./i18n.ja")');
    expect(main).toContain('import("./i18n.zh")');
    expect(main).toContain('import("./i18n.es")');
    for (const file of ["i18n.ja.ts", "i18n.zh.ts", "i18n.es.ts"]) {
      expect(read(`../web/src/${file}`)).toContain("import type { LocaleTable }");
    }
    // Every key still exists in all 5 locales (en+ko in i18n.ts, three in their chunks).
    for (const key of ["work.doing", "work.done", "work.expired", "work.label", "stats.tokenNote"]) {
      expect(I18N_ALL.split(`"${key}"`).length - 1, key).toBe(5);
    }
    // The lazy tables resolve and produce real translations (not the English fallback).
    await loadLocale("ja");
    await loadLocale("zh");
    await loadLocale("es");
    const en = createTranslator("en");
    for (const locale of ["ko", "ja", "zh", "es"] as const) {
      const tr = createTranslator(locale);
      expect(tr("work.doing").length).toBeGreaterThan(0);
      expect(tr("work.doing")).not.toBe(en("work.doing"));
    }
  });

  it("renders the voice-memo modals as lazy chunks behind Suspense, not as eager imports", () => {
    const app = read("../web/src/App.tsx");
    expect(app).toMatch(/const SpeechMemoModal = lazy\(\(\) =>\s*\n?\s*import\("\.\/components\/SpeechMemoModal"\)/);
    expect(app).toMatch(/const VoiceMemoModal = lazy\(\(\) =>\s*\n?\s*import\("\.\/components\/VoiceMemoModal"\)/);
    expect(app).not.toMatch(/^import \{ (SpeechMemoModal|VoiceMemoModal) \}/m);
    expect(app).toContain("<Suspense fallback={null}>");
  });
});

describe("sidebar numbers wait for a fresh answer (2026-12-23 gate P2)", () => {
  const ws = read("../web/src/hooks/useWorkspace.ts") + read("../web/src/hooks/workspace/useWorkspaceState.ts");

  it("does not seed summary / workspaceTotal from the boot cache and does not paint cached summary", () => {
    expect(ws).not.toContain("useState<WorkspaceSummary | null>(() => boot.summary)");
    expect(ws).not.toContain("useState(() => boot.summary !== null)");
    expect(ws).toContain("useState<WorkspaceSummary | null>(null)");
    expect(ws).toContain("const [summaryLoaded, setSummaryLoaded] = useState(false)");
    expect(ws).not.toContain("useState<number | null>(() => boot.feed?.total ?? null)");
    // loadSummary revalidates with If-None-Match; a 304 paints the confirmed snapshot.
    expect(ws).toContain('if (res.status === 304) {');
    expect(ws).toContain('headers["If-None-Match"] = snapshot.etag');
  });

  it("paints cached folders/tags only on a confirmed 304, not before the response", () => {
    // No unconditional pre-fetch paint of the cached tag list / folder counts.
    expect(ws).not.toContain("setGlobalTags((snapshot.body.items ?? []).filter((row) => row && typeof row.tag === \"string\"));\n    }");
    // The local first-40 tag derivation (which painted 125 instead of 139) is gone.
    expect(ws).not.toContain("for (const tag of tagsOf(item)) counts.set(tag, (counts.get(tag) ?? 0) + 1);");
  });

  it("marks a search/filter view pending until its own answer settles (chip flicker 75건)", () => {
    expect(ws).toContain("const [listSettledKey, setListSettledKey] = useState<string | null>(null);");
    expect(ws).toContain("const listPending = listSettledKey !== currentViewKey;");
    expect(read("../web/src/components/NoteFeed.tsx")).toContain("listLoading || listPending");
    expect(read("../web/src/App.tsx")).toContain("listPending={listPending}");
  });
});

describe("smaller 2026-12-23 gate items", () => {
  it("the attach button is optimistic while /health answers", () => {
    const ws = read("../web/src/hooks/workspace/useWorkspaceState.ts");
    expect(ws).toContain("const [blobEnabled, setBlobEnabled] = useState(true);");
  });

  it("revalidates the list and the chrome when the page returns to the foreground", () => {
    const ws = read("../web/src/hooks/workspace/useNoteDetail.ts");
    expect(ws).toContain('document.addEventListener("visibilitychange", onResume)');
    expect(ws).toContain('window.addEventListener("pageshow", onPageShow)');
    expect(ws).toContain("if (event.persisted) onResume();");
    expect(ws).toContain("lastResumeRefreshRef");
  });

  it("shows the per-note work marker as a badge in the note pane", () => {
    const detail = read("../web/src/components/NoteDetail.tsx");
    expect(detail).toContain('data-sn2="work-badge"');
    expect(detail).toContain('t("work.label")');
    expect(detail).toContain('detail.work.state === "doing" ? "work.doing" : "work.done"');
    expect(detail).toContain('detail.work.expired ? ` (${t("work.expired")})` : ""');
  });

  it("the FAB trigger only points aria-controls at the menu while the menu is in the DOM", () => {
    expect(read("../web/src/components/FabMenu.tsx")).toContain("aria-controls={open ? menuId : undefined}");
  });

  it("explains that the stats table counts every token/client (15 rows vs 5 note-author agents)", () => {
    expect(read("../web/src/components/StatsView.tsx")).toContain('t("stats.tokenNote")');
  });

  it("the privacy policy states retention (trash stays until purge; telemetry kept for cost)", () => {
    const legal = read("../src/app/routes/legal.ts");
    expect(legal).toContain("<h2>5. 보관 기간</h2>");
    expect(legal).toContain("휴지통으로 옮긴 메모는 복원을 위해 자동으로 지워지지 않으며");
    expect(legal).toContain("<h2>5. Retention</h2>");
    expect(legal).toContain("daily write-budget rows");
  });
});
