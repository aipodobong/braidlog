import { expect, it } from "vitest";
import { setupNote } from "./perf-fixture.js";

it("keeps default reads unchanged and varies ETags with link state", async () => {
  const { request, page } = await setupNote();
  const plain = await request(page);
  const body = await plain.json();
  for (const field of ["share_state", "shared", "visibility"]) expect(body).not.toHaveProperty(field);
  const path = page + "?with_share=1";
  const before = await request(path, undefined, plain.headers.get("etag")!);
  expect(before.status).toBe(200);
  expect(await before.json()).toEqual({
    ...body as object, shared: false, share_state: "private",
    visibility: { link: "none", blog: "none", current_version: 1, published_version: null, modified: false },
  });
  expect((await request(page + "/share", {})).ok).toBe(true);
  const after = await request(path, undefined, before.headers.get("etag")!);
  expect(after.status).toBe(200);
  const text = await after.text();
  expect(/shr_|\/p\//.test(text)).toBe(false);
  expect(JSON.parse(text)).toMatchObject({ shared: true, share_state: "public", visibility: { link: "live" } });
  expect((await request(path, undefined, after.headers.get("etag")!)).status).toBe(304);
  expect((await request(page, undefined, plain.headers.get("etag")!)).status).toBe(304);
  for (const extra of ["", "&since_version=1", "&max_bytes=512"]) {
    const toon = await (await request(path + "&format=toon" + extra)).text();
    expect(/shr_|\/p\//.test(toon)).toBe(false);
    expect(toon.split("\n")[0]).toContain("|shared=1|share_state=public|blog=none");
    if (extra.includes("max_bytes")) expect(Buffer.byteLength(toon)).toBeLessThanOrEqual(512);
  }
  const limited = await (await request(path + "&max_bytes=512")).text();
  expect(Buffer.byteLength(limited)).toBeLessThanOrEqual(512);
  expect(JSON.parse(limited)).toMatchObject({ truncated: true, share_state: "public" });
});

it("preserves the body and reports unknown when the link lookup fails", async () => {
  const { request, page, storage } = await setupNote();
  storage.execRaw("DROP TABLE public_shares");
  const res = await request(page + "?with_share=1");
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    shared: null, share_state: "unknown", visibility: { link: "unknown", blog: "none" }, content_md: expect.stringContaining("TimingBody"),
  });
});
