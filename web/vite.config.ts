import { execSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const BUILD_SHA = (() => {
  const source = resolve(__dirname, "../src/generated-build-info.ts");
  const sha = existsSync(source) && readFileSync(source, "utf8").match(/GENERATED_BUILD_SHA\s*=\s*"([^"]+)"/)?.[1];
  if (sha) return sha;
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim() || "dev";
  } catch {
    return "dev";
  }
})();
const BUILD_STAMP = new Date().toISOString();

function stampServiceWorker(buildId: string) {
  let outDir = "";
  return {
    name: "braidlog-stamp-service-worker",
    apply: "build" as const,
    configResolved(config: { root: string; build: { outDir: string } }) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = resolve(outDir, "sw.js");
      if (!existsSync(swPath)) return;
      const source = readFileSync(swPath, "utf8");
      writeFileSync(swPath, source.split("__BRAIDLOG_BUILD_ID__").join(buildId), "utf8");
    },
  };
}

// The app bundle. The office/Hangul document viewer is NOT part of this build: its renderer
// graph (pdf.js, Word/Excel/PowerPoint, Hangul WASM) is compiled separately by
// `vite.viewer.config.ts` into `/viewer/braidlog-viewer.js` and loaded on demand. That keeps the
// first page load small and lets the heavy renderer build run on its own.
//
// The 3D graph follows the same rule for the same reason: `vite.graph3d.config.ts` compiles
// `src/graph3d/` into `/graph3d/braidlog-graph3d.js`, and this build copies it from `public/`.
export default defineConfig({
  root: realpathSync(__dirname),
  plugins: [react(), tailwindcss(), stampServiceWorker(`${BUILD_SHA}-${BUILD_STAMP}`)],
  // Retain each distinct license notice once per chunk (many icons share one notice).
  esbuild: { legalComments: "eof" },
  define: {
    __BRAIDLOG_BUILD__: JSON.stringify(BUILD_STAMP),
    __BRAIDLOG_SHA__: JSON.stringify(BUILD_SHA),
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8787",
    },
  },
  build: {
    outDir: "../dist-web",
    emptyOutDir: true,
    rollupOptions: {
      maxParallelFileOps: 2,
      output: {
        // Keep mermaid, cytoscape, d3, and @file-viewer out of manualChunks so they remain
        // in their own on-demand chunks and are never pulled into an eager vendor bundle.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "vendor-react";
          // Let Rollup keep icons used only by lazy screens in their own chunks.
          if (
            /node_modules\/(react-markdown|remark-[^/]+|rehype-[^/]+|micromark[^/]*|mdast[^/]*|unified|hast[^/]*|dompurify|katex)\//.test(
              id,
            )
          ) {
            return "vendor-markdown";
          }
          return undefined;
        },
      },
    },
  },
});
