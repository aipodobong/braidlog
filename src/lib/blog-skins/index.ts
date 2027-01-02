export { QUIRE_CSS } from "./quire.js";
export { MINROCK_CSS } from "./minrock.js";

export const BLOG_SKINS = ["magazine", "docs", "minimal", "quire", "minrock"] as const;
export type BlogSkin = typeof BLOG_SKINS[number];

export function isBlogSkin(value: unknown): value is BlogSkin {
  return BLOG_SKINS.some(skin => skin === value);
}

export function resolveBlogSkin(stored: unknown, querySkin?: unknown): BlogSkin {
  if (isBlogSkin(querySkin)) return querySkin;
  return isBlogSkin(stored) && stored !== "magazine" ? stored : "quire";
}
