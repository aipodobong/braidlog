import type { AuthIdentity } from "./types.js";

export function canPublishBlog(auth: AuthIdentity) {
  return auth.kind === "human";
}
