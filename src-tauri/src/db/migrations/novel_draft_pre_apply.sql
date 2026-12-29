-- Preserve the exact manuscript snapshot captured before applying a mobile draft.
ALTER TABLE novel_draft_inbox ADD COLUMN pre_apply_revision_id TEXT;
ALTER TABLE novel_draft_inbox ADD COLUMN pre_apply_title TEXT;
ALTER TABLE novel_draft_inbox ADD COLUMN pre_apply_content TEXT;
ALTER TABLE novel_draft_inbox ADD COLUMN pre_apply_sha256 TEXT;
ALTER TABLE novel_draft_inbox ADD COLUMN pre_apply_updated_at TEXT;
