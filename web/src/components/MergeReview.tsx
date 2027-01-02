import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { createTranslator } from "../i18n";
import { merge3, type Choice } from "../lib/merge3";

export function MergeReview({ id, version, token, mine, latest, actor, t, apply, children }: {
  id: string; version: number; token?: string; mine: string; latest: string; actor: string;
  t: ReturnType<typeof createTranslator>; apply: (body: string) => void; children: () => ReactNode;
}) {
  const [base, setBase] = useState<string | null | undefined>(token ? undefined : null);
  const [choices, choose] = useState<Record<number, Choice>>({});
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(`/api/v1/pages/${encodeURIComponent(id)}/history?version=${version}`, {
      headers: { Authorization: `Bearer ${token}` }, signal,
    }).then(async res => {
      const item = res.ok ? (await res.json()).item : null;
      if (!signal.aborted) setBase(typeof item?.content === "string" ? item.content : null);
    }).catch(() => { if (!signal.aborted) setBase(null); });
    return () => controller.abort();
  }, [id, version, token]);
  const result = useMemo(() => base ? merge3(base, mine, latest) : null, [base, mine, latest]);
  if (base === undefined) return <p role="status">{t("common.loadingMore")}</p>;
  if (!result) return <>
    <p role="status">{t("merge.missing")} {t("note.conflictHint")}</p>
    {children()}
  </>;
  const labels = { mine: t("merge.mine"), theirs: t("merge.theirs"), manual: t("merge.manual") };
  return <div className="flex min-w-0 flex-col gap-2">
    {result.autoMerged && <p role="status">{t("merge.ready")}</p>}
    {result.conflicts.map(c => (
      <section key={c.id} className="flex min-w-0 flex-col gap-1 rounded-lg border border-[var(--border)] p-2">
        <strong className="truncate">{t("merge.conflict")} {c.id + 1} / {result.conflicts.length} · {c.contextBefore.filter(Boolean).pop() || c.baseLines[0] || c.contextAfter[0]}</strong>
        <span className="text-[var(--error-text)]">{labels.mine}</span>
        <pre className="whitespace-pre-wrap break-all">{c.mineLines.join("\n") || "—"}</pre>
        <span className="text-[var(--success-text)]">{labels.theirs} · {actor}</span>
        <pre className="whitespace-pre-wrap break-all">{c.theirsLines.join("\n") || "—"}</pre>
        <div className="flex flex-wrap gap-1">
          {(["mine", "theirs", "manual"] as const).map(value => (
            <button key={value} type="button" aria-pressed={choices[c.id] === value}
              className={`stitch-btn min-h-11 px-2 text-xs ${choices[c.id] === value ? "stitch-accent-soft" : ""}`}
              onClick={() => choose(prev => ({ ...prev, [c.id]: value }))}>{labels[value]}</button>
          ))}
        </div>
      </section>
    ))}
    <button type="button" disabled={result.conflicts.some(c => !choices[c.id])}
      className="stitch-btn stitch-accent-soft min-h-11 disabled:opacity-45"
      onClick={() => apply(result.resolve(choices))}>{t("merge.apply")}</button>
  </div>;
}
