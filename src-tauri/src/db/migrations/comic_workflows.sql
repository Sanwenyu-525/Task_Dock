-- Workflow graph is local project metadata only; no execution or asset mutations.
CREATE TABLE comic_workflows (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  graph_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_comic_workflows_project_updated
  ON comic_workflows(project_id, updated_at DESC, id);
