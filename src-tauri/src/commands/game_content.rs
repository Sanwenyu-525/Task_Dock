//! 游戏内容对象（G1-M0，2026-11-26）：对象注册表 / 语义关系 / 三类扩展表。
//!
//! ## 边界（与 docs/game-workspace/13、17、19 对齐）
//! - 内容对象不是制作事项：`workspace_items` 仍是事项唯一事实来源，本模块**不回填**
//!   任何事项为对象，也不复制事项数据；两者通过稳定 ID 关联（M1 再做对象↔事项显式关联）。
//! - 首批类型只有 `system` / `mechanic` / `level`；扩展字段结构化落列，不做万能 JSON。
//! - 关系只开放 `uses_mechanic` / `depends_on`；`uses_scene` / `appears_in` 已在
//!   CHECK 白名单中预留，但 service 层尚未开放（scene 对象类型未落地，开放会产生无效关系）。
//! - 写入一律校验 `kind = game` 且项目为进行中；归档项目只读。归档对象不可再编辑。
//! - 乐观并发使用表内 `revision`：更新必须携带 `expected_revision`，冲突返回 `Conflict`。
//! - 本阶段不注册 Agent 领域 operation（ADR-0014 §12 未决问题 4 默认只读先行）。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use chrono::DateTime;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

/// v101：内容对象注册表 + 语义关系 + 三类扩展表。纯新增，不改既有列。
pub const MIGRATION_101: (i64, &'static str) = (
    101,
    r#"
-- v101（游戏 G1-M0）：内容对象注册表 / 语义关系 / system-mechanic-level 扩展表。
-- 与 workspace_items 分表：内容对象有独立类型、生命周期与 revision，不回填既有事项。
-- 扩展表与关系表使用 (id, project_id) 复合外键，数据库层阻止挂错项目。
CREATE TABLE game_content_objects (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_type TEXT NOT NULL CHECK (object_type IN ('system','mechanic','level')),
  name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  parent_object_id TEXT,
  lifecycle_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (lifecycle_status IN ('draft','active','review','approved','deprecated','archived')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id, project_id)
);
CREATE INDEX idx_game_objects_project
  ON game_content_objects(project_id, object_type, lifecycle_status);
CREATE INDEX idx_game_objects_parent ON game_content_objects(parent_object_id);
CREATE INDEX idx_game_objects_slug ON game_content_objects(project_id, object_type, slug);

CREATE TABLE game_content_edges (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  source_object_id TEXT NOT NULL,
  target_object_id TEXT NOT NULL,
  relation_type TEXT NOT NULL
    CHECK (relation_type IN ('uses_mechanic','depends_on','uses_scene','appears_in')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (source_object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (target_object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE(project_id, source_object_id, target_object_id, relation_type)
);
CREATE INDEX idx_game_edges_source
  ON game_content_edges(project_id, source_object_id, relation_type);
CREATE INDEX idx_game_edges_target
  ON game_content_edges(project_id, target_object_id, relation_type);

CREATE TABLE game_systems (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  experience TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  dependencies TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);

CREATE TABLE game_mechanics (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  triggers TEXT NOT NULL DEFAULT '',
  preconditions TEXT NOT NULL DEFAULT '',
  state_rules TEXT NOT NULL DEFAULT '',
  parameters TEXT NOT NULL DEFAULT '',
  failure_cases TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);

CREATE TABLE game_levels (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  flow TEXT NOT NULL DEFAULT '',
  entry_exit TEXT NOT NULL DEFAULT '',
  gates TEXT NOT NULL DEFAULT '',
  rewards TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);
"#,
);

/// v104（W1）：对象↔公共事项 / 对象↔已登记游戏资源的类型化关联。
///
/// 与 `game_content_edges` 分开：跨域目标各自建表，不做 `target_type/target_id`
/// 万能多态边表。两张表都用 `(object_id, project_id)` 与目标 `(id, project_id)`
/// 复合外键，项目归属和目标存在性由数据库兜底；目标删除只级联删关联，不删对象。
/// 为复合外键补充的 `(id, project_id)` 唯一索引不改变既有主键语义。
pub const MIGRATION_104: (i64, &'static str) = (
    104,
    r#"
CREATE UNIQUE INDEX idx_workspace_items_id_project
  ON workspace_items(id, project_id);
CREATE UNIQUE INDEX idx_game_assets_id_project
  ON game_assets(id, project_id);

CREATE TABLE game_content_item_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (item_id, project_id)
    REFERENCES workspace_items(id, project_id) ON DELETE CASCADE,
  UNIQUE (project_id, object_id, item_id)
);
CREATE INDEX idx_gc_item_links_item
  ON game_content_item_links(project_id, item_id);

CREATE TABLE game_content_asset_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (asset_id, project_id)
    REFERENCES game_assets(id, project_id) ON DELETE CASCADE,
  UNIQUE (project_id, object_id, asset_id)
);
CREATE INDEX idx_gc_asset_links_asset
  ON game_content_asset_links(project_id, asset_id);
"#,
);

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

// ── 枚举与上限 ─────────────────────────────────────────────────────────

const OBJECT_TYPES: &[&str] = &["system", "mechanic", "level"];
const LIFECYCLES: &[&str] = &[
    "draft",
    "active",
    "review",
    "approved",
    "deprecated",
    "archived",
];
/// 表 CHECK 允许的关系（为将来 scene 类型预留，避免再次重建表）。
const EDGE_RELATIONS: &[&str] = &["uses_mechanic", "depends_on", "uses_scene", "appears_in"];
/// M0 实际开放的关系；其余在 service 层拒绝。
const OPEN_RELATIONS: &[&str] = &["uses_mechanic", "depends_on"];

const MAX_NAME_CHARS: usize = 240;
const MAX_SLUG_CHARS: usize = 120;
const MAX_SUMMARY_CHARS: usize = 1000;
const MAX_FIELD_CHARS: usize = 4000;
const MAX_NOTE_CHARS: usize = 2000;
const MAX_LIST_ROWS: i64 = 200;
const MAX_PARENT_DEPTH: usize = 64;
/// W1 跨域关联只允许公共事项与已登记资源；不把任意文件路径塞进关联表。
const LINK_TARGET_KINDS: &[&str] = &["item", "asset"];
const MAX_ROLE_CHARS: usize = 80;

/// W3（I0/I1）：工程实现引用的类型与保留角色前缀。
///
/// 复用 W1 的 `game_content_asset_links` 与 `game_assets`，不新增第二套文件事实源；
/// `impl:<kind>` 是机器可读的保留前缀，用户填写的角色名保存在 `note`，两者不混淆。
const IMPLEMENTATION_KINDS: &[&str] = &["source", "config", "scene", "asset"];
const IMPLEMENTATION_ROLE_PREFIX: &str = "impl:";
const MAX_IMPLEMENTATION_LABEL_CHARS: usize = 80;

/// W2：三态独立枚举；不复用 lifecycle，也不允许前端提交组合状态。
const DESIGN_STATUSES: &[&str] = &["draft", "review", "approved"];
const IMPLEMENTATION_STATUSES: &[&str] = &["not_started", "in_progress", "implemented"];
const VERIFICATION_STATUSES: &[&str] = &["not_tested", "passed", "failed", "waived"];
/// 结构化参数值类型；seconds/frames/percent 校验单位与数值范围，text/boolean 不写单位。
const PARAM_VALUE_TYPES: &[&str] = &[
    "number", "integer", "seconds", "frames", "percent", "boolean", "text",
];
const MAX_PARAM_ROWS: usize = 200;
const MAX_PARAM_KEY_CHARS: usize = 64;
const MAX_PARAM_NAME_CHARS: usize = 160;
const MAX_PARAM_UNIT_CHARS: usize = 16;
const MAX_PARAM_NOTE_CHARS: usize = 4000;

/// W4a：设计版本只存设计内容，不把实现/验证状态混入快照。
const MAX_DESIGN_VERSION_SUMMARY_CHARS: usize = 500;
const MAX_DESIGN_VERSION_AUTHOR_CHARS: usize = 120;
const MAX_DESIGN_SNAPSHOT_BYTES: usize = 512 * 1024;
const MAX_IMPACT_ROWS: i64 = 100;

/// W4b：试玩会话最多关联 20 个对象；观察最多 6 类；状态只允许向前流转。
const PLAYTEST_SOURCES: &[&str] = &["manual", "imported", "agent"];
const PLAYTEST_CATEGORIES: &[&str] = &[
    "feel", "difficulty", "readability", "flow", "performance", "defect",
];
const PLAYTEST_CONFIDENCES: &[&str] = &["low", "medium", "high"];
const PLAYTEST_STATUSES: &[&str] = &[
    "open", "triaged", "action_linked", "resolved", "dismissed",
];
/// W5a：运行结果是实际执行回执，不冒充验收结论。
const TEST_RUN_RESULTS: &[&str] = &["passed", "failed", "blocked", "skipped", "unknown"];
const TEST_RUN_SOURCES: &[&str] = &["manual", "automated", "imported"];
const MAX_PLAYTEST_OBJECTS: usize = 20;
const MAX_PLAYTEST_SESSIONS: i64 = 50;
const MAX_PLAYTEST_OBSERVATIONS: i64 = 100;
const MAX_PLAYTEST_ENVIRONMENT_CHARS: usize = 200;
const MAX_PLAYTEST_GOAL_CHARS: usize = 500;
const MAX_PLAYTEST_PARTICIPANTS_CHARS: usize = 200;
const MAX_PLAYTEST_VERSION_CHARS: usize = 120;
const MAX_PLAYTEST_TIME_CHARS: usize = 64;
const MAX_PLAYTEST_DESCRIPTION_CHARS: usize = 2000;
const MAX_PLAYTEST_EXPECTED_CHARS: usize = 1000;
const MAX_PLAYTEST_IMPACT_CHARS: usize = 200;
const MAX_PLAYTEST_TIMECODE_CHARS: usize = 40;
const MAX_PLAYTEST_NOTE_CHARS: usize = 2000;
const MAX_TEST_CASES: i64 = 200;
const MAX_TEST_RUNS: i64 = 200;
const MAX_TEST_CASE_TITLE_CHARS: usize = 240;
const MAX_TEST_CASE_TEXT_CHARS: usize = 4000;
const MAX_TEST_CASE_PLATFORM_CHARS: usize = 200;
const MAX_TEST_RUN_ACTUAL_CHARS: usize = 4000;
const MAX_TEST_RUN_EXECUTED_BY_CHARS: usize = 120;
const MAX_TEST_RUN_ENVIRONMENT_CHARS: usize = 200;
const MAX_TEST_RUN_TIME_CHARS: usize = 64;
const MAX_TEST_RUN_TIMECODE_CHARS: usize = 40;
const MAX_TEST_RUN_NOTE_CHARS: usize = 2000;
const MAX_TEST_CASE_SNAPSHOT_BYTES: usize = 256 * 1024;

/// W5b：验收决定是对象级最终判断；门禁状态与阻断严重级别分开，waived 不计为 pass。
const ACCEPTANCE_CONCLUSIONS: &[&str] = &["approved", "rejected"];
const BLOCKER_SEVERITIES: &[&str] = &["P0", "P1", "P2", "P3"];
const BLOCKER_STATUSES: &[&str] = &["open", "resolved"];
const WAIVER_TARGET_TYPES: &[&str] = &["test_case", "blocker"];
const MAX_ACCEPTANCE_DECISIONS: i64 = 50;
const MAX_ACCEPTANCE_BLOCKERS: i64 = 200;
const MAX_ACCEPTANCE_WAIVERS: i64 = 200;
const MAX_RELEASE_REFS: i64 = 200;
const MAX_ACCEPTANCE_SCOPE_CHARS: usize = 240;
const MAX_ACCEPTANCE_RATIONALE_CHARS: usize = 4000;
const MAX_ACCEPTANCE_DECIDED_BY_CHARS: usize = 120;
const MAX_ACCEPTANCE_TIME_CHARS: usize = 64;
const MAX_BLOCKER_TITLE_CHARS: usize = 240;
const MAX_BLOCKER_DETAIL_CHARS: usize = 4000;
const MAX_BLOCKER_RESOLUTION_CHARS: usize = 2000;
const MAX_WAIVER_REASON_CHARS: usize = 2000;
const MAX_WAIVER_APPROVED_BY_CHARS: usize = 120;
const MAX_RELEASE_NAME_CHARS: usize = 200;
const MAX_RELEASE_CHANNEL_CHARS: usize = 80;
const MAX_RELEASE_URL_CHARS: usize = 500;
const MAX_RELEASE_NOTE_CHARS: usize = 2000;
const MAX_ACCEPTANCE_SNAPSHOT_BYTES: usize = 1024 * 1024;

// ── 返回模型 ────────────────────────────────────────────────────────────

/// 三类对象的专属字段合并为一层：按 `objectType` 只有对应字段有值。
/// 前端按类型分组展示，空串不渲染；M1 再按类型拆分 DTO。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentFields {
    pub goal: String,
    pub experience: String,
    pub rules: String,
    pub dependencies: String,
    pub purpose: String,
    pub triggers: String,
    pub preconditions: String,
    pub state_rules: String,
    pub parameters: String,
    pub failure_cases: String,
    pub objective: String,
    pub flow: String,
    pub entry_exit: String,
    pub gates: String,
    pub rewards: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentObject {
    pub id: String,
    pub project_id: String,
    pub object_type: String,
    pub name: String,
    pub slug: String,
    pub summary: String,
    pub parent_object_id: Option<String>,
    pub lifecycle_status: String,
    /// W2：三态分离，均由保存接口单独校验；不能用单一完成度替代。
    pub design_status: String,
    pub implementation_status: String,
    pub verification_status: String,
    pub sort_order: i64,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
    pub fields: GameContentFields,
}

/// W2：机制设计参数（设计值）。观察值不写入本表，避免把引擎采集回写设计。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentParameter {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub key: String,
    pub display_name: String,
    pub value_type: String,
    pub unit: String,
    pub default_value: String,
    pub min_value: String,
    pub max_value: String,
    pub formula: String,
    pub design_reason: String,
    pub verification_criteria: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentEdge {
    pub id: String,
    pub project_id: String,
    pub source_object_id: String,
    pub target_object_id: String,
    pub relation_type: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentList {
    pub objects: Vec<GameContentObject>,
    pub total: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDetail {
    pub object: GameContentObject,
    pub relations: Vec<GameContentEdge>,
    pub children: Vec<GameContentObject>,
    /// W2：仅 mechanic 有值；其他类型返回空数组，前端不渲染参数表。
    pub parameters: Vec<GameContentParameter>,
}

/// 对象→公共事项或已登记资源的跨域关联（W1）。
///
/// 目标由数据库复合外键保证同项目且存在；`targetStatus` 对事项返回事项状态，
/// 对资源返回 `available` / `missing` / `unknown`（相对引用无法安全探测时为 unknown）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentLink {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub target_title: String,
    /// 事项阶段；资源类型（image/model/...）。
    pub target_subtitle: String,
    pub target_status: String,
    /// 资源登记路径；事项为空。只用于展示，不作为新的文件身份。
    pub target_path: String,
    pub role: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentLinkList {
    pub links: Vec<GameContentLink>,
    pub total: i64,
}

/// W3：工程实现引用（I0 人工登记 / I1 系统默认程序定位）。
///
/// 文件事实仍由 `game_assets` 持有；本 DTO 只把已登记资源解释为工程实现引用。
/// 设计版本尚未落地，`design_version_id` 始终为 `None`，不伪造版本。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationRef {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub kind: String,
    pub asset_id: String,
    pub target_title: String,
    pub asset_kind: String,
    pub target_path: String,
    pub target_status: String,
    pub role: String,
    pub provider: String,
    pub source: String,
    pub design_version_id: Option<String>,
    pub observed_at: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationList {
    pub refs: Vec<GameContentImplementationRef>,
    pub total: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationOpenResult {
    pub link_id: String,
    pub provider: String,
    /// 系统已接受启动请求，不等于外部程序执行成功或文件内容已验证。
    pub launched: bool,
    pub target_path: String,
    pub target_status: String,
}

// ── 输入模型 ────────────────────────────────────────────────────────────

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentFieldsInput {
    pub goal: Option<String>,
    pub experience: Option<String>,
    pub rules: Option<String>,
    pub dependencies: Option<String>,
    pub purpose: Option<String>,
    pub triggers: Option<String>,
    pub preconditions: Option<String>,
    pub state_rules: Option<String>,
    pub parameters: Option<String>,
    pub failure_cases: Option<String>,
    pub objective: Option<String>,
    pub flow: Option<String>,
    pub entry_exit: Option<String>,
    pub gates: Option<String>,
    pub rewards: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentParameterInput {
    pub key: String,
    pub display_name: String,
    pub value_type: String,
    pub unit: Option<String>,
    pub default_value: String,
    pub min_value: Option<String>,
    pub max_value: Option<String>,
    pub formula: Option<String>,
    pub design_reason: Option<String>,
    pub verification_criteria: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentSaveInput {
    pub project_id: String,
    pub id: Option<String>,
    pub object_type: String,
    pub name: String,
    pub slug: Option<String>,
    pub summary: Option<String>,
    pub parent_object_id: Option<String>,
    pub lifecycle_status: Option<String>,
    /// W2：三态均可独立更新；缺省时更新保留原值、新建取默认值。
    pub design_status: Option<String>,
    pub implementation_status: Option<String>,
    pub verification_status: Option<String>,
    pub sort_order: Option<i64>,
    /// 更新时必填；新建时忽略。
    pub expected_revision: Option<i64>,
    #[serde(default)]
    pub fields: GameContentFieldsInput,
    /// W2：mechanic 结构化参数全量替换；缺省表示不修改，空数组表示清空。
    #[serde(default)]
    pub parameter_rows: Option<Vec<GameContentParameterInput>>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentRelationInput {
    pub project_id: String,
    pub source_object_id: String,
    pub target_object_id: String,
    pub relation_type: String,
    pub note: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentLinkInput {
    pub project_id: String,
    pub object_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub role: Option<String>,
    pub note: Option<String>,
}

/// W3：把已登记资源声明为工程实现引用；`role` 是用户可读的角色名。
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationInput {
    pub project_id: String,
    pub object_id: String,
    pub kind: String,
    pub asset_id: String,
    pub role: Option<String>,
}

// ── W4a：设计版本与影响分析模型 ─────────────────────────────────────────

/// 设计快照中的机制参数值；只保存设计值，不保存数据库行 ID 或时间。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignSnapshotParameter {
    pub key: String,
    pub display_name: String,
    pub value_type: String,
    pub unit: String,
    pub default_value: String,
    pub min_value: String,
    pub max_value: String,
    pub formula: String,
    pub design_reason: String,
    pub verification_criteria: String,
    pub sort_order: i64,
}

/// 不可变设计快照内容。`schema_version` 描述本 JSON 的字段约定，不随对象 revision 变化。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignSnapshot {
    pub schema_version: i64,
    pub object_type: String,
    pub name: String,
    pub summary: String,
    pub fields: GameContentFields,
    pub parameters: Vec<GameContentDesignSnapshotParameter>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignVersion {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub version_no: i64,
    pub status: String,
    pub parent_version_id: Option<String>,
    pub schema_version: i64,
    pub content_hash: String,
    pub summary: String,
    pub author: String,
    pub created_at: String,
    pub updated_at: String,
    pub approved_at: String,
    pub content: GameContentDesignSnapshot,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignVersionList {
    pub versions: Vec<GameContentDesignVersion>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignVersionInput {
    pub project_id: String,
    pub object_id: String,
    pub summary: Option<String>,
    pub author: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignRestoreInput {
    pub id: String,
    pub expected_revision: Option<i64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignRestoreResult {
    pub version: GameContentDesignVersion,
    pub object: GameContentObject,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignCompare {
    pub left: GameContentDesignVersion,
    pub right: GameContentDesignVersion,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImpactBuild {
    pub id: String,
    pub target: String,
    pub status: String,
    pub built_at: String,
    pub item_id: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImpactTest {
    pub id: String,
    pub title: String,
    pub result: String,
    pub tested_at: String,
    pub build_id: Option<String>,
    pub item_id: Option<String>,
    pub defect_count: i64,
}

/// 对象级只读影响面：直接使用对象的事项、资源、实现引用与构建/测试证据。
///
/// 构建/测试没有对象外键，只能通过事项弱关联命中；未关联事项的构建/测试不会被猜测纳入。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImpact {
    pub object_id: String,
    pub design_version_id: Option<String>,
    pub item_count: i64,
    pub asset_count: i64,
    pub implementation_count: i64,
    pub build_count: i64,
    pub test_count: i64,
    pub design_version_count: i64,
    pub items: Vec<GameContentLink>,
    pub assets: Vec<GameContentLink>,
    pub implementations: Vec<GameContentImplementationRef>,
    pub builds: Vec<GameContentImpactBuild>,
    pub tests: Vec<GameContentImpactTest>,
}

/// W4b：会话内某个对象的稳定身份与可选设计版本绑定。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSessionObject {
    pub object_id: String,
    pub object_type: String,
    pub name: String,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObservation {
    pub id: String,
    pub project_id: String,
    pub session_id: String,
    pub object_id: String,
    pub description: String,
    pub expected: String,
    pub actual: String,
    pub category: String,
    pub impact_scope: String,
    pub evidence_asset_id: Option<String>,
    pub evidence_asset_name: Option<String>,
    pub evidence_asset_path: Option<String>,
    pub evidence_asset_status: Option<String>,
    pub evidence_timecode: String,
    pub confidence: String,
    pub status: String,
    pub note: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_status: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSession {
    pub id: String,
    pub project_id: String,
    pub build_id: Option<String>,
    pub build_target: Option<String>,
    pub build_status: Option<String>,
    pub external_version: String,
    pub environment: String,
    pub goal: String,
    pub participants: String,
    pub played_at: String,
    pub source: String,
    pub notes: String,
    pub objects: Vec<GamePlaytestSessionObject>,
    /// 列表按当前对象过滤；创建/全量读取时包含该会话全部观察。
    pub observations: Vec<GamePlaytestObservation>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSessionList {
    pub sessions: Vec<GamePlaytestSession>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObjectLinkInput {
    pub object_id: String,
    pub design_version_id: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestSessionCreateInput {
    pub project_id: String,
    #[serde(default)]
    pub object_links: Vec<GamePlaytestObjectLinkInput>,
    pub build_id: Option<String>,
    pub external_version: Option<String>,
    pub environment: Option<String>,
    pub goal: Option<String>,
    pub participants: Option<String>,
    pub played_at: Option<String>,
    pub source: Option<String>,
    pub notes: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObservationCreateInput {
    pub project_id: String,
    pub session_id: String,
    pub object_id: String,
    pub description: Option<String>,
    pub expected: Option<String>,
    pub actual: Option<String>,
    pub category: String,
    pub impact_scope: Option<String>,
    pub evidence_asset_id: Option<String>,
    pub evidence_timecode: Option<String>,
    pub confidence: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytestObservationStatusInput {
    pub project_id: String,
    pub observation_id: String,
    pub expected_revision: Option<i64>,
    pub status: String,
    pub note: Option<String>,
    pub item_id: Option<String>,
}

// ── 校验工具 ────────────────────────────────────────────────────────────

fn clean_text(
    value: Option<String>,
    field: &str,
    max: usize,
    required: bool,
) -> AppResult<String> {
    let value = value.unwrap_or_default().trim().to_string();
    if required && value.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max {
        return Err(AppError::Validation(format!(
            "{field}超过 {max} 字符上限"
        )));
    }
    Ok(value)
}

fn clean_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if !allowed.contains(&value) {
        return Err(AppError::Validation(format!("{field}取值非法: {value}")));
    }
    Ok(value.to_string())
}

fn resolve_status(
    input: Option<String>,
    current: Option<&str>,
    field: &str,
    allowed: &[&str],
    default: &str,
) -> AppResult<String> {
    match input {
        Some(value) if !value.trim().is_empty() => clean_enum(&value, field, allowed),
        _ => Ok(current.unwrap_or(default).to_string()),
    }
}

fn clean_param_key(value: &str) -> AppResult<String> {
    let key = value.trim();
    if key.is_empty() {
        return Err(AppError::Validation("参数 key 不能为空".into()));
    }
    if key.chars().count() > MAX_PARAM_KEY_CHARS {
        return Err(AppError::Validation(format!(
            "参数 key 超过 {MAX_PARAM_KEY_CHARS} 字符上限"
        )));
    }
    let mut chars = key.chars();
    let first = chars.next().unwrap_or_default();
    if !first.is_ascii_lowercase() {
        return Err(AppError::Validation(
            "参数 key 必须以小写字母开头".into(),
        ));
    }
    if !chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return Err(AppError::Validation(
            "参数 key 只允许小写字母、数字和下划线".into(),
        ));
    }
    Ok(key.to_string())
}

fn normalize_param_unit(value_type: &str, unit: Option<String>) -> AppResult<String> {
    let unit = unit.unwrap_or_default().trim().to_string();
    match value_type {
        "seconds" => match unit.as_str() {
            "s" | "sec" | "second" | "seconds" | "秒" => Ok("s".into()),
            "" => Err(AppError::Validation("秒类型参数必须填写单位 s".into())),
            other => Err(AppError::Validation(format!(
                "秒类型参数单位只允许 s，收到 {other}"
            ))),
        },
        "frames" => match unit.as_str() {
            "frame" | "frames" | "帧" => Ok("frame".into()),
            "" => Err(AppError::Validation("帧类型参数必须填写单位 frame".into())),
            other => Err(AppError::Validation(format!(
                "帧类型参数单位只允许 frame，收到 {other}"
            ))),
        },
        "percent" => match unit.as_str() {
            "%" | "百分比" => Ok("%".into()),
            "" => Err(AppError::Validation("百分比参数必须填写单位 %".into())),
            other => Err(AppError::Validation(format!(
                "百分比参数单位只允许 %，收到 {other}"
            ))),
        },
        "number" | "integer" => {
            if unit.is_empty() {
                return Err(AppError::Validation("数值参数必须填写单位".into()));
            }
            if unit.chars().count() > MAX_PARAM_UNIT_CHARS {
                return Err(AppError::Validation(format!(
                    "参数单位超过 {MAX_PARAM_UNIT_CHARS} 字符上限"
                )));
            }
            if unit.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation("参数单位包含非法控制字符".into()));
            }
            Ok(unit)
        }
        "boolean" | "text" => {
            if !unit.is_empty() {
                return Err(AppError::Validation(
                    "布尔或文本参数不能填写单位".into(),
                ));
            }
            Ok(String::new())
        }
        _ => unreachable!("value_type 已由 clean_enum 校验"),
    }
}

fn parse_param_f64(value: &str, field: &str) -> AppResult<f64> {
    let raw = value.trim();
    if raw.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    let parsed = raw
        .parse::<f64>()
        .map_err(|_| AppError::Validation(format!("{field}必须是数字: {raw}")))?;
    if !parsed.is_finite() {
        return Err(AppError::Validation(format!("{field}必须是有限数字")));
    }
    Ok(parsed)
}

fn parse_param_i64(value: &str, field: &str) -> AppResult<i64> {
    let raw = value.trim();
    if raw.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    raw.parse::<i64>()
        .map_err(|_| AppError::Validation(format!("{field}必须是整数: {raw}")))
}

fn validate_param_range(
    value_type: &str,
    default_value: &str,
    min_value: &str,
    max_value: &str,
) -> AppResult<()> {
    match value_type {
        "number" | "seconds" | "percent" => {
            let default = parse_param_f64(default_value, "默认值")?;
            let min = if min_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_f64(min_value, "最小值")?)
            };
            let max = if max_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_f64(max_value, "最大值")?)
            };
            if value_type == "seconds" && (default < 0.0 || min.is_some_and(|v| v < 0.0)) {
                return Err(AppError::Validation("秒类型参数不能为负数".into()));
            }
            if value_type == "percent"
                && (default < 0.0
                    || default > 100.0
                    || min.is_some_and(|v| v < 0.0)
                    || max.is_some_and(|v| v > 100.0))
            {
                return Err(AppError::Validation(
                    "百分比参数必须在 0–100 范围内".into(),
                ));
            }
            if let (Some(min), Some(max)) = (min, max) {
                if min > max {
                    return Err(AppError::Validation("参数最小值不能大于最大值".into()));
                }
            }
            if min.is_some_and(|v| default < v) || max.is_some_and(|v| default > v) {
                return Err(AppError::Validation("参数默认值不在合法范围内".into()));
            }
        }
        "integer" | "frames" => {
            let default = parse_param_i64(default_value, "默认值")?;
            let min = if min_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_i64(min_value, "最小值")?)
            };
            let max = if max_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_i64(max_value, "最大值")?)
            };
            if value_type == "frames" && (default < 0 || min.is_some_and(|v| v < 0)) {
                return Err(AppError::Validation("帧类型参数不能为负数".into()));
            }
            if let (Some(min), Some(max)) = (min, max) {
                if min > max {
                    return Err(AppError::Validation("参数最小值不能大于最大值".into()));
                }
            }
            if min.is_some_and(|v| default < v) || max.is_some_and(|v| default > v) {
                return Err(AppError::Validation("参数默认值不在合法范围内".into()));
            }
        }
        "boolean" => {
            if !matches!(default_value.trim(), "true" | "false") {
                return Err(AppError::Validation(
                    "布尔参数默认值只能是 true 或 false".into(),
                ));
            }
            if !min_value.trim().is_empty() || !max_value.trim().is_empty() {
                return Err(AppError::Validation(
                    "布尔参数不能设置最小值或最大值".into(),
                ));
            }
        }
        "text" => {
            if default_value.trim().is_empty() {
                return Err(AppError::Validation("文本参数默认值不能为空".into()));
            }
            if !min_value.trim().is_empty() || !max_value.trim().is_empty() {
                return Err(AppError::Validation(
                    "文本参数不能设置最小值或最大值".into(),
                ));
            }
        }
        _ => unreachable!("value_type 已由 clean_enum 校验"),
    }
    Ok(())
}

#[derive(Clone, Debug)]
struct CleanParameter {
    key: String,
    display_name: String,
    value_type: String,
    unit: String,
    default_value: String,
    min_value: String,
    max_value: String,
    formula: String,
    design_reason: String,
    verification_criteria: String,
    sort_order: i64,
}

fn clean_parameter_rows(
    object_type: &str,
    rows: &[GameContentParameterInput],
) -> AppResult<Vec<CleanParameter>> {
    if rows.len() > MAX_PARAM_ROWS {
        return Err(AppError::Validation(format!(
            "参数行数超过 {MAX_PARAM_ROWS} 上限"
        )));
    }
    if object_type != "mechanic" && !rows.is_empty() {
        return Err(AppError::Validation(
            "只有机制对象可以提交结构化参数".into(),
        ));
    }
    let mut seen = HashSet::new();
    let mut cleaned = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        let key = clean_param_key(&row.key)?;
        if !seen.insert(key.clone()) {
            return Err(AppError::Validation(format!("参数 key 重复: {key}")));
        }
        let display_name = clean_text(
            Some(row.display_name.clone()),
            "参数显示名",
            MAX_PARAM_NAME_CHARS,
            true,
        )?;
        let value_type = clean_enum(&row.value_type, "参数类型", PARAM_VALUE_TYPES)?;
        let unit = normalize_param_unit(&value_type, row.unit.clone())?;
        let default_value = row.default_value.trim().to_string();
        let min_value = row.min_value.clone().unwrap_or_default().trim().to_string();
        let max_value = row.max_value.clone().unwrap_or_default().trim().to_string();
        validate_param_range(&value_type, &default_value, &min_value, &max_value)?;
        let formula = clean_text(
            row.formula.clone(),
            "参数公式",
            MAX_PARAM_NOTE_CHARS,
            false,
        )?;
        let design_reason = clean_text(
            row.design_reason.clone(),
            "参数设计理由",
            MAX_PARAM_NOTE_CHARS,
            false,
        )?;
        let verification_criteria = clean_text(
            row.verification_criteria.clone(),
            "参数验证标准",
            MAX_PARAM_NOTE_CHARS,
            false,
        )?;
        cleaned.push(CleanParameter {
            key,
            display_name,
            value_type,
            unit,
            default_value,
            min_value,
            max_value,
            formula,
            design_reason,
            verification_criteria,
            sort_order: row.sort_order.unwrap_or(index as i64),
        });
    }
    Ok(cleaned)
}

fn clean_slug(value: Option<String>) -> AppResult<String> {
    let value = value.unwrap_or_default().trim().to_string();
    if value.is_empty() {
        return Ok(value);
    }
    if value.chars().count() > MAX_SLUG_CHARS {
        return Err(AppError::Validation(format!(
            "定位名超过 {MAX_SLUG_CHARS} 字符上限"
        )));
    }
    if !value
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err(AppError::Validation(
            "定位名只允许小写字母、数字、连字符和下划线".into(),
        ));
    }
    Ok(value)
}

fn optional_id(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn object_type_of(conn: &Connection, project_id: &str, object_id: &str) -> AppResult<String> {
    let row: Option<String> = conn
        .query_row(
            "SELECT object_type FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
            params![object_id, project_id],
            |r| r.get(0),
        )
        .optional()?;
    row.ok_or_else(|| AppError::NotFound(format!("内容对象不存在或不属于当前项目: {object_id}")))
}

fn parent_allowed(parent_type: &str, child_type: &str) -> bool {
    // M0 只允许「系统包含机制」；level 无父级（世界区域未落地）。
    matches!((parent_type, child_type), ("system", "mechanic"))
}

fn ensure_parent(
    conn: &Connection,
    project_id: &str,
    child_id: Option<&str>,
    child_type: &str,
    parent_id: Option<&str>,
) -> AppResult<()> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    if Some(parent_id) == child_id {
        return Err(AppError::Validation("内容对象不能以自身作为父级".into()));
    }
    let parent_type = object_type_of(conn, project_id, parent_id)?;
    if !parent_allowed(&parent_type, child_type) {
        return Err(AppError::Validation(format!(
            "不允许把 {child_type} 挂到 {parent_type} 下"
        )));
    }
    // 沿父链向上检查循环，深度设上限避免脏数据造成长时间扫描。
    let mut depth = 0usize;
    let mut cursor: Option<String> = Some(parent_id.to_string());
    while let Some(current) = cursor {
        if child_id == Some(current.as_str()) {
            return Err(AppError::Validation("包含关系会形成循环".into()));
        }
        depth += 1;
        if depth > MAX_PARENT_DEPTH {
            return Err(AppError::Validation(format!(
                "父级层级超过 {MAX_PARENT_DEPTH} 层"
            )));
        }
        cursor = conn
            .query_row(
                "SELECT parent_object_id FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
                params![current, project_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
    }
    Ok(())
}

fn relation_pair_allowed(source_type: &str, target_type: &str, relation: &str) -> bool {
    match relation {
        // 机制可被系统或关卡使用；机制不能反过来「使用机制」自己和别的机制。
        "uses_mechanic" => source_type != "mechanic" && target_type == "mechanic",
        // 依赖不限类型组合；自指与环路由调用方单独拒绝。
        "depends_on" => true,
        _ => false,
    }
}

fn path_exists(
    conn: &Connection,
    project_id: &str,
    from: &str,
    target: &str,
    relation: &str,
) -> AppResult<bool> {
    let mut stack = vec![from.to_string()];
    let mut visited: HashSet<String> = HashSet::new();
    while let Some(current) = stack.pop() {
        if !visited.insert(current.clone()) {
            continue;
        }
        if current == target {
            return Ok(true);
        }
        if visited.len() > MAX_LIST_ROWS as usize * 4 {
            // 防御性上限：关系图异常时不做无限扫描。
            break;
        }
        let mut stmt = conn.prepare(
            "SELECT target_object_id FROM game_content_edges
             WHERE project_id = ?1 AND relation_type = ?2 AND source_object_id = ?3",
        )?;
        let rows = stmt.query_map(params![project_id, relation, current], |r| {
            r.get::<_, String>(0)
        })?;
        for row in rows {
            stack.push(row?);
        }
    }
    Ok(visited.contains(target))
}

fn assign_field(target: &mut String, value: Option<String>, field: &str) -> AppResult<()> {
    *target = clean_text(value, field, MAX_FIELD_CHARS, false)?;
    Ok(())
}

fn fields_for_type(
    object_type: &str,
    input: &GameContentFieldsInput,
) -> AppResult<GameContentFields> {
    let mut fields = GameContentFields::default();

    // 先拒绝跨类型字段，避免前端错配后静默丢数据。
    let mismatch = match object_type {
        "system" => {
            input.purpose.is_some()
                || input.triggers.is_some()
                || input.preconditions.is_some()
                || input.state_rules.is_some()
                || input.parameters.is_some()
                || input.failure_cases.is_some()
                || input.objective.is_some()
                || input.flow.is_some()
                || input.entry_exit.is_some()
                || input.gates.is_some()
                || input.rewards.is_some()
        }
        "mechanic" => {
            input.goal.is_some()
                || input.experience.is_some()
                || input.rules.is_some()
                || input.dependencies.is_some()
                || input.objective.is_some()
                || input.flow.is_some()
                || input.entry_exit.is_some()
                || input.gates.is_some()
                || input.rewards.is_some()
        }
        "level" => {
            input.goal.is_some()
                || input.experience.is_some()
                || input.rules.is_some()
                || input.dependencies.is_some()
                || input.purpose.is_some()
                || input.triggers.is_some()
                || input.preconditions.is_some()
                || input.state_rules.is_some()
                || input.parameters.is_some()
                || input.failure_cases.is_some()
        }
        _ => false,
    };
    if mismatch {
        return Err(AppError::Validation(
            "提交的字段与对象类型不匹配".into(),
        ));
    }

    match object_type {
        "system" => {
            assign_field(&mut fields.goal, input.goal.clone(), "系统目标")?;
            assign_field(
                &mut fields.experience,
                input.experience.clone(),
                "玩家体验",
            )?;
            assign_field(&mut fields.rules, input.rules.clone(), "规则集合")?;
            assign_field(
                &mut fields.dependencies,
                input.dependencies.clone(),
                "系统依赖",
            )?;
        }
        "mechanic" => {
            assign_field(&mut fields.purpose, input.purpose.clone(), "机制目的")?;
            assign_field(&mut fields.triggers, input.triggers.clone(), "触发条件")?;
            assign_field(
                &mut fields.preconditions,
                input.preconditions.clone(),
                "前置条件",
            )?;
            assign_field(
                &mut fields.state_rules,
                input.state_rules.clone(),
                "状态与规则",
            )?;
            assign_field(
                &mut fields.parameters,
                input.parameters.clone(),
                "数值参数",
            )?;
            assign_field(
                &mut fields.failure_cases,
                input.failure_cases.clone(),
                "异常分支",
            )?;
        }
        "level" => {
            assign_field(&mut fields.objective, input.objective.clone(), "关卡目标")?;
            assign_field(&mut fields.flow, input.flow.clone(), "关卡流程")?;
            assign_field(
                &mut fields.entry_exit,
                input.entry_exit.clone(),
                "入口与出口",
            )?;
            assign_field(&mut fields.gates, input.gates.clone(), "门禁与阻塞")?;
            assign_field(&mut fields.rewards, input.rewards.clone(), "奖励")?;
        }
        _ => unreachable!("object_type 已由 clean_enum 校验"),
    }
    Ok(fields)
}

// ── 读模型 ──────────────────────────────────────────────────────────────

const OBJECT_SELECT: &str = "SELECT o.id, o.project_id, o.object_type, o.name, o.slug, o.summary,
        o.parent_object_id, o.lifecycle_status, o.sort_order, o.revision,
        o.created_at, o.updated_at,
        COALESCE(s.goal, ''), COALESCE(s.experience, ''), COALESCE(s.rules, ''),
        COALESCE(s.dependencies, ''),
        COALESCE(m.purpose, ''), COALESCE(m.triggers, ''), COALESCE(m.preconditions, ''),
        COALESCE(m.state_rules, ''), COALESCE(m.parameters, ''), COALESCE(m.failure_cases, ''),
        COALESCE(l.objective, ''), COALESCE(l.flow, ''), COALESCE(l.entry_exit, ''),
        COALESCE(l.gates, ''), COALESCE(l.rewards, ''),
        o.design_status, o.implementation_status, o.verification_status
 FROM game_content_objects o
 LEFT JOIN game_systems s ON s.object_id = o.id AND s.project_id = o.project_id
 LEFT JOIN game_mechanics m ON m.object_id = o.id AND m.project_id = o.project_id
 LEFT JOIN game_levels l ON l.object_id = o.id AND l.project_id = o.project_id";

fn map_object(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentObject> {
    Ok(GameContentObject {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_type: row.get(2)?,
        name: row.get(3)?,
        slug: row.get(4)?,
        summary: row.get(5)?,
        parent_object_id: row.get(6)?,
        lifecycle_status: row.get(7)?,
        sort_order: row.get(8)?,
        revision: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        fields: GameContentFields {
            goal: row.get(12)?,
            experience: row.get(13)?,
            rules: row.get(14)?,
            dependencies: row.get(15)?,
            purpose: row.get(16)?,
            triggers: row.get(17)?,
            preconditions: row.get(18)?,
            state_rules: row.get(19)?,
            parameters: row.get(20)?,
            failure_cases: row.get(21)?,
            objective: row.get(22)?,
            flow: row.get(23)?,
            entry_exit: row.get(24)?,
            gates: row.get(25)?,
            rewards: row.get(26)?,
        },
        design_status: row.get(27)?,
        implementation_status: row.get(28)?,
        verification_status: row.get(29)?,
    })
}

fn load_object(conn: &Connection, project_id: &str, id: &str) -> AppResult<Option<GameContentObject>> {
    let sql = format!("{OBJECT_SELECT} WHERE o.project_id = ?1 AND o.id = ?2");
    conn.query_row(&sql, params![project_id, id], map_object)
        .optional()
        .map_err(AppError::from)
}

fn query_objects(
    conn: &Connection,
    project_id: &str,
    object_type: Option<&str>,
    keyword: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<GameContentObject>> {
    let sql = format!(
        "{OBJECT_SELECT}
         WHERE o.project_id = ?1
           AND (?2 IS NULL OR o.object_type = ?2)
           AND (?3 IS NULL OR o.name LIKE '%' || ?3 || '%'
                OR o.slug LIKE '%' || ?3 || '%'
                OR o.summary LIKE '%' || ?3 || '%')
         ORDER BY o.sort_order, o.name, o.id
         LIMIT ?4 OFFSET ?5"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![project_id, object_type, keyword, limit, offset],
        map_object,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

// ── 领域实现 ────────────────────────────────────────────────────────────

pub fn game_content_list_impl(
    db: &Db,
    project_id: &str,
    object_type: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentList> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_type = object_type
        .map(|v| clean_enum(&v, "对象类型", OBJECT_TYPES))
        .transpose()?;
    let keyword = keyword
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    let limit = limit.unwrap_or(50).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);

    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_content_objects o
             WHERE o.project_id = ?1
               AND (?2 IS NULL OR o.object_type = ?2)
               AND (?3 IS NULL OR o.name LIKE '%' || ?3 || '%'
                    OR o.slug LIKE '%' || ?3 || '%'
                    OR o.summary LIKE '%' || ?3 || '%')",
            params![project_id, object_type, keyword],
            |r| r.get(0),
        )?;
        let objects = query_objects(
            conn,
            &project_id,
            object_type.as_deref(),
            keyword.as_deref(),
            limit,
            offset,
        )?;
        Ok(GameContentList { objects, total })
    })
}

pub fn game_content_get_impl(db: &Db, id: &str) -> AppResult<GameContentDetail> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("对象 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        let row: Option<(String,)> = conn
            .query_row(
                "SELECT project_id FROM game_content_objects WHERE id = ?1",
                params![id],
                |r| Ok((r.get::<_, String>(0)?,)),
            )
            .optional()?;
        let (project_id,) =
            row.ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        ensure_game_project(conn, &project_id, false)?;
        let object = load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;

        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_object_id, target_object_id, relation_type,
                    note, created_at, updated_at
             FROM game_content_edges
             WHERE project_id = ?1 AND (source_object_id = ?2 OR target_object_id = ?2)
             ORDER BY relation_type, created_at, id",
        )?;
        let relations = stmt
            .query_map(params![project_id, id], |r| {
                Ok(GameContentEdge {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    source_object_id: r.get(2)?,
                    target_object_id: r.get(3)?,
                    relation_type: r.get(4)?,
                    note: r.get(5)?,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let children = query_objects(conn, &project_id, None, None, 50, 0)?
            .into_iter()
            .filter(|row| row.parent_object_id.as_deref() == Some(id.as_str()))
            .collect();
        let parameters = load_parameters(conn, &project_id, &id)?;

        Ok(GameContentDetail {
            object,
            relations,
            children,
            parameters,
        })
    })
}

pub fn game_content_save_impl(db: &Db, input: GameContentSaveInput) -> AppResult<GameContentObject> {
    db.with_transaction(|conn| {
        let saved = save_in_conn(conn, input)?;
        sync_design_draft_after_edit(conn, &saved)?;
        Ok(saved)
    })
}

fn save_in_conn(conn: &Connection, input: GameContentSaveInput) -> AppResult<GameContentObject> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_type = clean_enum(&input.object_type, "对象类型", OBJECT_TYPES)?;
    let name = clean_text(Some(input.name), "对象名称", MAX_NAME_CHARS, true)?;
    let slug = clean_slug(input.slug)?;
    let summary = clean_text(input.summary, "摘要", MAX_SUMMARY_CHARS, false)?;
    let parent_object_id = optional_id(input.parent_object_id);
    let lifecycle_status = match input.lifecycle_status {
        Some(value) if !value.trim().is_empty() => {
            let status = clean_enum(&value, "生命周期状态", LIFECYCLES)?;
            if status == "archived" {
                return Err(AppError::Validation(
                    "归档请使用归档入口，不能在保存时直接设置".into(),
                ));
            }
            status
        }
        _ => "draft".to_string(),
    };
    let sort_order = input.sort_order.unwrap_or(0);
    let fields = fields_for_type(&object_type, &input.fields)?;
    let parameter_rows = match input.parameter_rows.as_deref() {
        Some(rows) if object_type == "mechanic" => Some(clean_parameter_rows(&object_type, rows)?),
        Some(rows) => {
            clean_parameter_rows(&object_type, rows)?;
            None
        }
        None => None,
    };
    let now = now_iso();
    let existing_id = optional_id(input.id);

    ensure_game_project(conn, &project_id, true)?;
    ensure_parent(
        conn,
        &project_id,
        existing_id.as_deref(),
        &object_type,
        parent_object_id.as_deref(),
    )?;

    let current = match &existing_id {
        Some(id) => Some(
            load_object(conn, &project_id, id)?
                .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?,
        ),
        None => None,
    };
    if let Some(current) = &current {
        if current.object_type != object_type {
            return Err(AppError::Validation("不能修改内容对象的类型".into()));
        }
        if current.lifecycle_status == "archived" {
            return Err(AppError::Validation(
                "对象已归档，只读；恢复为草稿后才能修改".into(),
            ));
        }
        let expected = input
            .expected_revision
            .ok_or_else(|| AppError::Validation("更新必须携带 expectedRevision".into()))?;
        if expected != current.revision {
            return Err(AppError::Conflict(format!(
                "对象已被修改（当前 revision {}，提交 {}），请刷新后重试",
                current.revision, expected
            )));
        }
    }

    let design_status = resolve_status(
        input.design_status.clone(),
        current.as_ref().map(|row| row.design_status.as_str()),
        "设计状态",
        DESIGN_STATUSES,
        "draft",
    )?;
    let implementation_status = resolve_status(
        input.implementation_status.clone(),
        current.as_ref().map(|row| row.implementation_status.as_str()),
        "实现状态",
        IMPLEMENTATION_STATUSES,
        "not_started",
    )?;
    let verification_status = resolve_status(
        input.verification_status.clone(),
        current.as_ref().map(|row| row.verification_status.as_str()),
        "验证状态",
        VERIFICATION_STATUSES,
        "not_tested",
    )?;

    if !slug.is_empty() {
        let clash: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_content_objects
             WHERE project_id = ?1 AND object_type = ?2 AND slug = ?3 AND id <> ?4)",
            params![project_id, object_type, slug, existing_id.clone().unwrap_or_default()],
            |r| r.get(0),
        )?;
        if clash {
            return Err(AppError::Conflict("同一项目同一类型下定位名已存在".into()));
        }
    }

    let saved_id = match existing_id {
        Some(id) => {
            let expected = input
                .expected_revision
                .expect("更新 revision 已在上方校验");
            let changed = conn.execute(
                "UPDATE game_content_objects
                 SET name = ?1, slug = ?2, summary = ?3, parent_object_id = ?4,
                     lifecycle_status = ?5, design_status = ?6,
                     implementation_status = ?7, verification_status = ?8,
                     sort_order = ?9, revision = revision + 1, updated_at = ?10
                 WHERE id = ?11 AND project_id = ?12 AND revision = ?13",
                params![
                    name,
                    slug,
                    summary,
                    parent_object_id,
                    lifecycle_status,
                    design_status,
                    implementation_status,
                    verification_status,
                    sort_order,
                    now,
                    id,
                    project_id,
                    expected
                ],
            )?;
            if changed != 1 {
                return Err(AppError::Conflict("对象 revision 已变化，请刷新后重试".into()));
            }
            id
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO game_content_objects
                 (id, project_id, object_type, name, slug, summary, parent_object_id,
                  lifecycle_status, design_status, implementation_status, verification_status,
                  sort_order, revision, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?13)",
                params![
                    id,
                    project_id,
                    object_type,
                    name,
                    slug,
                    summary,
                    parent_object_id,
                    lifecycle_status,
                    design_status,
                    implementation_status,
                    verification_status,
                    sort_order,
                    now
                ],
            )?;
            id
        }
    };

    upsert_fields(conn, &project_id, &saved_id, &object_type, &fields, &now)?;
    if let Some(rows) = &parameter_rows {
        replace_parameter_rows(conn, &project_id, &saved_id, rows, &now)?;
    }
    load_object(conn, &project_id, &saved_id)?
        .ok_or_else(|| AppError::NotFound("内容对象保存后读取失败".into()))
}

fn upsert_fields(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    object_type: &str,
    fields: &GameContentFields,
    now: &str,
) -> AppResult<()> {
    match object_type {
        "system" => {
            conn.execute(
                "INSERT INTO game_systems
                 (object_id, project_id, goal, experience, rules, dependencies, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   goal = excluded.goal,
                   experience = excluded.experience,
                   rules = excluded.rules,
                   dependencies = excluded.dependencies,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.goal,
                    fields.experience,
                    fields.rules,
                    fields.dependencies,
                    now
                ],
            )?;
        }
        "mechanic" => {
            conn.execute(
                "INSERT INTO game_mechanics
                 (object_id, project_id, purpose, triggers, preconditions, state_rules,
                  parameters, failure_cases, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   purpose = excluded.purpose,
                   triggers = excluded.triggers,
                   preconditions = excluded.preconditions,
                   state_rules = excluded.state_rules,
                   parameters = excluded.parameters,
                   failure_cases = excluded.failure_cases,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.purpose,
                    fields.triggers,
                    fields.preconditions,
                    fields.state_rules,
                    fields.parameters,
                    fields.failure_cases,
                    now
                ],
            )?;
        }
        "level" => {
            conn.execute(
                "INSERT INTO game_levels
                 (object_id, project_id, objective, flow, entry_exit, gates, rewards, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(object_id) DO UPDATE SET
                   project_id = excluded.project_id,
                   objective = excluded.objective,
                   flow = excluded.flow,
                   entry_exit = excluded.entry_exit,
                   gates = excluded.gates,
                   rewards = excluded.rewards,
                   updated_at = excluded.updated_at",
                params![
                    object_id,
                    project_id,
                    fields.objective,
                    fields.flow,
                    fields.entry_exit,
                    fields.gates,
                    fields.rewards,
                    now
                ],
            )?;
        }
        _ => {}
    }
    Ok(())
}

fn replace_parameter_rows(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    rows: &[CleanParameter],
    now: &str,
) -> AppResult<()> {
    let mut existing: HashMap<String, String> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, param_key FROM game_mechanic_parameters
         WHERE project_id = ?1 AND object_id = ?2",
    )?;
    let existing_rows = stmt.query_map(params![project_id, object_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in existing_rows {
        let (id, key) = row?;
        existing.insert(key, id);
    }

    for row in rows {
        if let Some(id) = existing.remove(&row.key) {
            conn.execute(
                "UPDATE game_mechanic_parameters
                 SET display_name = ?1, value_type = ?2, unit = ?3, default_value = ?4,
                     min_value = ?5, max_value = ?6, formula = ?7, design_reason = ?8,
                     verification_criteria = ?9, sort_order = ?10, updated_at = ?11
                 WHERE id = ?12 AND project_id = ?13 AND object_id = ?14",
                params![
                    row.display_name,
                    row.value_type,
                    row.unit,
                    row.default_value,
                    row.min_value,
                    row.max_value,
                    row.formula,
                    row.design_reason,
                    row.verification_criteria,
                    row.sort_order,
                    now,
                    id,
                    project_id,
                    object_id
                ],
            )?;
        } else {
            conn.execute(
                "INSERT INTO game_mechanic_parameters
                 (id, project_id, object_id, param_key, display_name, value_type, unit,
                  default_value, min_value, max_value, formula, design_reason,
                  verification_criteria, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    object_id,
                    row.key,
                    row.display_name,
                    row.value_type,
                    row.unit,
                    row.default_value,
                    row.min_value,
                    row.max_value,
                    row.formula,
                    row.design_reason,
                    row.verification_criteria,
                    row.sort_order,
                    now
                ],
            )?;
        }
    }

    for id in existing.values() {
        conn.execute(
            "DELETE FROM game_mechanic_parameters
             WHERE id = ?1 AND project_id = ?2 AND object_id = ?3",
            params![id, project_id, object_id],
        )?;
    }
    Ok(())
}

fn load_parameters(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameContentParameter>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, object_id, param_key, display_name, value_type, unit,
                default_value, min_value, max_value, formula, design_reason,
                verification_criteria, sort_order, created_at, updated_at
         FROM game_mechanic_parameters
         WHERE project_id = ?1 AND object_id = ?2
         ORDER BY sort_order, created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id, object_id], |r| {
        Ok(GameContentParameter {
            id: r.get(0)?,
            project_id: r.get(1)?,
            object_id: r.get(2)?,
            key: r.get(3)?,
            display_name: r.get(4)?,
            value_type: r.get(5)?,
            unit: r.get(6)?,
            default_value: r.get(7)?,
            min_value: r.get(8)?,
            max_value: r.get(9)?,
            formula: r.get(10)?,
            design_reason: r.get(11)?,
            verification_criteria: r.get(12)?,
            sort_order: r.get(13)?,
            created_at: r.get(14)?,
            updated_at: r.get(15)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn game_content_set_lifecycle_impl(
    db: &Db,
    id: &str,
    archived: bool,
    expected_revision: i64,
) -> AppResult<GameContentObject> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("对象 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let project_id: String = conn
            .query_row(
                "SELECT project_id FROM game_content_objects WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        ensure_game_project(conn, &project_id, true)?;
        let current = load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {id}")))?;
        if current.revision != expected_revision {
            return Err(AppError::Conflict(format!(
                "对象已被修改（当前 revision {}，提交 {}），请刷新后重试",
                current.revision, expected_revision
            )));
        }
        if archived {
            if current.lifecycle_status == "archived" {
                return Ok(current);
            }
        } else if current.lifecycle_status != "archived" {
            return Err(AppError::Validation("对象未归档，无需恢复".into()));
        }
        let target = if archived { "archived" } else { "draft" };
        let now = now_iso();
        let changed = conn.execute(
            "UPDATE game_content_objects
             SET lifecycle_status = ?1, revision = revision + 1, updated_at = ?2
             WHERE id = ?3 AND project_id = ?4 AND revision = ?5",
            params![target, now, id, project_id, expected_revision],
        )?;
        if changed != 1 {
            return Err(AppError::Conflict("对象 revision 已变化，请刷新后重试".into()));
        }
        load_object(conn, &project_id, &id)?
            .ok_or_else(|| AppError::NotFound("对象归档后读取失败".into()))
    })
}

pub fn game_content_relation_list_impl(
    db: &Db,
    project_id: &str,
    object_id: Option<String>,
) -> AppResult<Vec<GameContentEdge>> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let object_id = optional_id(object_id);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_object_id, target_object_id, relation_type,
                    note, created_at, updated_at
             FROM game_content_edges
             WHERE project_id = ?1
               AND (?2 IS NULL OR source_object_id = ?2 OR target_object_id = ?2)
             ORDER BY relation_type, created_at, id",
        )?;
        let rows = stmt.query_map(params![project_id, object_id], |r| {
            Ok(GameContentEdge {
                id: r.get(0)?,
                project_id: r.get(1)?,
                source_object_id: r.get(2)?,
                target_object_id: r.get(3)?,
                relation_type: r.get(4)?,
                note: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

pub fn game_content_relation_create_impl(
    db: &Db,
    input: GameContentRelationInput,
) -> AppResult<GameContentEdge> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        if project_id.is_empty() {
            return Err(AppError::Validation("项目 ID 不能为空".into()));
        }
        let source_id = input.source_object_id.trim().to_string();
        let target_id = input.target_object_id.trim().to_string();
        if source_id.is_empty() || target_id.is_empty() {
            return Err(AppError::Validation("源对象和目标对象不能为空".into()));
        }
        if source_id == target_id {
            return Err(AppError::Validation("内容对象不能与自己建立关系".into()));
        }
        let relation_type = clean_enum(&input.relation_type, "关系类型", EDGE_RELATIONS)?;
        if !OPEN_RELATIONS.contains(&relation_type.as_str()) {
            return Err(AppError::Validation(format!(
                "关系类型 {relation_type} 尚未开放"
            )));
        }
        let note = clean_text(input.note, "关系备注", MAX_NOTE_CHARS, false)?;

        ensure_game_project(conn, &project_id, true)?;
        let source_type = object_type_of(conn, &project_id, &source_id)?;
        let target_type = object_type_of(conn, &project_id, &target_id)?;
        if !relation_pair_allowed(&source_type, &target_type, &relation_type) {
            return Err(AppError::Validation(format!(
                "{source_type} 不能以 {relation_type} 指向 {target_type}"
            )));
        }
        if path_exists(conn, &project_id, &target_id, &source_id, &relation_type)? {
            return Err(AppError::Validation(
                "该关系会形成循环，已拒绝".into(),
            ));
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        let inserted = conn.execute(
            "INSERT INTO game_content_edges
             (id, project_id, source_object_id, target_object_id, relation_type, note,
              created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                id,
                project_id,
                source_id,
                target_id,
                relation_type,
                note,
                now
            ],
        );
        match inserted {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                return Err(AppError::Conflict("相同关系已存在".into()));
            }
            Err(err) => return Err(err.into()),
        }
        Ok(GameContentEdge {
            id,
            project_id,
            source_object_id: source_id,
            target_object_id: target_id,
            relation_type,
            note,
            created_at: now.clone(),
            updated_at: now,
        })
    })
}

pub fn game_content_relation_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("关系 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let project_id: String = conn
            .query_row(
                "SELECT project_id FROM game_content_edges WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("关系不存在: {id}")))?;
        ensure_game_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM game_content_edges WHERE id = ?1", params![id])?;
        Ok(())
    })
}

// ── W1：对象 ↔ 公共事项 / 已登记资源 ──────────────────────────────────────

fn ensure_object_exists(conn: &Connection, project_id: &str, object_id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM game_content_objects WHERE id = ?1 AND project_id = ?2)",
        params![object_id, project_id],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(AppError::NotFound(format!(
            "内容对象不存在或不属于当前项目: {object_id}"
        )));
    }
    Ok(())
}

/// 关联写入只允许未归档对象；归档对象与归档项目一样只读。
fn ensure_object_linkable(conn: &Connection, project_id: &str, object_id: &str) -> AppResult<()> {
    let lifecycle: Option<String> = conn
        .query_row(
            "SELECT lifecycle_status FROM game_content_objects
             WHERE id = ?1 AND project_id = ?2",
            params![object_id, project_id],
            |r| r.get(0),
        )
        .optional()?;
    match lifecycle.as_deref() {
        None => Err(AppError::NotFound(format!(
            "内容对象不存在或不属于当前项目: {object_id}"
        ))),
        Some("archived") => Err(AppError::Validation(
            "对象已归档，只读；恢复为草稿后才能修改关联".into(),
        )),
        Some(_) => Ok(()),
    }
}

/// 关联目标必须与对象同项目。事项/资源各自已有稳定 ID，不复制其名称或路径。
fn ensure_link_target(
    conn: &Connection,
    project_id: &str,
    target_kind: &str,
    target_id: &str,
) -> AppResult<()> {
    let (table, label) = match target_kind {
        "item" => ("workspace_items", "关联事项"),
        "asset" => ("game_assets", "关联资源"),
        _ => {
            return Err(AppError::Validation(format!(
                "关联目标类型非法: {target_kind}"
            )))
        }
    };
    let owner: Option<String> = conn
        .query_row(
            &format!("SELECT project_id FROM {table} WHERE id = ?1"),
            params![target_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation(format!("{label}不属于当前项目"))),
        None => Err(AppError::NotFound(format!("{label}不存在: {target_id}"))),
    }
}

fn asset_path_status(path: &str) -> &'static str {
    let path = Path::new(path);
    if !path.is_absolute() {
        // 相对引用只在桌面读取时按项目根解析；这里不擅自按应用目录猜测。
        "unknown"
    } else if path.exists() {
        "available"
    } else {
        "missing"
    }
}

fn map_item_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentLink> {
    Ok(GameContentLink {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        target_kind: row.get(3)?,
        target_id: row.get(4)?,
        target_title: row.get(5)?,
        target_subtitle: row.get(6)?,
        target_status: row.get(7)?,
        target_path: row.get(8)?,
        role: row.get(9)?,
        note: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn map_asset_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentLink> {
    let path: String = row.get(8)?;
    Ok(GameContentLink {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        target_kind: row.get(3)?,
        target_id: row.get(4)?,
        target_title: row.get(5)?,
        target_subtitle: row.get(6)?,
        target_status: asset_path_status(&path).to_string(),
        target_path: path,
        role: row.get(9)?,
        note: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

const ITEM_LINK_SELECT: &str = "SELECT l.id, l.project_id, l.object_id, 'item', l.item_id,
        i.title, COALESCE(i.stage, ''), i.status, '',
        l.role, l.note, l.created_at, l.updated_at
 FROM game_content_item_links l
 JOIN workspace_items i ON i.id = l.item_id AND i.project_id = l.project_id";

const ASSET_LINK_SELECT: &str = "SELECT l.id, l.project_id, l.object_id, 'asset', l.asset_id,
        a.name, a.kind, '', a.path,
        l.role, l.note, l.created_at, l.updated_at
 FROM game_content_asset_links l
 JOIN game_assets a ON a.id = l.asset_id AND a.project_id = l.project_id";

fn link_by_target(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    target_kind: &str,
    target_id: &str,
) -> AppResult<Option<GameContentLink>> {
    match target_kind {
        "item" => conn
            .query_row(
                &format!(
                    "{ITEM_LINK_SELECT}
                     WHERE l.project_id = ?1 AND l.object_id = ?2 AND l.item_id = ?3
                     LIMIT 1"
                ),
                params![project_id, object_id, target_id],
                map_item_link,
            )
            .optional()
            .map_err(AppError::from),
        "asset" => conn
            .query_row(
                &format!(
                    "{ASSET_LINK_SELECT}
                     WHERE l.project_id = ?1 AND l.object_id = ?2 AND l.asset_id = ?3
                     LIMIT 1"
                ),
                params![project_id, object_id, target_id],
                map_asset_link,
            )
            .optional()
            .map_err(AppError::from),
        _ => Err(AppError::Validation(format!(
            "关联目标类型非法: {target_kind}"
        ))),
    }
}

fn query_links(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<GameContentLink>> {
    let sql = format!(
        "SELECT * FROM (
            {ITEM_LINK_SELECT}
            WHERE l.project_id = ?1 AND l.object_id = ?2
         UNION ALL
            {ASSET_LINK_SELECT}
            WHERE l.project_id = ?1 AND l.object_id = ?2
              AND l.role NOT LIKE 'impl:%'
         )
         ORDER BY created_at DESC, id
         LIMIT ?3 OFFSET ?4"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id, object_id, limit, offset], |row| {
        let kind: String = row.get(3)?;
        if kind == "asset" {
            map_asset_link(row)
        } else {
            map_item_link(row)
        }
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn game_content_link_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentLinkList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(50).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT
               (SELECT COUNT(*) FROM game_content_item_links
                WHERE project_id = ?1 AND object_id = ?2)
             + (SELECT COUNT(*) FROM game_content_asset_links
                WHERE project_id = ?1 AND object_id = ?2
                  AND role NOT LIKE 'impl:%')",
            params![project_id, object_id],
            |r| r.get(0),
        )?;
        let links = query_links(conn, &project_id, &object_id, limit, offset)?;
        Ok(GameContentLinkList { links, total })
    })
}

pub fn game_content_link_create_impl(
    db: &Db,
    input: GameContentLinkInput,
) -> AppResult<GameContentLink> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        let object_id = input.object_id.trim().to_string();
        let target_id = input.target_id.trim().to_string();
        if project_id.is_empty() || object_id.is_empty() || target_id.is_empty() {
            return Err(AppError::Validation("项目、对象与关联目标不能为空".into()));
        }
        let target_kind = clean_enum(&input.target_kind, "关联目标类型", LINK_TARGET_KINDS)?;
        let role = clean_text(input.role, "关联角色", MAX_ROLE_CHARS, false)?;
        let note = clean_text(input.note, "关联备注", MAX_NOTE_CHARS, false)?;

        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        ensure_link_target(conn, &project_id, &target_kind, &target_id)?;

        // W3 的 `impl:` 前缀是保留角色；普通关联不能伪造工程实现引用。
        if role.starts_with(IMPLEMENTATION_ROLE_PREFIX) {
            return Err(AppError::Validation(
                "关联角色不能使用保留前缀 impl:；工程实现引用请从实现区添加".into(),
            ));
        }
        if target_kind == "asset" {
            let existing_role: Option<String> = conn
                .query_row(
                    "SELECT role FROM game_content_asset_links
                     WHERE project_id = ?1 AND object_id = ?2 AND asset_id = ?3",
                    params![project_id, object_id, target_id],
                    |r| r.get(0),
                )
                .optional()?;
            if existing_role
                .as_deref()
                .is_some_and(|r| r.starts_with(IMPLEMENTATION_ROLE_PREFIX))
            {
                return Err(AppError::Validation(
                    "该资源已作为工程实现引用，请到工程实现区修改".into(),
                ));
            }
        }

        let (table, key_column, unique_columns) = match target_kind.as_str() {
            "item" => (
                "game_content_item_links",
                "item_id",
                "project_id, object_id, item_id",
            ),
            "asset" => (
                "game_content_asset_links",
                "asset_id",
                "project_id, object_id, asset_id",
            ),
            _ => unreachable!("target_kind 已由 clean_enum 校验"),
        };
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        // 相同的对象+目标重复提交不产生第二条关联；已有行原样返回，不覆盖角色/备注。
        conn.execute(
            &format!(
                "INSERT INTO {table}
                 (id, project_id, object_id, {key_column}, role, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
                 ON CONFLICT({unique_columns}) DO NOTHING"
            ),
            params![id, project_id, object_id, target_id, role, note, now],
        )?;
        link_by_target(conn, &project_id, &object_id, &target_kind, &target_id)?
            .ok_or_else(|| AppError::NotFound("关联写入后读取失败".into()))
    })
}

pub fn game_content_link_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("关联 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let item_owner: Option<(String, String)> = conn
            .query_row(
                "SELECT project_id, object_id FROM game_content_item_links WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (project_id, object_id, table) = if let Some((project, object)) = item_owner {
            (project, object, "game_content_item_links")
        } else {
            let asset_owner: Option<(String, String)> = conn
                .query_row(
                    "SELECT project_id, object_id FROM game_content_asset_links WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (project, object) =
                asset_owner.ok_or_else(|| AppError::NotFound(format!("关联不存在: {id}")))?;
            (project, object, "game_content_asset_links")
        };
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        // 只删关联行；事项、资源登记与外部文件都不受影响。
        conn.execute(&format!("DELETE FROM {table} WHERE id = ?1"), params![id])?;
        Ok(())
    })
}

// ── W3：工程实现引用（I0/I1）────────────────────────────────────────────
//
// 复用 W1 的 `game_content_asset_links` 与 `game_assets` 作为唯一文件事实源；
// 不新建实现引用表，不把任意路径塞进对象边表。`impl:<kind>` 是保留的机器角色，
// 用户可读角色保存在同一行的 `note`。这样 I0/I1 可以先落地，后续若需要设计版本/
// 观察值/提交引用，再按独立 ADR 建专用表。

fn implementation_role(kind: &str) -> String {
    format!("{IMPLEMENTATION_ROLE_PREFIX}{kind}")
}

fn implementation_kind_from_role(role: &str) -> Option<&str> {
    let kind = role.strip_prefix(IMPLEMENTATION_ROLE_PREFIX)?;
    IMPLEMENTATION_KINDS.contains(&kind).then_some(kind)
}

fn map_implementation_row(
    row: &rusqlite::Row<'_>,
    observed_at: &str,
) -> rusqlite::Result<GameContentImplementationRef> {
    let stored_role: String = row.get(9)?;
    let kind = implementation_kind_from_role(&stored_role)
        .unwrap_or("asset")
        .to_string();
    let path: String = row.get(8)?;
    Ok(GameContentImplementationRef {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        kind,
        asset_id: row.get(4)?,
        target_title: row.get(5)?,
        asset_kind: row.get(6)?,
        target_status: asset_path_status(&path).to_string(),
        target_path: path,
        // `role` 列是机器前缀，用户可读角色在 `note`。
        role: row.get(10)?,
        provider: "game_asset".into(),
        source: "manual".into(),
        design_version_id: None,
        observed_at: observed_at.to_string(),
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn implementation_ref_by_id(
    conn: &Connection,
    id: &str,
) -> AppResult<Option<GameContentImplementationRef>> {
    let observed_at = now_iso();
    conn.query_row(
        &format!(
            "{ASSET_LINK_SELECT}
             WHERE l.id = ?1 AND l.role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'
             LIMIT 1"
        ),
        params![id],
        |row| map_implementation_row(row, &observed_at),
    )
    .optional()
    .map_err(AppError::from)
}

fn implementation_ref_by_target(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    asset_id: &str,
    role: &str,
) -> AppResult<Option<GameContentImplementationRef>> {
    let observed_at = now_iso();
    conn.query_row(
        &format!(
            "{ASSET_LINK_SELECT}
             WHERE l.project_id = ?1 AND l.object_id = ?2 AND l.asset_id = ?3
               AND l.role = ?4
             LIMIT 1"
        ),
        params![project_id, object_id, asset_id, role],
        |row| map_implementation_row(row, &observed_at),
    )
    .optional()
    .map_err(AppError::from)
}

pub fn game_content_implementation_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentImplementationList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(100).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM game_content_asset_links
                 WHERE project_id = ?1 AND object_id = ?2
                   AND role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'"
            ),
            params![project_id, object_id],
            |r| r.get(0),
        )?;
        let observed_at = now_iso();
        let sql = format!(
            "{ASSET_LINK_SELECT}
             WHERE l.project_id = ?1 AND l.object_id = ?2
               AND l.role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'
             ORDER BY l.created_at DESC, l.id
             LIMIT ?3 OFFSET ?4"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![project_id, object_id, limit, offset], |row| {
            map_implementation_row(row, &observed_at)
        })?;
        let refs = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(GameContentImplementationList { refs, total })
    })
}

pub fn game_content_implementation_create_impl(
    db: &Db,
    input: GameContentImplementationInput,
) -> AppResult<GameContentImplementationRef> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        let object_id = input.object_id.trim().to_string();
        let asset_id = input.asset_id.trim().to_string();
        if project_id.is_empty() || object_id.is_empty() || asset_id.is_empty() {
            return Err(AppError::Validation("项目、对象与资源不能为空".into()));
        }
        let kind = clean_enum(&input.kind, "实现引用类型", IMPLEMENTATION_KINDS)?;
        let label = clean_text(
            input.role,
            "实现角色",
            MAX_IMPLEMENTATION_LABEL_CHARS,
            false,
        )?;
        let role = implementation_role(&kind);

        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        ensure_link_target(conn, &project_id, "asset", &asset_id)?;

        let existing: Option<(String, String)> = conn
            .query_row(
                "SELECT role, note FROM game_content_asset_links
                 WHERE project_id = ?1 AND object_id = ?2 AND asset_id = ?3",
                params![project_id, object_id, asset_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((existing_role, _)) = existing {
            if existing_role == role {
                // 同一对象、资源、类型重复提交：幂等返回已有引用，不覆盖用户角色。
                return implementation_ref_by_target(
                    conn, &project_id, &object_id, &asset_id, &role,
                )?
                .ok_or_else(|| AppError::NotFound("工程实现引用写入后读取失败".into()));
            }
            return Err(AppError::Validation(
                "该资源已被此对象的普通关联或其他实现类型占用，请先移除后重试".into(),
            ));
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_content_asset_links
             (id, project_id, object_id, asset_id, role, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![id, project_id, object_id, asset_id, role, label, now],
        )?;
        implementation_ref_by_target(conn, &project_id, &object_id, &asset_id, &role)?
            .ok_or_else(|| AppError::NotFound("工程实现引用写入后读取失败".into()))
    })
}

pub fn game_content_implementation_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("工程实现引用 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let reference = implementation_ref_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("工程实现引用不存在: {id}")))?;
        ensure_game_project(conn, &reference.project_id, true)?;
        ensure_object_linkable(conn, &reference.project_id, &reference.object_id)?;
        let changed = conn.execute(
            "DELETE FROM game_content_asset_links
             WHERE id = ?1 AND role LIKE 'impl:%'",
            params![id],
        )?;
        if changed != 1 {
            return Err(AppError::NotFound(format!("工程实现引用不存在: {id}")));
        }
        Ok(())
    })
}

pub fn game_content_implementation_resolve_impl(
    db: &Db,
    id: &str,
) -> AppResult<GameContentImplementationRef> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("工程实现引用 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        let reference = implementation_ref_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("工程实现引用不存在: {id}")))?;
        ensure_game_project(conn, &reference.project_id, false)?;
        ensure_object_exists(conn, &reference.project_id, &reference.object_id)?;
        Ok(reference)
    })
}



// ── W4a：设计版本快照与影响分析 ─────────────────────────────────────────
//
// 版本是设计内容的时间切片，不是对象 revision 的别名：
// - 快照只含设计字段与机制参数，实现/验证状态仍由对象三态表达；
// - 批准快照不可原地改写；对象后续编辑自动生成/更新未批准草案；
// - 恢复旧版先把快照写回对象（乐观并发），再以新草案记录这次回退，不覆盖旧快照。

fn design_snapshot_from_object(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<GameContentDesignSnapshot> {
    let object = load_object(conn, project_id, object_id)?
        .ok_or_else(|| AppError::NotFound(format!("内容对象不存在: {object_id}")))?;
    let parameters = load_parameters(conn, project_id, object_id)?;
    Ok(GameContentDesignSnapshot {
        schema_version: 1,
        object_type: object.object_type,
        name: object.name,
        summary: object.summary,
        fields: object.fields,
        parameters: parameters
            .into_iter()
            .map(|row| GameContentDesignSnapshotParameter {
                key: row.key,
                display_name: row.display_name,
                value_type: row.value_type,
                unit: row.unit,
                default_value: row.default_value,
                min_value: row.min_value,
                max_value: row.max_value,
                formula: row.formula,
                design_reason: row.design_reason,
                verification_criteria: row.verification_criteria,
                sort_order: row.sort_order,
            })
            .collect(),
    })
}

fn serialize_design_snapshot(
    snapshot: &GameContentDesignSnapshot,
) -> AppResult<(String, String)> {
    let json = serde_json::to_string(snapshot)?;
    if json.len() > MAX_DESIGN_SNAPSHOT_BYTES {
        return Err(AppError::Validation(format!(
            "设计快照超过 {MAX_DESIGN_SNAPSHOT_BYTES} 字节上限，请拆分对象或参数"
        )));
    }
    let mut hasher = Sha256::new();
    hasher.update(json.as_bytes());
    let hash = format!("{:x}", hasher.finalize());
    Ok((json, hash))
}

fn design_version_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<GameContentDesignVersion> {
    let content_json: String = row.get(7)?;
    let content: GameContentDesignSnapshot =
        serde_json::from_str(&content_json).map_err(|cause| {
            rusqlite::Error::FromSqlConversionFailure(
                7,
                rusqlite::types::Type::Text,
                Box::new(cause),
            )
        })?;
    Ok(GameContentDesignVersion {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        version_no: row.get(3)?,
        status: row.get(4)?,
        parent_version_id: row.get(5)?,
        schema_version: row.get(6)?,
        content_hash: row.get(8)?,
        summary: row.get(9)?,
        author: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        approved_at: row.get(13)?,
        content,
    })
}

const DESIGN_VERSION_COLUMNS: &str = "id, project_id, object_id, version_no, status,
     parent_version_id, schema_version, content_json, content_hash, summary, author,
     created_at, updated_at, approved_at";

fn design_version_by_id(
    conn: &Connection,
    id: &str,
) -> AppResult<Option<GameContentDesignVersion>> {
    conn.query_row(
        &format!(
            "SELECT {DESIGN_VERSION_COLUMNS} FROM game_design_versions WHERE id = ?1"
        ),
        params![id],
        design_version_from_row,
    )
    .optional()
    .map_err(AppError::from)
}

fn insert_design_version(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    parent_version_id: Option<&str>,
    summary: &str,
    author: &str,
    status: &str,
) -> AppResult<GameContentDesignVersion> {
    let snapshot = design_snapshot_from_object(conn, project_id, object_id)?;
    let (content_json, content_hash) = serialize_design_snapshot(&snapshot)?;
    let next_no: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version_no), 0) + 1 FROM game_design_versions
         WHERE project_id = ?1 AND object_id = ?2",
        params![project_id, object_id],
        |r| r.get(0),
    )?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute(
        "INSERT INTO game_design_versions
         (id, project_id, object_id, version_no, status, parent_version_id, schema_version,
          content_json, content_hash, summary, author, created_at, updated_at, approved_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, '')",
        params![
            id,
            project_id,
            object_id,
            next_no,
            status,
            parent_version_id,
            snapshot.schema_version,
            content_json,
            content_hash,
            summary,
            author,
            now
        ],
    )?;
    design_version_by_id(conn, &id)?
        .ok_or_else(|| AppError::NotFound("设计版本写入后读取失败".into()))
}

/// 对象保存后同步未批准草案：最新已批准快照内容一变，就生成新草案；
/// 最新已是草案时原地更新其内容。只有草案可被这样更新，已批准行永不改写。
fn sync_design_draft_after_edit(conn: &Connection, object: &GameContentObject) -> AppResult<()> {
    let latest: Option<(String, String, String)> = conn
        .query_row(
            "SELECT id, status, content_hash
             FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2
             ORDER BY version_no DESC, id DESC LIMIT 1",
            params![object.project_id, object.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((latest_id, latest_status, latest_hash)) = latest else {
        return Ok(());
    };
    let snapshot = design_snapshot_from_object(conn, &object.project_id, &object.id)?;
    let (content_json, content_hash) = serialize_design_snapshot(&snapshot)?;
    if content_hash == latest_hash {
        return Ok(());
    }
    let now = now_iso();
    if latest_status == "approved" {
        insert_design_version(
            conn,
            &object.project_id,
            &object.id,
            Some(&latest_id),
            "对象编辑后自动生成，待批准",
            "",
            "draft",
        )?;
    } else {
        conn.execute(
            "UPDATE game_design_versions
             SET content_json = ?1, content_hash = ?2, updated_at = ?3
             WHERE id = ?4 AND status = 'draft'",
            params![content_json, content_hash, now, latest_id],
        )?;
    }
    Ok(())
}

pub fn game_content_design_version_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentDesignVersionList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(50).clamp(1, MAX_LIST_ROWS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2",
            params![project_id, object_id],
            |r| r.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {DESIGN_VERSION_COLUMNS} FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2
             ORDER BY version_no DESC, id DESC LIMIT ?3 OFFSET ?4"
        ))?;
        let rows = stmt.query_map(params![project_id, object_id, limit, offset], |row| {
            design_version_from_row(row)
        })?;
        let versions = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(GameContentDesignVersionList { versions, total })
    })
}

pub fn game_content_design_version_create_impl(
    db: &Db,
    input: GameContentDesignVersionInput,
) -> AppResult<GameContentDesignVersion> {
    db.with_transaction(|conn| {
        let project_id = input.project_id.trim().to_string();
        let object_id = input.object_id.trim().to_string();
        if project_id.is_empty() || object_id.is_empty() {
            return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
        }
        let summary = clean_text(
            input.summary,
            "版本说明",
            MAX_DESIGN_VERSION_SUMMARY_CHARS,
            false,
        )?;
        let author = clean_text(
            input.author,
            "版本作者",
            MAX_DESIGN_VERSION_AUTHOR_CHARS,
            false,
        )?;
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let parent: Option<String> = conn
            .query_row(
                "SELECT id FROM game_design_versions
                 WHERE project_id = ?1 AND object_id = ?2
                 ORDER BY version_no DESC, id DESC LIMIT 1",
                params![project_id, object_id],
                |r| r.get(0),
            )
            .optional()?;
        insert_design_version(
            conn,
            &project_id,
            &object_id,
            parent.as_deref(),
            &summary,
            &author,
            "draft",
        )
    })
}

pub fn game_content_design_version_approve_impl(
    db: &Db,
    id: &str,
) -> AppResult<GameContentDesignVersion> {
    let id = id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("设计版本 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let version = design_version_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))?;
        ensure_game_project(conn, &version.project_id, true)?;
        ensure_object_linkable(conn, &version.project_id, &version.object_id)?;
        if version.status == "approved" {
            return Ok(version);
        }
        let now = now_iso();
        conn.execute(
            "UPDATE game_design_versions
             SET status = 'approved', approved_at = ?1, updated_at = ?1
             WHERE id = ?2 AND status = 'draft'",
            params![now, id],
        )?;
        design_version_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))
    })
}

fn fields_to_input_for_type(
    fields: &GameContentFields,
    object_type: &str,
) -> GameContentFieldsInput {
    let mut input = GameContentFieldsInput::default();
    match object_type {
        "system" => {
            input.goal = Some(fields.goal.clone());
            input.experience = Some(fields.experience.clone());
            input.rules = Some(fields.rules.clone());
            input.dependencies = Some(fields.dependencies.clone());
        }
        "mechanic" => {
            input.purpose = Some(fields.purpose.clone());
            input.triggers = Some(fields.triggers.clone());
            input.preconditions = Some(fields.preconditions.clone());
            input.state_rules = Some(fields.state_rules.clone());
            input.parameters = Some(fields.parameters.clone());
            input.failure_cases = Some(fields.failure_cases.clone());
        }
        "level" => {
            input.objective = Some(fields.objective.clone());
            input.flow = Some(fields.flow.clone());
            input.entry_exit = Some(fields.entry_exit.clone());
            input.gates = Some(fields.gates.clone());
            input.rewards = Some(fields.rewards.clone());
        }
        _ => {}
    }
    input
}

pub fn game_content_design_version_restore_impl(
    db: &Db,
    input: GameContentDesignRestoreInput,
) -> AppResult<GameContentDesignRestoreResult> {
    db.with_transaction(|conn| {
        let id = input.id.trim().to_string();
        if id.is_empty() {
            return Err(AppError::Validation("设计版本 ID 不能为空".into()));
        }
        let source = design_version_by_id(conn, &id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))?;
        ensure_game_project(conn, &source.project_id, true)?;
        ensure_object_linkable(conn, &source.project_id, &source.object_id)?;
        let current = load_object(conn, &source.project_id, &source.object_id)?
            .ok_or_else(|| AppError::NotFound("内容对象不存在".into()))?;
        if let Some(expected) = input.expected_revision {
            if expected != current.revision {
                return Err(AppError::Conflict(format!(
                    "对象已被修改（当前 revision {}，提交 revision {expected}），请刷新后再恢复",
                    current.revision
                )));
            }
        }
        if source.content.object_type != current.object_type {
            return Err(AppError::Validation(
                "快照对象类型与当前对象不一致，拒绝恢复".into(),
            ));
        }
        let parameter_rows = if current.object_type == "mechanic" {
            source
                .content
                .parameters
                .iter()
                .map(|row| GameContentParameterInput {
                    key: row.key.clone(),
                    display_name: row.display_name.clone(),
                    value_type: row.value_type.clone(),
                    unit: Some(row.unit.clone()),
                    default_value: row.default_value.clone(),
                    min_value: Some(row.min_value.clone()),
                    max_value: Some(row.max_value.clone()),
                    formula: Some(row.formula.clone()),
                    design_reason: Some(row.design_reason.clone()),
                    verification_criteria: Some(row.verification_criteria.clone()),
                    sort_order: Some(row.sort_order),
                })
                .collect()
        } else {
            Vec::new()
        };
        let saved = save_in_conn(
            conn,
            GameContentSaveInput {
                project_id: source.project_id.clone(),
                id: Some(current.id.clone()),
                object_type: current.object_type.clone(),
                name: current.name.clone(),
                slug: Some(current.slug.clone()),
                summary: Some(source.content.summary.clone()),
                parent_object_id: current.parent_object_id.clone(),
                lifecycle_status: Some(current.lifecycle_status.clone()),
                design_status: Some("draft".into()),
                implementation_status: None,
                verification_status: None,
                sort_order: Some(current.sort_order),
                expected_revision: Some(current.revision),
                fields: fields_to_input_for_type(
                    &source.content.fields,
                    &current.object_type,
                ),
                parameter_rows: Some(parameter_rows),
            },
        )?;
        let version = insert_design_version(
            conn,
            &source.project_id,
            &source.object_id,
            Some(&source.id),
            &format!("从 v{} 恢复生成的新草案", source.version_no),
            "",
            "draft",
        )?;
        Ok(GameContentDesignRestoreResult {
            version,
            object: saved,
        })
    })
}

pub fn game_content_design_version_compare_impl(
    db: &Db,
    left_id: &str,
    right_id: &str,
) -> AppResult<GameContentDesignCompare> {
    let left_id = left_id.trim().to_string();
    let right_id = right_id.trim().to_string();
    if left_id.is_empty() || right_id.is_empty() {
        return Err(AppError::Validation("对比版本 ID 不能为空".into()));
    }
    if left_id == right_id {
        return Err(AppError::Validation("请选择两个不同的设计版本进行对比".into()));
    }
    db.with_read(|conn| {
        let left = design_version_by_id(conn, &left_id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {left_id}")))?;
        let right = design_version_by_id(conn, &right_id)?
            .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {right_id}")))?;
        if left.project_id != right.project_id || left.object_id != right.object_id {
            return Err(AppError::Validation(
                "只能对比同一项目、同一对象的设计版本".into(),
            ));
        }
        Ok(GameContentDesignCompare { left, right })
    })
}

fn query_impact_builds(
    conn: &Connection,
    project_id: &str,
    item_ids: &[String],
) -> AppResult<Vec<GameContentImpactBuild>> {
    if item_ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; item_ids.len()].join(",");
    let sql = format!(
        "SELECT id, target, status, built_at, item_id FROM game_builds
         WHERE project_id = ? AND item_id IN ({placeholders})
         ORDER BY built_at DESC, id DESC LIMIT ?"
    );
    let mut values: Vec<&dyn rusqlite::ToSql> = vec![&project_id];
    for id in item_ids {
        values.push(id);
    }
    let limit = MAX_IMPACT_ROWS;
    values.push(&limit);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), |row| {
        Ok(GameContentImpactBuild {
            id: row.get(0)?,
            target: row.get(1)?,
            status: row.get(2)?,
            built_at: row.get(3)?,
            item_id: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn query_impact_tests(
    conn: &Connection,
    project_id: &str,
    item_ids: &[String],
    build_ids: &[String],
) -> AppResult<Vec<GameContentImpactTest>> {
    let mut found: Vec<GameContentImpactTest> = Vec::new();
    let mut seen = HashSet::new();
    let mut collect = |sql: &str, ids: &[String]| -> AppResult<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut values: Vec<&dyn rusqlite::ToSql> = vec![&project_id];
        for id in ids {
            values.push(id);
        }
        let limit = MAX_IMPACT_ROWS;
        values.push(&limit);
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params_from_iter(values), |row| {
            Ok(GameContentImpactTest {
                id: row.get(0)?,
                title: row.get(1)?,
                result: row.get(2)?,
                tested_at: row.get(3)?,
                build_id: row.get(4)?,
                item_id: row.get(5)?,
                defect_count: row.get(6)?,
            })
        })?;
        for row in rows {
            let row = row?;
            if seen.insert(row.id.clone()) {
                found.push(row);
            }
        }
        Ok(())
    };
    collect(
        &format!(
            "SELECT id, title, result, tested_at, build_id, item_id, defect_count
             FROM game_tests WHERE project_id = ? AND item_id IN ({})
             ORDER BY tested_at DESC, id DESC LIMIT ?",
            vec!["?"; item_ids.len()].join(",")
        ),
        item_ids,
    )?;
    if !build_ids.is_empty() {
        collect(
            &format!(
                "SELECT id, title, result, tested_at, build_id, item_id, defect_count
                 FROM game_tests WHERE project_id = ? AND build_id IN ({})
                 ORDER BY tested_at DESC, id DESC LIMIT ?",
                vec!["?"; build_ids.len()].join(",")
            ),
            build_ids,
        )?;
    }
    found.sort_by(|a, b| b.tested_at.cmp(&a.tested_at).then_with(|| b.id.cmp(&a.id)));
    found.truncate(MAX_IMPACT_ROWS as usize);
    Ok(found)
}

pub fn game_content_impact_analysis_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    design_version_id: Option<String>,
) -> AppResult<GameContentImpact> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let version_id = design_version_id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(version_id) = version_id.as_deref() {
            let version = design_version_by_id(conn, version_id)?
                .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {version_id}")))?;
            if version.project_id != project_id || version.object_id != object_id {
                return Err(AppError::Validation(
                    "所选设计版本不属于当前对象".into(),
                ));
            }
        }

        let links = query_links(conn, &project_id, &object_id, MAX_IMPACT_ROWS, 0)?;
        let items: Vec<GameContentLink> = links
            .iter()
            .filter(|row| row.target_kind == "item")
            .cloned()
            .collect();
        let assets: Vec<GameContentLink> = links
            .into_iter()
            .filter(|row| row.target_kind == "asset")
            .collect();
        let observed_at = now_iso();
        let mut stmt = conn.prepare(&format!(
            "{ASSET_LINK_SELECT}
             WHERE l.project_id = ?1 AND l.object_id = ?2
               AND l.role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'
             ORDER BY l.created_at DESC, l.id LIMIT ?3"
        ))?;
        let implementations = stmt
            .query_map(
                params![project_id, object_id, MAX_IMPACT_ROWS],
                |row| Ok(map_implementation_row(row, &observed_at)),
            )?
            .map(|row| row?)
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let item_ids: Vec<String> = items.iter().map(|row| row.target_id.clone()).collect();
        let builds = query_impact_builds(conn, &project_id, &item_ids)?;
        let build_ids: Vec<String> = builds.iter().map(|row| row.id.clone()).collect();
        let tests = query_impact_tests(conn, &project_id, &item_ids, &build_ids)?;
        let design_version_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2",
            params![project_id, object_id],
            |r| r.get(0),
        )?;

        Ok(GameContentImpact {
            object_id,
            design_version_id: version_id,
            item_count: items.len() as i64,
            asset_count: assets.len() as i64,
            implementation_count: implementations.len() as i64,
            build_count: builds.len() as i64,
            test_count: tests.len() as i64,
            design_version_count,
            items,
            assets,
            implementations,
            builds,
            tests,
        })
    })
}

// ── W4b：试玩会话与观察 ────────────────────────────────────────────────────

const PLAYTEST_OBSERVATION_SELECT: &str = "SELECT
  o.id, o.project_id, o.session_id, o.object_id, o.description, o.expected, o.actual,
  o.category, o.impact_scope, o.evidence_asset_id, a.name, a.path, o.evidence_timecode,
  o.confidence, o.status, o.note, o.item_id, i.title, i.status, o.revision,
  o.created_at, o.updated_at
FROM game_playtest_observations o
LEFT JOIN game_assets a
  ON a.id = o.evidence_asset_id AND a.project_id = o.project_id
LEFT JOIN workspace_items i
  ON i.id = o.item_id AND i.project_id = o.project_id";

fn playtest_observation_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<GamePlaytestObservation> {
    let asset_path: Option<String> = row.get(11)?;
    let evidence_asset_status = asset_path.as_deref().map(|path| {
        if Path::new(path).exists() {
            "available".to_string()
        } else {
            "missing".to_string()
        }
    });
    Ok(GamePlaytestObservation {
        id: row.get(0)?,
        project_id: row.get(1)?,
        session_id: row.get(2)?,
        object_id: row.get(3)?,
        description: row.get(4)?,
        expected: row.get(5)?,
        actual: row.get(6)?,
        category: row.get(7)?,
        impact_scope: row.get(8)?,
        evidence_asset_id: row.get(9)?,
        evidence_asset_name: row.get(10)?,
        evidence_asset_path: asset_path,
        evidence_asset_status,
        evidence_timecode: row.get(12)?,
        confidence: row.get(13)?,
        status: row.get(14)?,
        note: row.get(15)?,
        item_id: row.get(16)?,
        item_title: row.get(17)?,
        item_status: row.get(18)?,
        revision: row.get(19)?,
        created_at: row.get(20)?,
        updated_at: row.get(21)?,
    })
}

fn load_playtest_observation(
    conn: &Connection,
    project_id: &str,
    observation_id: &str,
) -> AppResult<GamePlaytestObservation> {
    conn.query_row(
        &format!(
            "{PLAYTEST_OBSERVATION_SELECT}
             WHERE o.project_id = ?1 AND o.id = ?2"
        ),
        params![project_id, observation_id],
        playtest_observation_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("试玩观察不存在: {observation_id}")))
}

fn load_playtest_session(
    conn: &Connection,
    project_id: &str,
    session_id: &str,
    object_filter: Option<&str>,
) -> AppResult<GamePlaytestSession> {
    let mut session = conn
        .query_row(
            "SELECT s.id, s.project_id, s.build_id, s.external_version, s.environment,
                    s.goal, s.participants, s.played_at, s.source, s.notes,
                    s.created_at, s.updated_at, b.target, b.status
             FROM game_playtest_sessions s
             LEFT JOIN game_builds b
               ON b.id = s.build_id AND b.project_id = s.project_id
             WHERE s.project_id = ?1 AND s.id = ?2",
            params![project_id, session_id],
            |row| {
                Ok(GamePlaytestSession {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    build_id: row.get(2)?,
                    external_version: row.get(3)?,
                    environment: row.get(4)?,
                    goal: row.get(5)?,
                    participants: row.get(6)?,
                    played_at: row.get(7)?,
                    source: row.get(8)?,
                    notes: row.get(9)?,
                    objects: Vec::new(),
                    observations: Vec::new(),
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                    build_target: row.get(12)?,
                    build_status: row.get(13)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("试玩会话不存在: {session_id}")))?;
    let mut object_stmt = conn.prepare(
        "SELECT so.object_id, o.object_type, o.name, so.design_version_id,
                dv.version_no, dv.status
         FROM game_playtest_session_objects so
         JOIN game_content_objects o
           ON o.id = so.object_id AND o.project_id = so.project_id
         LEFT JOIN game_design_versions dv
           ON dv.id = so.design_version_id AND dv.project_id = so.project_id
         WHERE so.project_id = ?1 AND so.session_id = ?2
         ORDER BY o.sort_order, o.name, so.object_id",
    )?;
    session.objects = object_stmt
        .query_map(params![project_id, session_id], |row| {
            Ok(GamePlaytestSessionObject {
                object_id: row.get(0)?,
                object_type: row.get(1)?,
                name: row.get(2)?,
                design_version_id: row.get(3)?,
                design_version_no: row.get(4)?,
                design_version_status: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    session.observations = if let Some(object_id) = object_filter {
        let mut stmt = conn.prepare(&format!(
            "{PLAYTEST_OBSERVATION_SELECT}
             WHERE o.project_id = ?1 AND o.session_id = ?2 AND o.object_id = ?3
             ORDER BY o.created_at, o.id LIMIT ?4"
        ))?;
        let rows = stmt
            .query_map(
                params![
                    project_id,
                    session_id,
                    object_id,
                    MAX_PLAYTEST_OBSERVATIONS
                ],
                playtest_observation_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    } else {
        let mut stmt = conn.prepare(&format!(
            "{PLAYTEST_OBSERVATION_SELECT}
             WHERE o.project_id = ?1 AND o.session_id = ?2
             ORDER BY o.created_at, o.id LIMIT ?3"
        ))?;
        let rows = stmt
            .query_map(
                params![project_id, session_id, MAX_PLAYTEST_OBSERVATIONS],
                playtest_observation_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    Ok(session)
}

pub fn game_content_playtest_session_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GamePlaytestSessionList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit
        .unwrap_or(20)
        .clamp(1, MAX_PLAYTEST_SESSIONS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT s.id)
             FROM game_playtest_sessions s
             JOIN game_playtest_session_objects so
               ON so.session_id = s.id AND so.project_id = s.project_id
             WHERE s.project_id = ?1 AND so.object_id = ?2",
            params![project_id, object_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT s.id
             FROM game_playtest_sessions s
             JOIN game_playtest_session_objects so
               ON so.session_id = s.id AND so.project_id = s.project_id
             WHERE s.project_id = ?1 AND so.object_id = ?2
             ORDER BY s.played_at DESC, s.created_at DESC, s.id
             LIMIT ?3 OFFSET ?4",
        )?;
        let ids = stmt
            .query_map(params![project_id, object_id, limit, offset], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut sessions = Vec::with_capacity(ids.len());
        for id in ids {
            sessions.push(load_playtest_session(
                conn,
                &project_id,
                &id,
                Some(&object_id),
            )?);
        }
        Ok(GamePlaytestSessionList { sessions, total })
    })
}

pub fn game_content_playtest_session_create_impl(
    db: &Db,
    input: GamePlaytestSessionCreateInput,
) -> AppResult<GamePlaytestSession> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    if input.object_links.is_empty() {
        return Err(AppError::Validation("试玩会话至少关联一个对象".into()));
    }
    if input.object_links.len() > MAX_PLAYTEST_OBJECTS {
        return Err(AppError::Validation(format!(
            "试玩会话最多关联 {MAX_PLAYTEST_OBJECTS} 个对象"
        )));
    }
    let build_id = optional_id(input.build_id);
    let external_version = clean_text(
        input.external_version,
        "外部版本",
        MAX_PLAYTEST_VERSION_CHARS,
        false,
    )?;
    let environment = clean_text(
        input.environment,
        "试玩环境",
        MAX_PLAYTEST_ENVIRONMENT_CHARS,
        false,
    )?;
    let goal = clean_text(input.goal, "试玩目标", MAX_PLAYTEST_GOAL_CHARS, false)?;
    let participants = clean_text(
        input.participants,
        "参与者",
        MAX_PLAYTEST_PARTICIPANTS_CHARS,
        false,
    )?;
    let played_at = clean_text(input.played_at, "试玩时间", MAX_PLAYTEST_TIME_CHARS, true)?;
    let source = clean_enum(
        input.source.as_deref().unwrap_or("manual"),
        "来源",
        PLAYTEST_SOURCES,
    )?;
    let notes = clean_text(
        input.notes,
        "会话备注",
        MAX_PLAYTEST_NOTE_CHARS,
        false,
    )?;
    if build_id.is_none() && external_version.is_empty() {
        return Err(AppError::Validation(
            "试玩会话必须关联构建或填写外部版本".into(),
        ));
    }

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        if let Some(id) = build_id.as_deref() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM game_builds
                 WHERE id = ?1 AND project_id = ?2)",
                params![id, project_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "构建不存在或不属于当前项目: {id}"
                )));
            }
        }
        let mut object_ids = HashSet::new();
        for link in &input.object_links {
            let object_id = link.object_id.trim().to_string();
            if object_id.is_empty() {
                return Err(AppError::Validation("关联对象 ID 不能为空".into()));
            }
            if !object_ids.insert(object_id.clone()) {
                return Err(AppError::Validation("同一对象在会话中重复关联".into()));
            }
            ensure_object_linkable(conn, &project_id, &object_id)?;
            if let Some(version_id) = link
                .design_version_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                let version = design_version_by_id(conn, version_id)?
                    .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {version_id}")))?;
                if version.project_id != project_id || version.object_id != object_id {
                    return Err(AppError::Validation(format!(
                        "设计版本 {version_id} 不属于对象 {object_id}"
                    )));
                }
            }
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_playtest_sessions
             (id, project_id, build_id, external_version, environment, goal,
              participants, played_at, source, notes, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
            params![
                id,
                project_id,
                build_id,
                external_version,
                environment,
                goal,
                participants,
                played_at,
                source,
                notes,
                now
            ],
        )?;
        for link in &input.object_links {
            let object_id = link.object_id.trim();
            let version_id = link
                .design_version_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            conn.execute(
                "INSERT INTO game_playtest_session_objects
                 (project_id, session_id, object_id, design_version_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![project_id, id, object_id, version_id, now],
            )?;
        }
        load_playtest_session(conn, &project_id, &id, None)
    })
}

pub fn game_content_playtest_observation_create_impl(
    db: &Db,
    input: GamePlaytestObservationCreateInput,
) -> AppResult<GamePlaytestObservation> {
    let project_id = input.project_id.trim().to_string();
    let session_id = input.session_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    if project_id.is_empty() || session_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation(
            "项目、会话和对象 ID 不能为空".into(),
        ));
    }
    let description = clean_text(
        input.description,
        "观察描述",
        MAX_PLAYTEST_DESCRIPTION_CHARS,
        true,
    )?;
    let expected = clean_text(
        input.expected,
        "期望表现",
        MAX_PLAYTEST_EXPECTED_CHARS,
        false,
    )?;
    let actual = clean_text(
        input.actual,
        "实际表现",
        MAX_PLAYTEST_EXPECTED_CHARS,
        false,
    )?;
    let category = clean_enum(&input.category, "观察类别", PLAYTEST_CATEGORIES)?;
    let impact_scope = clean_text(
        input.impact_scope,
        "影响范围",
        MAX_PLAYTEST_IMPACT_CHARS,
        false,
    )?;
    let evidence_asset_id = optional_id(input.evidence_asset_id);
    let evidence_timecode = clean_text(
        input.evidence_timecode,
        "证据时间点",
        MAX_PLAYTEST_TIMECODE_CHARS,
        false,
    )?;
    let confidence = clean_enum(
        input.confidence.as_deref().unwrap_or("medium"),
        "置信度",
        PLAYTEST_CONFIDENCES,
    )?;

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let session_exists: bool = conn.query_row(
            "SELECT EXISTS(
               SELECT 1 FROM game_playtest_session_objects
               WHERE project_id = ?1 AND session_id = ?2 AND object_id = ?3
             )",
            params![project_id, session_id, object_id],
            |row| row.get(0),
        )?;
        if !session_exists {
            return Err(AppError::NotFound(
                "试玩会话不存在，或未关联当前对象".into(),
            ));
        }
        if let Some(id) = evidence_asset_id.as_deref() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM game_assets
                 WHERE id = ?1 AND project_id = ?2)",
                params![id, project_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "证据资源不存在或不属于当前项目: {id}"
                )));
            }
        }
        let observation_id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_playtest_observations
             (id, project_id, session_id, object_id, description, expected, actual,
              category, impact_scope, evidence_asset_id, evidence_timecode, confidence,
              status, note, item_id, revision, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                     'open', '', NULL, 1, ?13, ?13)",
            params![
                observation_id,
                project_id,
                session_id,
                object_id,
                description,
                expected,
                actual,
                category,
                impact_scope,
                evidence_asset_id,
                evidence_timecode,
                confidence,
                now
            ],
        )?;
        load_playtest_observation(conn, &project_id, &observation_id)
    })
}

fn ensure_playtest_item(conn: &Connection, project_id: &str, item_id: &str) -> AppResult<()> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM workspace_items
             WHERE id = ?1 AND project_id = ?2",
            params![item_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        None => Err(AppError::NotFound(format!(
            "事项不存在或不属于当前项目: {item_id}"
        ))),
        Some("archived") => Err(AppError::Validation(
            "事项已归档，不能作为观察处理动作".into(),
        )),
        Some(_) => Ok(()),
    }
}

fn playtest_transition_allowed(from: &str, to: &str) -> bool {
    matches!(
        (from, to),
        ("open", "triaged")
            | ("open", "dismissed")
            | ("triaged", "action_linked")
            | ("triaged", "resolved")
            | ("triaged", "dismissed")
            | ("action_linked", "resolved")
            | ("action_linked", "dismissed")
    )
}

pub fn game_content_playtest_observation_status_impl(
    db: &Db,
    input: GamePlaytestObservationStatusInput,
) -> AppResult<GamePlaytestObservation> {
    let project_id = input.project_id.trim().to_string();
    let observation_id = input.observation_id.trim().to_string();
    if project_id.is_empty() || observation_id.is_empty() {
        return Err(AppError::Validation(
            "项目 ID 和观察 ID 不能为空".into(),
        ));
    }
    let target = clean_enum(&input.status, "观察状态", PLAYTEST_STATUSES)?;
    let expected_revision = input.expected_revision.ok_or_else(|| {
        AppError::Validation("缺少 expectedRevision，无法安全更新观察状态".into())
    })?;
    let note = clean_text(
        input.note,
        "处理说明",
        MAX_PLAYTEST_NOTE_CHARS,
        false,
    )?;
    if matches!(target.as_str(), "resolved" | "dismissed") && note.is_empty() {
        return Err(AppError::Validation(match target.as_str() {
            "resolved" => "解决观察必须填写处理说明".into(),
            _ => "忽略观察必须填写理由".into(),
        }));
    }

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let current: Option<(String, i64, Option<String>, String)> = conn
            .query_row(
                "SELECT status, revision, item_id, object_id
                 FROM game_playtest_observations
                 WHERE id = ?1 AND project_id = ?2",
                params![observation_id, project_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        let (current_status, current_revision, current_item_id, object_id) =
            current.ok_or_else(|| {
                AppError::NotFound(format!("试玩观察不存在: {observation_id}"))
            })?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        if current_revision != expected_revision {
            return Err(AppError::Conflict(format!(
                "观察已被修改（当前 revision {current_revision}，提交 {expected_revision}），请刷新后重试"
            )));
        }
        if !playtest_transition_allowed(&current_status, &target) {
            return Err(AppError::Validation(format!(
                "观察状态不能从 {current_status} 流转到 {target}"
            )));
        }

        let mut item_id = current_item_id;
        if target == "action_linked" {
            let some_item = optional_id(input.item_id)
                .ok_or_else(|| AppError::Validation("关联事项时必须选择事项".into()))?;
            ensure_playtest_item(conn, &project_id, &some_item)?;
            item_id = Some(some_item);
        } else if target == "dismissed" {
            // 忽略动作时解除事项关联，避免已忽略观察仍显示为有执行动作。
            item_id = None;
        }

        let now = now_iso();
        let changed = conn.execute(
            "UPDATE game_playtest_observations
             SET status = ?1, note = ?2, item_id = ?3, revision = revision + 1,
                 updated_at = ?4
             WHERE id = ?5 AND project_id = ?6 AND revision = ?7",
            params![
                target,
                note,
                item_id,
                now,
                observation_id,
                project_id,
                expected_revision
            ],
        )?;
        if changed == 0 {
            return Err(AppError::Conflict(
                "观察 revision 已变化，请刷新后重试".into(),
            ));
        }
        load_playtest_observation(conn, &project_id, &observation_id)
    })
}

// ── W5a：对象测试用例与运行 ───────────────────────────────────────────────

/// 运行记录内的用例快照。历史运行只读该快照，不跟随用例后续编辑。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestCaseSnapshot {
    pub schema_version: i64,
    pub object_id: String,
    pub case_revision: i64,
    pub design_version_id: Option<String>,
    pub title: String,
    pub precondition: String,
    pub steps: String,
    pub expected: String,
    pub platform: String,
    pub mandatory: bool,
    pub note: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestCase {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
    pub title: String,
    pub precondition: String,
    pub steps: String,
    pub expected: String,
    pub platform: String,
    pub mandatory: bool,
    pub status: String,
    pub revision: i64,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestCaseList {
    pub cases: Vec<GameContentTestCase>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameContentTestCaseInput {
    pub project_id: String,
    pub object_id: String,
    pub case_id: Option<String>,
    pub expected_revision: Option<i64>,
    pub design_version_id: Option<String>,
    pub title: String,
    pub precondition: String,
    pub steps: String,
    pub expected: String,
    pub platform: String,
    pub mandatory: Option<bool>,
    pub note: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestRun {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub case_id: String,
    pub case_title: String,
    pub case_revision: i64,
    pub case_mandatory: bool,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
    pub build_id: String,
    pub build_exists: bool,
    pub build_target: Option<String>,
    pub build_status: Option<String>,
    pub result: String,
    pub actual_result: String,
    pub evidence_asset_id: Option<String>,
    pub evidence_asset_name: Option<String>,
    pub evidence_asset_path: Option<String>,
    pub evidence_asset_status: Option<String>,
    pub evidence_timecode: String,
    pub source: String,
    pub executed_by: String,
    pub executed_at: String,
    pub environment: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_status: Option<String>,
    pub item_exists: bool,
    pub note: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentTestRunList {
    pub runs: Vec<GameContentTestRun>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameContentTestRunInput {
    pub project_id: String,
    pub object_id: String,
    pub case_id: String,
    pub expected_case_revision: Option<i64>,
    pub build_id: String,
    pub result: String,
    pub actual_result: String,
    pub evidence_asset_id: Option<String>,
    pub evidence_timecode: String,
    pub source: Option<String>,
    pub executed_by: String,
    pub executed_at: String,
    pub environment: String,
    pub item_id: Option<String>,
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateCase {
    pub case_id: String,
    pub title: String,
    pub mandatory: bool,
    pub case_revision: i64,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub status: String,
    pub reason: String,
    pub run_id: Option<String>,
    pub run_result: Option<String>,
    pub run_case_revision: Option<i64>,
    pub run_design_version_id: Option<String>,
    pub run_executed_at: Option<String>,
    pub evidence_asset_id: Option<String>,
    pub evidence_asset_name: Option<String>,
    pub evidence_status: String,
    pub waiver_id: Option<String>,
    pub waiver_expires_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateBlocker {
    pub id: String,
    pub severity: String,
    pub title: String,
    pub status: String,
    pub reason: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_exists: bool,
    pub waiver_id: Option<String>,
    pub waiver_expires_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateWaiver {
    pub id: String,
    pub target_type: String,
    pub target_id: String,
    pub reason: String,
    pub approved_by: String,
    pub expires_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateSummary {
    pub total_cases: i64,
    pub mandatory_total: i64,
    pub optional_total: i64,
    pub pass: i64,
    pub fail: i64,
    pub blocked: i64,
    pub not_tested: i64,
    pub stale: i64,
    pub waived: i64,
    pub p0_open: i64,
    pub p1_open: i64,
    pub p1_waived: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceGateSnapshot {
    pub schema_version: i64,
    pub object_id: String,
    pub design_version_id: String,
    pub build_id: String,
    pub computed_at: String,
    pub status: String,
    pub approvable: bool,
    pub reasons: Vec<String>,
    pub cases: Vec<GameAcceptanceGateCase>,
    pub blockers: Vec<GameAcceptanceGateBlocker>,
    pub waivers: Vec<GameAcceptanceGateWaiver>,
    pub summary: GameAcceptanceGateSummary,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceDecision {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub design_version_id: String,
    pub design_version_no: Option<i64>,
    pub design_version_status: Option<String>,
    pub build_id: String,
    pub build_exists: bool,
    pub build_target: Option<String>,
    pub build_status: Option<String>,
    pub conclusion: String,
    pub gate_status: String,
    pub scope: String,
    pub rationale: String,
    pub decided_by: String,
    pub decided_at: String,
    pub gate_summary: GameAcceptanceGateSummary,
    pub reasons: Vec<String>,
    pub snapshot_valid: bool,
    pub release_count: i64,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceBlocker {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub severity: String,
    pub title: String,
    pub detail: String,
    pub item_id: Option<String>,
    pub item_title: Option<String>,
    pub item_status: Option<String>,
    pub item_exists: bool,
    pub status: String,
    pub resolution: String,
    pub resolved_at: Option<String>,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceWaiverRecord {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub target_type: String,
    pub target_id: String,
    pub target_title: Option<String>,
    pub target_exists: bool,
    pub reason: String,
    pub approved_by: String,
    pub expires_at: String,
    pub active: bool,
    pub revoked_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameReleaseRef {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub decision_id: String,
    pub release_name: String,
    pub channel: String,
    pub url: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAcceptanceOverview {
    pub selected_design_version_id: Option<String>,
    pub selected_build_id: Option<String>,
    pub gate: Option<GameAcceptanceGateSnapshot>,
    pub decisions: Vec<GameAcceptanceDecision>,
    pub blockers: Vec<GameAcceptanceBlocker>,
    pub waivers: Vec<GameAcceptanceWaiverRecord>,
    pub release_refs: Vec<GameReleaseRef>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameAcceptanceDecisionInput {
    pub project_id: String,
    pub object_id: String,
    pub design_version_id: String,
    pub build_id: String,
    pub conclusion: String,
    pub scope: String,
    pub rationale: String,
    pub decided_by: String,
    pub decided_at: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameAcceptanceBlockerInput {
    pub project_id: String,
    pub object_id: String,
    pub blocker_id: Option<String>,
    pub expected_revision: Option<i64>,
    pub severity: String,
    pub title: String,
    pub detail: String,
    pub item_id: Option<String>,
    pub status: String,
    pub resolution: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameAcceptanceWaiverInput {
    pub project_id: String,
    pub object_id: String,
    pub target_type: String,
    pub target_id: String,
    pub reason: String,
    pub approved_by: String,
    pub expires_at: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameReleaseRefInput {
    pub project_id: String,
    pub object_id: String,
    pub decision_id: String,
    pub release_name: String,
    pub channel: String,
    pub url: String,
    pub note: String,
}

const TEST_CASE_SELECT: &str = "SELECT
  c.id, c.project_id, c.object_id, c.design_version_id, dv.version_no, dv.status,
  c.title, c.precondition, c.steps, c.expected, c.platform, c.mandatory,
  c.status, c.revision, c.note, c.created_at, c.updated_at
FROM game_test_cases c
LEFT JOIN game_design_versions dv
  ON dv.id = c.design_version_id AND dv.project_id = c.project_id";

fn test_case_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentTestCase> {
    Ok(GameContentTestCase {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        design_version_id: row.get(3)?,
        design_version_no: row.get(4)?,
        design_version_status: row.get(5)?,
        title: row.get(6)?,
        precondition: row.get(7)?,
        steps: row.get(8)?,
        expected: row.get(9)?,
        platform: row.get(10)?,
        mandatory: row.get::<_, i64>(11)? != 0,
        status: row.get(12)?,
        revision: row.get(13)?,
        note: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

fn load_test_case(
    conn: &Connection,
    project_id: &str,
    case_id: &str,
) -> AppResult<GameContentTestCase> {
    conn.query_row(
        &format!("{TEST_CASE_SELECT} WHERE c.project_id = ?1 AND c.id = ?2"),
        params![project_id, case_id],
        test_case_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("测试用例不存在: {case_id}")))
}

fn validate_test_case_design_version(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    design_version_id: Option<&str>,
) -> AppResult<()> {
    let Some(version_id) = design_version_id else {
        return Ok(());
    };
    let version = design_version_by_id(conn, version_id)?
        .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {version_id}")))?;
    if version.project_id != project_id || version.object_id != object_id {
        return Err(AppError::Validation(format!(
            "设计版本 {version_id} 不属于当前对象"
        )));
    }
    if version.status != "approved" {
        return Err(AppError::Validation(
            "测试用例只能绑定已批准的设计版本".into(),
        ));
    }
    Ok(())
}

pub fn game_content_test_case_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestCaseList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(50).clamp(1, MAX_TEST_CASES);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_test_cases
             WHERE project_id = ?1 AND object_id = ?2",
            params![project_id, object_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "{TEST_CASE_SELECT}
             WHERE c.project_id = ?1 AND c.object_id = ?2
             ORDER BY CASE c.status WHEN 'active' THEN 0 ELSE 1 END,
                      c.created_at, c.id
             LIMIT ?3 OFFSET ?4"
        ))?;
        let cases = stmt
            .query_map(
                params![project_id, object_id, limit, offset],
                test_case_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(GameContentTestCaseList { cases, total })
    })
}

pub fn game_content_test_case_save_impl(
    db: &Db,
    input: GameContentTestCaseInput,
) -> AppResult<GameContentTestCase> {
    let project_id = input.project_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let title = clean_text(
        Some(input.title),
        "用例标题",
        MAX_TEST_CASE_TITLE_CHARS,
        true,
    )?;
    let precondition = clean_text(
        Some(input.precondition),
        "前置条件",
        MAX_TEST_CASE_TEXT_CHARS,
        false,
    )?;
    let steps = clean_text(
        Some(input.steps),
        "执行步骤",
        MAX_TEST_CASE_TEXT_CHARS,
        true,
    )?;
    let expected = clean_text(
        Some(input.expected),
        "预期结果",
        MAX_TEST_CASE_TEXT_CHARS,
        true,
    )?;
    let platform = clean_text(
        Some(input.platform),
        "平台/环境",
        MAX_TEST_CASE_PLATFORM_CHARS,
        false,
    )?;
    let note = clean_text(
        Some(input.note),
        "用例备注",
        MAX_TEST_RUN_NOTE_CHARS,
        false,
    )?;
    let mandatory = input.mandatory.unwrap_or(true);
    let design_version_id = optional_id(input.design_version_id);
    let case_id = optional_id(input.case_id);

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        validate_test_case_design_version(
            conn,
            &project_id,
            &object_id,
            design_version_id.as_deref(),
        )?;
        let now = now_iso();
        if let Some(case_id) = case_id {
            let expected_revision = input.expected_revision.ok_or_else(|| {
                AppError::Validation("缺少 expectedRevision，无法安全更新测试用例".into())
            })?;
            let current = load_test_case(conn, &project_id, &case_id)?;
            if current.object_id != object_id {
                return Err(AppError::Validation(
                    "测试用例不属于当前对象".into(),
                ));
            }
            if current.revision != expected_revision {
                return Err(AppError::Conflict(format!(
                    "测试用例已被修改（当前 revision {}，提交 {}），请刷新后重试",
                    current.revision, expected_revision
                )));
            }
            if current.status != "active" {
                return Err(AppError::Validation(
                    "测试用例已归档，不能继续编辑".into(),
                ));
            }
            let changed = conn.execute(
                "UPDATE game_test_cases
                 SET design_version_id = ?1, title = ?2, precondition = ?3, steps = ?4,
                     expected = ?5, platform = ?6, mandatory = ?7, note = ?8,
                     revision = revision + 1, updated_at = ?9
                 WHERE id = ?10 AND project_id = ?11 AND revision = ?12",
                params![
                    design_version_id,
                    title,
                    precondition,
                    steps,
                    expected,
                    platform,
                    i64::from(mandatory),
                    note,
                    now,
                    case_id,
                    project_id,
                    expected_revision
                ],
            )?;
            if changed == 0 {
                return Err(AppError::Conflict(
                    "测试用例已被其他操作修改，请刷新后重试".into(),
                ));
            }
            return load_test_case(conn, &project_id, &case_id);
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_test_cases
             (id, project_id, object_id, design_version_id, title, precondition, steps,
              expected, platform, mandatory, status, revision, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'active', 1, ?11, ?12, ?12)",
            params![
                id,
                project_id,
                object_id,
                design_version_id,
                title,
                precondition,
                steps,
                expected,
                platform,
                i64::from(mandatory),
                note,
                now
            ],
        )?;
        load_test_case(conn, &project_id, &id)
    })
}

const TEST_RUN_SELECT: &str = "SELECT
  r.id, r.project_id, c.object_id, r.case_id, r.case_revision,
  r.design_version_id, dv.version_no, dv.status, r.case_snapshot_json,
  r.build_id, b.id, b.target, b.status, r.result, r.actual_result,
  r.evidence_asset_id, a.name, a.path, r.evidence_timecode, r.source,
  r.executed_by, r.executed_at, r.environment, r.item_id, i.id, i.title, i.status,
  r.note, r.created_at
FROM game_test_runs r
JOIN game_test_cases c
  ON c.id = r.case_id AND c.project_id = r.project_id
LEFT JOIN game_design_versions dv
  ON dv.id = r.design_version_id AND dv.project_id = r.project_id
LEFT JOIN game_builds b
  ON b.id = r.build_id AND b.project_id = r.project_id
LEFT JOIN game_assets a
  ON a.id = r.evidence_asset_id AND a.project_id = r.project_id
LEFT JOIN workspace_items i
  ON i.id = r.item_id AND i.project_id = r.project_id";

fn test_run_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentTestRun> {
    let snapshot_json: String = row.get(8)?;
    let snapshot: GameContentTestCaseSnapshot =
        serde_json::from_str(&snapshot_json).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                8,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
    let build_row_id: Option<String> = row.get(10)?;
    let item_row_id: Option<String> = row.get(24)?;
    let evidence_path: Option<String> = row.get(17)?;
    let evidence_asset_status = evidence_path.as_deref().map(|path| {
        if Path::new(path).exists() {
            "available".to_string()
        } else {
            "missing".to_string()
        }
    });
    Ok(GameContentTestRun {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        case_id: row.get(3)?,
        case_title: snapshot.title,
        case_revision: row.get(4)?,
        case_mandatory: snapshot.mandatory,
        design_version_id: row.get(5)?,
        design_version_no: row.get(6)?,
        design_version_status: row.get(7)?,
        build_id: row.get(9)?,
        build_exists: build_row_id.is_some(),
        build_target: row.get(11)?,
        build_status: row.get(12)?,
        result: row.get(13)?,
        actual_result: row.get(14)?,
        evidence_asset_id: row.get(15)?,
        evidence_asset_name: row.get(16)?,
        evidence_asset_path: evidence_path,
        evidence_asset_status,
        evidence_timecode: row.get(18)?,
        source: row.get(19)?,
        executed_by: row.get(20)?,
        executed_at: row.get(21)?,
        environment: row.get(22)?,
        item_id: row.get(23)?,
        item_title: row.get(25)?,
        item_status: row.get(26)?,
        item_exists: item_row_id.is_some(),
        note: row.get(27)?,
        created_at: row.get(28)?,
    })
}

fn load_test_run(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> AppResult<GameContentTestRun> {
    conn.query_row(
        &format!("{TEST_RUN_SELECT} WHERE r.project_id = ?1 AND r.id = ?2"),
        params![project_id, run_id],
        test_run_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("测试运行不存在: {run_id}")))
}

pub fn game_content_test_run_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestRunList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(100).clamp(1, MAX_TEST_RUNS);
    let offset = offset.unwrap_or(0).max(0);
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*)
             FROM game_test_runs r
             JOIN game_test_cases c
               ON c.id = r.case_id AND c.project_id = r.project_id
             WHERE r.project_id = ?1 AND c.object_id = ?2",
            params![project_id, object_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "{TEST_RUN_SELECT}
             WHERE r.project_id = ?1 AND c.object_id = ?2
             ORDER BY r.executed_at DESC, r.created_at DESC, r.id
             LIMIT ?3 OFFSET ?4"
        ))?;
        let runs = stmt
            .query_map(
                params![project_id, object_id, limit, offset],
                test_run_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(GameContentTestRunList { runs, total })
    })
}

fn ensure_test_item(conn: &Connection, project_id: &str, item_id: &str) -> AppResult<()> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM workspace_items
             WHERE id = ?1 AND project_id = ?2",
            params![item_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        None => Err(AppError::NotFound(format!(
            "事项不存在或不属于当前项目: {item_id}"
        ))),
        Some("archived") => Err(AppError::Validation(
            "事项已归档，不能关联测试运行".into(),
        )),
        Some(_) => Ok(()),
    }
}

pub fn game_content_test_run_create_impl(
    db: &Db,
    input: GameContentTestRunInput,
) -> AppResult<GameContentTestRun> {
    let project_id = input.project_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    let case_id = input.case_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() || case_id.is_empty() {
        return Err(AppError::Validation(
            "项目、对象和用例 ID 不能为空".into(),
        ));
    }
    let expected_case_revision = input.expected_case_revision.ok_or_else(|| {
        AppError::Validation("缺少 expectedCaseRevision，无法安全记录测试运行".into())
    })?;
    let build_id = input.build_id.trim().to_string();
    if build_id.is_empty() {
        return Err(AppError::Validation(
            "测试运行必须关联构建".into(),
        ));
    }
    let result = clean_enum(&input.result, "运行结果", TEST_RUN_RESULTS)?;
    let actual_result = clean_text(
        Some(input.actual_result),
        "实际结果",
        MAX_TEST_RUN_ACTUAL_CHARS,
        matches!(result.as_str(), "failed" | "blocked"),
    )?;
    let evidence_asset_id = optional_id(input.evidence_asset_id);
    let evidence_timecode = clean_text(
        Some(input.evidence_timecode),
        "证据时间点",
        MAX_TEST_RUN_TIMECODE_CHARS,
        false,
    )?;
    let source = clean_enum(
        input.source.as_deref().unwrap_or("manual"),
        "运行来源",
        TEST_RUN_SOURCES,
    )?;
    let executed_by = clean_text(
        Some(input.executed_by),
        "执行人",
        MAX_TEST_RUN_EXECUTED_BY_CHARS,
        false,
    )?;
    let executed_at = clean_text(
        Some(input.executed_at),
        "执行时间",
        MAX_TEST_RUN_TIME_CHARS,
        true,
    )?;
    let environment = clean_text(
        Some(input.environment),
        "运行环境",
        MAX_TEST_RUN_ENVIRONMENT_CHARS,
        false,
    )?;
    let item_id = optional_id(input.item_id);
    let note = clean_text(
        Some(input.note),
        "运行备注",
        MAX_TEST_RUN_NOTE_CHARS,
        false,
    )?;

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let current = load_test_case(conn, &project_id, &case_id)?;
        if current.object_id != object_id {
            return Err(AppError::Validation(
                "测试用例不属于当前对象".into(),
            ));
        }
        if current.status != "active" {
            return Err(AppError::Validation(
                "测试用例已归档，不能记录新运行".into(),
            ));
        }
        if current.revision != expected_case_revision {
            return Err(AppError::Conflict(format!(
                "测试用例已被修改（当前 revision {}，提交 {}），请刷新后重试",
                current.revision, expected_case_revision
            )));
        }
        let build_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_builds
             WHERE id = ?1 AND project_id = ?2)",
            params![build_id, project_id],
            |row| row.get(0),
        )?;
        if !build_exists {
            return Err(AppError::NotFound(format!(
                "构建不存在或不属于当前项目: {build_id}"
            )));
        }
        if let Some(id) = evidence_asset_id.as_deref() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM game_assets
                 WHERE id = ?1 AND project_id = ?2)",
                params![id, project_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "证据资源不存在或不属于当前项目: {id}"
                )));
            }
        }
        if let Some(id) = item_id.as_deref() {
            ensure_test_item(conn, &project_id, id)?;
        }

        let snapshot = GameContentTestCaseSnapshot {
            schema_version: 1,
            object_id: object_id.clone(),
            case_revision: current.revision,
            design_version_id: current.design_version_id.clone(),
            title: current.title.clone(),
            precondition: current.precondition.clone(),
            steps: current.steps.clone(),
            expected: current.expected.clone(),
            platform: current.platform.clone(),
            mandatory: current.mandatory,
            note: current.note.clone(),
        };
        let snapshot_json = serde_json::to_string(&snapshot)?;
        if snapshot_json.len() > MAX_TEST_CASE_SNAPSHOT_BYTES {
            return Err(AppError::Validation(
                "用例快照超过大小上限，无法记录运行".into(),
            ));
        }

        let run_id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_test_runs
             (id, project_id, case_id, case_revision, design_version_id,
              case_snapshot_json, build_id, result, actual_result, evidence_asset_id,
              evidence_timecode, source, executed_by, executed_at, environment,
              item_id, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                     ?16, ?17, ?18)",
            params![
                run_id,
                project_id,
                case_id,
                current.revision,
                current.design_version_id,
                snapshot_json,
                build_id,
                result,
                actual_result,
                evidence_asset_id,
                evidence_timecode,
                source,
                executed_by,
                executed_at,
                environment,
                item_id,
                note,
                now
            ],
        )?;
        load_test_run(conn, &project_id, &run_id)
    })
}

// ── W5b：门禁计算与验收服务 ─────────────────────────────────────────────

fn acceptance_timestamp(value: &str) -> Option<DateTime<chrono::FixedOffset>> {
    DateTime::parse_from_rfc3339(value.trim()).ok()
}

fn waiver_is_active(record: &GameAcceptanceWaiverRecord, now: &str) -> bool {
    if record.revoked_at.is_some() {
        return false;
    }
    match (
        acceptance_timestamp(&record.expires_at),
        acceptance_timestamp(now),
    ) {
        (Some(expires), Some(reference)) => expires > reference,
        _ => false,
    }
}

struct GateCaseRow {
    id: String,
    title: String,
    mandatory: bool,
    revision: i64,
    design_version_id: Option<String>,
    design_version_no: Option<i64>,
    design_version_status: Option<String>,
}

struct GateRunRow {
    id: String,
    result: String,
    case_revision: i64,
    design_version_id: Option<String>,
    executed_at: String,
    evidence_asset_id: Option<String>,
    evidence_asset_name: Option<String>,
    evidence_path: Option<String>,
}

fn acceptance_gate_for_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    design_version_id: &str,
    build_id: &str,
) -> AppResult<GameAcceptanceGateSnapshot> {
    let version = design_version_by_id(conn, design_version_id)?.ok_or_else(|| {
        AppError::NotFound(format!("设计版本不存在: {design_version_id}"))
    })?;
    if version.project_id != project_id || version.object_id != object_id {
        return Err(AppError::NotFound(format!(
            "设计版本不属于当前对象: {design_version_id}"
        )));
    }
    if version.status != "approved" {
        return Err(AppError::Validation(
            "只有已批准的设计版本可以作为验收基线".into(),
        ));
    }
    let build_status: Option<String> = conn
        .query_row(
            "SELECT status FROM game_builds WHERE id = ?1 AND project_id = ?2",
            params![build_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    let build_status = build_status.ok_or_else(|| {
        AppError::NotFound(format!("构建不存在或不属于当前项目: {build_id}"))
    })?;
    if build_status != "success" {
        return Err(AppError::Validation(
            "只有成功构建可以作为验收运行载体".into(),
        ));
    }

    let now = now_iso();
    let waivers = load_acceptance_waivers(conn, project_id, object_id)?;
    let blockers = load_acceptance_blockers(conn, project_id, object_id)?;

    let mut stmt = conn.prepare(
        "SELECT c.id, c.title, c.mandatory, c.revision, c.design_version_id,
                dv.version_no, dv.status
         FROM game_test_cases c
         LEFT JOIN game_design_versions dv ON dv.id = c.design_version_id
         WHERE c.project_id = ?1 AND c.object_id = ?2 AND c.status = 'active'
         ORDER BY CASE WHEN c.mandatory = 1 THEN 0 ELSE 1 END,
                  c.created_at, c.id",
    )?;
    let case_rows = stmt
        .query_map(params![project_id, object_id], |row| {
            Ok(GateCaseRow {
                id: row.get(0)?,
                title: row.get(1)?,
                mandatory: row.get(2)?,
                revision: row.get(3)?,
                design_version_id: row.get(4)?,
                design_version_no: row.get(5)?,
                design_version_status: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut cases = Vec::with_capacity(case_rows.len());
    let mut summary = GameAcceptanceGateSummary::default();
    summary.total_cases = case_rows.len() as i64;

    for row in case_rows {
        let latest_run: Option<GateRunRow> = conn
            .query_row(
                "SELECT r.id, r.result, r.case_revision, r.design_version_id,
                        r.executed_at, r.evidence_asset_id, a.name, a.path
                 FROM game_test_runs r
                 LEFT JOIN game_assets a
                   ON a.id = r.evidence_asset_id AND a.project_id = r.project_id
                 WHERE r.project_id = ?1 AND r.case_id = ?2 AND r.build_id = ?3
                 ORDER BY r.executed_at DESC, r.created_at DESC, r.id DESC
                 LIMIT 1",
                params![project_id, row.id, build_id],
                |record| {
                    Ok(GateRunRow {
                        id: record.get(0)?,
                        result: record.get(1)?,
                        case_revision: record.get(2)?,
                        design_version_id: record.get(3)?,
                        executed_at: record.get(4)?,
                        evidence_asset_id: record.get(5)?,
                        evidence_asset_name: record.get(6)?,
                        evidence_path: record.get(7)?,
                    })
                },
            )
            .optional()?;

        let evidence_status = latest_run
            .as_ref()
            .and_then(|run| {
                if run.evidence_asset_id.is_none() {
                    return Some("missing");
                }
                match run.evidence_path.as_deref() {
                    Some(path) if asset_path_status(path) == "available" => Some("available"),
                    Some(_) => Some("missing"),
                    None => Some("missing"),
                }
            })
            .unwrap_or("missing")
            .to_string();

        let (mut status, mut reason) = if row.design_version_id.as_deref()
            != Some(design_version_id)
        {
            (
                "stale".to_string(),
                "用例绑定的设计版本与所选验收基线不一致".to_string(),
            )
        } else if row.design_version_status.as_deref() != Some("approved") {
            (
                "stale".to_string(),
                "用例绑定的设计版本已不再批准".to_string(),
            )
        } else {
            match latest_run.as_ref() {
                None => (
                    "not_tested".to_string(),
                    "所选构建上没有该用例的运行记录".to_string(),
                ),
                Some(run) if run.case_revision != row.revision => (
                    "stale".to_string(),
                    format!(
                        "最新运行基于 revision {}，当前用例 revision {}",
                        run.case_revision, row.revision
                    ),
                ),
                Some(run) if run.design_version_id.as_deref() != Some(design_version_id) => (
                    "stale".to_string(),
                    "最新运行使用的设计版本与所选基线不一致".to_string(),
                ),
                Some(run) => match run.result.as_str() {
                    "passed" if evidence_status != "available" => (
                        "stale".to_string(),
                        "通过的运行缺少可读取的证据文件".to_string(),
                    ),
                    "passed" => ("pass".to_string(), "已通过并附可读证据".to_string()),
                    "failed" => ("fail".to_string(), "最新运行失败".to_string()),
                    "blocked" => ("blocked".to_string(), "最新运行被阻塞".to_string()),
                    "skipped" => ("not_tested".to_string(), "最新运行被跳过".to_string()),
                    _ => ("not_tested".to_string(), "最新运行结果未知".to_string()),
                },
            }
        };

        let active_waiver = waivers.iter().find(|waiver| {
            waiver.active
                && waiver.target_type == "test_case"
                && waiver.target_id == row.id
        });
        if status != "pass" && status != "waived" {
            if let Some(waiver) = active_waiver {
                status = "waived".to_string();
                reason = format!(
                    "已豁免：{}（到期 {}）",
                    waiver.reason, waiver.expires_at
                );
            }
        }

        if row.mandatory {
            summary.mandatory_total += 1;
            match status.as_str() {
                "pass" => summary.pass += 1,
                "fail" => summary.fail += 1,
                "blocked" => summary.blocked += 1,
                "stale" => summary.stale += 1,
                "waived" => summary.waived += 1,
                _ => summary.not_tested += 1,
            }
        } else {
            summary.optional_total += 1;
        }

        let waiver_id = if status == "waived" {
            active_waiver.map(|waiver| waiver.id.clone())
        } else {
            None
        };
        let waiver_expires_at = if status == "waived" {
            active_waiver.map(|waiver| waiver.expires_at.clone())
        } else {
            None
        };
        cases.push(GameAcceptanceGateCase {
            case_id: row.id,
            title: row.title,
            mandatory: row.mandatory,
            case_revision: row.revision,
            design_version_id: row.design_version_id,
            design_version_no: row.design_version_no,
            status,
            reason,
            run_id: latest_run.as_ref().map(|run| run.id.clone()),
            run_result: latest_run.as_ref().map(|run| run.result.clone()),
            run_case_revision: latest_run.as_ref().map(|run| run.case_revision),
            run_design_version_id: latest_run
                .as_ref()
                .and_then(|run| run.design_version_id.clone()),
            run_executed_at: latest_run.as_ref().map(|run| run.executed_at.clone()),
            evidence_asset_id: latest_run
                .as_ref()
                .and_then(|run| run.evidence_asset_id.clone()),
            evidence_asset_name: latest_run
                .as_ref()
                .and_then(|run| run.evidence_asset_name.clone()),
            evidence_status,
            waiver_id,
            waiver_expires_at,
        });
    }

    let mut gate_blockers = Vec::new();
    for blocker in blockers
        .iter()
        .filter(|blocker| blocker.status == "open")
        .filter(|blocker| matches!(blocker.severity.as_str(), "P0" | "P1"))
    {
        let active_waiver = waivers.iter().find(|waiver| {
            waiver.active
                && waiver.target_type == "blocker"
                && waiver.target_id == blocker.id
        });
        if blocker.severity == "P0" {
            summary.p0_open += 1;
            gate_blockers.push(GameAcceptanceGateBlocker {
                id: blocker.id.clone(),
                severity: blocker.severity.clone(),
                title: blocker.title.clone(),
                status: "open".to_string(),
                reason: "P0 阻断项未解决，不能批准".to_string(),
                item_id: blocker.item_id.clone(),
                item_title: blocker.item_title.clone(),
                item_exists: blocker.item_exists,
                waiver_id: None,
                waiver_expires_at: None,
            });
        } else if let Some(waiver) = active_waiver {
            summary.p1_waived += 1;
            gate_blockers.push(GameAcceptanceGateBlocker {
                id: blocker.id.clone(),
                severity: blocker.severity.clone(),
                title: blocker.title.clone(),
                status: "waived".to_string(),
                reason: format!("P1 已豁免：{}（到期 {}）", waiver.reason, waiver.expires_at),
                item_id: blocker.item_id.clone(),
                item_title: blocker.item_title.clone(),
                item_exists: blocker.item_exists,
                waiver_id: Some(waiver.id.clone()),
                waiver_expires_at: Some(waiver.expires_at.clone()),
            });
        } else {
            summary.p1_open += 1;
            gate_blockers.push(GameAcceptanceGateBlocker {
                id: blocker.id.clone(),
                severity: blocker.severity.clone(),
                title: blocker.title.clone(),
                status: "open".to_string(),
                reason: "P1 阻断项未豁免，默认阻止批准".to_string(),
                item_id: blocker.item_id.clone(),
                item_title: blocker.item_title.clone(),
                item_exists: blocker.item_exists,
                waiver_id: None,
                waiver_expires_at: None,
            });
        }
    }

    let mut reasons = Vec::new();
    let status = if summary.mandatory_total == 0 {
        reasons.push("没有强制用例，无法批准".to_string());
        "not_tested"
    } else if summary.p0_open > 0 {
        reasons.push(format!("存在 {} 个未解决 P0 阻断项", summary.p0_open));
        "blocked"
    } else if summary.p1_open > 0 {
        reasons.push(format!("存在 {} 个未豁免 P1 阻断项", summary.p1_open));
        "blocked"
    } else if summary.blocked > 0 {
        reasons.push(format!("{} 个强制用例被阻塞", summary.blocked));
        "blocked"
    } else if summary.fail > 0 {
        reasons.push(format!("{} 个强制用例失败", summary.fail));
        "fail"
    } else if summary.stale > 0 {
        reasons.push(format!(
            "{} 个强制用例结果过期（用例修订、设计版本或证据不匹配）",
            summary.stale
        ));
        "stale"
    } else if summary.not_tested > 0 {
        reasons.push(format!("{} 个强制用例未测试", summary.not_tested));
        "not_tested"
    } else if summary.waived > 0 || summary.p1_waived > 0 {
        reasons.push(format!(
            "{} 个强制用例、{} 个 P1 阻断项已豁免；豁免不计为通过",
            summary.waived, summary.p1_waived
        ));
        "waived"
    } else {
        "pass"
    }
    .to_string();

    let approvable = summary.mandatory_total > 0
        && summary.p0_open == 0
        && summary.p1_open == 0
        && summary.fail == 0
        && summary.blocked == 0
        && summary.stale == 0
        && summary.not_tested == 0;

    let gate_waivers = waivers
        .iter()
        .filter(|waiver| waiver.active)
        .map(|waiver| GameAcceptanceGateWaiver {
            id: waiver.id.clone(),
            target_type: waiver.target_type.clone(),
            target_id: waiver.target_id.clone(),
            reason: waiver.reason.clone(),
            approved_by: waiver.approved_by.clone(),
            expires_at: waiver.expires_at.clone(),
        })
        .collect();

    Ok(GameAcceptanceGateSnapshot {
        schema_version: 1,
        object_id: object_id.to_string(),
        design_version_id: design_version_id.to_string(),
        build_id: build_id.to_string(),
        computed_at: now,
        status,
        approvable,
        reasons,
        cases,
        blockers: gate_blockers,
        waivers: gate_waivers,
        summary,
    })
}

fn latest_approved_design_version(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT id FROM game_design_versions
         WHERE project_id = ?1 AND object_id = ?2 AND status = 'approved'
         ORDER BY version_no DESC, created_at DESC LIMIT 1",
        params![project_id, object_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(AppError::from)
}

fn latest_successful_build(conn: &Connection, project_id: &str) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT id FROM game_builds
         WHERE project_id = ?1 AND status = 'success'
         ORDER BY built_at DESC, created_at DESC LIMIT 1",
        params![project_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(AppError::from)
}

fn load_acceptance_blockers(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameAcceptanceBlocker>> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.project_id, b.object_id, b.severity, b.title, b.detail,
                b.item_id, i.title, i.status, b.status, b.resolution, b.resolved_at,
                b.revision, b.created_at, b.updated_at
         FROM game_acceptance_blockers b
         LEFT JOIN workspace_items i
           ON i.id = b.item_id AND i.project_id = b.project_id
         WHERE b.project_id = ?1 AND b.object_id = ?2
         ORDER BY CASE WHEN b.status = 'open' THEN 0 ELSE 1 END,
                  CASE b.severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1
                                   WHEN 'P2' THEN 2 ELSE 3 END,
                  b.created_at DESC, b.id
         LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(params![project_id, object_id, MAX_ACCEPTANCE_BLOCKERS], |row| {
            let item_id: Option<String> = row.get(6)?;
            let item_title: Option<String> = row.get(7)?;
            let item_status: Option<String> = row.get(8)?;
            Ok(GameAcceptanceBlocker {
                id: row.get(0)?,
                project_id: row.get(1)?,
                object_id: row.get(2)?,
                severity: row.get(3)?,
                title: row.get(4)?,
                detail: row.get(5)?,
                item_id,
                item_title,
                item_status,
                item_exists: row.get::<_, Option<String>>(7)?.is_some(),
                status: row.get(9)?,
                resolution: row.get(10)?,
                resolved_at: row.get(11)?,
                revision: row.get(12)?,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn load_acceptance_blocker(
    conn: &Connection,
    project_id: &str,
    blocker_id: &str,
) -> AppResult<Option<GameAcceptanceBlocker>> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.project_id, b.object_id, b.severity, b.title, b.detail,
                b.item_id, i.title, i.status, b.status, b.resolution, b.resolved_at,
                b.revision, b.created_at, b.updated_at
         FROM game_acceptance_blockers b
         LEFT JOIN workspace_items i
           ON i.id = b.item_id AND i.project_id = b.project_id
         WHERE b.project_id = ?1 AND b.id = ?2",
    )?;
    let row = stmt
        .query_row(params![project_id, blocker_id], |row| {
            let item_id: Option<String> = row.get(6)?;
            let item_title: Option<String> = row.get(7)?;
            let item_status: Option<String> = row.get(8)?;
            Ok(GameAcceptanceBlocker {
                id: row.get(0)?,
                project_id: row.get(1)?,
                object_id: row.get(2)?,
                severity: row.get(3)?,
                title: row.get(4)?,
                detail: row.get(5)?,
                item_id,
                item_title,
                item_status,
                item_exists: row.get::<_, Option<String>>(7)?.is_some(),
                status: row.get(9)?,
                resolution: row.get(10)?,
                resolved_at: row.get(11)?,
                revision: row.get(12)?,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
            })
        })
        .optional()?;
    Ok(row)
}

fn load_acceptance_waivers(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameAcceptanceWaiverRecord>> {
    let now = now_iso();
    let mut stmt = conn.prepare(
        "SELECT w.id, w.project_id, w.object_id, w.target_type, w.target_id,
                COALESCE(c.title, b.title), c.id, b.id, w.reason, w.approved_by,
                w.expires_at, w.revoked_at, w.created_at
         FROM game_acceptance_waivers w
         LEFT JOIN game_test_cases c
           ON w.target_type = 'test_case' AND c.id = w.target_id
              AND c.project_id = w.project_id
         LEFT JOIN game_acceptance_blockers b
           ON w.target_type = 'blocker' AND b.id = w.target_id
              AND b.project_id = w.project_id
         WHERE w.project_id = ?1 AND w.object_id = ?2
         ORDER BY w.created_at DESC, w.id
         LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(
            params![project_id, object_id, MAX_ACCEPTANCE_WAIVERS],
            |row| {
                let target_title: Option<String> = row.get(5)?;
                let target_exists = row.get::<_, Option<String>>(6)?.is_some()
                    || row.get::<_, Option<String>>(7)?.is_some();
                Ok(GameAcceptanceWaiverRecord {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    object_id: row.get(2)?,
                    target_type: row.get(3)?,
                    target_id: row.get(4)?,
                    target_title,
                    target_exists,
                    reason: row.get(8)?,
                    approved_by: row.get(9)?,
                    expires_at: row.get(10)?,
                    active: false,
                    revoked_at: row.get(11)?,
                    created_at: row.get(12)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|mut record| {
            record.active = waiver_is_active(&record, &now);
            record
        })
        .collect())
}

fn load_acceptance_waiver(
    conn: &Connection,
    project_id: &str,
    waiver_id: &str,
) -> AppResult<Option<GameAcceptanceWaiverRecord>> {
    let now = now_iso();
    let row = conn
        .query_row(
            "SELECT w.id, w.project_id, w.object_id, w.target_type, w.target_id,
                    COALESCE(c.title, b.title), c.id, b.id, w.reason, w.approved_by,
                    w.expires_at, w.revoked_at, w.created_at
             FROM game_acceptance_waivers w
             LEFT JOIN game_test_cases c
               ON w.target_type = 'test_case' AND c.id = w.target_id
                  AND c.project_id = w.project_id
             LEFT JOIN game_acceptance_blockers b
               ON w.target_type = 'blocker' AND b.id = w.target_id
                  AND b.project_id = w.project_id
             WHERE w.project_id = ?1 AND w.id = ?2",
            params![project_id, waiver_id],
            |row| {
                let target_title: Option<String> = row.get(5)?;
                let target_exists = row.get::<_, Option<String>>(6)?.is_some()
                    || row.get::<_, Option<String>>(7)?.is_some();
                Ok(GameAcceptanceWaiverRecord {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    object_id: row.get(2)?,
                    target_type: row.get(3)?,
                    target_id: row.get(4)?,
                    target_title,
                    target_exists,
                    reason: row.get(8)?,
                    approved_by: row.get(9)?,
                    expires_at: row.get(10)?,
                    active: false,
                    revoked_at: row.get(11)?,
                    created_at: row.get(12)?,
                })
            },
        )
        .optional()?;
    Ok(row.map(|mut record| {
        record.active = waiver_is_active(&record, &now);
        record
    }))
}

const ACCEPTANCE_DECISION_BASE: &str = "SELECT d.id, d.project_id, d.object_id,
     d.design_version_id, dv.version_no, dv.status, d.build_id, b.target, b.status,
     d.conclusion, d.gate_status, d.scope, d.rationale, d.decided_by, d.decided_at,
     d.gate_snapshot_json, d.created_at,
     (SELECT COUNT(*) FROM game_release_refs rr
      WHERE rr.project_id = d.project_id AND rr.decision_id = d.id)
     FROM game_acceptance_decisions d
     LEFT JOIN game_design_versions dv
       ON dv.id = d.design_version_id AND dv.project_id = d.project_id
     LEFT JOIN game_builds b
       ON b.id = d.build_id AND b.project_id = d.project_id";

fn load_acceptance_decisions(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameAcceptanceDecision>> {
    let mut stmt = conn.prepare(&format!(
        "{ACCEPTANCE_DECISION_BASE}
         WHERE d.project_id = ?1 AND d.object_id = ?2
         ORDER BY d.decided_at DESC, d.created_at DESC LIMIT ?3"
    ))?;
    let rows = stmt
        .query_map(
            params![project_id, object_id, MAX_ACCEPTANCE_DECISIONS],
            acceptance_decision_from_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn load_acceptance_decision(
    conn: &Connection,
    project_id: &str,
    decision_id: &str,
) -> AppResult<Option<GameAcceptanceDecision>> {
    let sql = format!(
        "{ACCEPTANCE_DECISION_BASE}
         WHERE d.project_id = ?1 AND d.id = ?2"
    );
    conn.query_row(
        &sql,
        params![project_id, decision_id],
        acceptance_decision_from_row,
    )
    .optional()
    .map_err(AppError::from)
}

fn acceptance_decision_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameAcceptanceDecision> {
    let design_version_no: Option<i64> = row.get(4)?;
    let design_version_status: Option<String> = row.get(5)?;
    let build_target: Option<String> = row.get(7)?;
    let build_status: Option<String> = row.get(8)?;
    let gate_snapshot_json: String = row.get(15)?;
    let snapshot: Option<GameAcceptanceGateSnapshot> =
        serde_json::from_str(&gate_snapshot_json).ok();
    let (gate_summary, reasons, snapshot_valid) = match snapshot {
        Some(snapshot) => (snapshot.summary, snapshot.reasons, true),
        None => (GameAcceptanceGateSummary::default(), Vec::new(), false),
    };
    Ok(GameAcceptanceDecision {
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        design_version_id: row.get(3)?,
        design_version_no,
        design_version_status,
        build_id: row.get(6)?,
        build_exists: build_target.is_some(),
        build_target,
        build_status,
        conclusion: row.get(9)?,
        gate_status: row.get(10)?,
        scope: row.get(11)?,
        rationale: row.get(12)?,
        decided_by: row.get(13)?,
        decided_at: row.get(14)?,
        gate_summary,
        reasons,
        snapshot_valid,
        release_count: row.get(17)?,
        created_at: row.get(16)?,
    })
}

fn load_release_refs(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
) -> AppResult<Vec<GameReleaseRef>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, object_id, decision_id, release_name, channel,
                url, note, created_at
         FROM game_release_refs
         WHERE project_id = ?1 AND object_id = ?2
         ORDER BY created_at DESC, id LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(params![project_id, object_id, MAX_RELEASE_REFS], |row| {
            Ok(GameReleaseRef {
                id: row.get(0)?,
                project_id: row.get(1)?,
                object_id: row.get(2)?,
                decision_id: row.get(3)?,
                release_name: row.get(4)?,
                channel: row.get(5)?,
                url: row.get(6)?,
                note: row.get(7)?,
                created_at: row.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn game_content_acceptance_overview_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    design_version_id: Option<String>,
    build_id: Option<String>,
) -> AppResult<GameAcceptanceOverview> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目与对象不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;

        let explicit_design = design_version_id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let selected_design_version_id = match explicit_design {
            Some(id) => {
                let version = design_version_by_id(conn, &id)?
                    .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))?;
                if version.project_id != project_id || version.object_id != object_id {
                    return Err(AppError::NotFound(format!(
                        "设计版本不属于当前对象: {id}"
                    )));
                }
                if version.status != "approved" {
                    return Err(AppError::Validation(
                        "只有已批准的设计版本可以作为验收基线".into(),
                    ));
                }
                Some(id)
            }
            None => latest_approved_design_version(conn, &project_id, &object_id)?,
        };

        let explicit_build = build_id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let selected_build_id = match explicit_build {
            Some(id) => {
                let status: Option<String> = conn
                    .query_row(
                        "SELECT status FROM game_builds
                         WHERE id = ?1 AND project_id = ?2",
                        params![id, project_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let status = status.ok_or_else(|| {
                    AppError::NotFound(format!("构建不存在或不属于当前项目: {id}"))
                })?;
                if status != "success" {
                    return Err(AppError::Validation(
                        "只有成功构建可以作为验收运行载体".into(),
                    ));
                }
                Some(id)
            }
            None => latest_successful_build(conn, &project_id)?,
        };

        let gate = match (&selected_design_version_id, &selected_build_id) {
            (Some(design), Some(build)) => Some(acceptance_gate_for_conn(
                conn,
                &project_id,
                &object_id,
                design,
                build,
            )?),
            _ => None,
        };
        let decisions = load_acceptance_decisions(conn, &project_id, &object_id)?;
        let blockers = load_acceptance_blockers(conn, &project_id, &object_id)?;
        let waivers = load_acceptance_waivers(conn, &project_id, &object_id)?;
        let release_refs = load_release_refs(conn, &project_id, &object_id)?;
        Ok(GameAcceptanceOverview {
            selected_design_version_id,
            selected_build_id,
            gate,
            decisions,
            blockers,
            waivers,
            release_refs,
        })
    })
}

pub fn game_content_acceptance_decision_create_impl(
    db: &Db,
    input: GameAcceptanceDecisionInput,
) -> AppResult<GameAcceptanceDecision> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let design_version_id = clean_text(Some(input.design_version_id), "设计版本", 64, true)?;
    let build_id = clean_text(Some(input.build_id), "构建", 64, true)?;
    let conclusion = clean_enum(&input.conclusion, "验收结论", ACCEPTANCE_CONCLUSIONS)?;
    let scope = {
        let scope = clean_text(
            Some(input.scope),
            "验收范围",
            MAX_ACCEPTANCE_SCOPE_CHARS,
            false,
        )?;
        if scope.is_empty() {
            "对象级验收".to_string()
        } else {
            scope
        }
    };
    let rationale = clean_text(
        Some(input.rationale),
        "验收理由",
        MAX_ACCEPTANCE_RATIONALE_CHARS,
        true,
    )?;
    let decided_by = clean_text(
        Some(input.decided_by),
        "决策人",
        MAX_ACCEPTANCE_DECIDED_BY_CHARS,
        true,
    )?;
    let decided_at = {
        let value = clean_text(
            Some(input.decided_at),
            "决策时间",
            MAX_ACCEPTANCE_TIME_CHARS,
            false,
        )?;
        if value.is_empty() {
            now_iso()
        } else {
            value
        }
    };

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let gate = acceptance_gate_for_conn(
            conn,
            &project_id,
            &object_id,
            &design_version_id,
            &build_id,
        )?;
        if conclusion == "approved" && !gate.approvable {
            let reasons = if gate.reasons.is_empty() {
                "门禁未通过".to_string()
            } else {
                gate.reasons.join("；")
            };
            return Err(AppError::Validation(format!(
                "门禁未通过，不能批准：{reasons}"
            )));
        }
        let snapshot_json = serde_json::to_string(&gate)?;
        if snapshot_json.len() > MAX_ACCEPTANCE_SNAPSHOT_BYTES {
            return Err(AppError::Validation(
                "门禁快照超过大小上限，无法记录验收决定".into(),
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_acceptance_decisions
             (id, project_id, object_id, design_version_id, build_id, conclusion,
              gate_status, scope, rationale, decided_by, decided_at,
              gate_snapshot_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id,
                project_id,
                object_id,
                design_version_id,
                build_id,
                conclusion,
                gate.status,
                scope,
                rationale,
                decided_by,
                decided_at,
                snapshot_json,
                now
            ],
        )?;
        load_acceptance_decision(conn, &project_id, &id)?
            .ok_or_else(|| AppError::Validation("验收决定写入后无法读回（数据不一致）".into()))
    })
}

fn ensure_acceptance_item(
    conn: &Connection,
    project_id: &str,
    item_id: &str,
) -> AppResult<()> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM workspace_items WHERE id = ?1 AND project_id = ?2",
            params![item_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        None => Err(AppError::NotFound(format!(
            "事项不存在或不属于当前项目: {item_id}"
        ))),
        Some("archived") => Err(AppError::Validation(
            "不能把已归档事项关联为阻断项".into(),
        )),
        Some(_) => Ok(()),
    }
}

pub fn game_content_acceptance_blocker_save_impl(
    db: &Db,
    input: GameAcceptanceBlockerInput,
) -> AppResult<GameAcceptanceBlocker> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let severity = clean_enum(
        &input.severity.trim().to_uppercase(),
        "阻断级别",
        BLOCKER_SEVERITIES,
    )?;
    let title = clean_text(
        Some(input.title),
        "阻断标题",
        MAX_BLOCKER_TITLE_CHARS,
        true,
    )?;
    let detail = clean_text(
        Some(input.detail),
        "阻断说明",
        MAX_BLOCKER_DETAIL_CHARS,
        false,
    )?;
    let status = clean_enum(
        if input.status.trim().is_empty() {
            "open"
        } else {
            input.status.trim()
        },
        "阻断状态",
        BLOCKER_STATUSES,
    )?;
    let resolution = clean_text(
        Some(input.resolution),
        "解决说明",
        MAX_BLOCKER_RESOLUTION_CHARS,
        false,
    )?;
    if status == "resolved" && resolution.is_empty() {
        return Err(AppError::Validation("解决阻断项时必须填写解决说明".into()));
    }
    let item_id = optional_id(input.item_id);

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        if let Some(id) = item_id.as_deref() {
            ensure_acceptance_item(conn, &project_id, id)?;
        }
        let now = now_iso();
        let resolved_at = if status == "resolved" {
            Some(now.clone())
        } else {
            None
        };

        if let Some(blocker_id) = optional_id(input.blocker_id.clone()) {
            let current = load_acceptance_blocker(conn, &project_id, &blocker_id)?
                .ok_or_else(|| AppError::NotFound(format!("阻断项不存在: {blocker_id}")))?;
            if current.object_id != object_id {
                return Err(AppError::NotFound("阻断项不属于当前对象".into()));
            }
            let expected = input.expected_revision.ok_or_else(|| {
                AppError::Validation("更新阻断项必须携带 expectedRevision".into())
            })?;
            if current.revision != expected {
                return Err(AppError::Conflict(format!(
                    "阻断项已被修改（当前 revision {}，提交 {}），请刷新后重试",
                    current.revision, expected
                )));
            }
            conn.execute(
                "UPDATE game_acceptance_blockers
                 SET severity = ?1, title = ?2, detail = ?3, item_id = ?4,
                     status = ?5, resolution = ?6, resolved_at = ?7,
                     revision = revision + 1, updated_at = ?8
                 WHERE id = ?9 AND project_id = ?10",
                params![
                    severity,
                    title,
                    detail,
                    item_id,
                    status,
                    resolution,
                    resolved_at,
                    now,
                    blocker_id,
                    project_id
                ],
            )?;
            return load_acceptance_blocker(conn, &project_id, &blocker_id)?
                .ok_or_else(|| AppError::Validation("阻断项更新后无法读回（数据不一致）".into()));
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_acceptance_blockers
             (id, project_id, object_id, severity, title, detail, item_id, status,
              resolution, resolved_at, revision, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, ?12)",
            params![
                id,
                project_id,
                object_id,
                severity,
                title,
                detail,
                item_id,
                status,
                resolution,
                resolved_at,
                now,
                now
            ],
        )?;
        load_acceptance_blocker(conn, &project_id, &id)?
            .ok_or_else(|| AppError::Validation("阻断项写入后无法读回（数据不一致）".into()))
    })
}

pub fn game_content_acceptance_waiver_create_impl(
    db: &Db,
    input: GameAcceptanceWaiverInput,
) -> AppResult<GameAcceptanceWaiverRecord> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let target_type = clean_enum(&input.target_type, "豁免对象类型", WAIVER_TARGET_TYPES)?;
    let target_id = clean_text(Some(input.target_id), "豁免对象", 64, true)?;
    let reason = clean_text(
        Some(input.reason),
        "豁免理由",
        MAX_WAIVER_REASON_CHARS,
        true,
    )?;
    let approved_by = clean_text(
        Some(input.approved_by),
        "豁免批准人",
        MAX_WAIVER_APPROVED_BY_CHARS,
        true,
    )?;
    let expires_at = clean_text(
        Some(input.expires_at),
        "豁免到期时间",
        MAX_ACCEPTANCE_TIME_CHARS,
        true,
    )?;
    let now = now_iso();
    let expires = acceptance_timestamp(&expires_at).ok_or_else(|| {
        AppError::Validation(
            "豁免到期时间必须是 RFC3339 时间，例如 2026-12-31T18:00:00+08:00".into(),
        )
    })?;
    let reference = acceptance_timestamp(&now)
        .ok_or_else(|| AppError::Validation("系统时间格式异常".into()))?;
    if expires <= reference {
        return Err(AppError::Validation("豁免到期时间必须晚于当前时间".into()));
    }

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;

        match target_type.as_str() {
            "test_case" => {
                let case = load_test_case(conn, &project_id, &target_id)?;
                if case.object_id != object_id {
                    return Err(AppError::NotFound("测试用例不属于当前对象".into()));
                }
                if case.status != "active" {
                    return Err(AppError::Validation("只能豁免生效中的测试用例".into()));
                }
                if !case.mandatory {
                    return Err(AppError::Validation("只能豁免强制用例".into()));
                }
            }
            "blocker" => {
                let blocker = load_acceptance_blocker(conn, &project_id, &target_id)?
                    .ok_or_else(|| AppError::NotFound(format!("阻断项不存在: {target_id}")))?;
                if blocker.object_id != object_id {
                    return Err(AppError::NotFound("阻断项不属于当前对象".into()));
                }
                if blocker.status != "open" {
                    return Err(AppError::Validation("只能豁免未解决的阻断项".into()));
                }
                if blocker.severity == "P0" {
                    return Err(AppError::Validation("P0 阻断项不允许豁免".into()));
                }
                if blocker.severity != "P1" {
                    return Err(AppError::Validation(
                        "只有 P1 阻断项需要且允许显式豁免".into(),
                    ));
                }
            }
            _ => return Err(AppError::Validation("未知的豁免对象类型".into())),
        }

        let existing = load_acceptance_waivers(conn, &project_id, &object_id)?;
        if existing.iter().any(|waiver| {
            waiver.active
                && waiver.target_type == target_type
                && waiver.target_id == target_id
        }) {
            return Err(AppError::Conflict(
                "该目标已有生效中的豁免，请等其到期或先撤销".into(),
            ));
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_acceptance_waivers
             (id, project_id, object_id, target_type, target_id, reason, approved_by,
              expires_at, revoked_at, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
            params![
                id,
                project_id,
                object_id,
                target_type,
                target_id,
                reason,
                approved_by,
                expires_at,
                now
            ],
        )?;
        load_acceptance_waiver(conn, &project_id, &id)?
            .ok_or_else(|| AppError::Validation("豁免写入后无法读回（数据不一致）".into()))
    })
}

pub fn game_release_ref_create_impl(
    db: &Db,
    input: GameReleaseRefInput,
) -> AppResult<GameReleaseRef> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let decision_id = clean_text(Some(input.decision_id), "验收决定", 64, true)?;
    let release_name = clean_text(
        Some(input.release_name),
        "发布名称",
        MAX_RELEASE_NAME_CHARS,
        true,
    )?;
    let channel = clean_text(
        Some(input.channel),
        "发布渠道",
        MAX_RELEASE_CHANNEL_CHARS,
        false,
    )?;
    let url = clean_text(
        Some(input.url),
        "发布地址",
        MAX_RELEASE_URL_CHARS,
        false,
    )?;
    let note = clean_text(
        Some(input.note),
        "发布备注",
        MAX_RELEASE_NOTE_CHARS,
        false,
    )?;

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let decision = load_acceptance_decision(conn, &project_id, &decision_id)?
            .ok_or_else(|| AppError::NotFound(format!("验收决定不存在: {decision_id}")))?;
        if decision.object_id != object_id {
            return Err(AppError::NotFound("验收决定不属于当前对象".into()));
        }
        if decision.conclusion != "approved" {
            return Err(AppError::Validation(
                "只有已批准的验收决定可以追加发布引用".into(),
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_release_refs
             (id, project_id, object_id, decision_id, release_name, channel, url, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                project_id,
                object_id,
                decision_id,
                release_name,
                channel,
                url,
                note,
                now
            ],
        )?;
        Ok(GameReleaseRef {
            id,
            project_id,
            object_id,
            decision_id,
            release_name,
            channel,
            url,
            note,
            created_at: now,
        })
    })
}

#[tauri::command]
pub fn game_content_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_type: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentList> {
    game_content_list_impl(&db, &project_id, object_type, keyword, limit, offset)
}

#[tauri::command]
pub fn game_content_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<GameContentDetail> {
    game_content_get_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_save(
    db: State<'_, Arc<Db>>,
    input: GameContentSaveInput,
) -> AppResult<GameContentObject> {
    game_content_save_impl(&db, input)
}

#[tauri::command]
pub fn game_content_set_lifecycle(
    db: State<'_, Arc<Db>>,
    id: String,
    archived: bool,
    expected_revision: i64,
) -> AppResult<GameContentObject> {
    game_content_set_lifecycle_impl(&db, &id, archived, expected_revision)
}

#[tauri::command]
pub fn game_content_relation_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: Option<String>,
) -> AppResult<Vec<GameContentEdge>> {
    game_content_relation_list_impl(&db, &project_id, object_id)
}

#[tauri::command]
pub fn game_content_relation_create(
    db: State<'_, Arc<Db>>,
    input: GameContentRelationInput,
) -> AppResult<GameContentEdge> {
    game_content_relation_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_relation_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    game_content_relation_delete_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_link_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentLinkList> {
    game_content_link_list_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_link_create(
    db: State<'_, Arc<Db>>,
    input: GameContentLinkInput,
) -> AppResult<GameContentLink> {
    game_content_link_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_link_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    game_content_link_delete_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_implementation_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentImplementationList> {
    game_content_implementation_list_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_implementation_create(
    db: State<'_, Arc<Db>>,
    input: GameContentImplementationInput,
) -> AppResult<GameContentImplementationRef> {
    game_content_implementation_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_implementation_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    game_content_implementation_delete_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_implementation_resolve(
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<GameContentImplementationRef> {
    game_content_implementation_resolve_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_implementation_refresh(
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<GameContentImplementationRef> {
    game_content_implementation_resolve_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_implementation_open(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<GameContentImplementationOpenResult> {
    use tauri_plugin_opener::OpenerExt;
    let reference = game_content_implementation_resolve_impl(&db, &id)?;
    if reference.target_status != "available" {
        return Err(AppError::NotFound(format!(
            "工程实现目标不可用（{}）: {}",
            reference.target_status, reference.target_path
        )));
    }
    let target = crate::navigation::validate_local_path(&reference.target_path)?;
    crate::file_workspace::ensure_not_protected(
        &target,
        &crate::commands::file_workspace::protected_dirs(&app),
    )?;
    app.opener()
        .open_path(target.to_string_lossy(), None::<&str>)
        .map_err(|e| AppError::Unavailable(format!("系统默认程序启动失败: {e}")))?;
    // 返回「启动请求已提交」，不把打开动作当作文件内容已验证。
    Ok(GameContentImplementationOpenResult {
        link_id: reference.id,
        provider: reference.provider,
        launched: true,
        target_path: reference.target_path,
        target_status: reference.target_status,
    })
}

#[tauri::command]
pub fn game_content_design_version_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentDesignVersionList> {
    game_content_design_version_list_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_design_version_create(
    db: State<'_, Arc<Db>>,
    input: GameContentDesignVersionInput,
) -> AppResult<GameContentDesignVersion> {
    game_content_design_version_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_design_version_approve(
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<GameContentDesignVersion> {
    game_content_design_version_approve_impl(&db, &id)
}

#[tauri::command]
pub fn game_content_design_version_restore(
    db: State<'_, Arc<Db>>,
    input: GameContentDesignRestoreInput,
) -> AppResult<GameContentDesignRestoreResult> {
    game_content_design_version_restore_impl(&db, input)
}

#[tauri::command]
pub fn game_content_design_version_compare(
    db: State<'_, Arc<Db>>,
    left_id: String,
    right_id: String,
) -> AppResult<GameContentDesignCompare> {
    game_content_design_version_compare_impl(&db, &left_id, &right_id)
}

#[tauri::command]
pub fn game_content_impact_analysis(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    design_version_id: Option<String>,
) -> AppResult<GameContentImpact> {
    game_content_impact_analysis_impl(&db, &project_id, &object_id, design_version_id)
}

#[tauri::command]
pub fn game_content_playtest_session_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GamePlaytestSessionList> {
    game_content_playtest_session_list_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_playtest_session_create(
    db: State<'_, Arc<Db>>,
    input: GamePlaytestSessionCreateInput,
) -> AppResult<GamePlaytestSession> {
    game_content_playtest_session_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_playtest_observation_create(
    db: State<'_, Arc<Db>>,
    input: GamePlaytestObservationCreateInput,
) -> AppResult<GamePlaytestObservation> {
    game_content_playtest_observation_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_playtest_observation_status(
    db: State<'_, Arc<Db>>,
    input: GamePlaytestObservationStatusInput,
) -> AppResult<GamePlaytestObservation> {
    game_content_playtest_observation_status_impl(&db, input)
}

#[tauri::command]
pub fn game_content_test_case_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestCaseList> {
    game_content_test_case_list_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_test_case_save(
    db: State<'_, Arc<Db>>,
    input: GameContentTestCaseInput,
) -> AppResult<GameContentTestCase> {
    game_content_test_case_save_impl(&db, input)
}

#[tauri::command]
pub fn game_content_test_run_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestRunList> {
    game_content_test_run_list_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_test_run_create(
    db: State<'_, Arc<Db>>,
    input: GameContentTestRunInput,
) -> AppResult<GameContentTestRun> {
    game_content_test_run_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_acceptance_overview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    design_version_id: Option<String>,
    build_id: Option<String>,
) -> AppResult<GameAcceptanceOverview> {
    game_content_acceptance_overview_impl(
        &db,
        &project_id,
        &object_id,
        design_version_id,
        build_id,
    )
}

#[tauri::command]
pub fn game_content_acceptance_decision_create(
    db: State<'_, Arc<Db>>,
    input: GameAcceptanceDecisionInput,
) -> AppResult<GameAcceptanceDecision> {
    game_content_acceptance_decision_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_acceptance_blocker_save(
    db: State<'_, Arc<Db>>,
    input: GameAcceptanceBlockerInput,
) -> AppResult<GameAcceptanceBlocker> {
    game_content_acceptance_blocker_save_impl(&db, input)
}

#[tauri::command]
pub fn game_content_acceptance_waiver_create(
    db: State<'_, Arc<Db>>,
    input: GameAcceptanceWaiverInput,
) -> AppResult<GameAcceptanceWaiverRecord> {
    game_content_acceptance_waiver_create_impl(&db, input)
}

#[tauri::command]
pub fn game_release_ref_create(
    db: State<'_, Arc<Db>>,
    input: GameReleaseRefInput,
) -> AppResult<GameReleaseRef> {
    game_release_ref_create_impl(&db, input)
}

// ── 测试 ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::{
        read_bundle, write_bundle, BackupKind, BackupSources, BACKUP_TABLES,
    };
    use crate::commands::data::{import_parsed_with, validate_bundle, ImportOptions};
    use crate::commands::game_workspace::{
        game_asset_list_impl, game_asset_save_impl, game_build_save_impl,
    };
    use crate::commands::project_workspace::{
        workspace_item_list_impl, workspace_item_save_impl, workspace_project_delete_impl,
        workspace_project_save_impl, workspace_project_set_status_impl, WorkspaceProject,
    };

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn make_project(db: &Db, name: &str, kind: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            kind.to_string(),
            None,
            None,
            None,
        )
        .expect("创建项目")
    }

    fn save_input(project_id: &str, object_type: &str, name: &str) -> GameContentSaveInput {
        GameContentSaveInput {
            project_id: project_id.to_string(),
            object_type: object_type.to_string(),
            name: name.to_string(),
            ..Default::default()
        }
    }

    fn parameter_input(
        key: &str,
        display_name: &str,
        value_type: &str,
        unit: &str,
        default_value: &str,
        min_value: &str,
        max_value: &str,
    ) -> GameContentParameterInput {
        GameContentParameterInput {
            key: key.to_string(),
            display_name: display_name.to_string(),
            value_type: value_type.to_string(),
            unit: Some(unit.to_string()),
            default_value: default_value.to_string(),
            min_value: Some(min_value.to_string()),
            max_value: Some(max_value.to_string()),
            ..Default::default()
        }
    }

    fn relation_input(
        project_id: &str,
        source: &str,
        target: &str,
        relation: &str,
    ) -> GameContentRelationInput {
        GameContentRelationInput {
            project_id: project_id.to_string(),
            source_object_id: source.to_string(),
            target_object_id: target.to_string(),
            relation_type: relation.to_string(),
            note: None,
        }
    }

    fn link_input(
        project_id: &str,
        object_id: &str,
        target_kind: &str,
        target_id: &str,
        role: Option<&str>,
    ) -> GameContentLinkInput {
        GameContentLinkInput {
            project_id: project_id.to_string(),
            object_id: object_id.to_string(),
            target_kind: target_kind.to_string(),
            target_id: target_id.to_string(),
            role: role.map(|value| value.to_string()),
            note: None,
        }
    }

    fn make_item(
        db: &Db,
        project_id: &str,
        title: &str,
    ) -> crate::commands::project_workspace::WorkspaceItem {
        workspace_item_save_impl(
            db,
            None,
            project_id.to_string(),
            None,
            title.to_string(),
            None,
            None,
            None,
            None,
        )
        .expect("创建事项")
    }

    fn make_asset(
        db: &Db,
        project_id: &str,
        path: &std::path::Path,
    ) -> crate::commands::game_workspace::GameAsset {
        game_asset_save_impl(
            db,
            None,
            project_id.to_string(),
            "image".to_string(),
            "关联截图".to_string(),
            path.to_string_lossy().into_owned(),
            None,
            None,
        )
        .expect("登记资源")
    }

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("td-game-w1-{}-{}", tag, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn content_objects_crud_fields_and_project_isolation() {
        let db = memdb();
        let project_a = make_project(&db, "游戏 A", "game");
        let project_b = make_project(&db, "游戏 B", "game");

        let system = game_content_save_impl(
            &db,
            GameContentSaveInput {
                summary: Some("战斗与成长".into()),
                fields: GameContentFieldsInput {
                    goal: Some("提供有节奏的近战体验".into()),
                    rules: Some("命中/受击/硬直".into()),
                    ..Default::default()
                },
                ..save_input(&project_a.id, "system", "战斗系统")
            },
        )
        .unwrap();
        assert_eq!(system.revision, 1);
        assert_eq!(system.fields.goal, "提供有节奏的近战体验");

        let mechanic = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parent_object_id: Some(system.id.clone()),
                fields: GameContentFieldsInput {
                    purpose: Some("提供位移规避".into()),
                    parameters: Some("冷却 0.4 s".into()),
                    ..Default::default()
                },
                ..save_input(&project_a.id, "mechanic", "闪避机制")
            },
        )
        .unwrap();

        let list_a = game_content_list_impl(&db, &project_a.id, None, None, None, None).unwrap();
        assert_eq!(list_a.total, 2);
        let list_b = game_content_list_impl(&db, &project_b.id, None, None, None, None).unwrap();
        assert_eq!(list_b.total, 0);

        let detail = game_content_get_impl(&db, &system.id).unwrap();
        assert_eq!(detail.children.len(), 1);
        assert_eq!(detail.children[0].name, "闪避机制");
        assert!(detail.relations.is_empty());

        let mech_detail = game_content_get_impl(&db, &mechanic.id).unwrap();
        assert_eq!(mech_detail.object.fields.purpose, "提供位移规避");

        // 搜索与类型过滤只在 project 作用域内生效。
        let filtered = game_content_list_impl(
            &db,
            &project_a.id,
            Some("mechanic".into()),
            Some("闪避".into()),
            None,
            None,
        )
        .unwrap();
        assert_eq!(filtered.total, 1);
    }

    #[test]
    fn content_save_requires_revision_and_rejects_stale_write() {
        let db = memdb();
        let project = make_project(&db, "版本项目", "game");
        let object =
            game_content_save_impl(&db, save_input(&project.id, "level", "冰封遗迹")).unwrap();

        let updated = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id.clone()),
                expected_revision: Some(1),
                summary: Some("第一版".into()),
                ..save_input(&project.id, "level", "冰封遗迹")
            },
        )
        .unwrap();
        assert_eq!(updated.revision, 2);

        let stale = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id.clone()),
                expected_revision: Some(1),
                summary: Some("过期写入".into()),
                ..save_input(&project.id, "level", "冰封遗迹")
            },
        );
        assert!(matches!(stale, Err(AppError::Conflict(_))));

        let missing_expected = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id.clone()),
                expected_revision: None,
                ..save_input(&project.id, "level", "冰封遗迹")
            },
        );
        assert!(matches!(missing_expected, Err(AppError::Validation(_))));

        // 类型不可原地修改。
        let type_switch = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id),
                expected_revision: Some(2),
                ..save_input(&project.id, "mechanic", "冰封遗迹")
            },
        );
        assert!(matches!(type_switch, Err(AppError::Validation(_))));
    }

    #[test]
    fn statuses_and_mechanic_parameters_validate_and_roundtrip() {
        let db = memdb();
        let project = make_project(&db, "三态参数项目", "game");
        let mechanic = game_content_save_impl(
            &db,
            GameContentSaveInput {
                design_status: Some("approved".into()),
                implementation_status: Some("in_progress".into()),
                verification_status: Some("failed".into()),
                parameter_rows: Some(vec![
                    parameter_input("cooldown", "闪避冷却", "seconds", "秒", "8", "2", "20"),
                    parameter_input("iframes", "无敌帧", "frames", "帧", "12", "0", "60"),
                ]),
                ..save_input(&project.id, "mechanic", "闪避机制")
            },
        )
        .unwrap();
        assert_eq!(mechanic.design_status, "approved");
        assert_eq!(mechanic.implementation_status, "in_progress");
        assert_eq!(mechanic.verification_status, "failed");

        let detail = game_content_get_impl(&db, &mechanic.id).unwrap();
        assert_eq!(detail.parameters.len(), 2);
        assert_eq!(detail.parameters[0].key, "cooldown");
        assert_eq!(detail.parameters[0].unit, "s");
        assert_eq!(detail.parameters[1].unit, "frame");
        let cooldown_id = detail.parameters[0].id.clone();

        // 缺省三态时保留原值；参数按 key 原位更新，未被提交的行删除。
        let updated = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(mechanic.id.clone()),
                expected_revision: Some(1),
                summary: Some("参数表第二版".into()),
                parameter_rows: Some(vec![parameter_input(
                    "cooldown", "闪避冷却", "seconds", "s", "6", "2", "20",
                )]),
                ..save_input(&project.id, "mechanic", "闪避机制")
            },
        )
        .unwrap();
        assert_eq!(updated.design_status, "approved");
        assert_eq!(updated.implementation_status, "in_progress");
        assert_eq!(updated.verification_status, "failed");
        let detail = game_content_get_impl(&db, &mechanic.id).unwrap();
        assert_eq!(detail.parameters.len(), 1);
        assert_eq!(detail.parameters[0].id, cooldown_id);
        assert_eq!(detail.parameters[0].default_value, "6");

        // 单位、范围、重复 key、非机制参数都必须拒绝。
        let bad_unit = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parameter_rows: Some(vec![parameter_input(
                    "cooldown", "冷却", "seconds", "ms", "8", "2", "20",
                )]),
                ..save_input(&project.id, "mechanic", "单位错误机制")
            },
        );
        assert!(matches!(bad_unit, Err(AppError::Validation(_))));

        let bad_range = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parameter_rows: Some(vec![parameter_input(
                    "cooldown", "冷却", "seconds", "s", "30", "2", "20",
                )]),
                ..save_input(&project.id, "mechanic", "范围错误机制")
            },
        );
        assert!(matches!(bad_range, Err(AppError::Validation(_))));

        let duplicate = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parameter_rows: Some(vec![
                    parameter_input("cooldown", "冷却", "seconds", "s", "8", "2", "20"),
                    parameter_input("cooldown", "冷却 2", "seconds", "s", "9", "2", "20"),
                ]),
                ..save_input(&project.id, "mechanic", "重复参数机制")
            },
        );
        assert!(matches!(duplicate, Err(AppError::Validation(_))));

        let wrong_type = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parameter_rows: Some(vec![parameter_input(
                    "cooldown", "冷却", "seconds", "s", "8", "2", "20",
                )]),
                ..save_input(&project.id, "system", "带参数系统")
            },
        );
        assert!(matches!(wrong_type, Err(AppError::Validation(_))));
    }

    #[test]
    fn parent_combo_self_reference_and_archived_readonly() {
        let db = memdb();
        let project = make_project(&db, "父子项目", "game");
        let system = game_content_save_impl(
            &db,
            save_input(&project.id, "system", "成长系统"),
        )
        .unwrap();
        let mechanic = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parent_object_id: Some(system.id.clone()),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        )
        .unwrap();

        // 机制不能反过来包含系统。
        let bad_parent = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parent_object_id: Some(mechanic.id.clone()),
                ..save_input(&project.id, "system", "反向系统")
            },
        );
        assert!(matches!(bad_parent, Err(AppError::Validation(_))));

        // 不能以自身为父级。
        let self_parent = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(mechanic.id.clone()),
                expected_revision: Some(1),
                parent_object_id: Some(mechanic.id.clone()),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        );
        assert!(matches!(self_parent, Err(AppError::Validation(_))));

        // 归档对象不可编辑。
        game_content_set_lifecycle_impl(&db, &mechanic.id, true, 1).unwrap();
        let archived_edit = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(mechanic.id.clone()),
                expected_revision: Some(2),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        );
        assert!(matches!(archived_edit, Err(AppError::Validation(_))));

        // 恢复后再写入成功。
        let restored = game_content_set_lifecycle_impl(&db, &mechanic.id, false, 2).unwrap();
        assert_eq!(restored.lifecycle_status, "draft");
        assert_eq!(restored.revision, 3);
        let editable = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(mechanic.id),
                expected_revision: Some(3),
                summary: Some("恢复后可编辑".into()),
                ..save_input(&project.id, "mechanic", "经验值机制")
            },
        )
        .unwrap();
        assert_eq!(editable.revision, 4);
    }

    #[test]
    fn relations_whitelist_cycle_duplicate_and_cross_project() {
        let db = memdb();
        let project_a = make_project(&db, "关系 A", "game");
        let project_b = make_project(&db, "关系 B", "game");
        let system = game_content_save_impl(
            &db,
            save_input(&project_a.id, "system", "战斗系统"),
        )
        .unwrap();
        let mechanic = game_content_save_impl(
            &db,
            save_input(&project_a.id, "mechanic", "闪避机制"),
        )
        .unwrap();
        let level = game_content_save_impl(
            &db,
            save_input(&project_a.id, "level", "地下遗迹"),
        )
        .unwrap();

        let used = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &mechanic.id, "uses_mechanic"),
        )
        .unwrap();
        assert_eq!(used.relation_type, "uses_mechanic");

        let duplicate = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &mechanic.id, "uses_mechanic"),
        );
        assert!(matches!(duplicate, Err(AppError::Conflict(_))));

        // 机制不能「使用机制」指向自己之外的对象。
        let wrong_pair = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &mechanic.id, &system.id, "uses_mechanic"),
        );
        assert!(matches!(wrong_pair, Err(AppError::Validation(_))));

        // depends_on 允许跨类型，但不允许成环。
        game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &level.id, &system.id, "depends_on"),
        )
        .unwrap();
        let cycle = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &level.id, "depends_on"),
        );
        assert!(matches!(cycle, Err(AppError::Validation(_))));

        // 跨项目对象不能建立关系。
        let foreign = game_content_save_impl(
            &db,
            save_input(&project_b.id, "mechanic", "别人的机制"),
        )
        .unwrap();
        let cross = game_content_relation_create_impl(
            &db,
            relation_input(&project_a.id, &system.id, &foreign.id, "uses_mechanic"),
        );
        assert!(matches!(cross, Err(AppError::NotFound(_))));

        // 解除关系不删除对象。
        let relations =
            game_content_relation_list_impl(&db, &project_a.id, None).unwrap();
        assert_eq!(relations.len(), 2);
        for edge in &relations {
            game_content_relation_delete_impl(&db, &edge.id).unwrap();
        }
        let remaining = game_content_get_impl(&db, &system.id).unwrap();
        assert!(remaining.relations.is_empty());
        assert!(game_content_get_impl(&db, &mechanic.id).is_ok());
    }

    #[test]
    fn non_game_and_archived_projects_reject_writes_but_allow_reads() {
        let db = memdb();
        let dev = make_project(&db, "开发项目", "development");
        let dev_write =
            game_content_save_impl(&db, save_input(&dev.id, "system", "不该存在"));
        assert!(matches!(dev_write, Err(AppError::Validation(_))));

        let game = make_project(&db, "归档项目", "game");
        let object =
            game_content_save_impl(&db, save_input(&game.id, "system", "已有系统")).unwrap();
        workspace_project_set_status_impl(&db, &game.id, "archived".into()).unwrap();

        let archived_write =
            game_content_save_impl(&db, save_input(&game.id, "system", "归档后新增"));
        assert!(matches!(archived_write, Err(AppError::Validation(_))));

        let archived_relation = game_content_relation_create_impl(
            &db,
            relation_input(&game.id, &object.id, &object.id, "depends_on"),
        );
        assert!(matches!(archived_relation, Err(AppError::Validation(_))));

        // 读取仍可用，且能读到自己已有对象。
        let list = game_content_list_impl(&db, &game.id, None, None, None, None).unwrap();
        assert_eq!(list.total, 1);
        assert!(game_content_get_impl(&db, &object.id).is_ok());
    }

    #[test]
    fn content_links_bind_items_and_assets_idempotently() {
        let db = memdb();
        let project = make_project(&db, "关联项目", "game");
        let object =
            game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
        let item = make_item(&db, &project.id, "程序：闪避判定");
        let path = std::env::temp_dir().join(format!("task-dock-w1-{}.png", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"w1-link-fixture").unwrap();
        let asset = make_asset(&db, &project.id, &path);

        let item_link = game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "item", &item.id, Some("程序")),
        )
        .unwrap();
        assert_eq!(item_link.target_kind, "item");
        assert_eq!(item_link.target_title, "程序：闪避判定");
        assert_eq!(item_link.target_status, "todo");
        assert_eq!(item_link.role, "程序");

        // 相同对象+目标重复提交：返回已有行，不新增第二条，也不覆盖原角色。
        let duplicate = game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "item", &item.id, Some("动画")),
        )
        .unwrap();
        assert_eq!(duplicate.id, item_link.id);
        assert_eq!(duplicate.role, "程序");

        let asset_link = game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "asset", &asset.id, Some("参考")),
        )
        .unwrap();
        assert_eq!(asset_link.target_title, "关联截图");
        assert_eq!(asset_link.target_status, "available");
        assert_eq!(asset_link.target_path, path.to_string_lossy());

        let all = game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(all.total, 2);
        assert_eq!(all.links.len(), 2);

        let page =
            game_content_link_list_impl(&db, &project.id, &object.id, Some(1), Some(1)).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.links.len(), 1);

        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn content_link_rejects_cross_project_archived_and_missing_targets() {
        let db = memdb();
        let project_a = make_project(&db, "关联 A", "game");
        let project_b = make_project(&db, "关联 B", "game");
        let object_a =
            game_content_save_impl(&db, save_input(&project_a.id, "system", "战斗系统")).unwrap();
        let item_b = make_item(&db, &project_b.id, "B 项目事项");
        let path =
            std::env::temp_dir().join(format!("task-dock-w1-cross-{}.png", uuid::Uuid::new_v4()));
        let asset_b = make_asset(&db, &project_b.id, &path);

        for (kind, target) in [("item", item_b.id.as_str()), ("asset", asset_b.id.as_str())] {
            let cross = game_content_link_create_impl(
                &db,
                link_input(&project_a.id, &object_a.id, kind, target, None),
            );
            assert!(
                matches!(cross, Err(AppError::Validation(_))),
                "{kind} 跨项目关联必须拒绝"
            );
        }

        let missing = game_content_link_create_impl(
            &db,
            link_input(&project_a.id, &object_a.id, "item", "missing-item", None),
        );
        assert!(matches!(missing, Err(AppError::NotFound(_))));

        // 对象归档后，即使项目仍为 active 也不能新增关联。
        let object_b =
            game_content_save_impl(&db, save_input(&project_b.id, "level", "归档关卡")).unwrap();
        game_content_set_lifecycle_impl(&db, &object_b.id, true, 1).unwrap();
        let archived_object_link = game_content_link_create_impl(
            &db,
            link_input(&project_b.id, &object_b.id, "item", &item_b.id, None),
        );
        assert!(matches!(archived_object_link, Err(AppError::Validation(_))));

        // 归档项目只读，但已有对象仍可读取（空关联列表）。
        workspace_project_set_status_impl(&db, &project_b.id, "archived".into()).unwrap();
        let archived_project_link = game_content_link_create_impl(
            &db,
            link_input(&project_b.id, &object_b.id, "item", &item_b.id, None),
        );
        assert!(matches!(
            archived_project_link,
            Err(AppError::Validation(_))
        ));
        let read =
            game_content_link_list_impl(&db, &project_b.id, &object_b.id, None, None).unwrap();
        assert_eq!(read.total, 0);

        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn content_link_unlink_keeps_entities_and_external_file() {
        let db = memdb();
        let project = make_project(&db, "解除关联项目", "game");
        let object =
            game_content_save_impl(&db, save_input(&project.id, "level", "灰盒关卡")).unwrap();
        let item = make_item(&db, &project.id, "关卡搭建");
        let path =
            std::env::temp_dir().join(format!("task-dock-w1-unlink-{}.png", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"keep-me").unwrap();
        let asset = make_asset(&db, &project.id, &path);

        let item_link = game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "item", &item.id, None),
        )
        .unwrap();
        let asset_link = game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "asset", &asset.id, None),
        )
        .unwrap();

        game_content_link_delete_impl(&db, &item_link.id).unwrap();
        game_content_link_delete_impl(&db, &asset_link.id).unwrap();

        // 解除关联不删除事项、资源登记或外部文件；对象本身仍存在。
        assert_eq!(workspace_item_list_impl(&db, &project.id).unwrap().len(), 1);
        assert_eq!(game_asset_list_impl(&db, &project.id).unwrap().len(), 1);
        assert!(path.exists(), "解除关联不得删除外部文件");
        assert!(game_content_get_impl(&db, &object.id).is_ok());
        let remaining =
            game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(remaining.total, 0);

        // 删除事项/资源登记只级联删关联，不级联删内容对象。
        game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "item", &item.id, None),
        )
        .unwrap();
        crate::commands::project_workspace::workspace_item_delete_impl(&db, &item.id).unwrap();
        let after_item_delete =
            game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(after_item_delete.total, 0);
        assert!(game_content_get_impl(&db, &object.id).is_ok());

        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn content_links_roundtrip_in_full_and_quick_backup() {
        let db = memdb();
        let project = make_project(&db, "关联备份项目", "game");
        let object = game_content_save_impl(
            &db,
            GameContentSaveInput {
                parameter_rows: Some(vec![parameter_input(
                    "cooldown", "格挡冷却", "seconds", "s", "8", "2", "20",
                )]),
                ..save_input(&project.id, "mechanic", "格挡机制")
            },
        )
        .unwrap();
        let item = make_item(&db, &project.id, "动画：格挡姿态");
        let path =
            std::env::temp_dir().join(format!("task-dock-w1-backup-{}.png", uuid::Uuid::new_v4()));
        let asset = make_asset(&db, &project.id, &path);
        game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "item", &item.id, Some("动画")),
        )
        .unwrap();
        game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "asset", &asset.id, None),
        )
        .unwrap();
        let source_path =
            std::env::temp_dir().join(format!("task-dock-w3-backup-{}.cs", uuid::Uuid::new_v4()));
        std::fs::write(&source_path, "class Dodge {}").unwrap();
        let source_asset = game_asset_save_impl(
            &db,
            None,
            project.id.clone(),
            "other".into(),
            "Dodge.cs".into(),
            source_path.to_string_lossy().into_owned(),
            None,
            None,
        )
        .unwrap();
        let _source_ref = game_content_implementation_create_impl(
            &db,
            GameContentImplementationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                kind: "source".into(),
                asset_id: source_asset.id,
                role: Some("闪避状态机".into()),
            },
        )
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let dir = temp_dir("links");
            let target = dir.join("backup.json");
            write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
            let read = read_bundle(&target, &dir.join("staging")).unwrap();
            let dst = memdb();
            let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
            import_parsed_with(
                &dst,
                parsed,
                &ImportOptions {
                    allow_extended: true,
                    commit_marker: None,
                },
            )
            .unwrap();

            let restored =
                game_content_link_list_impl(&dst, &project.id, &object.id, None, None).unwrap();
            assert_eq!(restored.total, 2, "{kind:?} 关联丢失");
            let restored_item = restored
                .links
                .iter()
                .find(|row| row.target_kind == "item")
                .expect("事项关联");
            assert_eq!(restored_item.target_title, "动画：格挡姿态");
            assert_eq!(restored_item.role, "动画");
            assert!(restored.links.iter().any(|row| row.target_kind == "asset"));
            let restored_impl =
                game_content_implementation_list_impl(&dst, &project.id, &object.id, None, None)
                    .unwrap();
            assert_eq!(restored_impl.total, 1, "{kind:?} 实现引用丢失");
            assert_eq!(restored_impl.refs[0].kind, "source");
            assert_eq!(restored_impl.refs[0].role, "闪避状态机");
            assert_eq!(restored_impl.refs[0].target_status, "available");
            let restored_detail = game_content_get_impl(&dst, &object.id).unwrap();
            assert_eq!(restored_detail.parameters.len(), 1, "{kind:?} 参数行丢失");
            assert_eq!(restored_detail.parameters[0].unit, "s");

            let violations: i64 = dst
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT COUNT(*) FROM pragma_foreign_key_check",
                        [],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert_eq!(violations, 0, "{kind:?} 恢复后外键存在违例");
            std::fs::remove_dir_all(dir).ok();
        }

        // 删除项目只级联两张关联表，不残留外部文件引用之外的业务数据。
        workspace_project_delete_impl(&db, &project.id).unwrap();
        let counts: (i64, i64, i64) = db
            .with_read(|conn| {
                Ok((
                    conn.query_row("SELECT COUNT(*) FROM game_content_item_links", [], |r| {
                        r.get(0)
                    })?,
                    conn.query_row("SELECT COUNT(*) FROM game_content_asset_links", [], |r| {
                        r.get(0)
                    })?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM game_mechanic_parameters",
                        [],
                        |r| r.get(0),
                    )?,
                ))
            })
            .unwrap();
        assert_eq!(counts, (0, 0, 0));
    }

    #[test]
    fn migration_v105_creates_tables_and_registers_backup() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .unwrap();
        assert!(version >= 105, "迁移链应至少执行到 v105，当前 user_version={version}");

        for table in [
            "game_content_objects",
            "game_content_edges",
            "game_systems",
            "game_mechanics",
            "game_levels",
            "game_content_item_links",
            "game_content_asset_links",
            "game_mechanic_parameters",
        ] {
            let exists: bool = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?1)",
                        params![table],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(exists, "表 {table} 未创建");
            let registered = BACKUP_TABLES.iter().any(|rule| rule.table == table);
            assert!(registered, "表 {table} 未登记 BACKUP_TABLES");
        }

        let status_columns: i64 = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('game_content_objects')
                     WHERE name IN ('design_status','implementation_status','verification_status')",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(status_columns, 3);
    }

    #[test]
    fn migration_v108_creates_design_versions_and_registers_backup() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .unwrap();
        assert!(
            version >= 108,
            "迁移链应至少执行到 v108，当前 user_version={version}"
        );
        let exists: bool = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master
                     WHERE type='table' AND name='game_design_versions')",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(exists, "game_design_versions 未创建");
        assert!(
            BACKUP_TABLES
                .iter()
                .any(|rule| rule.table == "game_design_versions"),
            "game_design_versions 未登记 BACKUP_TABLES"
        );
    }

    #[test]
    fn design_versions_are_immutable_after_approval_and_restore_creates_new_draft() {
        let db = memdb();
        let project = make_project(&db, "设计版本项目", "game");
        let object = game_content_save_impl(
            &db,
            GameContentSaveInput {
                summary: Some("第一轮：8 秒冷却".into()),
                fields: GameContentFieldsInput {
                    purpose: Some("让闪避成为高风险选择".into()),
                    ..Default::default()
                },
                parameter_rows: Some(vec![parameter_input(
                    "cooldown",
                    "闪避冷却",
                    "seconds",
                    "s",
                    "8",
                    "2",
                    "20",
                )]),
                ..save_input(&project.id, "mechanic", "闪避机制")
            },
        )
        .unwrap();

        let v1 = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                summary: Some("第一轮基线".into()),
                author: Some("设计".into()),
            },
        )
        .unwrap();
        assert_eq!(v1.version_no, 1);
        assert_eq!(v1.status, "draft");
        assert_eq!(v1.content.summary, "第一轮：8 秒冷却");
        assert_eq!(v1.content.parameters[0].default_value, "8");

        let approved = game_content_design_version_approve_impl(&db, &v1.id).unwrap();
        assert_eq!(approved.status, "approved");
        assert!(!approved.approved_at.is_empty());

        let edited = game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(object.id.clone()),
                summary: Some("第二轮：6 秒冷却".into()),
                fields: GameContentFieldsInput {
                    purpose: Some("缩短冷却，观察闪避频率".into()),
                    ..Default::default()
                },
                parameter_rows: Some(vec![parameter_input(
                    "cooldown",
                    "闪避冷却",
                    "seconds",
                    "s",
                    "6",
                    "2",
                    "20",
                )]),
                expected_revision: Some(object.revision),
                ..save_input(&project.id, "mechanic", "闪避机制")
            },
        )
        .unwrap();
        assert_eq!(edited.fields.purpose, "缩短冷却，观察闪避频率");
        let edited_detail = game_content_get_impl(&db, &object.id).unwrap();
        assert_eq!(edited_detail.parameters[0].default_value, "6");

        let versions =
            game_content_design_version_list_impl(&db, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(versions.total, 2, "批准后编辑应自动生成新草案");
        assert_eq!(versions.versions[0].version_no, 2);
        assert_eq!(versions.versions[0].status, "draft");
        assert_eq!(versions.versions[0].content.summary, "第二轮：6 秒冷却");
        let v1_after =
            game_content_design_version_list_impl(&db, &project.id, &object.id, None, None)
                .unwrap()
                .versions
                .into_iter()
                .find(|row| row.version_no == 1)
                .unwrap();
        assert_eq!(v1_after.content_hash, v1.content_hash);
        assert_eq!(v1_after.content.summary, "第一轮：8 秒冷却");

        let compared =
            game_content_design_version_compare_impl(&db, &v1.id, &versions.versions[0].id)
                .unwrap();
        assert_eq!(compared.left.version_no, 1);
        assert_eq!(compared.right.version_no, 2);

        let restored = game_content_design_version_restore_impl(
            &db,
            GameContentDesignRestoreInput {
                id: v1.id.clone(),
                expected_revision: Some(edited.revision),
            },
        )
        .unwrap();
        assert_eq!(restored.object.summary, "第一轮：8 秒冷却");
        assert_eq!(restored.object.design_status, "draft");
        assert_eq!(restored.version.version_no, 3);
        assert_eq!(restored.version.status, "draft");
        assert_eq!(restored.version.parent_version_id.as_deref(), Some(v1.id.as_str()));
        assert_eq!(
            restored.version.content.parameters[0].default_value,
            "8"
        );
        let after_restore =
            game_content_design_version_list_impl(&db, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(after_restore.total, 3);
        assert_eq!(after_restore.versions[0].version_no, 3);
    }

    #[test]
    fn impact_analysis_reads_existing_items_assets_builds_and_tests() {
        let db = memdb();
        let project = make_project(&db, "影响分析项目", "game");
        let object = game_content_save_impl(
            &db,
            save_input(&project.id, "mechanic", "闪避机制"),
        )
        .unwrap();
        let item = make_item(&db, &project.id, "程序：闪避判定");
        game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "item", &item.id, Some("程序")),
        )
        .unwrap();

        let asset_dir = temp_dir("impact-asset");
        let asset_path = asset_dir.join("dodge.png");
        std::fs::write(&asset_path, b"png").unwrap();
        let asset = make_asset(&db, &project.id, &asset_path);
        game_content_link_create_impl(
            &db,
            link_input(&project.id, &object.id, "asset", &asset.id, Some("参考图")),
        )
        .unwrap();

        let impl_dir = temp_dir("impact-impl");
        let impl_path = impl_dir.join("DodgeState.cs");
        std::fs::write(&impl_path, b"class DodgeState {}").unwrap();
        let impl_asset = crate::commands::game_workspace::game_asset_save_impl(
            &db,
            None,
            project.id.clone(),
            "other".into(),
            "DodgeState.cs".into(),
            impl_path.to_string_lossy().into_owned(),
            None,
            None,
        )
        .unwrap();
        game_content_implementation_create_impl(
            &db,
            GameContentImplementationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                kind: "source".into(),
                asset_id: impl_asset.id.clone(),
                role: Some("闪避状态机".into()),
            },
        )
        .unwrap();

        let now = now_iso();
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO game_builds
                 (id, project_id, target, engine, config, status, built_at, log_path,
                  log_summary, artifact_path, source, item_id, note, created_at, updated_at)
                 VALUES ('b1', ?1, 'Windows', 'unity', 'dev', 'success', ?2, '', '', '',
                         'manual', ?3, '', ?2, ?2)",
                params![project.id, now, item.id],
            )?;
            conn.execute(
                "INSERT INTO game_tests
                 (id, project_id, build_id, title, scope, result, tested_at, summary,
                  defect_count, item_id, note, created_at, updated_at)
                 VALUES ('t1', ?1, 'b1', '闪避冷却回归', '机制', 'failed', ?2, '', 2,
                         ?3, '', ?2, ?2)",
                params![project.id, now, item.id],
            )?;
            Ok(())
        })
        .unwrap();

        let impact =
            game_content_impact_analysis_impl(&db, &project.id, &object.id, None).unwrap();
        assert_eq!(impact.item_count, 1);
        assert_eq!(impact.asset_count, 1);
        assert_eq!(impact.implementation_count, 1);
        assert_eq!(impact.build_count, 1);
        assert_eq!(impact.test_count, 1);
        assert_eq!(impact.items[0].target_title, "程序：闪避判定");
        assert_eq!(impact.assets[0].target_title, "关联截图");
        assert_eq!(impact.implementations[0].target_title, "DodgeState.cs");
        assert_eq!(impact.builds[0].id, "b1");
        assert_eq!(impact.tests[0].id, "t1");
        assert_eq!(impact.tests[0].defect_count, 2);
    }

    #[test]
    fn implementation_refs_reuse_asset_links_and_keep_file_truth() {
        let db = memdb();
        let project = make_project(&db, "实现引用项目", "game");
        let object = game_content_save_impl(
            &db,
            save_input(&project.id, "system", "战斗系统"),
        )
        .unwrap();
        let dir = temp_dir("impl");
        let path = dir.join("PlayerController.cs");
        std::fs::write(&path, "class PlayerController {}").unwrap();
        let asset = game_asset_save_impl(
            &db,
            None,
            project.id.clone(),
            "other".into(),
            "PlayerController.cs".into(),
            path.to_string_lossy().into_owned(),
            None,
            None,
        )
        .unwrap();

        let input = GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "source".into(),
            asset_id: asset.id.clone(),
            role: Some("玩家移动状态机".into()),
        };
        let reference = game_content_implementation_create_impl(&db, input.clone()).unwrap();
        assert_eq!(reference.kind, "source");
        assert_eq!(reference.role, "玩家移动状态机");
        assert_eq!(reference.provider, "game_asset");
        assert_eq!(reference.target_status, "available");
        assert_eq!(reference.design_version_id, None);

        // 同一对象/资源/类型重复提交幂等，不产生第二行。
        let duplicate = game_content_implementation_create_impl(&db, input).unwrap();
        assert_eq!(duplicate.id, reference.id);

        let implementation =
            game_content_implementation_list_impl(&db, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(implementation.total, 1);
        // W1 普通关联列表不再暴露 W3 保留前缀行，两个区各自计数。
        let regular =
            game_content_link_list_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(regular.total, 0);

        // 普通关联不能伪造保留前缀，也不能再占用同一资源。
        let reserved = game_content_link_create_impl(
            &db,
            GameContentLinkInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_kind: "asset".into(),
                target_id: asset.id.clone(),
                role: Some("impl:source".into()),
                note: None,
            },
        );
        assert!(matches!(reserved, Err(AppError::Validation(_))));
        let occupied = game_content_link_create_impl(
            &db,
            GameContentLinkInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_kind: "asset".into(),
                target_id: asset.id.clone(),
                role: Some("参考".into()),
                note: None,
            },
        );
        assert!(matches!(occupied, Err(AppError::Validation(_))));

        // 移除引用只删关联行；资源登记与外部文件保留。
        game_content_implementation_delete_impl(&db, &reference.id).unwrap();
        assert_eq!(
            game_content_implementation_list_impl(&db, &project.id, &object.id, None, None)
                .unwrap()
                .total,
            0
        );
        assert_eq!(game_asset_list_impl(&db, &project.id).unwrap().len(), 1);
        assert!(path.exists(), "移除实现引用不得删除外部文件");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn implementation_refs_reject_cross_project_archived_and_invalid_targets() {
        let db = memdb();
        let project = make_project(&db, "实现引用边界", "game");
        let other_project = make_project(&db, "另一个游戏", "game");
        let object = game_content_save_impl(
            &db,
            save_input(&project.id, "system", "战斗系统"),
        )
        .unwrap();
        let dir = temp_dir("impl-edge");
        let path = dir.join("config.json");
        std::fs::write(&path, "{}").unwrap();
        let asset = game_asset_save_impl(
            &db,
            None,
            project.id.clone(),
            "config".into(),
            "balance.json".into(),
            path.to_string_lossy().into_owned(),
            None,
            None,
        )
        .unwrap();
        let reference = game_content_implementation_create_impl(
            &db,
            GameContentImplementationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                kind: "config".into(),
                asset_id: asset.id.clone(),
                role: None,
            },
        )
        .unwrap();

        let invalid_kind = game_content_implementation_create_impl(
            &db,
            GameContentImplementationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                kind: "binary".into(),
                asset_id: asset.id.clone(),
                role: None,
            },
        );
        assert!(matches!(invalid_kind, Err(AppError::Validation(_))));

        let cross_path = dir.join("other.json");
        std::fs::write(&cross_path, "{}").unwrap();
        let cross_asset = game_asset_save_impl(
            &db,
            None,
            other_project.id.clone(),
            "config".into(),
            "other.json".into(),
            cross_path.to_string_lossy().into_owned(),
            None,
            None,
        )
        .unwrap();
        let cross = game_content_implementation_create_impl(
            &db,
            GameContentImplementationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                kind: "config".into(),
                asset_id: cross_asset.id,
                role: None,
            },
        );
        assert!(matches!(cross, Err(AppError::Validation(_))));

        // 目标文件被移动后，解析只报告 missing，不改引用事实。
        std::fs::remove_file(&path).unwrap();
        let missing = game_content_implementation_resolve_impl(&db, &reference.id).unwrap();
        assert_eq!(missing.target_status, "missing");

        // 归档对象不可新增/移除实现引用。
        game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
        let archived_create = game_content_implementation_create_impl(
            &db,
            GameContentImplementationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                kind: "config".into(),
                asset_id: asset.id.clone(),
                role: None,
            },
        );
        assert!(matches!(archived_create, Err(AppError::Validation(_))));
        let archived_delete =
            game_content_implementation_delete_impl(&db, &reference.id);
        assert!(matches!(archived_delete, Err(AppError::Validation(_))));

        game_content_set_lifecycle_impl(&db, &object.id, false, 2).unwrap();
        workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
        let archived_project = game_content_implementation_create_impl(
            &db,
            GameContentImplementationInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                kind: "config".into(),
                asset_id: asset.id.clone(),
                role: None,
            },
        );
        assert!(matches!(archived_project, Err(AppError::Validation(_))));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn migration_v109_creates_playtest_tables_and_registers_backup() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .unwrap();
        assert!(
            version >= 109,
            "迁移链应至少执行到 v109，当前 user_version={version}"
        );
        for table in [
            "game_playtest_sessions",
            "game_playtest_session_objects",
            "game_playtest_observations",
        ] {
            let exists: bool = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master
                         WHERE type='table' AND name=?1)",
                        params![table],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(exists, "表 {table} 未创建");
            assert!(
                BACKUP_TABLES.iter().any(|rule| rule.table == table),
                "表 {table} 未登记 BACKUP_TABLES"
            );
        }
    }

    #[test]
    fn migration_v113_creates_test_case_tables_and_registers_backup() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .unwrap();
        assert!(
            version >= 113,
            "迁移链应至少执行到 v113，当前 user_version={version}"
        );
        for table in ["game_test_cases", "game_test_runs"] {
            let exists: bool = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master
                         WHERE type='table' AND name=?1)",
                        params![table],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(exists, "表 {table} 未创建");
            assert!(
                BACKUP_TABLES.iter().any(|rule| rule.table == table),
                "表 {table} 未登记 BACKUP_TABLES"
            );
        }
    }

    #[test]
    fn playtest_sessions_bind_build_external_version_and_multiple_objects() {
        let db = memdb();
        let project = make_project(&db, "试玩会话项目", "game");
        let other_project = make_project(&db, "别的游戏", "game");
        let system = game_content_save_impl(
            &db,
            save_input(&project.id, "system", "战斗系统"),
        )
        .unwrap();
        let mechanic = game_content_save_impl(
            &db,
            save_input(&project.id, "mechanic", "闪避机制"),
        )
        .unwrap();
        let level = game_content_save_impl(
            &db,
            save_input(&project.id, "level", "冰封遗迹"),
        )
        .unwrap();
        let version = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: system.id.clone(),
                summary: Some("首测基线".into()),
                author: None,
            },
        )
        .unwrap();
        let build = game_build_save_impl(
            &db,
            None,
            project.id.clone(),
            "Windows".into(),
            Some("unity".into()),
            Some("dev".into()),
            "success".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();

        let session = game_content_playtest_session_create_impl(
            &db,
            GamePlaytestSessionCreateInput {
                project_id: project.id.clone(),
                object_links: vec![
                    GamePlaytestObjectLinkInput {
                        object_id: system.id.clone(),
                        design_version_id: Some(version.id.clone()),
                    },
                    GamePlaytestObjectLinkInput {
                        object_id: mechanic.id.clone(),
                        design_version_id: None,
                    },
                ],
                build_id: Some(build.id.clone()),
                external_version: Some("internal-0.4".into()),
                environment: Some("PC / 手柄 / 60fps".into()),
                goal: Some("验证闪避冷却".into()),
                participants: Some("3 名首测玩家".into()),
                played_at: Some("2026-11-27T20:30".into()),
                source: Some("manual".into()),
                notes: Some("第一轮".into()),
            },
        )
        .unwrap();
        assert_eq!(session.objects.len(), 2);
        assert_eq!(session.build_target.as_deref(), Some("Windows"));
        let system_link = session
            .objects
            .iter()
            .find(|row| row.object_id == system.id)
            .unwrap();
        assert_eq!(
            system_link.design_version_id.as_deref(),
            Some(version.id.as_str())
        );
        assert_eq!(system_link.design_version_no, Some(1));
        let mechanic_link = session
            .objects
            .iter()
            .find(|row| row.object_id == mechanic.id)
            .unwrap();
        assert_eq!(mechanic_link.design_version_id, None);

        let mechanic_list =
            game_content_playtest_session_list_impl(&db, &project.id, &mechanic.id, None, None)
                .unwrap();
        assert_eq!(mechanic_list.total, 1);
        assert_eq!(mechanic_list.sessions[0].objects.len(), 2);
        let level_list =
            game_content_playtest_session_list_impl(&db, &project.id, &level.id, None, None)
                .unwrap();
        assert_eq!(level_list.total, 0);

        // 没有构建时外部版本是必填事实；构建与外部版本可同时保留。
        let external_session = game_content_playtest_session_create_impl(
            &db,
            GamePlaytestSessionCreateInput {
                project_id: project.id.clone(),
                object_links: vec![GamePlaytestObjectLinkInput {
                    object_id: level.id.clone(),
                    design_version_id: None,
                }],
                build_id: None,
                external_version: Some("itch-0.4".into()),
                played_at: Some("2026-11-27T21:00".into()),
                source: Some("imported".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(external_session.build_id, None);
        assert_eq!(external_session.external_version, "itch-0.4");
        assert_eq!(external_session.source, "imported");

        let missing_version = game_content_playtest_session_create_impl(
            &db,
            GamePlaytestSessionCreateInput {
                project_id: project.id.clone(),
                object_links: vec![GamePlaytestObjectLinkInput {
                    object_id: level.id.clone(),
                    design_version_id: None,
                }],
                build_id: None,
                external_version: None,
                played_at: Some("2026-11-27T21:10".into()),
                ..Default::default()
            },
        );
        assert!(matches!(missing_version, Err(AppError::Validation(_))));

        let duplicate_object = game_content_playtest_session_create_impl(
            &db,
            GamePlaytestSessionCreateInput {
                project_id: project.id.clone(),
                object_links: vec![
                    GamePlaytestObjectLinkInput {
                        object_id: level.id.clone(),
                        design_version_id: None,
                    },
                    GamePlaytestObjectLinkInput {
                        object_id: level.id.clone(),
                        design_version_id: None,
                    },
                ],
                build_id: None,
                external_version: Some("itch-0.5".into()),
                played_at: Some("2026-11-27T21:20".into()),
                ..Default::default()
            },
        );
        assert!(matches!(duplicate_object, Err(AppError::Validation(_))));

        // 设计版本必须属于当前对象；跨项目/跨对象不能拿来做绑定。
        let other_object = game_content_save_impl(
            &db,
            save_input(&other_project.id, "mechanic", "别的机制"),
        )
        .unwrap();
        let other_version = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: other_project.id.clone(),
                object_id: other_object.id.clone(),
                summary: None,
                author: None,
            },
        )
        .unwrap();
        let cross_version = game_content_playtest_session_create_impl(
            &db,
            GamePlaytestSessionCreateInput {
                project_id: project.id.clone(),
                object_links: vec![GamePlaytestObjectLinkInput {
                    object_id: level.id.clone(),
                    design_version_id: Some(other_version.id.clone()),
                }],
                build_id: None,
                external_version: Some("itch-0.6".into()),
                played_at: Some("2026-11-27T21:30".into()),
                ..Default::default()
            },
        );
        assert!(matches!(cross_version, Err(AppError::Validation(_))));

        // 归档对象不能新增试玩会话。
        game_content_set_lifecycle_impl(&db, &level.id, true, 1).unwrap();
        let archived_object = game_content_playtest_session_create_impl(
            &db,
            GamePlaytestSessionCreateInput {
                project_id: project.id.clone(),
                object_links: vec![GamePlaytestObjectLinkInput {
                    object_id: level.id.clone(),
                    design_version_id: None,
                }],
                build_id: None,
                external_version: Some("itch-0.7".into()),
                played_at: Some("2026-11-27T21:40".into()),
                ..Default::default()
            },
        );
        assert!(matches!(archived_object, Err(AppError::Validation(_))));
    }

    #[test]
    fn playtest_observations_append_and_transition_with_guardrails() {
        let db = memdb();
        let project = make_project(&db, "试玩观察项目", "game");
        let object = game_content_save_impl(
            &db,
            save_input(&project.id, "mechanic", "闪避机制"),
        )
        .unwrap();
        let item = make_item(&db, &project.id, "程序：闪避判定");
        let dir = temp_dir("playtest-evidence");
        let path = dir.join("clip.png");
        std::fs::write(&path, b"png").unwrap();
        let asset = make_asset(&db, &project.id, &path);
        let session = game_content_playtest_session_create_impl(
            &db,
            GamePlaytestSessionCreateInput {
                project_id: project.id.clone(),
                object_links: vec![GamePlaytestObjectLinkInput {
                    object_id: object.id.clone(),
                    design_version_id: None,
                }],
                build_id: None,
                external_version: Some("itch-0.4".into()),
                played_at: Some("2026-11-27T20:30".into()),
                ..Default::default()
            },
        )
        .unwrap();

        let created = game_content_playtest_observation_create_impl(
            &db,
            GamePlaytestObservationCreateInput {
                project_id: project.id.clone(),
                session_id: session.id.clone(),
                object_id: object.id.clone(),
                description: Some("闪避后摇太长，连续按键会误触".into()),
                expected: Some("后摇不超过 0.15 秒".into()),
                actual: Some("约 0.3 秒".into()),
                category: "feel".into(),
                impact_scope: Some("全部战斗".into()),
                evidence_asset_id: Some(asset.id.clone()),
                evidence_timecode: Some("00:42".into()),
                confidence: Some("high".into()),
            },
        )
        .unwrap();
        assert_eq!(created.status, "open");
        assert_eq!(created.revision, 1);
        assert_eq!(created.evidence_asset_status.as_deref(), Some("available"));
        assert_eq!(created.evidence_asset_name.as_deref(), Some("关联截图"));

        let triaged = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: created.id.clone(),
                expected_revision: Some(1),
                status: "triaged".into(),
                note: Some("确认是后摇配置问题".into()),
                item_id: None,
            },
        )
        .unwrap();
        assert_eq!(triaged.status, "triaged");
        assert_eq!(triaged.revision, 2);

        let stale = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: created.id.clone(),
                expected_revision: Some(1),
                status: "dismissed".into(),
                note: Some("stale".into()),
                item_id: None,
            },
        );
        assert!(matches!(stale, Err(AppError::Conflict(_))));

        let linked = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: created.id.clone(),
                expected_revision: Some(2),
                status: "action_linked".into(),
                note: Some("交给程序调整参数".into()),
                item_id: Some(item.id.clone()),
            },
        )
        .unwrap();
        assert_eq!(linked.status, "action_linked");
        assert_eq!(linked.item_id.as_deref(), Some(item.id.as_str()));
        assert_eq!(linked.item_title.as_deref(), Some("程序：闪避判定"));
        assert_eq!(linked.revision, 3);

        let missing_note = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: created.id.clone(),
                expected_revision: Some(3),
                status: "resolved".into(),
                note: Some("   ".into()),
                item_id: None,
            },
        );
        assert!(matches!(missing_note, Err(AppError::Validation(_))));

        let resolved = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: created.id.clone(),
                expected_revision: Some(3),
                status: "resolved".into(),
                note: Some("后摇已降到 0.15 秒，复测通过".into()),
                item_id: None,
            },
        )
        .unwrap();
        assert_eq!(resolved.status, "resolved");
        assert_eq!(resolved.revision, 4);
        assert_eq!(resolved.item_id.as_deref(), Some(item.id.as_str()));

        let backward = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: created.id.clone(),
                expected_revision: Some(4),
                status: "triaged".into(),
                note: None,
                item_id: None,
            },
        );
        assert!(matches!(backward, Err(AppError::Validation(_))));

        let second = game_content_playtest_observation_create_impl(
            &db,
            GamePlaytestObservationCreateInput {
                project_id: project.id.clone(),
                session_id: session.id.clone(),
                object_id: object.id.clone(),
                description: Some("复测仍有轻微粘键".into()),
                category: "defect".into(),
                confidence: Some("medium".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let dismiss_no_note = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: second.id.clone(),
                expected_revision: Some(1),
                status: "dismissed".into(),
                note: None,
                item_id: None,
            },
        );
        assert!(matches!(dismiss_no_note, Err(AppError::Validation(_))));
        let dismissed = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: second.id.clone(),
                expected_revision: Some(1),
                status: "dismissed".into(),
                note: Some("确认是输入设备延迟，不是本机制问题".into()),
                item_id: None,
            },
        )
        .unwrap();
        assert_eq!(dismissed.status, "dismissed");

        let listed =
            game_content_playtest_session_list_impl(&db, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(listed.total, 1);
        assert_eq!(listed.sessions[0].observations.len(), 2);
        assert_eq!(listed.sessions[0].observations[0].status, "resolved");
        assert_eq!(listed.sessions[0].observations[0].revision, 4);
        assert_eq!(listed.sessions[0].observations[1].status, "dismissed");

        // 观察必须属于会话已关联对象；跨项目事项不能作为动作。
        let other_project = make_project(&db, "另一项目", "game");
        let other_object = game_content_save_impl(
            &db,
            save_input(&other_project.id, "mechanic", "别的机制"),
        )
        .unwrap();
        let wrong_object = game_content_playtest_observation_create_impl(
            &db,
            GamePlaytestObservationCreateInput {
                project_id: project.id.clone(),
                session_id: session.id.clone(),
                object_id: other_object.id.clone(),
                description: Some("不属于该会话对象".into()),
                category: "defect".into(),
                ..Default::default()
            },
        );
        assert!(matches!(wrong_object, Err(AppError::NotFound(_))));
        let missing_evidence = game_content_playtest_observation_create_impl(
            &db,
            GamePlaytestObservationCreateInput {
                project_id: project.id.clone(),
                session_id: session.id.clone(),
                object_id: object.id.clone(),
                description: Some("证据资源不存在".into()),
                category: "defect".into(),
                evidence_asset_id: Some("missing-asset".into()),
                ..Default::default()
            },
        );
        assert!(matches!(missing_evidence, Err(AppError::NotFound(_))));

        // 对象归档后不能继续推进观察状态。
        game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
        let archived_status = game_content_playtest_observation_status_impl(
            &db,
            GamePlaytestObservationStatusInput {
                project_id: project.id.clone(),
                observation_id: created.id.clone(),
                expected_revision: Some(4),
                status: "dismissed".into(),
                note: Some("归档后不应再可写".into()),
                item_id: None,
            },
        );
        assert!(matches!(archived_status, Err(AppError::Validation(_))));

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn test_cases_require_approved_version_and_reject_stale_edit() {
        let db = memdb();
        let project = make_project(&db, "用例项目", "game");
        let other_project = make_project(&db, "另一个游戏", "game");
        let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制"))
            .unwrap();
        let other_object =
            game_content_save_impl(&db, save_input(&project.id, "mechanic", "受击机制")).unwrap();
        let other_project_object =
            game_content_save_impl(&db, save_input(&other_project.id, "mechanic", "外力机制"))
                .unwrap();

        let draft = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                summary: Some("未批准基线".into()),
                author: None,
            },
        )
        .unwrap();
        let draft_case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(draft.id.clone()),
                title: "闪避取消后摇".into(),
                steps: "按下闪避后立即攻击".into(),
                expected: "取消恢复阶段并进入攻击".into(),
                ..Default::default()
            },
        );
        assert!(matches!(draft_case, Err(AppError::Validation(_))));

        let approved = game_content_design_version_approve_impl(&db, &draft.id).unwrap();
        let case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(approved.id.clone()),
                title: "闪避取消后摇".into(),
                precondition: "角色处于地面且耐力充足".into(),
                steps: "按下闪避后立即攻击".into(),
                expected: "取消恢复阶段并进入攻击".into(),
                platform: "PC / 手柄".into(),
                mandatory: Some(true),
                note: "首轮基线".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(case.revision, 1);
        assert!(case.mandatory);
        assert_eq!(case.design_version_no, Some(1));

        let other_version = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: other_object.id.clone(),
                summary: Some("别的对象".into()),
                author: None,
            },
        )
        .unwrap();
        let approved_other = game_content_design_version_approve_impl(&db, &other_version.id).unwrap();
        let cross_version = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(approved_other.id.clone()),
                title: "错绑版本".into(),
                steps: "步骤".into(),
                expected: "预期".into(),
                ..Default::default()
            },
        );
        assert!(matches!(cross_version, Err(AppError::Validation(_))));

        let updated = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: Some(case.id.clone()),
                expected_revision: Some(1),
                design_version_id: Some(approved.id.clone()),
                title: "闪避取消后摇（修订）".into(),
                precondition: "角色处于地面".into(),
                steps: "按下闪避后立即攻击".into(),
                expected: "取消恢复阶段并进入攻击".into(),
                platform: "PC / 手柄".into(),
                mandatory: Some(false),
                note: "改为可选用例".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.revision, 2);
        assert!(!updated.mandatory);

        let stale = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: Some(case.id.clone()),
                expected_revision: Some(1),
                design_version_id: Some(approved.id.clone()),
                title: "过期修订".into(),
                steps: "步骤".into(),
                expected: "预期".into(),
                ..Default::default()
            },
        );
        assert!(matches!(stale, Err(AppError::Conflict(_))));

        let missing_revision = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: Some(case.id.clone()),
                title: "缺少 revision".into(),
                steps: "步骤".into(),
                expected: "预期".into(),
                ..Default::default()
            },
        );
        assert!(matches!(missing_revision, Err(AppError::Validation(_))));

        let cases = game_content_test_case_list_impl(
            &db,
            &project.id,
            &object.id,
            None,
            None,
        )
        .unwrap();
        assert_eq!(cases.total, 1);
        let other_cases = game_content_test_case_list_impl(
            &db,
            &other_project.id,
            &other_project_object.id,
            None,
            None,
        )
        .unwrap();
        assert_eq!(other_cases.total, 0);

        game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
        let archived_write = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                title: "归档后写入".into(),
                steps: "步骤".into(),
                expected: "预期".into(),
                ..Default::default()
            },
        );
        assert!(matches!(archived_write, Err(AppError::Validation(_))));
    }

    #[test]
    fn test_runs_are_append_only_and_preserve_case_snapshot() {
        let db = memdb();
        let project = make_project(&db, "运行项目", "game");
        let other_project = make_project(&db, "另一个游戏", "game");
        let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制"))
            .unwrap();
        let version = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                summary: Some("验收基线".into()),
                author: None,
            },
        )
        .unwrap();
        game_content_design_version_approve_impl(&db, &version.id).unwrap();

        let case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(version.id.clone()),
                title: "闪避冷却边界".into(),
                precondition: "耐力满".into(),
                steps: "冷却结束前再次闪避".into(),
                expected: "第二次闪避被拒绝".into(),
                platform: "PC / 手柄".into(),
                mandatory: Some(true),
                ..Default::default()
            },
        )
        .unwrap();

        let build = game_build_save_impl(
            &db,
            None,
            project.id.clone(),
            "Windows".into(),
            Some("unity".into()),
            Some("dev".into()),
            "success".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let item = make_item(&db, &project.id, "程序：闪避冷却");
        let dir = temp_dir("w5a-run");
        let evidence = make_asset(&db, &project.id, &dir.join("冷却日志.png"));

        let failed = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(1),
                build_id: build.id.clone(),
                result: "failed".into(),
                actual_result: "冷却结束前仍可再次闪避".into(),
                evidence_asset_id: Some(evidence.id.clone()),
                evidence_timecode: "00:12".into(),
                source: Some("manual".into()),
                executed_by: "QA 小周".into(),
                executed_at: "2026-11-27T10:10".into(),
                environment: "PC / 手柄 / 60fps".into(),
                item_id: Some(item.id.clone()),
                note: "首轮失败，已关联修复事项".into(),
            },
        )
        .unwrap();
        assert_eq!(failed.result, "failed");
        assert_eq!(failed.case_title, "闪避冷却边界");
        assert_eq!(failed.case_revision, 1);
        assert_eq!(failed.item_title.as_deref(), Some("程序：闪避冷却"));
        assert!(failed.item_exists);
        assert_eq!(failed.evidence_asset_status.as_deref(), Some("missing"));
        assert_eq!(failed.build_target.as_deref(), Some("Windows"));

        let updated_case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: Some(case.id.clone()),
                expected_revision: Some(1),
                design_version_id: Some(version.id.clone()),
                title: "闪避冷却边界（复测版）".into(),
                precondition: "耐力满".into(),
                steps: "冷却结束前再次闪避".into(),
                expected: "第二次闪避被拒绝".into(),
                platform: "PC / 手柄".into(),
                mandatory: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated_case.revision, 2);

        let passed = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(2),
                build_id: build.id.clone(),
                result: "passed".into(),
                actual_result: "冷却结束前第二次闪避被拒绝".into(),
                evidence_asset_id: Some(evidence.id.clone()),
                evidence_timecode: "00:41".into(),
                source: Some("manual".into()),
                executed_by: "QA 小周".into(),
                executed_at: "2026-11-27T11:10".into(),
                environment: "PC / 手柄 / 60fps".into(),
                item_id: None,
                note: "复测通过".into(),
            },
        )
        .unwrap();
        assert_eq!(passed.case_title, "闪避冷却边界（复测版）");
        assert_eq!(passed.case_revision, 2);

        let runs = game_content_test_run_list_impl(
            &db,
            &project.id,
            &object.id,
            None,
            None,
        )
        .unwrap();
        assert_eq!(runs.total, 2);
        let old_run = runs.runs.iter().find(|row| row.id == failed.id).unwrap();
        assert_eq!(old_run.case_title, "闪避冷却边界");
        assert_eq!(old_run.case_revision, 1);
        let new_run = runs.runs.iter().find(|row| row.id == passed.id).unwrap();
        assert_eq!(new_run.case_title, "闪避冷却边界（复测版）");
        assert_eq!(new_run.item_id, None);

        let stale_case_revision = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(1),
                build_id: build.id.clone(),
                result: "passed".into(),
                actual_result: "过期提交".into(),
                executed_at: "2026-11-27T12:00".into(),
                ..Default::default()
            },
        );
        assert!(matches!(stale_case_revision, Err(AppError::Conflict(_))));

        let missing_build = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(2),
                build_id: "missing-build".into(),
                result: "passed".into(),
                executed_at: "2026-11-27T12:00".into(),
                ..Default::default()
            },
        );
        assert!(matches!(missing_build, Err(AppError::NotFound(_))));

        let cross_project_run = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: other_project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(2),
                build_id: build.id.clone(),
                result: "passed".into(),
                executed_at: "2026-11-27T12:00".into(),
                ..Default::default()
            },
        );
        assert!(matches!(cross_project_run, Err(AppError::NotFound(_))));

        let failed_without_actual = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(2),
                build_id: build.id.clone(),
                result: "failed".into(),
                actual_result: "".into(),
                executed_at: "2026-11-27T12:00".into(),
                ..Default::default()
            },
        );
        assert!(matches!(failed_without_actual, Err(AppError::Validation(_))));

        game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
        let archived_run = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(2),
                build_id: build.id,
                result: "passed".into(),
                executed_at: "2026-11-27T12:00".into(),
                ..Default::default()
            },
        );
        assert!(matches!(archived_run, Err(AppError::Validation(_))));

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn acceptance_gate_requires_mandatory_cases_and_blocks_p0() {
        let db = memdb();
        let project = make_project(&db, "验收门禁项目", "game");
        let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制"))
            .unwrap();
        let draft = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                summary: Some("验收基线".into()),
                author: None,
            },
        )
        .unwrap();
        let approved =
            game_content_design_version_approve_impl(&db, &draft.id).unwrap();
        let build = game_build_save_impl(
            &db,
            None,
            project.id.clone(),
            "Windows".into(),
            Some("unity".into()),
            Some("dev".into()),
            "success".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();

        let overview =
            game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(
            overview.selected_design_version_id.as_deref(),
            Some(approved.id.as_str())
        );
        assert_eq!(
            overview.selected_build_id.as_deref(),
            Some(build.id.as_str())
        );
        let gate = overview.gate.expect("应返回门禁");
        assert_eq!(gate.status, "not_tested");
        assert!(!gate.approvable);
        assert_eq!(gate.summary.mandatory_total, 0);

        let rejected = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: build.id.clone(),
                conclusion: "rejected".into(),
                scope: "对象级验收".into(),
                rationale: "尚无强制用例，先记录拒绝结论".into(),
                decided_by: "制作人".into(),
                decided_at: "2026-11-28T10:00:00+08:00".into(),
            },
        )
        .unwrap();
        assert_eq!(rejected.gate_status, "not_tested");
        assert_eq!(rejected.conclusion, "rejected");

        let premature = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: build.id.clone(),
                conclusion: "approved".into(),
                rationale: "无强制用例也批准".into(),
                decided_by: "制作人".into(),
                ..Default::default()
            },
        );
        assert!(matches!(premature, Err(AppError::Validation(_))));

        let case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(approved.id.clone()),
                title: "闪避取消后摇".into(),
                precondition: "地面且耐力充足".into(),
                steps: "闪避后立即攻击".into(),
                expected: "取消恢复阶段".into(),
                platform: "PC / 手柄".into(),
                mandatory: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        let failed_run = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(1),
                build_id: build.id.clone(),
                result: "failed".into(),
                actual_result: "闪避后仍进入恢复阶段".into(),
                executed_by: "QA 小周".into(),
                executed_at: "2026-11-28T10:10:00+08:00".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(failed_run.result, "failed");
        let gate = game_content_acceptance_overview_impl(
            &db,
            &project.id,
            &object.id,
            None,
            None,
        )
        .unwrap()
        .gate
        .expect("应返回门禁");
        assert_eq!(gate.status, "fail");
        assert!(!gate.approvable);
        assert_eq!(gate.summary.fail, 1);

        let p1 = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                severity: "P1".into(),
                title: "闪避取消手感偏硬".into(),
                detail: "与设计基线存在可感知差异".into(),
                status: "open".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(p1.revision, 1);
        let gate = game_content_acceptance_overview_impl(
            &db,
            &project.id,
            &object.id,
            None,
            None,
        )
        .unwrap()
        .gate
        .expect("应返回门禁");
        assert_eq!(gate.status, "blocked");
        assert_eq!(gate.summary.p1_open, 1);

        let waiver = game_content_acceptance_waiver_create_impl(
            &db,
            GameAcceptanceWaiverInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_type: "test_case".into(),
                target_id: case.id.clone(),
                reason: "首轮失败已知，排期修复前先记录风险".into(),
                approved_by: "制作人".into(),
                expires_at: "2027-01-31T18:00:00+08:00".into(),
            },
        )
        .unwrap();
        assert!(waiver.active);
        let blocker_waiver = game_content_acceptance_waiver_create_impl(
            &db,
            GameAcceptanceWaiverInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_type: "blocker".into(),
                target_id: p1.id.clone(),
                reason: "手感偏差已排期修复，先记录风险".into(),
                approved_by: "制作人".into(),
                expires_at: "2027-01-31T18:00:00+08:00".into(),
            },
        )
        .unwrap();
        assert!(blocker_waiver.active);
        let gate = game_content_acceptance_overview_impl(
            &db,
            &project.id,
            &object.id,
            None,
            None,
        )
        .unwrap()
        .gate
        .expect("应返回门禁");
        assert_eq!(gate.status, "waived");
        assert_eq!(gate.summary.waived, 1);
        assert_eq!(gate.summary.p1_waived, 1);
        assert!(gate.approvable);

        let approved_decision = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: build.id.clone(),
                conclusion: "approved".into(),
                scope: "对象级验收".into(),
                rationale: "强制用例显式豁免，记录风险后批准".into(),
                decided_by: "制作人".into(),
                decided_at: "2026-11-28T10:20:00+08:00".into(),
            },
        )
        .unwrap();
        assert_eq!(approved_decision.gate_status, "waived");
        assert_eq!(approved_decision.gate_summary.waived, 1);
        assert!(approved_decision.snapshot_valid);

        let p0 = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                severity: "P0".into(),
                title: "闪避导致角色穿墙".into(),
                detail: "可在关卡边界复现，属于数据与安全级缺陷".into(),
                status: "open".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let p0_waiver = game_content_acceptance_waiver_create_impl(
            &db,
            GameAcceptanceWaiverInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_type: "blocker".into(),
                target_id: p0.id.clone(),
                reason: "试图豁免 P0".into(),
                approved_by: "制作人".into(),
                expires_at: "2027-01-31T18:00:00+08:00".into(),
            },
        );
        assert!(matches!(p0_waiver, Err(AppError::Validation(_))));

        let gate = game_content_acceptance_overview_impl(
            &db,
            &project.id,
            &object.id,
            None,
            None,
        )
        .unwrap()
        .gate
        .expect("应返回门禁");
        assert_eq!(gate.status, "blocked");
        assert_eq!(gate.summary.p0_open, 1);
        assert!(!gate.approvable);
        let after_p0 = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: build.id.clone(),
                conclusion: "approved".into(),
                rationale: "P0 未解决仍批准".into(),
                decided_by: "制作人".into(),
                ..Default::default()
            },
        );
        assert!(matches!(after_p0, Err(AppError::Validation(_))));

        let decisions =
            game_content_acceptance_overview_impl(&db, &project.id, &object.id, None, None)
                .unwrap()
                .decisions;
        let historical = decisions
            .iter()
            .find(|decision| decision.id == approved_decision.id)
            .expect("历史决定应保留");
        assert_eq!(historical.gate_status, "waived");
        assert_eq!(historical.gate_summary.waived, 1);
        assert_eq!(historical.gate_summary.p0_open, 0);
    }

    #[test]
    fn acceptance_blockers_revision_and_waiver_validation() {
        let db = memdb();
        let project = make_project(&db, "阻断项目", "game");
        let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "受击硬直"))
            .unwrap();
        let blocker = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                severity: "P1".into(),
                title: "受击硬直过长".into(),
                detail: "轻击也进入 1.2 秒硬直".into(),
                status: "open".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let stale_update = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                blocker_id: Some(blocker.id.clone()),
                expected_revision: Some(0),
                severity: "P1".into(),
                title: "受击硬直过长".into(),
                status: "resolved".into(),
                resolution: "已调整为 0.4 秒".into(),
                ..Default::default()
            },
        );
        assert!(matches!(stale_update, Err(AppError::Conflict(_))));

        let no_resolution = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                blocker_id: Some(blocker.id.clone()),
                expected_revision: Some(1),
                severity: "P1".into(),
                title: "受击硬直过长".into(),
                status: "resolved".into(),
                ..Default::default()
            },
        );
        assert!(matches!(no_resolution, Err(AppError::Validation(_))));

        let resolved = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                blocker_id: Some(blocker.id.clone()),
                expected_revision: Some(1),
                severity: "P1".into(),
                title: "受击硬直过长".into(),
                detail: "已调整".into(),
                status: "resolved".into(),
                resolution: "硬直从 1.2 秒缩短到 0.4 秒".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(resolved.status, "resolved");
        assert_eq!(resolved.revision, 2);
        assert!(resolved.resolved_at.is_some());

        let p0 = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                severity: "P0".into(),
                title: "受击状态导致存档损坏".into(),
                status: "open".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let p0_waiver = game_content_acceptance_waiver_create_impl(
            &db,
            GameAcceptanceWaiverInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_type: "blocker".into(),
                target_id: p0.id.clone(),
                reason: "P0 不应允许豁免".into(),
                approved_by: "制作人".into(),
                expires_at: "2027-01-31T18:00:00+08:00".into(),
            },
        );
        assert!(matches!(p0_waiver, Err(AppError::Validation(_))));

        let expired_waiver = game_content_acceptance_waiver_create_impl(
            &db,
            GameAcceptanceWaiverInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_type: "blocker".into(),
                target_id: resolved.id.clone(),
                reason: "过期豁免".into(),
                approved_by: "制作人".into(),
                expires_at: "2026-11-27T18:00:00+08:00".into(),
            },
        );
        assert!(matches!(expired_waiver, Err(AppError::Validation(_))));

        game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
        let archived_blocker = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                severity: "P1".into(),
                title: "归档后写阻断".into(),
                status: "open".into(),
                ..Default::default()
            },
        );
        assert!(matches!(archived_blocker, Err(AppError::Validation(_))));
        let archived_waiver = game_content_acceptance_waiver_create_impl(
            &db,
            GameAcceptanceWaiverInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_type: "blocker".into(),
                target_id: p0.id.clone(),
                reason: "归档后写豁免".into(),
                approved_by: "制作人".into(),
                expires_at: "2027-01-31T18:00:00+08:00".into(),
            },
        );
        assert!(matches!(archived_waiver, Err(AppError::Validation(_))));
    }

    #[test]
    fn release_refs_only_reference_approved_decisions() {
        let db = memdb();
        let project = make_project(&db, "发布项目", "game");
        let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "格挡"))
            .unwrap();
        let draft = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                summary: Some("格挡基线".into()),
                author: None,
            },
        )
        .unwrap();
        let approved =
            game_content_design_version_approve_impl(&db, &draft.id).unwrap();
        let build = game_build_save_impl(
            &db,
            None,
            project.id.clone(),
            "Windows".into(),
            Some("unity".into()),
            Some("dev".into()),
            "success".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(approved.id.clone()),
                title: "格挡成功减免伤害".into(),
                steps: "按住格挡承受一次攻击".into(),
                expected: "伤害按配置减免".into(),
                platform: "PC".into(),
                mandatory: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        let dir = temp_dir("w5b-release");
        let evidence_path = dir.join("格挡证据.png");
        std::fs::write(&evidence_path, b"png").unwrap();
        let evidence = make_asset(&db, &project.id, &evidence_path);
        let passed = game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(1),
                build_id: build.id.clone(),
                result: "passed".into(),
                actual_result: "减免生效".into(),
                evidence_asset_id: Some(evidence.id.clone()),
                executed_by: "QA".into(),
                executed_at: "2026-11-28T11:00:00+08:00".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(passed.result, "passed");
        let gate = game_content_acceptance_overview_impl(
            &db,
            &project.id,
            &object.id,
            None,
            None,
        )
        .unwrap()
        .gate
        .expect("应返回门禁");
        assert_eq!(gate.status, "pass");
        assert!(gate.approvable);

        let decision = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: build.id.clone(),
                conclusion: "approved".into(),
                rationale: "强制用例通过，证据可读".into(),
                decided_by: "制作人".into(),
                decided_at: "2026-11-28T11:10:00+08:00".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let release = game_release_ref_create_impl(
            &db,
            GameReleaseRefInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                decision_id: decision.id.clone(),
                release_name: "2026.11 内部试玩版".into(),
                channel: "steam_playtest".into(),
                url: "https://example.com/build/2026-11".into(),
                note: "首个通过对象级验收的构建".into(),
            },
        )
        .unwrap();
        assert_eq!(release.decision_id, decision.id);

        let rejected = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: build.id.clone(),
                conclusion: "rejected".into(),
                rationale: "发布范围不符合预期".into(),
                decided_by: "制作人".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let rejected_release = game_release_ref_create_impl(
            &db,
            GameReleaseRefInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                decision_id: rejected.id,
                release_name: "不应允许".into(),
                ..Default::default()
            },
        );
        assert!(matches!(rejected_release, Err(AppError::Validation(_))));

        let other_project = make_project(&db, "别的项目", "game");
        let cross_project_release = game_release_ref_create_impl(
            &db,
            GameReleaseRefInput {
                project_id: other_project.id.clone(),
                object_id: object.id.clone(),
                decision_id: decision.id.clone(),
                release_name: "跨项目".into(),
                ..Default::default()
            },
        );
        assert!(cross_project_release.is_err());

        game_content_set_lifecycle_impl(&db, &object.id, true, 1).unwrap();
        let archived_release = game_release_ref_create_impl(
            &db,
            GameReleaseRefInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                decision_id: decision.id,
                release_name: "归档后发布引用".into(),
                ..Default::default()
            },
        );
        assert!(matches!(archived_release, Err(AppError::Validation(_))));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn migration_v114_creates_acceptance_tables_and_backup_roundtrip() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .unwrap();
        assert!(
            version >= 114,
            "迁移链应至少执行到 v114，当前 user_version={version}"
        );
        for table in [
            "game_acceptance_decisions",
            "game_acceptance_blockers",
            "game_acceptance_waivers",
            "game_release_refs",
        ] {
            let exists: bool = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master
                         WHERE type='table' AND name=?1)",
                        params![table],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(exists, "表 {table} 未创建");
            assert!(
                BACKUP_TABLES.iter().any(|rule| rule.table == table),
                "表 {table} 未登记 BACKUP_TABLES"
            );
        }

        let project = make_project(&db, "验收备份项目", "game");
        let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "冲刺"))
            .unwrap();
        let draft = game_content_design_version_create_impl(
            &db,
            GameContentDesignVersionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                summary: Some("冲刺基线".into()),
                author: None,
            },
        )
        .unwrap();
        let approved =
            game_content_design_version_approve_impl(&db, &draft.id).unwrap();
        let blocker = game_content_acceptance_blocker_save_impl(
            &db,
            GameAcceptanceBlockerInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                severity: "P2".into(),
                title: "冲刺残影略糊".into(),
                detail: "P2 不阻断发布".into(),
                status: "open".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let waiver = game_content_acceptance_waiver_create_impl(
            &db,
            GameAcceptanceWaiverInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                target_type: "blocker".into(),
                target_id: blocker.id.clone(),
                reason: "P2 不阻断，但仍登记豁免示例".into(),
                approved_by: "制作人".into(),
                expires_at: "2027-01-31T18:00:00+08:00".into(),
            },
        );
        // P2 不是门禁阻断项，不开放豁免；这里验证 P2 拒绝而不是绕过 P1 规则。
        assert!(matches!(waiver, Err(AppError::Validation(_))));

        let decision = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: String::new(),
                conclusion: "rejected".into(),
                rationale: "无可用构建，先记录拒绝结论".into(),
                decided_by: "制作人".into(),
                ..Default::default()
            },
        );
        assert!(decision.is_err());

        let build = game_build_save_impl(
            &db,
            None,
            project.id.clone(),
            "Windows".into(),
            Some("unity".into()),
            Some("dev".into()),
            "success".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let case = game_content_test_case_save_impl(
            &db,
            GameContentTestCaseInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: Some(approved.id.clone()),
                title: "冲刺无敌帧".into(),
                steps: "冲刺穿过攻击判定".into(),
                expected: "不受伤".into(),
                mandatory: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        let dir = temp_dir("w5b-backup");
        let evidence_path = dir.join("冲刺证据.png");
        std::fs::write(&evidence_path, b"png").unwrap();
        let evidence = make_asset(&db, &project.id, &evidence_path);
        game_content_test_run_create_impl(
            &db,
            GameContentTestRunInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                case_id: case.id.clone(),
                expected_case_revision: Some(1),
                build_id: build.id.clone(),
                result: "passed".into(),
                actual_result: "穿过攻击判定无伤".into(),
                evidence_asset_id: Some(evidence.id),
                executed_by: "QA".into(),
                executed_at: "2026-11-28T12:00:00+08:00".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let decision = game_content_acceptance_decision_create_impl(
            &db,
            GameAcceptanceDecisionInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                design_version_id: approved.id.clone(),
                build_id: build.id.clone(),
                conclusion: "approved".into(),
                rationale: "冲刺强制用例通过".into(),
                decided_by: "制作人".into(),
                decided_at: "2026-11-28T12:10:00+08:00".into(),
                ..Default::default()
            },
        )
        .unwrap();
        game_release_ref_create_impl(
            &db,
            GameReleaseRefInput {
                project_id: project.id.clone(),
                object_id: object.id.clone(),
                decision_id: decision.id.clone(),
                release_name: "冲刺验收构建".into(),
                channel: "internal".into(),
                ..Default::default()
            },
        )
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let dir = temp_dir("w5b-backup-bundle");
            let target = dir.join("backup.json");
            write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
            let read = read_bundle(&target, &dir.join("staging")).unwrap();
            let dst = memdb();
            let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
            import_parsed_with(
                &dst,
                parsed,
                &ImportOptions {
                    allow_extended: true,
                    commit_marker: None,
                },
            )
            .unwrap();
            let imported =
                game_content_acceptance_overview_impl(&dst, &project.id, &object.id, None, None)
                    .unwrap();
            assert_eq!(imported.decisions.len(), 1, "{kind:?} 验收决定丢失");
            assert_eq!(imported.blockers.len(), 1, "{kind:?} 阻断项丢失");
            assert_eq!(imported.release_refs.len(), 1, "{kind:?} 发布引用丢失");
            let violations: i64 = dst
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT COUNT(*) FROM pragma_foreign_key_check",
                        [],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert_eq!(violations, 0, "{kind:?} 恢复后外键存在违例");
            std::fs::remove_dir_all(dir).ok();
        }
        std::fs::remove_dir_all(dir).ok();
    }
}
