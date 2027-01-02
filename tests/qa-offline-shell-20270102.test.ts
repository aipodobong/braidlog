import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it } from "vitest";

const sw = readFileSync("web/public/sw.js", "utf8");
const entries = ["/assets/app.js", "/assets/app.css", "/assets/lib.js"];
const html = `<script src="/assets/app.js" type="module"></script>
<link rel='stylesheet' href='/assets/app.css'>
<link href="/assets/lib.js" rel="modulepreload">
<link rel="icon" href="/assets/icon.png">`;

function install(failure = "") {
  const saved = new Set<string>();
  const cache = {
    match: (url: string) => saved.has(url),
    put: (url: string) => saved.add(url),
    async add({ url }: { url: string }) {
      if (url === failure || url.endsWith(".png") || url.includes("manifest")) throw Error("offline");
      saved.add(url);
    },
  };
  const task = vm.runInNewContext(sw + "\nprecacheShell()", {
    self: { addEventListener() {} }, caches: { open: () => cache },
    Request: class { constructor(public url: string) {} },
    fetch: async () => new Response(html),
  });
  return { task, saved };
}

it.each(entries)("rejects install when %s is unavailable", async url => {
  const { task, saved } = install(url);
  await expect(task).rejects.toThrow("offline");
  expect(saved.has("/")).toBe(false);
});

it("caches all entry files even if icons and manifest fail", async () => {
  const { task, saved } = install();
  await task;
  for (const url of ["/", ...entries]) expect(saved.has(url)).toBe(true);
});
