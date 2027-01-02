-- Generated from src/storage/file-reference-schema.ts
CREATE TABLE IF NOT EXISTS file_references (
    file_key TEXT NOT NULL, source_type TEXT NOT NULL, source_id TEXT NOT NULL,
    memo_id TEXT, source_version INTEGER, created_at TEXT NOT NULL,
    PRIMARY KEY (source_type, source_id, file_key));
CREATE INDEX IF NOT EXISTS idx_file_references_key ON file_references(file_key);
CREATE TABLE IF NOT EXISTS schema_migrations_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE VIEW IF NOT EXISTS file_reference_input (kind, source_id, memo_id, version, body, title)
    AS SELECT NULL,NULL,NULL,NULL,NULL,NULL WHERE 0;
CREATE TRIGGER IF NOT EXISTS file_reference_sync INSTEAD OF INSERT ON file_reference_input BEGIN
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
  END;
CREATE TRIGGER IF NOT EXISTS refs_memo_insert AFTER INSERT ON memos BEGIN INSERT INTO file_reference_input VALUES ('memo', NEW.id, NEW.id, NEW.version, NEW.content, NEW.title); END;
CREATE TRIGGER IF NOT EXISTS refs_memo_update AFTER UPDATE OF content, title, version ON memos BEGIN INSERT INTO file_reference_input VALUES ('memo', NEW.id, NEW.id, NEW.version, NEW.content, NEW.title); END;
CREATE TRIGGER IF NOT EXISTS refs_memo_delete AFTER DELETE ON memos BEGIN
        DELETE FROM file_references WHERE source_type = 'memo' AND source_id = OLD.id;
      END;
CREATE TRIGGER IF NOT EXISTS refs_comment_insert AFTER INSERT ON comments BEGIN INSERT INTO file_reference_input VALUES ('comment', NEW.id, NEW.memo_id, NULL, NEW.content, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_comment_update AFTER UPDATE OF content ON comments BEGIN INSERT INTO file_reference_input VALUES ('comment', NEW.id, NEW.memo_id, NULL, NEW.content, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_comment_delete AFTER DELETE ON comments BEGIN
        DELETE FROM file_references WHERE source_type = 'comment' AND source_id = OLD.id;
      END;
CREATE TRIGGER IF NOT EXISTS refs_snapshot_insert AFTER INSERT ON memo_snapshots BEGIN INSERT INTO file_reference_input VALUES ('snapshot', NEW.id, NEW.memo_id, NEW.version, NEW.content, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_snapshot_update AFTER UPDATE OF content, version ON memo_snapshots BEGIN INSERT INTO file_reference_input VALUES ('snapshot', NEW.id, NEW.memo_id, NEW.version, NEW.content, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_snapshot_delete AFTER DELETE ON memo_snapshots BEGIN
        DELETE FROM file_references WHERE source_type = 'snapshot' AND source_id = OLD.id;
      END;
CREATE TRIGGER IF NOT EXISTS refs_share_title_insert AFTER INSERT ON public_shares BEGIN INSERT INTO file_reference_input VALUES ('share_title', NEW.memo_id, NEW.memo_id, NEW.approved_version, NEW.share_title, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_share_title_update AFTER UPDATE OF share_title, approved_version ON public_shares BEGIN INSERT INTO file_reference_input VALUES ('share_title', NEW.memo_id, NEW.memo_id, NEW.approved_version, NEW.share_title, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_share_title_delete AFTER DELETE ON public_shares BEGIN
        DELETE FROM file_references WHERE source_type = 'share_title' AND source_id = OLD.memo_id;
      END;
CREATE TRIGGER IF NOT EXISTS refs_share_copy_insert AFTER INSERT ON public_shares BEGIN INSERT INTO file_reference_input VALUES ('share_copy', NEW.memo_id, NEW.memo_id, NEW.approved_version, NEW.share_content, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_share_copy_update AFTER UPDATE OF share_content, approved_version ON public_shares BEGIN INSERT INTO file_reference_input VALUES ('share_copy', NEW.memo_id, NEW.memo_id, NEW.approved_version, NEW.share_content, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_share_copy_delete AFTER DELETE ON public_shares BEGIN
        DELETE FROM file_references WHERE source_type = 'share_copy' AND source_id = OLD.memo_id;
      END;
CREATE TRIGGER IF NOT EXISTS refs_post_insert AFTER INSERT ON public_posts BEGIN INSERT INTO file_reference_input VALUES ('post', NEW.id, NEW.memo_id, NEW.published_version, NEW.content_md, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_post_update AFTER UPDATE OF content_md, published_version ON public_posts BEGIN INSERT INTO file_reference_input VALUES ('post', NEW.id, NEW.memo_id, NEW.published_version, NEW.content_md, NULL); END;
CREATE TRIGGER IF NOT EXISTS refs_post_delete AFTER DELETE ON public_posts BEGIN
        DELETE FROM file_references WHERE source_type = 'post' AND source_id = OLD.id;
      END;
