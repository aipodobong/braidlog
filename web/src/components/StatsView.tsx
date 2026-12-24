/**
 * Per-agent byte telemetry as a screen, not a modal.
 *
 * It used to be a full-screen dialog: pressing "?먯씠?꾪듃 ?좏겙 ?듦퀎" covered the workspace, and the
 * next click anywhere only dismissed the backdrop ??the live PC report called that a freeze
 * (`癒뱁넻`). As a screen in the main column the sidebar stays live (`紐⑸줉?쇰줈`, folders, tags,
 * search all work immediately), Esc goes back, and nothing locks the page behind an overlay.
 */

import { useEffect, useState } from "react";
import { ArrowLeft, BarChart3, Globe, RefreshCw, Save } from "lucide-react";
import type { createTranslator } from "../i18n";
import { actorName } from "../lib/actor";
import { Avatar } from "./Avatar";

export interface StatsRow {
  agent_id: string;
  calls: number;
  res_bytes: number;
}

export interface StatsViewProps {
  t: ReturnType<typeof createTranslator>;
  locale: string;
  token: string;
  rows: StatsRow[];
  error: "forbidden" | "error" | null;
  loading: boolean;
  onRefresh: () => void;
  onBack: () => void;
}

type BlogSkin = "magazine" | "docs" | "minimal";

interface TopPostStat {
  slug: string | null;
  views: number;
}

export function StatsView({ t, locale, token, rows, error, loading, onRefresh, onBack }: StatsViewProps) {
  const numberFormat = new Intl.NumberFormat(locale);
  const formatBytes = (bytes: number): string => {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${numberFormat.format(value)} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  };

  const totalCalls = rows.reduce((sum, row) => sum + (Number(row.calls) || 0), 0);
  const totalBytes = rows.reduce((sum, row) => sum + (Number(row.res_bytes) || 0), 0);

  const [skin, setSkin] = useState<BlogSkin>("minimal");
  const [adsensePubId, setAdsensePubId] = useState("");
  const [indexNowKey, setIndexNowKey] = useState("");
  const [totalViews, setTotalViews] = useState(0);
  const [activeSubscribers, setActiveSubscribers] = useState(0);
  const [topPosts, setTopPosts] = useState<TopPostStat[]>([]);
  const [blogSaving, setBlogSaving] = useState(false);
  const [blogStatus, setBlogStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        const [settingsRes, analyticsRes] = await Promise.all([
          fetch("/api/v1/blog/settings", { headers }),
          fetch("/api/v1/blog/analytics", { headers }),
        ]);
        if (!active) return;
        if (settingsRes.ok) {
          const sData = await settingsRes.json().catch(() => ({}));
          if (sData.settings) {
            if (sData.settings.skin === "magazine" || sData.settings.skin === "docs" || sData.settings.skin === "minimal") {
              setSkin(sData.settings.skin);
            }
            setAdsensePubId(sData.settings.adsense_pub_id || sData.settings.adsensePubId || "");
            setIndexNowKey(sData.settings.indexnow_key || sData.settings.indexNowKey || "");
          }
        }
        if (analyticsRes.ok) {
          const aData = await analyticsRes.json().catch(() => ({}));
          const items = Array.isArray(aData.items) ? aData.items : Array.isArray(aData.topPosts) ? aData.topPosts : [];
          const computedViews = items.reduce((sum: number, item: { views?: number }) => sum + (Number(item?.views) || 0), 0);
          setTotalViews(Number(aData.totalViews ?? aData.total_views ?? computedViews));
          setActiveSubscribers(Number(aData.activeSubscribers ?? aData.active_subscribers ?? 0));
          setTopPosts(items);
        }
      } catch {
        // Ignore network errors on optional blog section
      }
    })();
    return () => {
      active = false;
    };
  }, [token]);

  const handleSaveBlogSettings = async () => {
    setBlogSaving(true);
    setBlogStatus(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch("/api/v1/blog/settings", {
        method: "PUT",
        headers,
        body: JSON.stringify({
          skin,
          adsense_pub_id: adsensePubId.trim() || null,
          indexnow_key: indexNowKey.trim() || null,
        }),
      });
      if (res.ok) {
        setBlogStatus(t("blog.saved"));
      } else {
        const data = await res.json().catch(() => ({}));
        setBlogStatus(data.error || t("blog.error"));
      }
    } catch {
      setBlogStatus(t("blog.error"));
    } finally {
      setBlogSaving(false);
    }
  };

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-3 sm:px-0" aria-label={t("stats.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <BarChart3 aria-hidden="true" className="size-[18px] shrink-0 opacity-70"/>
          <h2 className="truncate text-[15px] font-semibold">{t("stats.title")}</h2>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRefresh}
            aria-label={t("stats.refresh")}
            className="inline-flex min-h-[36px] items-center gap-1 rounded border border-border px-2.5 py-1 text-xs hover:bg-muted"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            {t("stats.refresh")}
          </button>
          <button
            type="button"
            onClick={onBack}
            aria-label={t("note.backToList")}
            className="inline-flex min-h-[36px] items-center gap-1 rounded border border-border px-2.5 py-1 text-xs hover:bg-muted"
          >
            <ArrowLeft className="size-3.5"/>
            {t("note.backToList")}
          </button>
        </div>
      </div>

      {/* The sidebar's "에이전트" is the note authors; this table is every API token/client, so
          the two numbers differ (15 rows vs 5 agents at the 2026-12-23 gate). Say so in one line. */}
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t("stats.tokenNote")}</p>

      {error === "forbidden" ? (
        <div className="rounded-md border border-border bg-muted/30 p-4 text-xs text-muted-foreground">
          {t("stats.forbidden")}
        </div>
      ) : error === "error" ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive">
          {t("stats.error")}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-muted/40">
              <tr>
                <th className="px-3 py-2 font-medium">{t("stats.agent")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("stats.calls")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("stats.bytes")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-3 py-4 text-center text-muted-foreground">
                    {loading ? t("stats.loading") : t("stats.empty")}
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.agent_id} className="h-[34px] border-b border-border/60 last:border-b-0">
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-2">
                        <Avatar kind="agent" name={actorName(row.agent_id)} size={18} />
                        <span>{actorName(row.agent_id)}</span>
                      </div>
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {numberFormat.format(Number(row.calls) || 0)}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {formatBytes(row.res_bytes)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot className="border-t border-border bg-muted/20 font-medium">
                <tr>
                  <td className="px-3 py-2">{t("stats.total")}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{numberFormat.format(totalCalls)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatBytes(totalBytes)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      <div className="mt-2 rounded-md border border-border bg-card p-3.5 text-xs">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold">
            <Globe className="size-4 opacity-75"/>
            <span>{t("blog.settingsTitle")}</span>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span>{t("blog.views")}: {numberFormat.format(totalViews)}</span>
            <span>{t("blog.subscribers")}: {numberFormat.format(activeSubscribers)}</span>
            <a href="/ads.txt" target="_blank" rel="noopener noreferrer" className="underline">
              /ads.txt
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">{t("blog.skin")}</span>
            <select
              value={skin}
              onChange={(e) => setSkin(e.target.value as BlogSkin)}
              className="rounded border border-border bg-background px-2 py-1 text-xs"
            >
              <option value="minimal">minimal</option>
              <option value="magazine">magazine</option>
              <option value="docs">docs</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">AdSense (ca-pub-)</span>
            <input
              type="text"
              value={adsensePubId}
              onChange={(e) => setAdsensePubId(e.target.value)}
              placeholder="ca-pub-0000000000000000"
              className="rounded border border-border bg-background px-2 py-1 text-xs"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">IndexNow Key</span>
            <input
              type="text"
              value={indexNowKey}
              onChange={(e) => setIndexNowKey(e.target.value)}
              placeholder="indexnow-key"
              className="rounded border border-border bg-background px-2 py-1 text-xs"
            />
          </label>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">{blogStatus ?? ""}</span>
          <button
            type="button"
            disabled={blogSaving}
            onClick={handleSaveBlogSettings}
            aria-label={blogSaving ? t("note.saving") : t("note.save")}
            className="inline-flex min-h-[36px] items-center gap-1 rounded bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
          >
            <Save className="size-3.5"/>
            {blogSaving ? t("note.saving") : t("note.save")}
          </button>
        </div>

        {topPosts.length > 0 && (
          <div className="mt-3 border-t border-border/60 pt-2.5">
            <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">{t("blog.topPosts")}</div>
            <div className="flex flex-col gap-1">
              {topPosts.slice(0, 5).map((item, idx) => (
                <div key={`${item.slug ?? "post"}-${idx}`} className="flex items-center justify-between text-[11px]">
                  <span className="truncate font-mono">/p/{item.slug}</span>
                  <span className="tabular-nums text-muted-foreground">{numberFormat.format(item.views)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}