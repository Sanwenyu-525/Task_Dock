-- v150: controlled artifact integrity checks; gameplay cases remain manual by default.
ALTER TABLE game_test_cases ADD COLUMN automation_kind TEXT NOT NULL DEFAULT 'manual'
  CHECK (automation_kind IN ('manual','artifact_sha256'));

CREATE TABLE game_test_run_origins (
  run_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  external_source TEXT NOT NULL,
  external_record_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  FOREIGN KEY(run_id,project_id) REFERENCES game_test_runs(id,project_id) ON DELETE CASCADE,
  UNIQUE(project_id,external_source,external_record_id)
);

CREATE TABLE game_test_execution_requests (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  case_revision INTEGER NOT NULL CHECK(case_revision>=1),
  design_version_id TEXT NOT NULL,
  build_id TEXT NOT NULL,
  build_fingerprint TEXT NOT NULL,
  case_snapshot_json TEXT NOT NULL,
  request_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  expected_sha256 TEXT NOT NULL CHECK(length(expected_sha256)=64),
  status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','completed')),
  requested_at TEXT NOT NULL,
  FOREIGN KEY(case_id,project_id) REFERENCES game_test_cases(id,project_id) ON DELETE CASCADE,
  UNIQUE(project_id,request_id),
  UNIQUE(id,project_id)
);
CREATE INDEX idx_game_test_execution_project ON game_test_execution_requests(project_id,requested_at DESC);

CREATE TABLE game_test_execution_receipts (
  execution_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  executor_id TEXT NOT NULL CHECK(executor_id='taskdock.artifact_sha256.v1'),
  environment TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('passed','failed','blocked')),
  reason TEXT NOT NULL,
  actual_sha256 TEXT,
  artifact_path TEXT NOT NULL DEFAULT '',
  artifact_size INTEGER,
  artifact_modified TEXT,
  FOREIGN KEY(execution_id,project_id) REFERENCES game_test_execution_requests(id,project_id) ON DELETE CASCADE,
  FOREIGN KEY(run_id,project_id) REFERENCES game_test_runs(id,project_id) ON DELETE CASCADE,
  UNIQUE(run_id,project_id)
);
-- Application APIs only append receipts. Reject accidental SQL updates as well.
CREATE TRIGGER game_test_execution_receipts_immutable BEFORE UPDATE ON game_test_execution_receipts
BEGIN SELECT RAISE(ABORT,'controlled execution receipts are immutable'); END;

CREATE TRIGGER game_test_execution_requests_binding_immutable
BEFORE UPDATE OF project_id,object_id,case_id,case_revision,design_version_id,build_id,
  build_fingerprint,case_snapshot_json,request_id,actor,payload_hash,expected_sha256,requested_at
ON game_test_execution_requests
BEGIN SELECT RAISE(ABORT,'controlled execution request bindings are immutable'); END;
