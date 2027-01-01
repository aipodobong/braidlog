import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL("../web/" + path, import.meta.url), "utf8");

it("paints the static wordmark and theme chrome before mounting React", () => {
  const html = read("index.html");
  expect(html).toMatch(/id="root"[\s\S]*id="boot-splash"[\s\S]*src="\/logo.png"[\s\S]*>Braidlog</);
  expect(html).toContain('font-family: "Pretendard Variable","Pretendard"');
  expect(html).toMatch(/letter-spacing:\s*-0\.02em/);
  expect(html).toContain('name="theme-color" content="#0B1120"');
  expect(html).toContain('meta[name="theme-color"]');
  expect(html).toContain("display=swap");
  const themes = [...read("src/themes.css").matchAll(/\[data-theme="([^"]+)"\][\s\S]*?--bg: (#\w+);[\s\S]*?--text: (#\w+);/g)];
  expect(themes).toHaveLength(7);
  for (const [, name, bg, text] of themes) {
    expect(html).toContain(`[data-theme="${name}"] { --bg: ${bg}; --text: ${text}; }`);
  }
  expect(JSON.parse(read("public/manifest.webmanifest"))).toMatchObject({
    theme_color: "#0B1120", background_color: "#0B1120",
  });
  expect(read("src/components/LoginPanel.tsx")).toContain("font-sans font-bold tracking-tight text-xl");
});
