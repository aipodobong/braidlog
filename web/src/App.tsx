import {
  ArrowLeft,
  BarChart3,
  Bot,
  Copy,
  Download,
  Globe,
  LayoutGrid,
  List,
  Menu,
  Palette,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createTranslator, type Locale } from "./i18n";
import { MarkdownView } from "./lib/markdown";

const THEMES = [
  { id: "default", label: "기본 (Default)" },
  { id: "midnight-indigo", label: "미드나잇 인디고" },
  { id: "forest-sage", label: "포레스트 세이지" },
  { id: "warm-sepia", label: "웜 세피아" },
  { id: "nordic-snow", label: "노르딕 스노우" },
  { id: "rose-quartz", label: "로즈 쿼츠" },
  { id: "aurora-nordic", label: "오로라 노르딕" },
] as const;

interface MemoSummary {
  id: string;
  title: string;
  summary_l0: string;
  tags_json: string;
  version: number;
  last_actor: string;
  updated_at: string;
}

interface MemoDetail {
  id: string;
  title: string;
  content_md: string;
  version: number;
  last_actor: string;
  updated_at: string;
}

export function App() {
  const [locale, setLocale] = useState<Locale>(() => (localStorage.getItem("sn2.locale") as Locale) || "ko");
  const t = createTranslator(locale);

  const [theme, setTheme] = useState<string>(() => localStorage.getItem("sn2.theme") || "midnight-indigo");
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);

  const [token, setToken] = useState<string>(() => localStorage.getItem("sn2.token") || "");
  const [viewMode, setViewMode] = useState<"list" | "gallery">(
    () => (localStorage.getItem("sn2.view") as "list" | "gallery") || "list",
  );

  const [items, setItems] = useState<MemoSummary[]>([]);
  const [search, setSearch] = useState("");
  const [searchMode, setSearchMode] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoDetail | null>(null);
  const [draft, setDraft] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    return [p.get("title"), p.get("text"), p.get("url")].filter(Boolean).join("\n");
  });
  const [submitting, setSubmitting] = useState(false);

  // Mobile drawer swipe state (zero flash on close)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const swipeRef = useRef<{ x: number; y: number; active: boolean | null }>({ x: 0, y: 0, active: null });
  const detailReqRef = useRef(0);
  const drawerTimerRef = useRef<number | null>(null);

  // Outline resizer on desktop
  const [outlineWidth, setOutlineWidth] = useState<number>(() => Number(localStorage.getItem("sn2.outlineW")) || 240);
  const mainRef = useRef<HTMLElement>(null);

  // AI Insight, Wikilink preview, Delete confirm, Stats & Import modals
  const [insightMd, setInsightMd] = useState("");
  const [insightLoading, setInsightLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [wikiPreview, setWikiPreview] = useState<{ title: string; summary: string } | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsRows, setStatsRows] = useState<Array<{ agent_id: string; calls: number; res_bytes: number }>>([]);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("sn2.theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("sn2.locale", locale);
  }, [locale]);

  const authHeaders = () => ({
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "Content-Type": "application/json",
  });

  const loadList = async (q = search) => {
    const res = await fetch(`/api/v1/query?q=${encodeURIComponent(q)}&limit=40`, { headers: authHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    setItems(data.items ?? []);
    setSearchMode(data.mode ?? "");
  };

  useEffect(() => {
    if (!token) {
      fetch("/api/v1/health")
        .then((r) => (r.ok ? r.json() : null))
        .then((h: { read_only_demo?: boolean } | null) => {
          if (h?.read_only_demo) setToken("demo-public-readonly");
        })
        .catch(() => {});
      return;
    }
    void loadList("");
  }, [token]);

  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    if (selectedId) {
      el.scrollTop = 0;
      return;
    }
    const saved = Number(sessionStorage.getItem("sn2.scrollTop") || 0);
    if (saved <= 0) return;

    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    el.addEventListener("wheel", cancel, { passive: true, once: true });
    el.addEventListener("touchstart", cancel, { passive: true, once: true });

    const restore = () => {
      if (!cancelled && mainRef.current) mainRef.current.scrollTop = saved;
    };
    const raf = requestAnimationFrame(restore);
    const t1 = window.setTimeout(restore, 50);
    const t2 = window.setTimeout(restore, 140);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      el.removeEventListener("wheel", cancel);
      el.removeEventListener("touchstart", cancel);
    };
  }, [selectedId, items.length]);

  useEffect(() => {
    const onPopState = () => {
      const m = window.location.pathname.match(/^\/memo\/([^/]+)$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        setSelectedId(id);
        fetch(`/api/v1/pages/${id}`, { headers: authHeaders() })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => { if (d) setDetail(d); })
          .catch(() => {});
      } else {
        setSelectedId(null);
        setDetail(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    if (token) onPopState();
    return () => window.removeEventListener("popstate", onPopState);
  }, [token]);

  const openDetail = async (id: string) => {
    if (mainRef.current && !selectedId) {
      sessionStorage.setItem("sn2.scrollTop", String(Math.round(mainRef.current.scrollTop)));
    }
    if (window.location.pathname !== `/memo/${encodeURIComponent(id)}`) {
      window.history.pushState({ memoId: id }, "", `/memo/${encodeURIComponent(id)}`);
    }
    const reqId = ++detailReqRef.current;
    setSelectedId(id);
    setInsightMd("");
    const res = await fetch(`/api/v1/pages/${id}`, { headers: authHeaders() });
    if (res.ok && detailReqRef.current === reqId) setDetail(await res.json());
  };

  const closeDetail = () => {
    detailReqRef.current++;
    if (window.history.state?.memoId) {
      window.history.back();
    } else {
      window.history.replaceState(null, "", "/");
      setSelectedId(null);
      setDetail(null);
    }
  };

  const handleCreate = async () => {
    if (submitting || !draft.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/ingest", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ content: draft }),
      });
      if (res.ok) {
        setDraft("");
        await loadList(search);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!detail) return;
    const res = await fetch(`/api/v1/pages/${detail.id}`, { method: "DELETE", headers: authHeaders() });
    if (res.ok) {
      setDeleteOpen(false);
      closeDetail();
      await loadList(search);
    }
  };

  const handleInsight = async () => {
    if (!detail || insightLoading) return;
    setInsightLoading(true);
    try {
      const res = await fetch("/api/v1/app/insights", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ content: detail.content_md }),
      });
      if (res.ok) {
        const j = await res.json();
        setInsightMd(j.summary || "");
      }
    } finally {
      setInsightLoading(false);
    }
  };

  const handleWikiClick = async (title: string) => {
    const res = await fetch(`/api/v1/query?q=${encodeURIComponent(title)}&limit=1`, { headers: authHeaders() });
    if (!res.ok) return;
    const j = await res.json();
    const hit = j.items?.[0];
    setWikiPreview({
      title,
      summary: hit ? hit.summary_l0 : "No matching note yet.",
    });
  };

  const handleImportFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files: Array<{ path: string; content: string }> = [];
    for (const f of Array.from(fileList)) {
      if (f.name.endsWith(".md") || f.name.endsWith(".txt")) {
        files.push({ path: f.name, content: await f.text() });
      }
    }
    const res = await fetch("/api/v1/import", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ files }),
    });
    if (res.ok) {
      setImportOpen(false);
      await loadList(search);
    }
  };

  const headings = (detail?.content_md ?? "")
    .split(/\r?\n/)
    .filter((l) => /^#{1,3}\s+/.test(l))
    .map((l) => l.replace(/^#{1,3}\s+/, ""));

  return (
    <div className="flex h-dvh w-full overflow-hidden">
      {/* Desktop Sidebar */}
      <aside
        className="hidden w-64 shrink-0 flex-col border-r p-3 md:flex"
        style={{ backgroundColor: "var(--sidebar)", borderColor: "var(--border)" }}
      >
        <div className="mb-4">
          <div className="text-base font-bold">{t("app.title")}</div>
          <div className="text-xs" style={{ color: "var(--muted)" }}>
            {t("app.subtitle")}
          </div>
        </div>
        <nav className="flex flex-col gap-1 text-sm">
          <button
            type="button"
            onClick={() => {
              if (selectedId) closeDetail();
              void loadList("");
            }}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left hover:opacity-80"
            style={{ backgroundColor: "var(--surface-2)" }}
          >
            <List className="size-4" /> {t("nav.notes")}
          </button>
          <button
            type="button"
            onClick={async () => {
              const r = await fetch("/api/v1/agent/stats", { headers: authHeaders() });
              if (r.ok) setStatsRows((await r.json()).agents ?? []);
              setStatsOpen(true);
            }}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left hover:opacity-80"
          >
            <Bot className="size-4" /> {t("nav.stats")}
          </button>
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left hover:opacity-80"
          >
            <Upload className="size-4" /> {t("nav.import")}
          </button>
          <button
            type="button"
            onClick={async () => {
              const res = await fetch("/api/v1/export/obsidian", {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
              });
              if (!res.ok) return;
              const blob = await res.blob();
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = "supernote-obsidian.zip";
              a.click();
              URL.revokeObjectURL(a.href);
            }}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left hover:opacity-80"
          >
            <Download className="size-4" /> {t("nav.export")}
          </button>
        </nav>
        <div className="mt-auto pt-4">
          <input
            type="password"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              localStorage.setItem("sn2.token", e.target.value);
            }}
            placeholder={t("token.placeholder")}
            className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
          />
        </div>
      </aside>

      {/* Mobile Drawer (left swipe + outside tap, zero flash) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/45"
            onClick={() => setDrawerOpen(false)}
          />
          <div
            className="stitch-sidebar relative z-10 flex h-full w-72 flex-col border-r p-4 shadow-xl"
            style={{
              transform: dragX !== 0 ? `translateX(${dragX}px)` : undefined,
              transition: dragging ? "none" : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
            onTouchStart={(e) => {
              const tc = e.touches[0];
              if (!tc) return;
              swipeRef.current = { x: tc.clientX, y: tc.clientY, active: null };
              setDragging(false);
            }}
            onTouchMove={(e) => {
              const tc = e.touches[0];
              if (!tc) return;
              const dx = tc.clientX - swipeRef.current.x;
              const dy = tc.clientY - swipeRef.current.y;
              if (swipeRef.current.active === null) {
                if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
                swipeRef.current.active = Math.abs(dx) > Math.abs(dy) && dx < 0;
              }
              if (!swipeRef.current.active) return;
              setDragging(true);
              setDragX(Math.min(0, dx));
            }}
            onTouchEnd={() => {
              const close = swipeRef.current.active === true && dragX < -48;
              swipeRef.current.active = null;
              setDragging(false);
              if (close) {
                setDragX(-300);
                setDrawerOpen(false);
                setTimeout(() => setDragX(0), 250);
                return;
              }
              setDragX(0);
            }}
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="stitch-badge-bar" />
                <span className="text-base font-bold">{t("app.title")}</span>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setDrawerOpen(false)}
                className="stitch-btn h-8 w-8 hover:opacity-80"
              >
                <X className="size-4" />
              </button>
            </div>
            <nav className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => {
                  if (selectedId) closeDetail();
                  void loadList("");
                  setDrawerOpen(false);
                }}
                className={`stitch-btn justify-start px-3 py-2 text-left ${!selectedId ? "stitch-accent-soft" : "hover:opacity-80"}`}
              >
                <List className="size-4" /> {t("nav.notes")}
              </button>
              <button
                type="button"
                onClick={async () => {
                  setDrawerOpen(false);
                  const r = await fetch("/api/v1/agent/stats", { headers: authHeaders() });
                  if (r.ok) setStatsRows((await r.json()).agents ?? []);
                  setStatsOpen(true);
                }}
                className="stitch-btn justify-start px-3 py-2 text-left hover:opacity-80"
              >
                <BarChart3 className="size-4" /> {t("nav.stats")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  setImportOpen(true);
                }}
                className="stitch-btn justify-start px-3 py-2 text-left hover:opacity-80"
              >
                <Upload className="size-4" /> {t("nav.import")}
              </button>
            </nav>
            <div className="mt-auto pt-3">
              <input
                type="password"
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  localStorage.setItem("sn2.token", e.target.value);
                }}
                placeholder="Bearer token..."
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className="flex h-14 shrink-0 items-center justify-between gap-2 border-b px-4"
          style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              aria-label="Open menu"
              onClick={() => setDrawerOpen(true)}
              className="stitch-btn h-9 w-9 border md:hidden"
              style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            >
              <Menu className="size-4" />
            </button>
            <span
              className="inline-block h-4 w-1.5 shrink-0 rounded-sm"
              style={{ backgroundColor: "var(--badge)" }}
            />
            {selectedId && detail ? (
              <button
                type="button"
                onClick={closeDetail}
                className="stitch-btn h-9 min-w-0 px-2 font-semibold"
              >
                <ArrowLeft className="size-4 shrink-0" />
                <span className="truncate">{detail.title}</span>
              </button>
            ) : (
              <span className="truncate text-sm font-semibold">{t("app.title")}</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {!selectedId && (
              <div
                className="flex h-9 items-center gap-0.5 rounded-lg border p-0.5"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
                role="group"
                aria-label="View mode"
              >
                <button
                  type="button"
                  aria-pressed={viewMode === "list"}
                  onClick={() => {
                    setViewMode("list");
                    localStorage.setItem("sn2.view", "list");
                  }}
                  className={`stitch-btn h-full px-2.5 ${
                    viewMode === "list"
                      ? "stitch-accent-soft"
                      : "text-[var(--muted)] hover:opacity-80"
                  }`}
                >
                  <List className="size-4" />
                  <span className="hidden sm:inline">{t("view.list")}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "gallery"}
                  onClick={() => {
                    setViewMode("gallery");
                    localStorage.setItem("sn2.view", "gallery");
                  }}
                  className={`stitch-btn h-full px-2.5 ${
                    viewMode === "gallery"
                      ? "stitch-accent-soft"
                      : "text-[var(--muted)] hover:opacity-80"
                  }`}
                >
                  <LayoutGrid className="size-4" />
                  <span className="hidden sm:inline">{t("view.gallery")}</span>
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => setLocale(locale === "ko" ? "en" : "ko")}
              className="stitch-btn h-9 border px-3"
              style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            >
              <Globe className="size-4" />
              <span>{locale.toUpperCase()}</span>
            </button>
            <div className="relative">
              <button
                type="button"
                aria-label="Theme"
                onClick={() => setThemeMenuOpen((v) => !v)}
                className="stitch-btn h-9 w-9 border"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <Palette className="size-4" />
              </button>
              {themeMenuOpen && (
                <div
                  className="stitch-card absolute right-0 top-full z-40 mt-1.5 w-48 p-1.5 shadow-lg"
                >
                  {THEMES.map((th) => (
                    <button
                      key={th.id}
                      type="button"
                      onClick={() => {
                        setTheme(th.id);
                        setThemeMenuOpen(false);
                      }}
                      className={`stitch-btn w-full justify-start px-2.5 py-1.5 text-left ${
                        theme === th.id ? "stitch-accent-soft" : "hover:opacity-80"
                      }`}
                    >
                      {th.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </header>

        <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-5">
          {!selectedId ? (
            <div className="mx-auto flex max-w-4xl flex-col gap-4">
              {/* Search */}
              <div className="relative flex items-center">
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void loadList(search);
                  }}
                  placeholder={t("search.placeholder")}
                  className="h-10 w-full rounded-lg border px-3.5 text-[13px]"
                  style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
                />
                {search.trim() && (searchMode === "fts" || searchMode === "semantic") && (
                  <span
                    className="pointer-events-none absolute right-2.5 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
                    style={{ backgroundColor: "var(--surface-2)", color: "var(--muted)" }}
                  >
                    {searchMode}
                  </span>
                )}
              </div>

              {/* Composer */}
              <div className="stitch-card p-3.5">
                <textarea
                  rows={3}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={t("composer.placeholder")}
                  className="w-full resize-none bg-transparent text-[13px] leading-relaxed outline-none"
                />
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleCreate}
                    className="stitch-btn h-8 px-3.5 text-white"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    {t("composer.submit")}
                  </button>
                </div>
              </div>

              {/* Notes List / 2-col Mobile Gallery */}
              <div
                className={
                  viewMode === "gallery"
                    ? "grid grid-cols-2 gap-3 lg:grid-cols-3 [&>*]:min-w-0"
                    : "flex flex-col gap-3"
                }
              >
                {items.map((item) => (
                  <article
                    key={item.id}
                    onClick={() => void openDetail(item.id)}
                    className="stitch-card cursor-pointer p-3.5 transition hover:opacity-90"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <h3 className="truncate text-[14px] font-semibold">{item.title}</h3>
                      <span
                        className="stitch-tabular shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
                        style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" }}
                      >
                        🤖 {item.last_actor} · v{item.version}
                      </span>
                    </div>
                    <p className="line-clamp-3 text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
                      {item.summary_l0}
                    </p>
                    <div className="mt-2 text-[11px] font-medium" style={{ color: "var(--accent)" }}>
                      {t("note.expand")} →
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ) : detail ? (
            <div className="mx-auto flex max-w-5xl gap-0">
              <div
                className="min-w-0 flex-1 rounded-2xl border p-4 sm:p-6"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: "var(--border)" }}>
                  <span className="text-xs" style={{ color: "var(--muted)" }}>
                    🤖 {detail.last_actor} · v{detail.version}
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(detail.content_md);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }}
                      className="rounded-lg px-2.5 py-1 text-xs"
                      style={{ backgroundColor: "var(--surface-2)" }}
                    >
                      <Copy className="inline size-3.5 mr-1" />
                      {copied ? t("note.copied") : t("note.copy")}
                    </button>
                    <button
                      type="button"
                      onClick={handleInsight}
                      className="rounded-lg px-2.5 py-1 text-xs text-white"
                      style={{ backgroundColor: "var(--accent)" }}
                    >
                      <Sparkles className="inline size-3.5 mr-1" />
                      {t("note.insightRun")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteOpen(true)}
                      className="rounded-lg px-2.5 py-1 text-xs text-red-500"
                      style={{ backgroundColor: "var(--surface-2)" }}
                    >
                      <Trash2 className="inline size-3.5 mr-1" />
                      {t("note.delete")}
                    </button>
                  </div>
                </div>

                {insightMd && (
                  <div
                    className="mb-5 rounded-xl border p-3.5"
                    style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
                  >
                    <div className="mb-2 text-xs font-bold" style={{ color: "var(--accent)" }}>
                      ✨ {t("note.insight")}
                    </div>
                    <MarkdownView content={insightMd} onWikiClick={handleWikiClick} />
                  </div>
                )}

                <MarkdownView content={detail.content_md} onWikiClick={handleWikiClick} />
              </div>

              {/* Desktop Draggable Outline Divider */}
              <div
                onMouseDown={(e) => {
                  e.preventDefault();
                  const startX = e.clientX;
                  const startW = outlineWidth;
                  const onMove = (mv: MouseEvent) => {
                    const next = Math.min(420, Math.max(160, startW - (mv.clientX - startX)));
                    setOutlineWidth(next);
                  };
                  const onUp = () => {
                    localStorage.setItem("sn2.outlineW", String(outlineWidth));
                    window.removeEventListener("mousemove", onMove);
                    window.removeEventListener("mouseup", onUp);
                  };
                  window.addEventListener("mousemove", onMove);
                  window.addEventListener("mouseup", onUp);
                }}
                className="hidden w-2 cursor-col-resize items-center justify-center lg:flex"
              >
                <div className="h-12 w-0.5 rounded-full" style={{ backgroundColor: "var(--border)" }} />
              </div>
              <aside
                className="hidden shrink-0 rounded-2xl border p-4 lg:block"
                style={{ width: outlineWidth, backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="mb-2 text-xs font-bold" style={{ color: "var(--muted)" }}>
                  {t("note.outline")}
                </div>
                {headings.length === 0 ? (
                  <div className="text-xs" style={{ color: "var(--muted)" }}>
                    {t("note.noOutline")}
                  </div>
                ) : (
                  <ul className="flex flex-col gap-1.5 text-xs">
                    {headings.map((h, idx) => (
                      <li key={idx} className="truncate">
                        {h}
                      </li>
                    ))}
                  </ul>
                )}
              </aside>
            </div>
          ) : null}
        </main>
      </div>

      {/* Delete Confirm Dialog */}
      {deleteOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            className="w-full max-w-xs rounded-2xl border p-5 shadow-xl"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
          >
            <p className="mb-4 text-sm font-medium">{t("note.deleteConfirm")}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteOpen(false)}
                className="rounded-lg px-3 py-1.5 text-xs"
                style={{ backgroundColor: "var(--surface-2)" }}
              >
                {t("note.cancel")}
              </button>
              <button
                type="button"
                onClick={handleDelete}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white"
              >
                {t("note.delete")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Wikilink L0 Preview */}
      {wikiPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setWikiPreview(null)}>
          <div
            className="w-full max-w-sm rounded-2xl border p-4 shadow-xl"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 text-sm font-bold">[[{wikiPreview.title}]]</div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
              {wikiPreview.summary}
            </p>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setImportOpen(false)}>
          <div
            className="w-full max-w-sm rounded-2xl border p-5 shadow-xl"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-3 text-sm font-bold">{t("import.title")}</h3>
            <input
              type="file"
              multiple
              accept=".md,.txt"
              onChange={(e) => void handleImportFiles(e.target.files)}
              className="w-full text-xs"
            />
          </div>
        </div>
      )}

      {/* Agent Stats Modal */}
      {statsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setStatsOpen(false)}>
          <div
            className="w-full max-w-md rounded-2xl border p-5 shadow-xl"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-3 text-sm font-bold">{t("stats.title")}</h3>
            <div className="flex flex-col gap-2 text-xs">
              {statsRows.map((r) => (
                <div key={r.agent_id} className="flex justify-between rounded-lg p-2" style={{ backgroundColor: "var(--surface-2)" }}>
                  <span>🤖 {r.agent_id}</span>
                  <span>
                    {r.calls} calls · {r.res_bytes} B
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
