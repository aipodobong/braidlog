-- Repair copies left behind by the former best-effort cleanup. Never promote a private copy.
DELETE FROM public_posts WHERE NOT EXISTS (SELECT 1 FROM memos WHERE id = public_posts.memo_id);
UPDATE public_posts SET status = 'archived'
 WHERE status = 'normal' AND memo_id IN (SELECT id FROM memos WHERE status = 'archived');
UPDATE public_posts SET status = 'deleted'
 WHERE status = 'normal' AND memo_id IN (SELECT id FROM memos WHERE status = 'trashed');
