import { expect, it, vi } from "vitest";
import { fileAuthCookie, syncFileAuthCookie } from "../web/src/lib/file-auth-cookie.js";

const suffix = "; Path=/api/v1/files; SameSite=Strict; Max-Age=";

it("encodes the value and restricts file cookies to their path and HTTPS when available", () => {
  for (const secure of [true, false]) {
    expect(fileAuthCookie("a;=/ +", secure, true) ===
      "sn2_file_auth=a%3B%3D%2F%20%2B" + suffix + "2592000" + (secure ? "; Secure" : "")).toBe(true);
  }
});

it("omits Max-Age for a session cookie", () => {
  expect(fileAuthCookie("x", true, false).includes("Max-Age")).toBe(false);
});

it("expires absent and demo credentials with the same path", () => {
  const expired = "sn2_file_auth=" + suffix + "0; Secure";
  for (const value of [undefined, null, ""]) expect(fileAuthCookie(value, true, true)).toBe(expired);
  const doc = { cookie: "" };
  vi.stubGlobal("document", doc);
  try {
    syncFileAuthCookie("demo-public-readonly", false, { protocol: "https:" });
    expect(doc.cookie === expired).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
