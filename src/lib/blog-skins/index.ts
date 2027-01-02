export { QUIRE_CSS } from "./quire.js";
export { MINROCK_CSS } from "./minrock.js";
export { SOTD_CSS } from "./sotd.js";

const PREVIEW_SKINS = ["quire", "minrock", "sotd"] as const;
export const BLOG_SKINS = ["magazine", "docs", "minimal", ...PREVIEW_SKINS] as const;
export type BlogSkin = typeof BLOG_SKINS[number];

export function isPreviewBlogSkin(value: unknown): boolean {
  return PREVIEW_SKINS.some(skin => skin === value);
}

export function isBlogSkin(value: unknown): value is BlogSkin {
  return BLOG_SKINS.some(skin => skin === value);
}

export function resolveBlogSkin(stored: unknown, querySkin?: unknown): BlogSkin {
  if (isBlogSkin(querySkin)) return querySkin;
  return isBlogSkin(stored) && stored !== "magazine" ? stored : "quire";
}
