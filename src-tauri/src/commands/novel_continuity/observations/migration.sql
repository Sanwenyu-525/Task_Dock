-- 每次真实检查共享一份有界基线。run/finding 为历史弱 ID，运行裁剪不删除观察。
CREATE TABLE novel_continuity_check_baselines (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  coverage TEXT NOT NULL CHECK (coverage IN ('structured_rules', 'ai_suggestion')),
  baseline_json TEXT NOT NULL CHECK (json_valid(baseline_json)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  UNIQUE (project_id, run_id)
);
CREATE TABLE novel_continuity_observations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  finding_id TEXT NOT NULL,
  finding_revision INTEGER NOT NULL CHECK (finding_revision >= 0),
  run_id TEXT NOT NULL,
  baseline_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  outcome TEXT NOT NULL CHECK (outcome IN ('matched', 'not_matched')),
  repeated_after_resolution INTEGER NOT NULL CHECK (repeated_after_resolution IN (0, 1)),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL,
  UNIQUE (project_id, finding_id, sequence),
  UNIQUE (project_id, run_id, finding_id),
  FOREIGN KEY (baseline_id, project_id)
    REFERENCES novel_continuity_check_baselines(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_continuity_observations_finding
  ON novel_continuity_observations(project_id, finding_id, sequence DESC);
CREATE INDEX idx_novel_continuity_observations_run
  ON novel_continuity_observations(project_id, run_id);
CREATE TRIGGER novel_continuity_check_baselines_immutable
BEFORE UPDATE ON novel_continuity_check_baselines
BEGIN SELECT RAISE(ABORT, '连续性检查基线不可修改'); END;
CREATE TRIGGER novel_continuity_observations_immutable
BEFORE UPDATE ON novel_continuity_observations
BEGIN SELECT RAISE(ABORT, '连续性观察不可修改'); END;
