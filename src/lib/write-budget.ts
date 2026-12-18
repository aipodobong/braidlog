/**
 * The daily D1 write budget and its circuit breaker.
 *
 * D1 bills rows written and a free plan stops at 100,000 of them per day. Braidlog's write paths
 * are not equally important: a note or a comment is the product, while a view counter, telemetry
 * and a webhook's last-status column are bookkeeping. This module keeps the day's count in memory
 * (one D1 row per flush, not one per write) and gives the routes one question to ask before a
 * bookkeeping write:
 *
 *   if (writeBudget.allowsNonEssential()) { … }
 *
 * - below **70%** everything writes;
 * - at **70%** the state is `warn`, the UI shows a badge and everything still writes;
 * - at **85%** the state is `blocked`, and non-essential writes are skipped (the note, its
 *   comments and the person's own account are never skipped).
 *
 * The counter is an estimate on purpose: it counts rows, not bytes, and a D1 answer that does not
 * report a count is counted as one row. It is meant to keep a runaway loop from exhausting the
 * day's budget, not to be a billing statement — the dashboard is.
 */

/** Rows written per UTC day on the free plan, the default ceiling. */
export const DEFAULT_DAILY_WRITE_BUDGET = 100_000;
/** At this share of the budget the UI is warned. */
export const WARN_RATIO = 0.7;
/** At this share of the budget non-essential writes stop. */
export const BLOCK_RATIO = 0.85;
/** How often the day's row is written back; the same cadence as the telemetry rollup. */
export const BUDGET_FLUSH_MS = 10 * 60_000;
/**
 * …and how many rows may accumulate before the row is written back early.
 *
 * The count is per isolate, so a row written only every ten minutes made `/health` understate the
 * day by up to a flush. Writing back after 500 new rows bounds that gap at 500 and still costs at
 * most a couple of hundred rows a day.
 */
export const BUDGET_FLUSH_ROWS = 500;

export type BudgetState = "ok" | "warn" | "blocked";

export interface WriteBudgetSnapshot {
  day: string;
  /** The budget day is always a UTC date (`day` is `YYYY-MM-DD` in UTC). */
  day_timezone: "UTC";
  /** ISO instant when the daily counter resets (00:00 UTC of the next day). */
  resets_at: string;
  used: number;
  budget: number;
  pct: number;
  state: BudgetState;
  remaining: number;
  /** Non-essential writes skipped since this isolate started (diagnostics). */
  blocked_writes: number;
}

/** The D1 row this keeps (`d1_write_budget`). */
export interface WriteBudgetRow {
  day: string;
  rows: number;
  budget: number;
  updated_at: string;
}

function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

export class WriteBudget {
  private day: string;
  private used = 0;
  private budget: number;
  private lastFlushAt = 0;
  private blockedWrites = 0;
  private inFlight: Promise<boolean> | null = null;
  private hydrated = false;
  /** The count that was last handed to storage, so "500 new rows" is a real difference. */
  private lastFlushUsed = 0;

  constructor(
    opts: {
      /** `D1_DAILY_WRITE_BUDGET`; the free-plan ceiling when unset. */
      budget?: number;
      /** Writes the day's row back. Absent disables persistence (tests, a read-only demo). */
      flush?: (row: WriteBudgetRow) => Promise<void>;
      clock?: () => number;
    } = {},
  ) {
    this.clock = opts.clock ?? (() => Date.now());
    this.flushRow = opts.flush;
    const configured = Number(opts.budget ?? 0);
    this.budget = Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : DEFAULT_DAILY_WRITE_BUDGET;
    this.day = utcDay(this.clock());
    this.lastFlushAt = this.clock();
  }

  private readonly clock: () => number;
  private readonly flushRow?: (row: WriteBudgetRow) => Promise<void>;

  /** Count `rows` rows written by a statement or a batch. */
  noteRows(rows: number): void {
    this.rollDay();
    const n = Math.max(0, Math.floor(Number(rows) || 0));
    if (n > 0) this.used += n;
  }

  /** A storage adapter may not report a row count for a write; one row is the floor. */
  noteStatement(): void {
    this.noteRows(1);
  }

  get state(): BudgetState {
    this.rollDay();
    const pct = this.budget > 0 ? this.used / this.budget : 0;
    if (pct >= BLOCK_RATIO) return "blocked";
    if (pct >= WARN_RATIO) return "warn";
    return "ok";
  }

  /** Should a bookkeeping write (view counter, telemetry, last-status column) be skipped? */
  allowsNonEssential(): boolean {
    if (this.state === "blocked") {
      this.blockedWrites += 1;
      return false;
    }
    return true;
  }

  snapshot(): WriteBudgetSnapshot {
    this.rollDay();
    const used = this.used;
    const pct = this.budget > 0 ? Math.min(999, Math.round((used / this.budget) * 1000) / 10) : 0;
    const dayStart = Date.parse(`${this.day}T00:00:00.000Z`);
    const resetsAt = Number.isFinite(dayStart) ? new Date(dayStart + 86_400_000).toISOString() : new Date(this.clock()).toISOString();
    return {
      day: this.day,
      day_timezone: "UTC",
      resets_at: resetsAt,
      used,
      budget: this.budget,
      pct,
      state: this.state,
      remaining: Math.max(0, this.budget - used),
      blocked_writes: this.blockedWrites,
    };
  }

  /** True until the day's stored row has been read, so the first request of an isolate hydrates. */
  get needsHydration(): boolean {
    return !this.hydrated;
  }

  /** Adopt the stored count for today. A row from another day is ignored. */
  hydrate(row: WriteBudgetRow | null): void {
    this.hydrated = true;
    if (!row) return;
    this.rollDay();
    if (String(row.day ?? "") !== this.day) return;
    // A reload must never lower the estimate below what this isolate already counted.
    this.used = Math.max(this.used, Number(row.rows ?? 0) || 0);
    const storedBudget = Number(row.budget ?? 0);
    if (Number.isFinite(storedBudget) && storedBudget > 0) this.budget = storedBudget;
  }

  /** True when the day's row is due to be written back (ten minutes, or 500 new rows). */
  isDue(): boolean {
    return this.clock() - this.lastFlushAt >= BUDGET_FLUSH_MS || this.used - this.lastFlushUsed >= BUDGET_FLUSH_ROWS;
  }

  /**
   * Write today's count back, at most once per `BUDGET_FLUSH_MS` unless forced.
   *
   * The write is one row: this is the one piece of bookkeeping that must not be blocked by the
   * breaker it reports on.
   */
  async flush(force = false): Promise<boolean> {
    if (this.inFlight) return this.inFlight;
    if (!force && !this.isDue()) return false;
    if (!this.flushRow) {
      this.lastFlushAt = this.clock();
      return false;
    }
    this.rollDay();
    this.lastFlushAt = this.clock();
    this.lastFlushUsed = this.used;
    const row: WriteBudgetRow = {
      day: this.day,
      rows: this.used,
      budget: this.budget,
      updated_at: new Date(this.clock()).toISOString(),
    };
    this.inFlight = (async () => {
      try {
        await this.flushRow?.(row);
        return true;
      } catch {
        // The in-memory count is still right; the next flush writes it again.
        this.lastFlushAt = 0;
        return false;
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  /** Reset to a fresh day when the UTC date moved on. */
  private rollDay(): void {
    const today = utcDay(this.clock());
    if (today !== this.day) {
      this.day = today;
      this.used = 0;
      this.hydrated = false;
      this.blockedWrites = 0;
      this.lastFlushAt = 0;
    }
  }
}

/** The UPSERT the day's row becomes. */
export function writeBudgetUpsertSql(): string {
  return `INSERT INTO d1_write_budget (day, rows, budget, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(day) DO UPDATE SET
            rows = MAX(d1_write_budget.rows, excluded.rows),
            budget = excluded.budget,
            updated_at = excluded.updated_at`;
}
