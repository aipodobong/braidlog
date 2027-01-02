import { z } from "zod";
import { parseFieldsParam } from "../../lib/search.js";
import { byteLimits, validMaxBytes } from "./read-format.js";

const keyword = z.string().trim().toLowerCase();
const positive = z.int().positive();
const schema = z.object({
  view: keyword.pipe(z.enum(["summary", "outline", "full", "meta", "status"])).default("full"),
  format: keyword.pipe(z.enum(["json", "toon"])).default("json"),
  since_version: positive.optional(),
  section: z.string().trim().min(1).optional(),
  depth: positive.max(6).optional(),
  occurrence: positive.default(1),
  from: z.string().trim().optional(),
  count: positive.max(200).default(20),
  todos: keyword.pipe(z.enum(["open", "done", "all"])).optional(),
  fields: z.string().optional(),
  include: keyword.pipe(z.enum(["content_md", "blocks", "all", "none"])).default("content_md"),
  fold: keyword.default(""),
  fallback: z.enum(["full", "outline"]).optional(),
  max_bytes: z.int().min(byteLimits.minimum).max(byteLimits.maximum).refine(validMaxBytes).optional(),
  with_share: z.union([z.boolean(), z.literal(1), z.literal(0), z.enum(["1", "true", "0", "false"])]).optional(),
});

export const readProperties = z.toJSONSchema(schema, { target: "draft-7" }).properties!;

// Validate even overridden selectors. since_version wins over section > window > todos > view.
// Missing history goes directly to fallback (default full), never back to a secondary selector.
function parse(args: Record<string, unknown>) {
  const result = schema.safeParse(args);
  if (!result.success) return { ok: false, code: "invalid_" + String(result.error.issues[0].path[0]) } as const;
  const o = result.data;
  const foldParts = o.fold.split(/[,\s]+/).filter(Boolean);
  if (foldParts.some(part => !["svg", "code", "all", "1", "true"].includes(part))) {
    return { ok: false, code: "invalid_fold" } as const;
  }
  const foldSvg = foldParts.some(part => ["svg", "all", "1", "true"].includes(part));
  const foldCode = foldParts.includes("code") || foldParts.includes("all");
  const hasSection = !!o.section;
  const hasFrom = o.from !== undefined;
  const hasTodos = !!o.todos;
  const regularMode = hasSection ? "section" : hasFrom ? "blocks" : hasTodos ? "todos" : o.view;
  return { ok: true, options: {
    view: o.view, format: o.format, sinceVersion: o.since_version ?? null, fallback: o.fallback,
    maxBytes: o.max_bytes, foldRaw: o.fold, foldSvg, foldCode, foldRequested: foldSvg || foldCode,
    hasSection, sectionParam: o.section ?? "", depth: o.depth ?? null, occurrence: o.occurrence,
    hasFrom, fromParam: o.from ?? "", countParam: o.count, hasTodos, todoFilter: o.todos ?? "open",
    regularMode, fieldsParam: parseFieldsParam(o.fields), include: o.include,
    withShare: [true, 1, "1", "true"].includes(o.with_share ?? false),
    unknownParams: Object.keys(args).filter(key => !Object.hasOwn(schema.shape, key)),
  }} as const;
}

export type ReadOptions = Extract<ReturnType<typeof parse>, { ok: true }>["options"];

export function parseReadOptionsFromQuery(params: URLSearchParams) {
  const args: Record<string, unknown> = Object.fromEntries(Array.from(params.keys(), key => [key, params.get(key)]));
  for (const key of ["since_version", "depth", "occurrence", "count", "max_bytes"]) {
    const value = params.get(key)?.trim();
    if (value && /^\d+$/.test(value)) args[key] = Number(value);
  }
  return parse(args);
}

export function parseReadOptionsFromMcp({ id, ...args }: Record<string, unknown>) {
  return parse(args);
}
