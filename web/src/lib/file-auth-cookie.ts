export function fileAuthCookie(token: string | null | undefined, secure: boolean): string {
  const value = token ? encodeURIComponent(token) : "";
  return `sn2_file_auth=${value}; Path=/api/v1/files; SameSite=Strict; Max-Age=${token ? 2592000 : 0}${secure ? "; Secure" : ""}`;
}

type LocationLike = { protocol: string };

export function syncFileAuthCookie(token: string | null | undefined, locationLike?: LocationLike) {
  const { document } = globalThis as { document?: { cookie: string; location: LocationLike } };
  if (typeof document === "undefined") return;
  const secure = (locationLike ?? document.location).protocol === "https:";
  document.cookie = fileAuthCookie(token === "demo-public-readonly" ? null : token, secure);
}
