ALTER TABLE memo_snapshots ADD COLUMN title TEXT NULL;
ALTER TABLE memo_snapshots ADD COLUMN content_bytes INTEGER NULL;
ALTER TABLE memo_snapshots ADD COLUMN lines_added INTEGER NULL;
ALTER TABLE memo_snapshots ADD COLUMN lines_removed INTEGER NULL;
