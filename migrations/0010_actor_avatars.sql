-- Faces for the people and agents who write here.
--
-- An avatar used to be drawn from the name alone (a deterministic hue and initial), so everyone
-- looked right and nobody could look like themselves. This table keeps one override per actor:
-- an emoji, an https image URL, or a small raster image inlined as a data URI. The value is
-- validated on write (`src/lib/avatar-value.ts`) and never trusted as markup.
--
-- Additive and self-healed the same way as 0005/0006/0009: `CREATE TABLE IF NOT EXISTS`, so a
-- Worker isolate can run it on its first read, and a database that already migrated pays nothing.
CREATE TABLE IF NOT EXISTS actor_avatars (
  actor TEXT PRIMARY KEY,
  avatar_value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
