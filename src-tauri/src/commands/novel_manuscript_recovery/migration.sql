-- 本机正文检查点不推进正式正文版本，也不进入跨设备备份。
CREATE TABLE novel_manuscript_recovery_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  base_sha256 TEXT NOT NULL CHECK (length(base_sha256) = 64),
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  content TEXT NOT NULL,
  content_bytes INTEGER NOT NULL CHECK (content_bytes BETWEEN 0 AND 8388608),
  selection_start INTEGER NOT NULL CHECK (selection_start >= 0),
  selection_end INTEGER NOT NULL CHECK (selection_end >= selection_start),
  scroll_top REAL NOT NULL CHECK (scroll_top >= 0),
  updated_at TEXT NOT NULL,
  cleared INTEGER NOT NULL DEFAULT 0 CHECK (cleared IN (0, 1)),
  FOREIGN KEY (chapter_id, project_id) REFERENCES novel_chapters(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_manuscript_recovery_chapter
  ON novel_manuscript_recovery_drafts(project_id, chapter_id, cleared, updated_at DESC);
