//! 规划中心 v124：功能需求 ↔ 全局研发任务的最小关系表。
//!
//! 归属 Planning 域：Feature 是关系的一端，项目根只提供作用域事实。
//! 三列外键全部 `ON DELETE CASCADE`，删除语义由数据库兜底；
//! 归档门禁不在本表做，由服务层在写事务内校验 `workspace_projects.status`。

pub const MIGRATION_124: &str = r#"
CREATE TABLE planning_feature_task_links (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  feature_id TEXT NOT NULL
    REFERENCES planning_features(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL
    REFERENCES tasks(id) ON DELETE CASCADE,
  relation TEXT NOT NULL
    CHECK (relation IN ('implements','tests','supports')),
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (feature_id, task_id, relation)
);
CREATE INDEX idx_pftl_project_feature
  ON planning_feature_task_links(workspace_project_id, feature_id);
CREATE INDEX idx_pftl_project_task
  ON planning_feature_task_links(workspace_project_id, task_id);
"#;
