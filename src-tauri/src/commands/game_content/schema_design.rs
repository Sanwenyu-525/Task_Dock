//! 结构化参数与设计版本的历史迁移（v105/v108）。

/// v105（W2）：设计/实现/验证三态分离 + 机制结构化参数表。
///
/// 三态加在对象注册表，不替换既有 `lifecycle_status`：生命周期描述对象是否在用，
/// 三态分别回答「设计是否定稿 / 是否已实现 / 是否已验证」，禁止合成单一完成度。
/// 参数表只承载设计值；旧版 `game_mechanics.parameters` 文本保留，避免破坏历史数据。
pub const MIGRATION_105: (i64, &'static str) = (
    105,
    r#"
ALTER TABLE game_content_objects
  ADD COLUMN design_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (design_status IN ('draft','review','approved'));
ALTER TABLE game_content_objects
  ADD COLUMN implementation_status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (implementation_status IN ('not_started','in_progress','implemented'));
ALTER TABLE game_content_objects
  ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'not_tested'
    CHECK (verification_status IN ('not_tested','passed','failed','waived'));

CREATE TABLE game_mechanic_parameters (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  param_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  value_type TEXT NOT NULL
    CHECK (value_type IN ('number','integer','seconds','frames','percent','boolean','text')),
  unit TEXT NOT NULL DEFAULT '',
  default_value TEXT NOT NULL,
  min_value TEXT NOT NULL DEFAULT '',
  max_value TEXT NOT NULL DEFAULT '',
  formula TEXT NOT NULL DEFAULT '',
  design_reason TEXT NOT NULL DEFAULT '',
  verification_criteria TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (project_id, object_id, param_key)
);
CREATE INDEX idx_gc_mechanic_params_object
  ON game_mechanic_parameters(project_id, object_id, sort_order);
"#,
);

/// v108（W4a）：设计版本快照注册表。纯新增表，不改既有列。
///
/// `content_json` 是保存当时的对象设计内容（字段值 + 机制参数），不是对象实时行的副本；
/// 快照一经批准即不可原地改写，对比、恢复和影响分析都只读该内容。
/// `version_no` 按「项目 + 对象」递增；同一对象可同时存在多个草案，但只有批准快照是不可变基线。
pub const MIGRATION_108: (i64, &'static str) = (
    108,
    r#"
CREATE TABLE game_design_versions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  version_no INTEGER NOT NULL CHECK (version_no >= 1),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved')),
  parent_version_id TEXT,
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  content_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_at TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (project_id, object_id, version_no)
);
CREATE INDEX idx_gc_design_versions_object
  ON game_design_versions(project_id, object_id, version_no DESC);
"#,
);
