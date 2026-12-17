/**
 * The types of `scripts/live-probe.mjs`, for the test that exercises its cleanup.
 *
 * The script is plain `.mjs` because `node scripts/live-probe.mjs` runs it directly; tests and
 * `tsc` need to know its shape, and this declaration is that shape and nothing else.
 */
export declare const PROBE_TAG: string;
export declare const PROBE_PREFIX: string;

export type ProbeCheck = { name: string; ok: boolean; detail: string };
export type ProbeResult = {
  ok: boolean;
  checks: ProbeCheck[];
  created: string[];
  base: string;
  kept: boolean;
};

export declare function runProbe(options: {
  base: string;
  token: string;
  fetchImpl?: typeof fetch;
  keep?: boolean;
  /** Default false: the read-only mode, which writes nothing to the feed. */
  write?: boolean;
}): Promise<ProbeResult>;
