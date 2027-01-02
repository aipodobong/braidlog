import { isTransientStorageError } from "../../storage/transient.js";

export function redactLogPath(path: string) {
  const match = /^\/api\/(v1\/)?(public\/pages|comments|pages|files|tokens)(?=\/|$)(?:\/([^/?]+))?/.exec(path.split("?")[0]);
  if (!match) return "/:redacted";
  const [, prefix, resource, id] = match;
  const param = resource === "public/pages" ? "token" : resource === "comments" ? "cid" : resource === "files" ? "key" : "id";
  return "/api/" + (prefix ?? "") + resource + (id ? "/:" + param : "");
}

// Only emit fixed categories. Both provider messages and custom Error names are untrusted.
export function sanitizeLogDetail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error && /^(Type|Syntax|Range|Reference|URI)?Error$/.test(error.name) ? error.name : "Error";
  const cause = /database is locked|SQLITE_BUSY/i.test(message) ? "database_locked"
    : /no such table/i.test(message) ? "missing_table" : /no such column/i.test(message) ? "missing_column"
    : /constraint/i.test(message) ? "constraint" : /timed? out/i.test(message) ? "timeout" : "unknown";
  return name + (/D1_ERROR/i.test(message) ? ":D1_ERROR" : "") + ":" + cause +
    (isTransientStorageError(error) ? ":storage_unavailable:retryable" : ":nonretryable");
}
