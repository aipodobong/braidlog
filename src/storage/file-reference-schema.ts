// The view is a write-only entry point. Its trigger runs in the source transaction,
// including guarded updates, imports, reply deletion and legacy share approval.
// No source text or share credential is persisted in the index.
export const referenceSources = [
  ["memo", "memos", "id", "id", "version", "content", "title"],
  ["comment", "comments", "id", "memo_id", null, "content"],
  ["snapshot", "memo_snapshots", "id", "memo_id", "version", "content"],
  ["share_title", "public_shares", "memo_id", "memo_id", "approved_version", "share_title"],
  ["share_copy", "public_shares", "memo_id", "memo_id", "approved_version", "share_content"],
  ["post", "public_posts", "id", "memo_id", "published_version", "content_md"],
] as const;

export function referenceInput(source: typeof referenceSources[number], prefix: string) {
  const [type, , id, memo, version, body, title] = source;
  return [`'${type}'`, prefix + id, prefix + memo, version ? prefix + version : "NULL",
    prefix + body, title ? prefix + title : "NULL"].join(", ");
}

// Mirror embedsFileKey's /files/ boundary. Walk only the new row, skipping
// directly to each path, then inspect at most 201 characters of its filename.
export const fileReferenceDDL = [
  `CREATE TABLE IF NOT EXISTS file_references (
    file_key TEXT NOT NULL, source_type TEXT NOT NULL, source_id TEXT NOT NULL,
    memo_id TEXT, source_version INTEGER, created_at TEXT NOT NULL,
    PRIMARY KEY (source_type, source_id, file_key))`,
  "CREATE INDEX IF NOT EXISTS idx_file_references_key ON file_references(file_key)",
  "CREATE TABLE IF NOT EXISTS schema_migrations_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  `CREATE VIEW IF NOT EXISTS file_reference_input (kind, source_id, memo_id, version, body, title)
    AS SELECT NULL,NULL,NULL,NULL,NULL,NULL WHERE 0`,
  `CREATE TRIGGER IF NOT EXISTS file_reference_sync INSTEAD OF INSERT ON file_reference_input BEGIN
    DELETE FROM file_references WHERE source_type = NEW.kind AND source_id = NEW.source_id;
    INSERT INTO file_references(file_key, source_type, source_id, memo_id, source_version, created_at)
    SELECT DISTINCT name, NEW.kind, NEW.source_id, NEW.memo_id, NEW.version, CURRENT_TIMESTAMP FROM (
      WITH RECURSIVE paths(rest) AS (
        VALUES (NEW.body), (NEW.title)
        UNION ALL SELECT substr(rest, instr(rest, '/files/') + 7) FROM paths WHERE instr(rest, '/files/') > 0
      ), names(candidate, n) AS (
        SELECT substr(rest, instr(rest, '/files/') + 7, 201), 0 FROM paths WHERE instr(rest, '/files/') > 0
        UNION ALL SELECT candidate, n+1 FROM names
          WHERE n < 200 AND substr(candidate, n+1, 1) GLOB '[A-Za-z0-9._-]'
      )
      SELECT substr(candidate, 1, n) AS name FROM names
        WHERE n > 0 AND substr(candidate, n+1, 1) NOT GLOB '[A-Za-z0-9._-]'
    );
  END`,
  ...referenceSources.flatMap(source => {
    const [type, table, id, , version, body, title] = source;
    const columns = [body, title, version].filter(Boolean).join(", ");
    const sync = `INSERT INTO file_reference_input VALUES (${referenceInput(source, "NEW.")});`;
    return [
      `CREATE TRIGGER IF NOT EXISTS refs_${type}_insert AFTER INSERT ON ${table} BEGIN ${sync} END`,
      `CREATE TRIGGER IF NOT EXISTS refs_${type}_update AFTER UPDATE OF ${columns} ON ${table} BEGIN ${sync} END`,
      `CREATE TRIGGER IF NOT EXISTS refs_${type}_delete AFTER DELETE ON ${table} BEGIN
        DELETE FROM file_references WHERE source_type = '${type}' AND source_id = OLD.${id};
      END`,
    ];
  }),
];
