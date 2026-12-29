-- Explicit author intent only: pending scope, immutable input and receipt status remain unchanged.
ALTER TABLE novel_pending_operations ADD COLUMN retained_at TEXT;
