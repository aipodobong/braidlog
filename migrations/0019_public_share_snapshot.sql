-- Existing shares remain live until explicitly approved.
ALTER TABLE public_shares ADD COLUMN share_title TEXT;
ALTER TABLE public_shares ADD COLUMN share_content TEXT;
ALTER TABLE public_shares ADD COLUMN share_tags_json TEXT;
ALTER TABLE public_shares ADD COLUMN approved_version INTEGER;
