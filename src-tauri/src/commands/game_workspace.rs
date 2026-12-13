//! 游戏工作空间专业后端（G1，2026-11-16）：引擎识别 / 资源关联 / 构建与测试记录。
//!
//! ## 归属
//! 本文件由**游戏线**独占编写；`commands/mod.rs`、`db/mod.rs`、`lib.rs`、`backup.rs`
//! 由集成负责人维护，本文件不得修改它们。
//!
//! ## 约定
//! - 命令命名前缀 `game_`，形参见 `project_workspace.rs`：`*_impl(db, ...)` + 薄 `#[tauri::command]`。
//! - 所有写入门禁：`kind = game` 且 `status = active`；读取允许归档（只读）。
//! - 项目识别必须基于真实文件特征（`ProjectSettings/ProjectVersion.txt`、`*.uproject`、
//!   `project.godot` 等），识别失败返回「未知」，**禁止按目录名猜测**；手动指定由用户显式
//!   写入事实表，记录证据路径与识别方式 `auto` / `manual`。
//! - **不得执行任意外部命令**：本轮只做构建/测试记录登记，不调用 Unity/Unreal/Godot
//!   可执行文件，不渲染「自动构建」假入口。
//! - 外部源文件安全：只存路径 + 元数据；删除关联不删除、移动、重命名用户原文件。

pub(crate) use std::path::{Path, PathBuf};
pub(crate) use std::sync::Arc;

pub(crate) use rusqlite::{params, Connection, OptionalExtension};
pub(crate) use serde::Serialize;
pub(crate) use tauri::State;

pub(crate) use crate::agents::now_iso;
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};
pub(crate) use crate::file_workspace::normalize_lexical;

/// v60：引擎识别事实 / 游戏资源 / 构建记录 / 测试记录（游戏 G1）。
///
/// 四张表均带 `project_id` 并 `REFERENCES workspace_projects(id) ON DELETE CASCADE`；
/// `item_id` / `build_id` 为弱引用（不建外键）：目标事项/构建被删除后保留原 ID，
/// 读侧如实标注失效，不级联删除资源与记录。
pub const MIGRATION_60: (i64, &'static str) = (
    60,
    r#"
-- v60（游戏 G1）：引擎识别事实 / 游戏资源 / 构建记录 / 测试记录。
-- 关系：workspace_projects 删除级联四张表；事项与构建为弱引用，不建外键。
CREATE TABLE game_project_facts (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  engine TEXT NOT NULL DEFAULT 'unknown'
    CHECK (engine IN ('unity','unreal','godot','custom','unknown')),
  detection_method TEXT NOT NULL DEFAULT 'unknown'
    CHECK (detection_method IN ('auto','manual','unknown')),
  engine_version TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id)
);
CREATE INDEX idx_game_facts_project ON game_project_facts(project_id);

CREATE TABLE game_assets (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL
    CHECK (kind IN ('image','model','audio','animation','scene','config','other')),
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  relative_path TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT 'inside' CHECK (location IN ('inside','outside')),
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  modified_at TEXT NOT NULL DEFAULT '',
  item_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_game_assets_project ON game_assets(project_id, kind, created_at);
CREATE INDEX idx_game_assets_item ON game_assets(item_id);

CREATE TABLE game_builds (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  target TEXT NOT NULL,
  engine TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL
    CHECK (status IN ('planned','success','failed','canceled','unknown')),
  built_at TEXT NOT NULL,
  log_path TEXT NOT NULL DEFAULT '',
  log_summary TEXT NOT NULL DEFAULT '',
  artifact_path TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','imported')),
  item_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_game_builds_project ON game_builds(project_id, built_at DESC);
CREATE INDEX idx_game_builds_item ON game_builds(item_id);

CREATE TABLE game_tests (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  build_id TEXT,
  title TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL
    CHECK (result IN ('passed','failed','blocked','skipped','unknown')),
  tested_at TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  defect_count INTEGER NOT NULL DEFAULT 0 CHECK (defect_count >= 0),
  item_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_game_tests_project ON game_tests(project_id, tested_at DESC);
CREATE INDEX idx_game_tests_build ON game_tests(build_id);
CREATE INDEX idx_game_tests_item ON game_tests(item_id);
"#,
);

// ── 枚举与上限 ─────────────────────────────────────────────────────────

pub(crate) const ENGINES: &[&str] = &["unity", "unreal", "godot", "custom", "unknown"];
pub(crate) const DETECTION_METHODS: &[&str] = &["auto", "manual", "unknown"];
pub(crate) const ASSET_KINDS: &[&str] = &[
    "image",
    "model",
    "audio",
    "animation",
    "scene",
    "config",
    "other",
];
pub(crate) const BUILD_STATUSES: &[&str] = &["planned", "success", "failed", "canceled", "unknown"];
pub(crate) const TEST_RESULTS: &[&str] = &["passed", "failed", "blocked", "skipped", "unknown"];

pub(crate) const MAX_NAME_CHARS: usize = 240;
pub(crate) const MAX_NOTE_CHARS: usize = 2000;
pub(crate) const MAX_PATH_CHARS: usize = 4096;
pub(crate) const MAX_TEXT_CHARS: usize = 500;
pub(crate) const MAX_EVIDENCE_CHARS: usize = 1000;
pub(crate) const MAX_LIST_ROWS: i64 = 500;

mod types;
pub use types::*;
mod asset_paths;
mod assets;
mod builds;
mod facts;
mod lifecycle;
pub(crate) mod quality_ipc;
mod records;
mod release_scope;
pub(crate) mod requirements;
mod validation;

pub use asset_paths::game_asset_relocate_impl;
pub(crate) use asset_paths::resolve_asset_path;
pub use assets::{game_asset_delete_impl, game_asset_list_impl, game_asset_save_impl};
pub(crate) use assets::{
    game_asset_get_in_conn, game_asset_list_page_in_conn, game_asset_save_in_conn,
    game_asset_updated_at_in_conn, validate_game_asset_relative_path, GameAssetPathPolicy,
};
pub use builds::{game_build_delete_impl, game_build_list_impl, game_build_save_impl};
pub(crate) use builds::{
    game_build_get_in_conn, game_build_list_page_in_conn, game_build_save_in_conn,
};
pub(crate) use facts::{
    fact_get_impl, game_facts_updated_at_in_conn, game_project_facts_get_in_conn,
    game_project_facts_save_in_conn,
};
pub use facts::{
    game_project_detect_impl, game_project_facts_get_impl, game_project_facts_save_impl,
};
pub(crate) use lifecycle::{
    game_lifecycle_apply_in_conn, game_lifecycle_get_in_conn, game_lifecycle_history_in_conn,
    GameLifecycleAction, GameLifecycleEvidenceKind, GameLifecycleHistoryPage,
    GameLifecycleReviewDecision, GameLifecycleState,
};
#[cfg(test)]
pub(crate) use lifecycle::GameLifecycleStage;
pub(crate) use release_scope::{
    game_release_scope_check_in_conn, game_release_scope_get_in_conn,
    game_release_scope_list_in_conn, game_release_scope_save_in_conn, GameReleaseScopeGateSnapshot,
};
pub use release_scope::{GameReleaseScope, GameReleaseScopeItem, GameReleaseScopeItemInput, GameReleaseScopeSaveInput};
pub use records::{
    game_overview_stats_impl, game_test_delete_impl, game_test_list_impl, game_test_save_impl,
};
pub(crate) use records::{
    game_test_get_in_conn, game_test_list_page_in_conn, game_test_save_in_conn,
};
pub(crate) use validation::*;
pub use requirements::*;

pub fn game_release_scope_save_impl(
    db: &Db,
    input: GameReleaseScopeSaveInput,
) -> AppResult<GameReleaseScope> {
    let _evidence = crate::commands::game_content::prepare_artifact_evidence(
        db, &input.project_id, crate::commands::game_content::ArtifactCheckScope::Build(&input.build_id), false,
    )?;
    db.with_transaction(|conn| game_release_scope_save_in_conn(conn, input, "desktop"))
}

#[cfg(test)]
mod tests;
// ── 薄 Tauri 命令（注册进 lib.rs 由集成负责人完成）─────────────────────

#[tauri::command]
pub fn game_project_detect(db: State<'_, Arc<Db>>, project_id: String) -> AppResult<GameDetection> {
    game_project_detect_impl(&db, &project_id)
}

#[tauri::command]
pub fn game_project_facts_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<GameFactGot> {
    game_project_facts_get_impl(&db, &project_id)
}

#[tauri::command]
pub fn game_project_facts_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    engine: String,
    detection_method: String,
    evidence: Option<String>,
    engine_version: Option<String>,
) -> AppResult<GameFactSaved> {
    Ok(GameFactSaved {
        facts: game_project_facts_save_impl(
            &db,
            project_id,
            engine,
            detection_method,
            evidence,
            engine_version,
        )?,
    })
}

#[tauri::command]
pub async fn game_asset_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<GameAssetList> {
    let db = db.inner().clone();
    let assets =
        tauri::async_runtime::spawn_blocking(move || game_asset_list_impl(&db, &project_id))
            .await
            .map_err(std::io::Error::other)??;
    Ok(GameAssetList { assets })
}

#[tauri::command]
pub fn game_asset_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    path: Option<String>,
    item_id: Option<String>,
    note: Option<String>,
    expected_updated_at: Option<String>,
) -> AppResult<GameAssetSaved> {
    if id.is_none() && path.is_none() {
        return Err(AppError::Validation("新建资源必须提供资源路径".into()));
    }
    let expected_updated_at = match (&id, expected_updated_at) {
        (Some(id), Some(expected)) if !id.trim().is_empty() => {
            Some(validate_text(&expected, "资源版本", 80, false)?)
        }
        (None, None) => None,
        (Some(_), None) => return Err(AppError::Validation("更新资源必须提供资源版本".into())),
        _ => return Err(AppError::Validation("新建资源不能指定旧资源版本".into())),
    };
    Ok(GameAssetSaved {
        asset: assets::game_asset_save_with_token_impl(
            &db, id, project_id, kind, name, path, item_id, note, expected_updated_at,
        )?,
    })
}

#[tauri::command]
pub fn game_asset_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<GameOk> {
    game_asset_delete_impl(&db, &id)?;
    Ok(GameOk { ok: true })
}

#[tauri::command]
pub async fn game_asset_relocate(
    db: State<'_, Arc<Db>>,
    project_id: String,
    asset_id: String,
    path: String,
    expected_updated_at: String,
) -> AppResult<GameAssetSaved> {
    let db = db.inner().clone();
    let asset = tauri::async_runtime::spawn_blocking(move || {
        game_asset_relocate_impl(&db, project_id, asset_id, path, expected_updated_at)
    })
    .await
    .map_err(std::io::Error::other)??;
    Ok(GameAssetSaved { asset })
}

#[tauri::command]
pub fn game_build_list(db: State<'_, Arc<Db>>, project_id: String) -> AppResult<GameBuildList> {
    Ok(GameBuildList {
        builds: game_build_list_impl(&db, &project_id)?,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn game_build_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    target: String,
    engine: Option<String>,
    config: Option<String>,
    status: String,
    built_at: Option<String>,
    log_path: Option<String>,
    log_summary: Option<String>,
    artifact_path: Option<String>,
    item_id: Option<String>,
    note: Option<String>,
) -> AppResult<GameBuildSaved> {
    Ok(GameBuildSaved {
        build: game_build_save_impl(
            &db,
            id,
            project_id,
            target,
            engine,
            config,
            status,
            built_at,
            log_path,
            log_summary,
            artifact_path,
            item_id,
            note,
        )?,
    })
}

#[tauri::command]
pub fn game_build_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<GameOk> {
    game_build_delete_impl(&db, &id)?;
    Ok(GameOk { ok: true })
}

#[tauri::command]
pub fn game_test_list(db: State<'_, Arc<Db>>, project_id: String) -> AppResult<GameTestList> {
    Ok(GameTestList {
        tests: game_test_list_impl(&db, &project_id)?,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn game_test_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    build_id: Option<String>,
    title: String,
    scope: Option<String>,
    result: String,
    tested_at: Option<String>,
    summary: Option<String>,
    defect_count: Option<i64>,
    item_id: Option<String>,
    note: Option<String>,
) -> AppResult<GameTestSaved> {
    Ok(GameTestSaved {
        test: game_test_save_impl(
            &db,
            id,
            project_id,
            build_id,
            title,
            scope,
            result,
            tested_at,
            summary,
            defect_count,
            item_id,
            note,
        )?,
    })
}

#[tauri::command]
pub fn game_test_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<GameOk> {
    game_test_delete_impl(&db, &id)?;
    Ok(GameOk { ok: true })
}

/// 游戏项目概览统计（项目中枢专业摘要；只读，不触发构建/探测/文件扫描）。
#[tauri::command]
pub fn game_overview_stats(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<GameOverviewStats> {
    game_overview_stats_impl(&db, &project_id)
}

#[tauri::command]
pub(crate) async fn game_lifecycle_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<GameLifecycleState> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || lifecycle::get(&db, &project_id))
        .await
        .map_err(|err| AppError::Unavailable(format!("读取游戏生命周期失败：{err}")))?
}

#[tauri::command]
pub(crate) async fn game_lifecycle_apply(
    db: State<'_, Arc<Db>>,
    project_id: String,
    expected_revision: i64,
    action: GameLifecycleAction,
    scope_expectation: Option<ReleaseScopeExpectation>,
) -> AppResult<GameLifecycleState> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(expectation) = scope_expectation else {
            return lifecycle::apply(&db, &project_id, expected_revision, action);
        };
        let _incoming = match &action {
            GameLifecycleAction::RecordEvidence { kind: GameLifecycleEvidenceKind::ReleasePlan, reference_id: Some(id), .. } =>
                Some(crate::commands::game_content::prepare_artifact_evidence(
                    &db, &project_id, crate::commands::game_content::ArtifactCheckScope::Build(id), false)?),
            _ => None,
        };
        let _evidence = crate::commands::game_content::prepare_artifact_evidence(
            &db, &project_id, crate::commands::game_content::ArtifactCheckScope::Lifecycle,
            lifecycle::requires_fresh_evidence(&action),
        )?;
        db.with_transaction(|conn| {
            let GameLifecycleAction::RecordEvidence {
                kind: GameLifecycleEvidenceKind::ReleasePlan,
                version: Some(version),
                reference_id: Some(build_id),
                ..
            } = &action else {
                return Err(AppError::Validation("范围修订只能用于发布计划".into()));
            };
            let scope = game_release_scope_get_in_conn(conn, &project_id, &expectation.scope_id, None)?;
            let iteration: i64 = conn.query_row(
                "SELECT COALESCE((SELECT iteration FROM game_lifecycle_activity
                 WHERE project_id = ?1 ORDER BY revision DESC LIMIT 1), 1)",
                [&project_id], |row| row.get(0),
            )?;
            if scope.revision != expectation.scope_revision || scope.iteration != iteration
                || scope.release_version != version.trim() || scope.build_id != build_id.trim() {
                return Err(AppError::Conflict("发布范围已变化，请重新选择发行版本与构建".into()));
            }
            game_lifecycle_apply_in_conn(conn, &project_id, expected_revision, action, "desktop")
        })
    })
    .await
    .map_err(|err| AppError::Unavailable(format!("更新游戏生命周期失败：{err}")))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReleaseScopeExpectation {
    scope_id: String,
    scope_revision: i64,
}

#[tauri::command]
pub(crate) async fn game_lifecycle_history(
    db: State<'_, Arc<Db>>,
    project_id: String,
    before_revision: Option<i64>,
) -> AppResult<GameLifecycleHistoryPage> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        db.with_read(|conn| game_lifecycle_history_in_conn(conn, &project_id, before_revision))
    })
    .await
    .map_err(|err| AppError::Unavailable(format!("读取游戏生命周期历史失败：{err}")))?
}
