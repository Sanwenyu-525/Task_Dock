//! 试玩、用例与验收的历史迁移（v109/v113/v114）。

/// v109（W4b）：试玩会话 / 会话对象绑定 / 观察记录。
///
/// 会话是证据容器，不复制构建、对象或设计版本事实；对象与版本通过稳定 ID 关联。
/// 观察只追加，状态流转只改 `status/note/item_id/revision`，不覆盖原始描述与证据。
pub const MIGRATION_109: (i64, &'static str) = (
    109,
    r#"
-- 构建、设计版本、资源与事项是弱引用：允许目标暂缺但仍展示原观察事实，
-- 因此不在这些可空列上使用复合 ON DELETE SET NULL（会连带触发 project_id NOT NULL）。
-- 写入时由 service 校验同项目归属，读取时 LEFT JOIN 缺失即为空。

CREATE TABLE game_playtest_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  build_id TEXT,
  external_version TEXT NOT NULL DEFAULT '',
  environment TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT '',
  participants TEXT NOT NULL DEFAULT '',
  played_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual','imported','agent')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_playtest_sessions_project
  ON game_playtest_sessions(project_id, played_at DESC, created_at DESC);

CREATE TABLE game_playtest_session_objects (
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  design_version_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, object_id),
  FOREIGN KEY (session_id, project_id)
    REFERENCES game_playtest_sessions(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_gc_playtest_objects_object
  ON game_playtest_session_objects(project_id, object_id);

CREATE TABLE game_playtest_observations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  description TEXT NOT NULL,
  expected TEXT NOT NULL DEFAULT '',
  actual TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL
    CHECK (category IN ('feel','difficulty','readability','flow','performance','defect')),
  impact_scope TEXT NOT NULL DEFAULT '',
  evidence_asset_id TEXT,
  evidence_timecode TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT 'medium'
    CHECK (confidence IN ('low','medium','high')),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','triaged','action_linked','resolved','dismissed')),
  note TEXT NOT NULL DEFAULT '',
  item_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (session_id, project_id)
    REFERENCES game_playtest_sessions(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_playtest_observations_session
  ON game_playtest_observations(project_id, session_id, object_id, created_at);
CREATE INDEX idx_gc_playtest_observations_status
  ON game_playtest_observations(project_id, status);
"#,
);

/// v113（W5a）：对象测试用例与运行记录。纯新增两表，不改既有 `game_tests` 台账。
///
/// 用例是可修订的验证要求；运行是只追加的一次实际执行，保存当时的用例快照
/// （`case_snapshot_json`）与 `case_revision`，后续编辑用例不改写历史。
/// 构建、设计版本、证据资源与事项均为弱引用：目标失效时保留运行事实，由读取侧标注。
pub const MIGRATION_113: (i64, &'static str) = (
    113,
    r#"
CREATE TABLE game_test_cases (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  design_version_id TEXT,
  title TEXT NOT NULL,
  precondition TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '',
  expected TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  mandatory INTEGER NOT NULL DEFAULT 1 CHECK (mandatory IN (0,1)),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','archived')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_test_cases_object
  ON game_test_cases(project_id, object_id, status, created_at);

CREATE TABLE game_test_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL,
  case_revision INTEGER NOT NULL CHECK (case_revision >= 1),
  design_version_id TEXT,
  case_snapshot_json TEXT NOT NULL,
  build_id TEXT NOT NULL,
  result TEXT NOT NULL
    CHECK (result IN ('passed','failed','blocked','skipped','unknown')),
  actual_result TEXT NOT NULL DEFAULT '',
  evidence_asset_id TEXT,
  evidence_timecode TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual','automated','imported')),
  executed_by TEXT NOT NULL DEFAULT '',
  executed_at TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT '',
  item_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (case_id, project_id)
    REFERENCES game_test_cases(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_test_runs_case
  ON game_test_runs(project_id, case_id, executed_at DESC, created_at DESC);
CREATE INDEX idx_gc_test_runs_build
  ON game_test_runs(project_id, build_id);
"#,
);

/// v114：对象级验收决定、阻断、豁免与发布引用。纯新增四表，不改 W5a 用例/运行。
///
/// 决定保存完整门禁快照，后续用例修订或运行追加不改变历史结论；发布引用只引用已批准决定。
pub const MIGRATION_114: (i64, &'static str) = (
    114,
    r#"
CREATE TABLE game_acceptance_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  design_version_id TEXT NOT NULL,
  build_id TEXT NOT NULL,
  conclusion TEXT NOT NULL CHECK (conclusion IN ('approved','rejected')),
  gate_status TEXT NOT NULL
    CHECK (gate_status IN ('pass','fail','blocked','not_tested','stale','waived')),
  scope TEXT NOT NULL DEFAULT '',
  rationale TEXT NOT NULL,
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  gate_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_acceptance_decisions_object
  ON game_acceptance_decisions(project_id, object_id, decided_at DESC, created_at DESC);

CREATE TABLE game_acceptance_blockers (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('P0','P1','P2','P3')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  item_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolution TEXT NOT NULL DEFAULT '',
  resolved_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_acceptance_blockers_object
  ON game_acceptance_blockers(project_id, object_id, status, severity, created_at);

CREATE TABLE game_acceptance_waivers (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('test_case','blocker')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_acceptance_waivers_target
  ON game_acceptance_waivers(project_id, object_id, target_type, target_id, expires_at DESC);

CREATE TABLE game_release_refs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  release_name TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (decision_id, project_id)
    REFERENCES game_acceptance_decisions(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id)
);
CREATE INDEX idx_gc_release_refs_decision
  ON game_release_refs(project_id, decision_id, created_at);
"#,
);
