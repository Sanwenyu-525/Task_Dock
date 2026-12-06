-- v137：全书交付批次和不可变章节版本清单。TXT 位于当前 DB 同级的 novel-exports。
CREATE TABLE novel_exports (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  project_name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format = 'txt'),
  encoding TEXT NOT NULL CHECK (encoding = 'utf-8'),
  content_sha256 TEXT NOT NULL,
  byte_count INTEGER NOT NULL CHECK (byte_count > 0),
  word_count INTEGER NOT NULL CHECK (word_count >= 0),
  chapter_count INTEGER NOT NULL CHECK (chapter_count > 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  request_id TEXT NOT NULL DEFAULT '',
  request_actor TEXT NOT NULL DEFAULT '',
  UNIQUE (id, project_id),
  UNIQUE (relative_path)
);
CREATE INDEX idx_novel_exports_project ON novel_exports(project_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX uq_novel_exports_request ON novel_exports(project_id, request_actor, request_id)
  WHERE request_id <> '';

CREATE TABLE novel_export_chapters (
  export_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  chapter_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL,
  volume_id TEXT,
  volume_title TEXT NOT NULL DEFAULT '',
  revision_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL CHECK (revision_no >= 1),
  content_sha256 TEXT NOT NULL,
  word_count INTEGER NOT NULL CHECK (word_count >= 0),
  char_count INTEGER NOT NULL CHECK (char_count >= 0),
  PRIMARY KEY (export_id, position),
  UNIQUE (export_id, chapter_id),
  FOREIGN KEY (export_id, project_id) REFERENCES novel_exports(id, project_id) ON DELETE CASCADE
);
-- 清单只引用批次：删章节或清理正文版本后仍能识别已交付的具体内容版本与标题。
CREATE INDEX idx_novel_export_chapters_project ON novel_export_chapters(project_id, chapter_id);
CREATE TRIGGER novel_exports_immutable BEFORE UPDATE ON novel_exports
BEGIN SELECT RAISE(ABORT, '导出记录不可修改'); END;
CREATE TRIGGER novel_export_chapters_immutable BEFORE UPDATE ON novel_export_chapters
BEGIN SELECT RAISE(ABORT, '导出章节清单不可修改'); END;
