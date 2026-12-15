-- v166（FLOW-02）：开发事项（workspace_items）可作为 Collab 工作项（需求/Bug）的跟进目标。
-- 与 collab_issue_feature_links / collab_issue_task_links 同构：项目根 + 工作项 + 目标 + 关系 + 审计列。
-- 语义边界：该关系只表示「这条事项在跟进哪个需求/Bug」，不参与功能验收，
-- 验收仍以 planning_features / tasks 为准（避免同一进度被两套对象重复计数）。
CREATE TABLE collab_issue_item_links (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL REFERENCES collab_issues(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES workspace_items(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK(relation IN ('tracked_by')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(issue_id,item_id,relation)
);
CREATE INDEX idx_ciil_root_issue ON collab_issue_item_links(workspace_project_id,issue_id);
CREATE INDEX idx_ciil_item ON collab_issue_item_links(workspace_project_id,item_id);