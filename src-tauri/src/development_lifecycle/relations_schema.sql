CREATE TABLE collab_issue_feature_links (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL REFERENCES collab_issues(id) ON DELETE CASCADE,
  feature_id TEXT NOT NULL REFERENCES planning_features(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK(relation IN ('implemented_by','affects')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(issue_id,feature_id,relation)
);
CREATE INDEX idx_cifl_root_issue ON collab_issue_feature_links(workspace_project_id,issue_id);
CREATE INDEX idx_cifl_feature ON collab_issue_feature_links(feature_id);
CREATE TABLE collab_issue_task_links (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL REFERENCES collab_issues(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK(relation IN ('fixed_by','handled_by')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(issue_id,task_id,relation)
);
CREATE INDEX idx_citl_root_issue ON collab_issue_task_links(workspace_project_id,issue_id);
CREATE INDEX idx_citl_task ON collab_issue_task_links(workspace_project_id,task_id);
CREATE TABLE development_lifecycle_operations (
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  action TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(workspace_project_id,actor_id,operation_id)
);
CREATE TABLE development_lifecycle_import_items (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  issue_id TEXT NOT NULL REFERENCES collab_issues(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  original_index INTEGER NOT NULL,
  original_text TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_project_id,created_by,operation_id,original_index)
);
CREATE INDEX idx_dl_import_issue ON development_lifecycle_import_items(issue_id);

-- Hard deletion of the root/task removes that parent before FK actions run. These
-- existence guards let cascades complete, while blocking standalone source removal.
CREATE TRIGGER dl_guard_workspace_source_delete BEFORE DELETE ON workspace_task_links
WHEN EXISTS(SELECT 1 FROM workspace_projects WHERE id=OLD.project_id)
 AND EXISTS(SELECT 1 FROM tasks WHERE id=OLD.task_id)
 AND EXISTS(SELECT 1 FROM collab_issue_task_links WHERE workspace_project_id=OLD.project_id AND task_id=OLD.task_id)
 AND NOT EXISTS(SELECT 1 FROM task_plan_links WHERE project_id=OLD.project_id AND task_id=OLD.task_id)
BEGIN SELECT RAISE(ABORT,'LIFECYCLE_TASK_SOURCE_REQUIRED'); END;
CREATE TRIGGER dl_guard_plan_source_delete BEFORE DELETE ON task_plan_links
WHEN EXISTS(SELECT 1 FROM workspace_projects WHERE id=OLD.project_id)
 AND EXISTS(SELECT 1 FROM tasks WHERE id=OLD.task_id)
 AND EXISTS(SELECT 1 FROM collab_issue_task_links WHERE workspace_project_id=OLD.project_id AND task_id=OLD.task_id)
 AND NOT EXISTS(SELECT 1 FROM workspace_task_links WHERE project_id=OLD.project_id AND task_id=OLD.task_id)
 AND NOT EXISTS(SELECT 1 FROM task_plan_links WHERE project_id=OLD.project_id AND task_id=OLD.task_id AND id<>OLD.id)
BEGIN SELECT RAISE(ABORT,'LIFECYCLE_TASK_SOURCE_REQUIRED'); END;
CREATE TRIGGER dl_guard_workspace_source_update BEFORE UPDATE OF project_id,task_id ON workspace_task_links
WHEN (OLD.project_id<>NEW.project_id OR OLD.task_id<>NEW.task_id)
 AND EXISTS(SELECT 1 FROM collab_issue_task_links WHERE workspace_project_id=OLD.project_id AND task_id=OLD.task_id)
 AND NOT EXISTS(SELECT 1 FROM task_plan_links WHERE project_id=OLD.project_id AND task_id=OLD.task_id)
BEGIN SELECT RAISE(ABORT,'LIFECYCLE_TASK_SOURCE_REQUIRED'); END;
CREATE TRIGGER dl_guard_plan_source_update BEFORE UPDATE OF project_id,task_id ON task_plan_links
WHEN (OLD.project_id<>NEW.project_id OR OLD.task_id<>NEW.task_id)
 AND EXISTS(SELECT 1 FROM collab_issue_task_links WHERE workspace_project_id=OLD.project_id AND task_id=OLD.task_id)
 AND NOT EXISTS(SELECT 1 FROM workspace_task_links WHERE project_id=OLD.project_id AND task_id=OLD.task_id)
 AND NOT EXISTS(SELECT 1 FROM task_plan_links WHERE project_id=OLD.project_id AND task_id=OLD.task_id AND id<>OLD.id)
BEGIN SELECT RAISE(ABORT,'LIFECYCLE_TASK_SOURCE_REQUIRED'); END;
CREATE TRIGGER dl_guard_issue_kind BEFORE UPDATE OF kind ON collab_issues
WHEN NEW.kind<>OLD.kind AND (
 EXISTS(SELECT 1 FROM collab_issue_feature_links l WHERE l.issue_id=OLD.id
   AND ((l.relation='affects' AND NEW.kind<>'bug') OR (l.relation='implemented_by' AND NEW.kind='bug')))
 OR EXISTS(SELECT 1 FROM collab_issue_task_links l WHERE l.issue_id=OLD.id
   AND ((l.relation='fixed_by' AND NEW.kind<>'bug') OR (l.relation='handled_by' AND NEW.kind='bug'))))
BEGIN SELECT RAISE(ABORT,'LIFECYCLE_ISSUE_KIND_CONFLICT'); END;
