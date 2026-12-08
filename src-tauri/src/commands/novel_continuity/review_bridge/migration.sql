-- 显式转换的不可变来源。可删除对象使用历史 ID，删除发现/问题不抹去证据或允许重复转换。
CREATE TABLE novel_continuity_review_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  finding_id TEXT NOT NULL CHECK (length(trim(finding_id)) BETWEEN 1 AND 200),
  issue_id TEXT NOT NULL CHECK (length(trim(issue_id)) BETWEEN 1 AND 200),
  review_round_id TEXT NOT NULL CHECK (length(trim(review_round_id)) BETWEEN 1 AND 200),
  finding_revision INTEGER NOT NULL CHECK (finding_revision >= 0),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, finding_id),
  UNIQUE (project_id, issue_id)
);
CREATE INDEX idx_novel_continuity_review_links_round
  ON novel_continuity_review_links(project_id, review_round_id);
CREATE TRIGGER novel_continuity_review_links_immutable
BEFORE UPDATE ON novel_continuity_review_links
BEGIN SELECT RAISE(ABORT, '连续性审校来源不可修改'); END;
