//! W6：游戏对象的 Agent 交接包、成果回执与独立核验。
//!
//! 边界（docs/game-workspace/26、18 §11、05 §8）：
//! - 游戏领域只承载对象上下文、交接约束与成果语义，不新建 Agent 运行平台；
//! - 交接包固化对象 revision、已批准设计版本、任务、授权工程引用与上下文快照；
//! - Agent 自述永远是 `reported`，人工/后续可信执行器的独立核验才形成 verified；
//! - 回执只追加；核验只追加且同一回执只能核验一次；拒绝后必须由新回执返工；
//! - 对象或设计版本变化后，旧交接不得继续回执/核验，必须重新装配。
//!
//! 本模块不执行任意命令、不打开文件、不调用引擎；`game_assets` 仍只保存登记引用。

mod delivery;
mod model;
mod pack;
mod store;

use crate::db::Db;
use crate::error::AppResult;

pub use model::{
    GameDeliveryCreateInput, GameDeliveryReport, GameDeliveryVerification,
    GameDeliveryVerifyInput, GameHandoff, GameHandoffAuthorizedRef, GameHandoffCancelInput,
    GameHandoffCreateInput, GameHandoffOverview,
};
pub use store::{get_delivery_report_in_conn, get_handoff_context_in_conn};

pub use delivery::{
    create_delivery_in_conn, game_content_delivery_create_impl,
    game_content_delivery_verify_impl,
};
pub use pack::{
    game_content_handoff_cancel_impl, game_content_handoff_create_impl,
    game_content_handoff_overview_impl,
};

pub const MIGRATION_115: (i64, &'static str) = (
    115,
    r#"
CREATE TABLE game_handoffs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  object_revision INTEGER NOT NULL CHECK (object_revision >= 1),
  design_version_id TEXT,
  task_item_id TEXT,
  target_agent_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ready'
    CHECK (status IN ('ready','delivered','verified','rejected','cancelled')),
  summary TEXT NOT NULL,
  goals_json TEXT NOT NULL,
  non_goals_json TEXT NOT NULL,
  allowed_scope_json TEXT NOT NULL,
  authorized_ref_ids_json TEXT NOT NULL,
  acceptance_criteria_json TEXT NOT NULL,
  forbidden_actions_json TEXT NOT NULL,
  context_budget INTEGER NOT NULL DEFAULT 8000
    CHECK (context_budget BETWEEN 1000 AND 30000),
  context_snapshot_json TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'local',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  cancelled_at TEXT,
  cancel_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id),
  UNIQUE (project_id, request_id)
);
CREATE INDEX idx_gc_handoffs_object
  ON game_handoffs(project_id, object_id, created_at DESC, id DESC);

CREATE TABLE game_delivery_reports (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  handoff_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  base_object_revision INTEGER NOT NULL CHECK (base_object_revision >= 1),
  design_version_id TEXT,
  result TEXT NOT NULL
    CHECK (result IN ('completed','partial','blocked','failed')),
  summary TEXT NOT NULL,
  completed_items_json TEXT NOT NULL,
  changed_files_json TEXT NOT NULL,
  commit_refs_json TEXT NOT NULL,
  test_commands_json TEXT NOT NULL,
  test_results_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  unverified_scope TEXT NOT NULL DEFAULT '',
  deviations TEXT NOT NULL DEFAULT '',
  risks TEXT NOT NULL DEFAULT '',
  rollback_plan TEXT NOT NULL DEFAULT '',
  submitted_by TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'reported'
    CHECK (source IN ('reported','observed')),
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (handoff_id, project_id)
    REFERENCES game_handoffs(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE (id, project_id),
  UNIQUE (handoff_id, request_id)
);
CREATE INDEX idx_gc_delivery_reports_handoff
  ON game_delivery_reports(project_id, handoff_id, created_at DESC, id DESC);

CREATE TABLE game_delivery_verifications (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  report_id TEXT NOT NULL,
  handoff_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('verified','rejected')),
  note TEXT NOT NULL,
  verified_by TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (report_id, project_id)
    REFERENCES game_delivery_reports(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (handoff_id, project_id)
    REFERENCES game_handoffs(id, project_id) ON DELETE CASCADE,
  UNIQUE (report_id, project_id),
  UNIQUE (project_id, request_id)
);
CREATE INDEX idx_gc_delivery_verifications_handoff
  ON game_delivery_verifications(project_id, handoff_id, created_at DESC, id DESC);
"#,
);

#[tauri::command]
pub fn game_content_handoff_overview(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameHandoffOverview> {
    game_content_handoff_overview_impl(&db, &project_id, &object_id, limit, offset)
}

#[tauri::command]
pub fn game_content_handoff_create(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameHandoffCreateInput,
) -> AppResult<GameHandoff> {
    game_content_handoff_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_handoff_cancel(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameHandoffCancelInput,
) -> AppResult<GameHandoff> {
    game_content_handoff_cancel_impl(&db, input)
}

#[tauri::command]
pub fn game_content_delivery_create(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameDeliveryCreateInput,
) -> AppResult<GameDeliveryReport> {
    game_content_delivery_create_impl(&db, input)
}

#[tauri::command]
pub fn game_content_delivery_verify(
    db: tauri::State<'_, std::sync::Arc<Db>>,
    input: GameDeliveryVerifyInput,
) -> AppResult<GameDeliveryVerification> {
    game_content_delivery_verify_impl(&db, input)
}


#[cfg(test)]
mod tests;
