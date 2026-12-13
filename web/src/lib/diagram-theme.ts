import { useEffect, useState } from "react";

/**
 * The theme a diagram is drawn in — read from the page, not from the OS.
 *
 * `--bg` is the page's own surface. A reader who picked midnight in the app on a light desktop
 * must not get a white diagram (mermaid's `neutral` theme painted exactly that), so every
 * diagram renderer asks this one function and re-renders when the app's `data-theme` flips.
 */
export function diagramTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "light";
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(raw);
  if (!hex) {
    const attr = document.documentElement.getAttribute("data-theme") ?? "";
    return attr.includes("dark") || attr.includes("midnight") ? "dark" : "light";
  }
  const n = parseInt(hex[1], 16);
  const luminance = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return luminance < 128 ? "dark" : "light";
}

/** `diagramTheme()` as state that follows the app's theme switch. */
export function useDiagramTheme(): "dark" | "light" {
  const [theme, setTheme] = useState<"dark" | "light">(() => diagramTheme());
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      const next = diagramTheme();
      setTheme((current) => (current === next ? current : next));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}
