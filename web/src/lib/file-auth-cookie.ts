export function fileAuthCookie(token: string | null | undefined, secure: boolean, persist: boolean): string {
  const value = token ? encodeURIComponent(token) : "";
  return `sn2_file_auth=${value}; Path=/api/v1/files; SameSite=Strict${!token ? "; Max-Age=0" : persist ? "; Max-Age=2592000" : ""}${secure ? "; Secure" : ""}`;
}

type LocationLike = { protocol: string };

export function syncFileAuthCookie(token: string | null | undefined, persist: boolean, locationLike?: LocationLike) {
  const { document } = globalThis as { document?: { cookie: string; location: LocationLike } };
  if (typeof document === "undefined") return;
  const secure = (locationLike ?? document.location).protocol === "https:";
  try { document.cookie = fileAuthCookie(token === "demo-public-readonly" ? null : token, secure, persist); }
  catch { /* Cookies may be blocked along with storage. */ }
}
