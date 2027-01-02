import type { MemoSummary } from "../../types";

export type ShareInfo = { visibility?: MemoSummary["visibility"]; shared: boolean; token?: string; path?: string; expires_at?: string | null; expired?: boolean; suspended?: boolean; needs_reapproval?: boolean; withheld?: boolean };
export type ShareExpiry = { expires_in_days: number } | { expires_at: null };
