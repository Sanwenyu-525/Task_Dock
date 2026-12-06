CREATE TABLE development_feature_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  feature_id TEXT NOT NULL REFERENCES planning_features(id) ON DELETE CASCADE,
  feature_revision INTEGER NOT NULL,
  criteria_version TEXT NOT NULL,
  scope_version TEXT NOT NULL,
  code_snapshot TEXT NOT NULL,
  observed_head TEXT,
  results_json TEXT NOT NULL CHECK(json_valid(results_json)),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_dev_reviews_feature ON development_feature_reviews(workspace_project_id, feature_id, created_at DESC);

CREATE TABLE development_releases (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  version TEXT NOT NULL COLLATE NOCASE,
  target_date TEXT,
  notes TEXT NOT NULL,
  known_issues TEXT NOT NULL,
  items_json TEXT NOT NULL CHECK(json_valid(items_json)),
  revision INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','withdrawn')),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_project_id, version)
);
CREATE INDEX idx_dev_releases_root ON development_releases(workspace_project_id, created_at DESC);
CREATE TABLE development_release_events (
  id TEXT PRIMARY KEY NOT NULL,
  release_id TEXT NOT NULL REFERENCES development_releases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('publish','withdraw')),
  target TEXT NOT NULL,
  method TEXT NOT NULL,
  evidence TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_dev_release_events ON development_release_events(release_id,created_at);
CREATE TABLE development_release_retros (
  id TEXT PRIMARY KEY NOT NULL,
  release_id TEXT NOT NULL REFERENCES development_releases(id) ON DELETE CASCADE,
  problem TEXT NOT NULL,
  cause TEXT NOT NULL,
  action TEXT NOT NULL,
  issue_id TEXT REFERENCES collab_issues(id) ON DELETE SET NULL,
  planning_project_id TEXT REFERENCES planning_projects(id) ON DELETE SET NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_dev_release_retros ON development_release_retros(release_id,created_at);
CREATE INDEX idx_dev_retro_issue ON development_release_retros(issue_id,planning_project_id) WHERE issue_id IS NOT NULL;
