CREATE TABLE development_item_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES workspace_items(id) ON DELETE CASCADE,
  item_revision TEXT NOT NULL,
  criteria_version TEXT NOT NULL,
  scope_version TEXT NOT NULL,
  code_snapshot TEXT NOT NULL,
  results_json TEXT NOT NULL CHECK(json_valid(results_json)),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_dev_item_reviews_item ON development_item_reviews(workspace_project_id, item_id, created_at DESC);