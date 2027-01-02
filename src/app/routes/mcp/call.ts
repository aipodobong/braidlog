import type { Context } from "hono";
import type { Variables } from "../../types.js";
import type { AppContext } from "../../context.js";

export interface ToolCall {
  ctx: AppContext;
  c: Context<{ Variables: Variables }>;
  name: string;
  args: Record<string, unknown>;
  rpcId: string | number | null;
  rpcError(code: number, message: string, errCode?: string): Response;
  textResult(body: unknown): Response;
  rawTextResult(text: string): Response;
}
