import { ensureFileReferences } from "./app/files/references.js";
import { createBraidlogApp, withSecurityHeaders } from "./app.js";
import { GENERATED_BUILD_SHA, GENERATED_DEPLOYED_AT } from "./generated-build-info.js";
import { aiAnswerText, normalizeInsightText } from "./lib/insight-text.js";
import type { AiAdapter } from "./storage/adapter.js";
import { TranscribeError } from "./storage/adapter.js";
import { R2BlobAdapter } from "./storage/blob-adapter.js";
import { CloudflareVectorAdapter, D1StorageAdapter } from "./storage/d1-adapter.js";
import {
  AVATAR_DDL,
  BLOG_DDL,
  FILES_DDL,
  GUARDRAIL_COLUMNS,
  FOLDER_DDL,
  HUMAN_AUTH_DDL,
  MENTIONS_DDL,
  SHARE_DDL,
  ensureBlogColumns as ensureBlogColumnsStorage,
  ensureShareColumns,
  ensureCommentColumns as ensureCommentColumnsStorage,
  ensureNoteColumns as ensureNoteColumnsStorage,
  ensureOpsSchema,
} from "./storage/schema.js";
import { flipDuePosts } from "./lib/publish-schedule.js";

export interface Env {
  DB: D1Database;
  /** Optional R2 bucket for note attachments (`wrangler r2 bucket create`). */
  BUCKET?: R2Bucket;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  VECTORIZE?: VectorizeIndex;
  AI?: Ai;
  XAI_API_KEY?: string;
  BOOTSTRAP_TOKEN?: string;
  BOOTSTRAP_READ_TOKEN?: string;
  /** Extra human ids for the actor badge, comma-separated (`humanActors` in note-utils.ts). */
  HUMAN_ACTORS?: string;
  BUILD_SHA?: string;
  DEPLOYED_AT?: string;
  READ_ONLY_DEMO?: string;
  /** Trust `X-Forwarded-For` behind your own proxy. Unset on the plain Workers route. */
  TRUST_PROXY?: string;
  /** Rows written per UTC day before the breaker warns (70%) / stops bookkeeping writes (85%). */
  D1_DAILY_WRITE_BUDGET?: string;
  /** Web Push (VAPID). All three absent means the feature is off and a write skips the dispatch. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

/**
 * The one Workers AI model this Worker calls, for the note insight and for search-keyword
 * expansion. Gemma 4 26B A4B is a MoE model (26B total, 4B active) from the Workers AI catalog
 * and answers Korean without translating the note's code or identifiers first.
 *
 * It replaced `@cf/meta/llama-3.2-3b-instruct`, whose Korean came back short and whose answer
 * shape left the insight panel half-empty. When the model changes, `model` in an insight response
 * changes with it — that field is how a live check proves which model answered.
 */
const WORKERS_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
/** Workers AI Whisper models: turbo first (46.63 neurons/min), legacy as fallback (41.14/min). */
const TRANSCRIBE_MODEL = "@cf/openai/whisper-large-v3-turbo";
const TRANSCRIBE_FALLBACK_MODEL = "@cf/openai/whisper";
const TRANSCRIBE_RATE_LIMIT_RE = /429|rate.?limit|too many requests|neuron|quota|exceeded|capacity/i;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function transcribeTextOf(answer: unknown): string {
  if (typeof answer === "string") return answer.trim();
  if (answer && typeof answer === "object") {
    const text = (answer as { text?: unknown }).text;
    if (typeof text === "string") return text.trim();
  }
  return "";
}

/** The chat input this Worker sends: one shape, so the two callers cannot drift apart. */
type WorkersAiChatInput = {
  messages: Array<{ role: "system" | "user"; content: string }>;
  max_tokens?: number;
  /** 0 for the synonym expander: the same miss must get the same keywords on any isolate. */
  temperature?: number;
  /** Gemma 4 thinks before it answers unless told not to (see `runWorkersAi`). */
  chat_template_kwargs?: { enable_thinking?: boolean };
};

/**
 * Runs one prompt on the model, twice at most, and returns its text.
 *
 * `chat_template_kwargs.enable_thinking` is false on purpose. The model page defaults it to true,
 * and with thinking on the same note sometimes came back with an empty answer: the reasoning ran
 * on and the visible content had no budget left. A summary needs no deliberation, and what the
 * panel shows is the answer, not the thinking.
 *
 * An empty answer is retried once and then thrown. An insight that quietly fell back to the
 * rule-based text looked identical to a working model — that is what hid the missing `ai` binding
 * in staging — so a failure has to reach the caller.
 */
async function runWorkersAi(env: Env, purpose: string, input: WorkersAiChatInput): Promise<string> {
  if (!env.AI) return "";
  const body = { ...input, chat_template_kwargs: { ...input.chat_template_kwargs, enable_thinking: false } };
  let lastKeys = "";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let answer: unknown;
    try {
      answer = await env.AI.run(
        WORKERS_AI_MODEL as Parameters<Ai["run"]>[0],
        body as unknown as Parameters<Ai["run"]>[1],
      );
    } catch (err) {
      const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      console.error(`workers_ai_failed ${JSON.stringify({ model: WORKERS_AI_MODEL, purpose, attempt, detail })}`);
      throw new Error(`${purpose}: ${WORKERS_AI_MODEL} — ${detail}`);
    }
    const text = normalizeInsightText(aiAnswerText(answer));
    if (text) return text;
    lastKeys = answer && typeof answer === "object" ? Object.keys(answer as object).join(",") : typeof answer;
    console.error(`workers_ai_empty ${JSON.stringify({ model: WORKERS_AI_MODEL, purpose, attempt, keys: lastKeys })}`);
  }
  // Answering with "" would store an empty insight over the last good one.
  throw new Error(`${purpose}: ${WORKERS_AI_MODEL} — empty answer (fields: ${lastKeys})`);
}

function createWorkerAi(env: Env): AiAdapter | undefined {
  if (!env.AI && !env.XAI_API_KEY) return undefined;
  // One prompt, three sections: the AI insight is read beside the note on a Korean screen, so
  // the answer is Korean Markdown in the same shape the rule-based insight uses (핵심 요약 /
  // 주요 포인트 / 다음 액션). It used to be `Summarize concisely in markdown.`, which came back as
  // an English paragraph with a heading the panel did not expect.
  //
  // The note is often about code, so the prompt separates what may be reworded from what may not:
  // prose is summarised in Korean, while a fenced block, a `inline` span, a variable name
  // (`api_key`), a path and a command stay exactly as written — a summary that renames `_` into a
  // space or translates `deploy` is wrong even though it reads well.
  const SUMMARY_PROMPT = [
    "너는 Braidlog 노트 한 건을 한국어 Markdown으로 정리하는 요약기다.",
    "노트를 읽고 아래 세 구획을 이 순서와 제목 그대로 쓴다.",
    "",
    "### 핵심 요약",
    "노트가 말한 것만으로 2~3문장. 노트에 없는 내용은 쓰지 않는다.",
    "",
    "### 주요 포인트",
    "노트가 실제로 다룬 항목을 '- ' 불릿 3~6개로. 노트가 뒷받침하지 않는 주장은 넣지 않는다. 불릿 줄은 한 줄로 끝낸다.",
    "",
    "### 다음 액션",
    "노트에 적힌 미완료 작업(`- [ ]`)이 있을 때만 이 제목과 '- ' 불릿을 쓴다. 미완료 작업이 없으면 '### 다음 액션' 구획 자체를 생략한다.",
    "",
    "지킬 것:",
    "- 제목 줄은 '### 핵심 요약', '### 주요 포인트', '### 다음 액션' 글자 그대로. 다른 제목·서문·맺음말·메타 설명 금지.",
    "- 코드블록(```)은 여는·닫는 표시와 언어 이름까지 원문 그대로 옮기되, '- ' 불릿 안에 넣지 않는다. 코드가 꼭 필요하면 불릿에는 `인라인 코드`로 이름만 쓰고, 블록은 목록 밖 독립 문단으로 둔다.",
    "- 인라인 코드(`…`), 변수명·함수명·파일명·경로·명령어·식별자는 번역하지 않고 원문 그대로 둔다. `_`를 공백으로 바꾸거나 대소문자를 바꾸지 않는다.",
    "- 숫자·단위·날짜·버전·커밋 해시는 노트에 적힌 값을 그대로 쓴다.",
    "- 노트가 다른 언어로 쓰였으면 고유명사와 핵심 원문 문장은 그대로 두고, 설명만 한국어로 쓴다.",
    "- 노트에 없는 추측·평가·인사말은 넣지 않는다.",
  ].join("\n");
  const adapter: AiAdapter = {
    async expandQuery(query: string): Promise<string[]> {
      if (!env.AI) return [];
      const text = await runWorkersAi(env, "expand_failed", {
        max_tokens: 256,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: `Extract 3 to 5 Korean/English search keywords or synonyms for: "${query}". Reply as comma-separated words only, no sentence.`,
          },
        ],
      });
      return text
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
        .slice(0, 5);
    },
    async summarize(content: string, prompt?: string) {
      if (env.XAI_API_KEY) {
        const resp = await fetch("https://api.x.ai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.XAI_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "grok-3-mini",
            // An unset cap let the provider answer with a short default; ask for a summary long
            // enough to finish its last sentence instead.
            max_tokens: 1024,
            messages: [
              { role: "system", content: prompt ?? SUMMARY_PROMPT },
              { role: "user", content: content.slice(0, 8000) },
            ],
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const text = data.choices?.[0]?.message?.content;
          if (text) return { model: "grok-3-mini", summary: text };
        }
      }
      if (env.AI) {
        // A system message carries the shape and the user message carries the note: the model
        // follows the three headings more reliably than when prompt and note are one blob.
        const summary = await runWorkersAi(env, "insight_failed", {
          max_tokens: 2048,
          messages: [
            { role: "system", content: prompt ?? SUMMARY_PROMPT },
            { role: "user", content: content.slice(0, 12000) },
          ],
        });
        return { model: WORKERS_AI_MODEL, summary };
      }
      return { model: "none", summary: "" };
    },
  };
  if (env.AI) {
    adapter.transcribe = async (audio, opts) => {
      const ai = env.AI!;
      const language = opts.language ?? "ko";
      try {
        const answer = await ai.run(
          TRANSCRIBE_MODEL as Parameters<Ai["run"]>[0],
          { audio: bytesToBase64(audio), language, task: "transcribe", vad_filter: true } as unknown as Parameters<Ai["run"]>[1],
        );
        return { text: transcribeTextOf(answer), model: TRANSCRIBE_MODEL };
      } catch (err) {
        const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        console.error(`workers_ai_transcribe_failed ${JSON.stringify({ model: TRANSCRIBE_MODEL, detail })}`);
        if (TRANSCRIBE_RATE_LIMIT_RE.test(detail)) throw new TranscribeError("rate_limited", detail);
        // Model unavailable / input-shape difference → try the legacy Whisper once (it takes byte arrays).
        try {
          const answer = await ai.run(
            TRANSCRIBE_FALLBACK_MODEL as Parameters<Ai["run"]>[0],
            { audio: Array.from(audio), language } as unknown as Parameters<Ai["run"]>[1],
          );
          return { text: transcribeTextOf(answer), model: TRANSCRIBE_FALLBACK_MODEL };
        } catch (err2) {
          const detail2 = err2 instanceof Error ? `${err2.name}: ${err2.message}` : String(err2);
          console.error(`workers_ai_transcribe_failed ${JSON.stringify({ model: TRANSCRIBE_FALLBACK_MODEL, detail: detail2 })}`);
          if (TRANSCRIBE_RATE_LIMIT_RE.test(detail2)) throw new TranscribeError("rate_limited", detail2);
          throw new TranscribeError("model_failed", detail2);
        }
      }
    };
  }
  return adapter;
}

/**
 * The cursor index from `migrations/0012_event_cursor_index.sql`, ensured once per isolate.
 *
 * An open SSE stream polls `memos` by `updated_at` once a second, and the only other index on that
 * column leads with `status`, so without this one every stream would scan the table. The migration
 * is the normal path; this covers a deploy-only token that cannot run `wrangler d1 migrations
 * apply`. Best effort in every sense: a failure is logged and never fails a request, and the poll
 * still answers correctly (just slower) without it.
 */
let cursorIndexReady: Promise<void> | null = null;
function ensureCursorIndex(db: D1Database): Promise<void> {
  if (!cursorIndexReady) {
    cursorIndexReady = db
      .prepare("CREATE INDEX IF NOT EXISTS idx_memos_updated ON memos(updated_at, id)")
      .run()
      .then(() => undefined)
      .catch((err) => {
        cursorIndexReady = null;
        console.error("cursor_index_failed", err instanceof Error ? err.message : String(err));
      });
  }
  return cursorIndexReady;
}

/** Memoised per isolate: the DDL runs once, and every later request skips it. */
let extraSchemaReady: Promise<void> | null = null;
function ensureHumanSchema(db: D1Database): Promise<void> {
  if (!extraSchemaReady) {
    extraSchemaReady = db
      .batch([...HUMAN_AUTH_DDL, ...SHARE_DDL, ...FOLDER_DDL, ...AVATAR_DDL].map((sql) => db.prepare(sql)))
      .then(() => undefined)
      .catch((err) => {
        // Let the next request try again instead of caching a failure forever.
        extraSchemaReady = null;
        console.error("human_auth_schema_failed", err instanceof Error ? err.message : String(err));
        throw err;
      });
  }
  return extraSchemaReady;
}

/**
 * The D1 attachment fallback table from `migrations/0014_file_blobs.sql`, ensured once per
 * isolate. Only touched when the first attachment operation hits the fallback adapter.
 */
let filesSchemaReady: Promise<void> | null = null;
export async function ensureFilesSchemaD1(db: D1Database): Promise<void> {
  await db.batch(FILES_DDL.map((sql) => db.prepare(sql)));
}
function ensureFilesSchema(db: D1Database): Promise<void> {
  if (!filesSchemaReady) {
    filesSchemaReady = ensureFilesSchemaD1(db).catch((err) => {
      filesSchemaReady = null;
      console.error("files_schema_failed", err instanceof Error ? err.message : String(err));
      throw err;
    });
  }
  return filesSchemaReady;
}

/**
 * The guardrail columns and the mentions table from `0008_agent_guardrails.sql`.
 *
 * A deploy-only API token cannot run `wrangler d1 migrations apply`, so the same shape is
 * ensured here on the first request of an isolate. `ALTER TABLE ADD COLUMN` has no
 * `IF NOT EXISTS`, hence the `PRAGMA table_info` read first; both calls happen once.
 */
let guardrailSchemaReady: Promise<void> | null = null;
function ensureGuardrailSchema(db: D1Database): Promise<void> {
  if (!guardrailSchemaReady) {
    guardrailSchemaReady = (async () => {
      const columns = async (table: string): Promise<string[]> => {
        const res = await db.prepare(`PRAGMA table_info(${table})`).all<{ name?: string }>();
        return (res.results ?? []).map((row) => String(row.name ?? "")).filter(Boolean);
      };
      const statements: D1PreparedStatement[] = [];
      const tables = [...new Set(GUARDRAIL_COLUMNS.map((c) => c.table))];
      // The three PRAGMAs travel together (one round trip) instead of one after another: on a cold
      // isolate this runs before every request, and each awaited D1 call is a network hop.
      const existingByTable = await Promise.all(tables.map((table) => columns(table)));
      tables.forEach((table, index) => {
        const existing = existingByTable[index] ?? [];
        for (const row of GUARDRAIL_COLUMNS.filter((c) => c.table === table)) {
          if (!existing.includes(row.column)) statements.push(db.prepare(row.ddl));
        }
      });
      statements.push(...MENTIONS_DDL.map((sql) => db.prepare(sql)));
      if (statements.length > 0) await db.batch(statements);
    })().catch((err) => {
      // Let the next request try again instead of caching a failure forever.
      guardrailSchemaReady = null;
      console.error("guardrail_schema_failed", err instanceof Error ? err.message : String(err));
      throw err;
    });
  }
  return guardrailSchemaReady;
}

/**
 * The public-blog tables from `migrations/0011_public_blog.sql`, ensured once per isolate.
 *
 * This ran on every request: five `PRAGMA table_info` reads plus the `CREATE TABLE IF NOT
 * EXISTS` batch, which on `/blog` was 21 of the 24 D1 statements one page load cost (E1). The
 * migration is still the normal path; this is only for a deploy-only token that cannot run one.
 *
 * Batch 9-D: every statement goes through `prepare(...).run()`. `D1Database.exec()` splits its
 * input on **newlines** and runs each line as a statement, so a multi-line `CREATE TABLE` reached
 * it as `CREATE TABLE IF NOT EXISTS blog_subscribers (` and answered `incomplete input` — this
 * fallback never created anything, and because the failed promise was cleared for a retry, every
 * single request paid the five PRAGMAs and the failed DDL again and logged the error. A newline is
 * only whitespace to a prepared statement. The local `workerd` suite
 * (`tests/workerd/batch9-d.workerd.test.ts`) proves the tables land on a bare D1.
 */
let blogSchemaReady: Promise<void> | null = null;
function ensureBlogSchema(db: D1Database): Promise<void> {
  if (!blogSchemaReady) {
    blogSchemaReady = (async () => {
      await ensureBlogSchemaD1(db);
      // The extra columns ride in the same memoised promise. The route layer used to ask for
      // them (`PRAGMA table_info`) from a flag inside the per-request app instance, so every
      // request repeated the two reads even though the tables were already warm.
      await ensureBlogColumnsSafe(db);
    })().catch((err) => {
      // Let the next request try again instead of caching a failure forever.
      blogSchemaReady = null;
      console.error("public_blog_schema_failed", err instanceof Error ? err.message : String(err));
      throw err;
    });
  }
  return blogSchemaReady;
}

/** The same ensure, written for D1's own statement API (exported so the `workerd` suite can call it). */
export async function ensureBlogSchemaD1(db: D1Database): Promise<void> {
  // `db.batch` sends all nine IF NOT EXISTS statements in one round trip; awaiting them one by
  // one cost nine D1 trips on every fresh isolate — the bulk of the ~1.2 s `/blog` cold answer.
  await db.batch(BLOG_DDL.map((sql) => db.prepare(sql)));
}

/**
 * The cron entry point (`triggers.crons` in the wrangler config, every minute).
 *
 * One job, and it is idempotent: any post whose scheduled minute has arrived becomes live. A run
 * that fails or is cut short leaves its rows `pending`, and the next minute picks them up — which
 * is why the trigger needs no state of its own. `/api/v1/public-posts/run-due` calls the same
 * function so a deployment without cron triggers still publishes.
 */
async function runScheduledPublish(env: Env, ctx: ExecutionContext): Promise<void> {
  const storage = new D1StorageAdapter(env.DB);
  await ensureBlogSchema(env.DB).catch(() => undefined);
  await ensureBlogColumnsSafe(env.DB).catch(() => undefined);
  const result = await flipDuePosts(storage).catch((err) => {
    console.error("scheduled_publish_failed", err instanceof Error ? err.message : String(err));
    return { flipped: 0, fallback: 0, ids: [] as string[] };
  });
  if (result.flipped > 0) {
    console.log(JSON.stringify({ evt: "scheduled_publish", ...result }));
  }
  ctx.waitUntil(Promise.resolve());
}

/**
 * The blog columns added after `0011`, ensured once per isolate for a deploy token that cannot
 * run `wrangler d1 migrations apply`. D1 has no `ADD COLUMN IF NOT EXISTS`, so the helper reads
 * `PRAGMA table_info` first and adds only what is missing.
 */
let blogColumnsReady: Promise<void> | null = null;
function ensureBlogColumnsSafe(db: D1Database): Promise<void> {
  if (!blogColumnsReady) {
    blogColumnsReady = ensureBlogColumnsStorage(new D1StorageAdapter(db)).catch((err) => {
      blogColumnsReady = null;
      console.error("blog_columns_failed", err instanceof Error ? err.message : String(err));
      throw err;
    });
  }
  return blogColumnsReady;
}

let shareColumnsReady: Promise<void> | null = null;
function ensureShareColumnsSafe(db: D1Database): Promise<void> {
  if (!shareColumnsReady) {
    shareColumnsReady = ensureHumanSchema(db)
      .then(() => ensureShareColumns(new D1StorageAdapter(db)))
      .catch((error) => {
        shareColumnsReady = null;
        throw error;
      });
  }
  return shareColumnsReady;
}

/** `comments.parent_id` (0015) — once per isolate, PRAGMA-guarded, for deploy-only tokens. */
let commentColumnsReady: Promise<void> | null = null;
function ensureCommentColumnsSafe(db: D1Database): Promise<void> {
  if (!commentColumnsReady) {
    commentColumnsReady = ensureCommentColumnsStorage(new D1StorageAdapter(db)).catch((err) => {
      commentColumnsReady = null;
      console.error("comment_columns_failed", err instanceof Error ? err.message : String(err));
      throw err;
    });
  }
  return commentColumnsReady;
}

/** `memos.superseded_by` (0016) — once per isolate, PRAGMA-guarded, for deploy-only tokens. */
let noteColumnsReady: Promise<void> | null = null;
function ensureNoteColumnsSafe(db: D1Database): Promise<void> {
  if (!noteColumnsReady) {
    noteColumnsReady = ensureNoteColumnsStorage(new D1StorageAdapter(db)).catch((err) => {
      noteColumnsReady = null;
      console.error("note_columns_failed", err instanceof Error ? err.message : String(err));
      throw err;
    });
  }
  return noteColumnsReady;
}

/**
 * The Phase 3/4 ops tables + blog columns, once per isolate.
 *
 * The app context memoises `ensureOpsTables` per app, but the Worker builds a new app per request,
 * so that promise covered one request: every authenticated call's telemetry tail re-ran 5
 * `CREATE … IF NOT EXISTS` statements plus 2 `PRAGMA table_info` reads on D1. The Worker shares
 * this module-level promise instead (the blog columns are already ensured by `ensureBlogSchema`).
 */
let opsSchemaReady: Promise<void> | null = null;
let referencesReady: Promise<void> | undefined;
function ensureOpsTablesSafe(db: D1Database): Promise<void> {
  if (!opsSchemaReady) {
    opsSchemaReady = ensureOpsSchema(new D1StorageAdapter(db)).catch((err) => {
      opsSchemaReady = null;
      console.error("ops_schema_failed", err instanceof Error ? err.message : String(err));
      throw err;
    });
  }
  return opsSchemaReady;
}

export default {
  /** The cron handler: Cloudflare calls this on the schedule, never a reader. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    await runScheduledPublish(env, ctx);
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    // `/.well-known/*` is discovery metadata, not a page: the SPA fallback used to answer it
    // with index.html and a 200, which told a probe that a well-known document existed when it
    // did not. A plain 404 is the honest answer until a real well-known route is added.
    if (url.pathname.startsWith("/.well-known/")) {
      return withSecurityHeaders(
        new Response("404 Not Found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        }),
      );
    }

    // Non-UI paths an agent may try by mistake: `/health`, `/openapi.json`, `/mcp`,
    // `/llms-full.txt`, `/llm.txt` are not pages of the app. The assets SPA fallback used to
    // answer them with index.html and a 200, which looks like a document exists. GET/HEAD is a
    // plain 404; a write method on such a path is 405 with `Allow`.
    const NOT_UI_PATHS = new Set(["/health", "/openapi.json", "/mcp", "/llms-full.txt", "/llm.txt"]);
    if (NOT_UI_PATHS.has(url.pathname)) {
      const method = request.method.toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        return withSecurityHeaders(
          new Response("405 Method Not Allowed", {
            status: 405,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", Allow: "GET, HEAD" },
          }),
        );
      }
      return withSecurityHeaders(
        new Response("404 Not Found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        }),
      );
    }

    // `/p/shr_<token>` is a private share link and belongs to the SPA: the route layer only
    // knows public posts, so it answered such a path with plain 404 text and the reader never
    // reached the app. Serve the built `index.html` here, before the worker-first routes run.
    const isSharePath = /^\/(?:en\/)?p\/shr_[A-Za-z0-9]+\/?$/.test(url.pathname);
    if (isSharePath && env.ASSETS && (request.method === "GET" || request.method === "HEAD")) {
      // `/index.html` answers a 307 redirect to `/` under the assets binding's html handling, so
      // the shell is read from `/` itself (otherwise `shell.ok` is false and the SPA fallback below
      // serves the page without the alternate link).
      const shell = await env.ASSETS.fetch(new Request(new URL("/", url).toString(), request));
      if (shell.ok) {
        // The page announces its Markdown twin (`<share-url>.md`) to readers and crawlers.
        let body: BodyInit | null = shell.body;
        if (request.method !== "HEAD") {
          const html = await shell.text();
          const href = `${url.pathname.replace(/\/$/, "")}.md`;
          body = html.replace(
            "</head>",
            `<link rel="alternate" type="text/markdown" href="${href.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)}">\n</head>`,
          );
        }
        return withSecurityHeaders(
          new Response(body, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              "x-robots-tag": "noindex",
            },
          }),
        );
      }
    }
    const isPublicBlogRoute =
      url.pathname === "/blog" ||
      url.pathname.startsWith("/blog/") ||
      url.pathname === "/en/blog" ||
      url.pathname.startsWith("/en/blog/") ||
      (url.pathname.startsWith("/p/") && (!url.pathname.startsWith("/p/shr_") || url.pathname.endsWith(".md"))) ||
      (url.pathname.startsWith("/en/p/") && (!url.pathname.startsWith("/en/p/shr_") || url.pathname.endsWith(".md"))) ||
      url.pathname === "/sitemap.xml" ||
      url.pathname === "/robots.txt" ||
      url.pathname === "/rss.xml" ||
      url.pathname === "/en/rss.xml" ||
      url.pathname === "/ads.txt" ||
      url.pathname === "/terms" ||
      url.pathname === "/privacy" ||
      url.pathname === "/en/terms" ||
      url.pathname === "/en/privacy";
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/llms.txt" && !isPublicBlogRoute && env.ASSETS) {
      const assetResp = await env.ASSETS.fetch(request);
      // A build asset that does not exist must not be answered with the SPA's index.html: the
      // browser would try to execute an HTML page as a module (`text/html`, "Expected a
      // JavaScript module"). The assets binding applies the SPA fallback itself, so a
      // `text/html` answer on an /assets, /viewer or /vendor path is a miss.
      const isBuildAsset = /^\/(?:assets|viewer|vendor)\//.test(url.pathname);
      const contentType = assetResp.headers.get("content-type") ?? "";
      if (isBuildAsset && (assetResp.status === 404 || contentType.includes("text/html"))) {
        return withSecurityHeaders(
          new Response("404 Not Found", {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          }),
        );
      }
      // Assets bypass Hono, so the CSP / no-referrer headers are added here too.
      if (assetResp.status !== 404) return withSecurityHeaders(assetResp);
    }

    // Columns the routes below select unconditionally (`locked`, `allowed_folders`, ...) must
    // exist before the app runs a query; this is a memoised no-op after the first request.
    // A cold isolate can meet a transient D1 failure here: answer a retryable 503 instead of
    // letting the rejection escape as Cloudflare error 1101 ("Worker threw an exception").
    try {
      await ensureGuardrailSchema(env.DB);
      await ensureBlogSchema(env.DB);
      await ensureShareColumnsSafe(env.DB);
      await ensureCommentColumnsSafe(env.DB);
      await ensureNoteColumnsSafe(env.DB);
      await ensureOpsTablesSafe(env.DB);
    } catch (error) {
      console.error("schema_ensure_failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      return withSecurityHeaders(
        new Response("ERR|storage_unavailable", {
          status: 503,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "retry-after": "2" },
        }),
      );
    }
    await ensureCursorIndex(env.DB);
    // Phase 3 (9-A): the app wraps this adapter in a write counter, which feeds the day's budget.
    const storage = new D1StorageAdapter(env.DB);
    if (!referencesReady) {
      referencesReady = ensureFileReferences(storage).catch(() => { referencesReady = undefined; });
      ctx.waitUntil(referencesReady);
    }
    const vector = env.VECTORIZE && env.AI ? new CloudflareVectorAdapter(env.VECTORIZE, env.AI, undefined, storage) : undefined;
    const bootstrapTokens: Record<string, { agentId: string; role: "read" | "write" | "admin" }> = {};
    if (env.BOOTSTRAP_TOKEN) {
      bootstrapTokens[env.BOOTSTRAP_TOKEN] = { agentId: "owner-bootstrap", role: "admin" };
    }
    if (env.BOOTSTRAP_READ_TOKEN) {
      bootstrapTokens[env.BOOTSTRAP_READ_TOKEN] = { agentId: "demo-visitor", role: "read" };
    }

    const app = createBraidlogApp({
      storage,
      dailyWriteBudget: Number(env.D1_DAILY_WRITE_BUDGET ?? 0) || undefined,
      webPush:
        env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
          ? {
              publicKey: env.VAPID_PUBLIC_KEY,
              privateKey: env.VAPID_PRIVATE_KEY,
              subject: env.VAPID_SUBJECT ?? "mailto:owner@example.com",
            }
          : undefined,
      vector,
      ai: createWorkerAi(env),
      // R2 when bound; otherwise the app context builds the D1 `files` table fallback.
      blob: env.BUCKET ? new R2BlobAdapter(env.BUCKET) : undefined,
      ensureFilesSchema: env.BUCKET ? undefined : () => ensureFilesSchema(env.DB),
      buildSha: env.BUILD_SHA && env.BUILD_SHA !== "v2.0.0-staging" ? env.BUILD_SHA : GENERATED_BUILD_SHA,
      deployedAt: env.DEPLOYED_AT ?? GENERATED_DEPLOYED_AT,
      readOnlyDemo: env.READ_ONLY_DEMO === "true",
      humanActors: env.HUMAN_ACTORS,
      trustProxy: env.TRUST_PROXY === "true",
      bootstrapTokens: Object.keys(bootstrapTokens).length > 0 ? bootstrapTokens : undefined,
      // The human sign-in tables are created on first use when `wrangler d1 migrations apply`
      // could not run (a deploy-only API token cannot touch D1). See storage/schema.ts.
      ensureHumanSchema: () => ensureHumanSchema(env.DB),
      // The route layer's own `ensureBlogTables()` then costs one memoised promise instead of
      // fifteen `CREATE TABLE IF NOT EXISTS` statements per request.
      ensureBlogSchema: () => ensureBlogSchema(env.DB),
      // Same per-isolate sharing for the ops tables: the in-app promise only lives for one request.
      sharedOpsTables: () => ensureOpsTablesSafe(env.DB),
    });
    return app.fetch(request, env, ctx);
  },
};
