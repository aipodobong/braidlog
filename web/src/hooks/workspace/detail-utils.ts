import type { MemoDetail } from "../../types";

// Browser timers overflow after about 24 days. Recheck long deadlines and
// recompute the remaining time after a suspended tab wakes up.
export function atExpiry(iso: string, expire: () => void) {
  const deadline = Date.parse(iso);
  if (!Number.isFinite(deadline)) return;
  let timer: number;
  const check = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) expire();
    else timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
  };
  check();
  return () => window.clearTimeout(timer);
}

/** Two reads of the same note: does the screen already show this? */
export const sameDetail = (a: MemoDetail, b: MemoDetail): boolean =>
  a.id === b.id &&
  a.expires_at === b.expires_at &&
  a.share_state === b.share_state &&
  a.visibility?.blog === b.visibility?.blog &&
  a.visibility?.link === b.visibility?.link &&
  a.version === b.version &&
  a.content_md === b.content_md &&
  a.title === b.title &&
  a.folder === b.folder &&
  a.pinned === b.pinned &&
  a.status === b.status &&
  a.updated_at === b.updated_at &&
  a.last_actor === b.last_actor &&
  (a.insight_md ?? "") === (b.insight_md ?? "") &&
  (a.insight_version ?? null) === (b.insight_version ?? null);
