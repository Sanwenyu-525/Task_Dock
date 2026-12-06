-- 本地登记不代表已发送；时间为作者登记时间。外部引用保留历史 ID。
CREATE TABLE novel_beta_read_rounds (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  export_id TEXT NOT NULL,
  reader TEXT NOT NULL CHECK (length(trim(reader)) BETWEEN 1 AND 160),
  created_at TEXT NOT NULL,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_novel_beta_read_rounds_project
  ON novel_beta_read_rounds(project_id, created_at DESC, id DESC);

CREATE TABLE novel_beta_read_feedback (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  round_id TEXT NOT NULL,
  chapter_id TEXT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 4000),
  created_at TEXT NOT NULL,
  issue_id TEXT,
  UNIQUE (id, project_id),
  FOREIGN KEY (round_id, project_id)
    REFERENCES novel_beta_read_rounds(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_beta_read_feedback_project
  ON novel_beta_read_feedback(project_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX uq_novel_beta_read_feedback_issue
  ON novel_beta_read_feedback(project_id, issue_id) WHERE issue_id IS NOT NULL;

CREATE TRIGGER novel_beta_read_rounds_immutable BEFORE UPDATE ON novel_beta_read_rounds
BEGIN SELECT RAISE(ABORT, '试读登记不可修改'); END;
CREATE TRIGGER novel_beta_read_feedback_immutable BEFORE UPDATE ON novel_beta_read_feedback
WHEN NEW.id IS NOT OLD.id OR NEW.project_id IS NOT OLD.project_id
  OR NEW.round_id IS NOT OLD.round_id OR NEW.chapter_id IS NOT OLD.chapter_id
  OR NEW.title IS NOT OLD.title OR NEW.body IS NOT OLD.body
  OR NEW.created_at IS NOT OLD.created_at OR OLD.issue_id IS NOT NULL
  OR NEW.issue_id IS NULL OR length(trim(NEW.issue_id)) = 0
BEGIN SELECT RAISE(ABORT, '试读反馈只能关联一次审校问题'); END;
