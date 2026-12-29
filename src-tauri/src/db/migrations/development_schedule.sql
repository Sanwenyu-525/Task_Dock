-- 开始时间和依赖属于开发项目。目标时间始终从原功能或任务读取。
CREATE TABLE development_schedules (
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('feature','task')),
  item_id TEXT NOT NULL,
  feature_id TEXT REFERENCES planning_features(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  start_at TEXT,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
  PRIMARY KEY(workspace_project_id,kind,item_id),
  CHECK((kind='feature' AND feature_id IS item_id AND task_id IS NULL)
     OR (kind='task' AND task_id IS item_id AND feature_id IS NULL))
);
CREATE INDEX idx_dev_schedule_feature ON development_schedules(feature_id);
CREATE INDEX idx_dev_schedule_task ON development_schedules(task_id);
CREATE TABLE development_dependencies (
  workspace_project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  predecessor_id TEXT NOT NULL CHECK(predecessor_id <> item_id),
  PRIMARY KEY(workspace_project_id,kind,item_id,predecessor_id),
  FOREIGN KEY(workspace_project_id,kind,item_id)
    REFERENCES development_schedules(workspace_project_id,kind,item_id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_project_id,kind,predecessor_id)
    REFERENCES development_schedules(workspace_project_id,kind,item_id) ON DELETE CASCADE
);
CREATE INDEX idx_dev_dependency_target ON development_dependencies(workspace_project_id,kind,predecessor_id);
