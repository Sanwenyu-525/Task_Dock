-- v167（FLOW-03 扩展）：能力需求（project_capability_requirements）可作为研发需求（collab_issues）的来源。
-- 与 collab_issue_feature_links / collab_issue_task_links / collab_issue_item_links 同构：
-- 项目根 + 工作项 + 目标 + 关系 + 审计列。
-- 语义边界：该关系只表达「这条研发需求源自哪项能力需求」，不自动改写能力需求状态
-- （open/resolved/waived 仍由人工维护），也不参与功能验收。
CREATE TABLE collab_issue_capability_links (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL REFERENCES collab_issues(id) ON DELETE CASCADE,
  capability_requirement_id TEXT NOT NULL REFERENCES project_capability_requirements(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK(relation IN ('sourced_from')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(issue_id,capability_requirement_id,relation)
);
CREATE INDEX idx_cicl_root_issue ON collab_issue_capability_links(workspace_project_id,issue_id);
CREATE INDEX idx_cicl_capability ON collab_issue_capability_links(workspace_project_id,capability_requirement_id);