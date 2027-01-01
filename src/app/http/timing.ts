import type { MiddlewareHandler } from "hono";
import type { Variables } from "../types.js";

function now(): number {
  try {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  } catch {
    return Date.now();
  }
}

function measure(metric: "app" | "read"): MiddlewareHandler<{ Variables: Variables }> {
  return async (c, next) => {
    const start = now();
    await next();
    try {
      if (!c.finalized || !c.res) return;
      const duration = Math.max(0, now() - start).toFixed(1);
      const name = metric === "read" ? `read;desc="${c.get("readMode") ?? "full"}"` : "app";
      c.res.headers.append("Server-Timing", `${name};dur=${duration}`);
    } catch {
      // Timing is optional, including for responses with immutable headers.
    }
  };
}

export const withServerTiming = measure("app");
export const withReadTiming = measure("read");
