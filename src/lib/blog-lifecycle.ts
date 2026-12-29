import type { StatementSpec, StorageAdapter } from "../storage/adapter.js";

// Blog tables are optional. Only confirmed absence may skip cleanup. Any SQL
// error must abort the note mutation, including failures inside the batch.
export async function blogTransition(
  storage: StorageAdapter, id: string,
  action: "archived" | "trashed" | "restore" | "purge",
  version?: number, now?: string,
): Promise<StatementSpec[]> {
  if (!await storage.first("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'public_posts'")) return [];
  if (action === "purge") return [{ sql: "DELETE FROM public_posts WHERE memo_id = ?", params: [id] }];
  const restore = action === "restore";
  // Only a previously normal copy follows trash → restore. Archived copies stay private.
  return [{
    sql: `UPDATE public_posts SET status = ?${restore ? ", last_synced_at = ?" : ""}
          WHERE memo_id = ? AND status = ?
            AND EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND status = ?)`,
    params: [restore ? "normal" : action === "trashed" ? "deleted" : "archived",
      ...(restore ? [now!] : []), id, restore ? "deleted" : "normal", id, version!, restore ? "normal" : action],
  }];
}
