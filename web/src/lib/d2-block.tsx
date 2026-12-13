/**
 * A ` ```d2 ` block drawn with D2's browser WASM build (`@d2lang/d2`, MPL-2.0).
 *
 * Mermaid is fine for a quick graph but draws colliding edges and boxy shapes; D2 lays a
 * diagram out properly (dagre or ELK), and its dark theme keeps a diagram readable in a midnight
 * note. The engine is a ~6 MB chunk behind a worker, so it is imported *only* when a note
 * actually contains a `d2` fence — a note without one never downloads it, and `prefetch-chunks`
 * does not warm it either.
 *
 * The renderer runs in D2's own module worker (created from an inline blob; nothing is fetched
 * from a CDN), and its SVG goes through the same DOMPurify + no-network hardening as a hand
 * written ```svg block before it reaches the shadow root.
 *
 * Optional fence languages: ` ```d2-elk ` lays out with ELK and ` ```d2-sketch ` draws the
 * hand-drawn sketch style.
 */
import { useEffect, useState } from "react";
import { SvgBlock } from "./svg-block";
import { useDiagramTheme } from "./diagram-theme";

/** D2 parses a document, not a note: a real diagram is a few hundred lines. */
export const MAX_D2_CHARS = 20_000;

type D2Instance = {
  renderSVG: (input: string, options?: Record<string, unknown>) => Promise<string>;
  dispose?: () => Promise<void>;
};

let d2Promise: Promise<D2Instance> | null = null;
let d2Sequence = 0;

/** Load the engine once per page: every d2 block shares one worker. */
export function loadD2(): Promise<D2Instance> {
  if (!d2Promise) {
    d2Promise = import("@d2lang/d2")
      .then((mod) => new mod.D2() as unknown as D2Instance)
      .catch((error: unknown) => {
        // A failed load is not cached: the next block may succeed (a flaky chunk request).
        d2Promise = null;
        throw error;
      });
  }
  return d2Promise;
}

export function D2Block({
  code,
  errorLabel,
  loadingLabel,
  layout = "dagre",
  sketch = false,
}: {
  code: string;
  errorLabel?: string;
  loadingLabel?: string;
  layout?: "dagre" | "elk";
  sketch?: boolean;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const theme = useDiagramTheme();
  const source = code.trim();
  const tooLarge = source.length > MAX_D2_CHARS;

  useEffect(() => {
    let alive = true;
    setSvg(null);
    setFailed(false);
    if (!source || tooLarge) {
      setFailed(true);
      return () => {
        alive = false;
      };
    }
    void (async () => {
      try {
        const d2 = await loadD2();
        d2Sequence += 1;
        const output = await d2.renderSVG(source, {
          // 0 is D2's light default, 200 its dark theme: the page decides, not the OS.
          themeID: theme === "dark" ? 200 : 0,
          darkThemeID: 200,
          layout,
          sketch,
          pad: 20,
          scale: -1,
          center: true,
          noXMLTag: true,
          title: "Braidlog diagram",
          salt: `braidlog-${d2Sequence}`,
        });
        if (alive) setSvg(output);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [source, theme, layout, sketch, tooLarge]);

  if (svg) return <SvgBlock markup={svg} label="D2 diagram" errorLabel={errorLabel} />;

  return (
    <div className="flex flex-col gap-1">
      {!failed && (
        <span className="text-xs" style={{ color: "var(--muted)" }} aria-live="polite">
          {loadingLabel ?? "Drawing diagram…"}
        </span>
      )}
      {failed && (
        <span className="text-xs" style={{ color: "var(--muted)" }}>
          {errorLabel ?? "D2 diagram could not be rendered"}
        </span>
      )}
      <pre
        className="stitch-font-mono max-h-80 overflow-auto rounded-lg border p-3 text-[12px] leading-relaxed"
        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default D2Block;
