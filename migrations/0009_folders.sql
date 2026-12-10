-- Folders that exist without a note.
--
-- Until now a folder was only the value of `memos.folder`, so an empty folder could not exist
-- and the sidebar's `+` had nothing to insert into. The path is the primary key (the same
-- normalised form `memos.folder` stores); renaming or deleting a folder rewrites the notes
-- first and the rows here after them.
CREATE TABLE IF NOT EXISTS folder_defs (
  path TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
