//! 桌面侧发布范围和可信测试入口。业务校验保留在各领域服务中。

use std::sync::Arc;

use tauri::State;

use crate::commands::game_content::{
    game_content_test_case_automation_set_impl, game_content_test_run_import_in_conn,
    game_test_execution_list_in_conn, game_test_execution_request_in_conn,
    game_test_execution_run_impl, game_test_fact_list_impl, prepare_artifact_evidence,
    recheck_artifact_evidence, ArtifactCheckScope, GameArtifactCheck, GameContentTestCase,
    GameContentTestRun, GameTestCaseAutomationInput, GameTestExecution, GameTestExecutionInput,
    GameTestFactList, GameTestRunImportInput,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{
    game_release_scope_check_in_conn, game_release_scope_get_in_conn,
    game_release_scope_list_in_conn, game_release_scope_save_impl, GameReleaseScope,
    GameReleaseScopeGateSnapshot, GameReleaseScopeSaveInput,
};

#[tauri::command]
pub(crate) fn game_release_scope_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Vec<GameReleaseScope>> {
    db.with_read(|conn| game_release_scope_list_in_conn(conn, &project_id))
}

#[tauri::command]
pub(crate) fn game_release_scope_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scope_id: String,
    revision: Option<i64>,
) -> AppResult<GameReleaseScope> {
    db.with_read(|conn| game_release_scope_get_in_conn(conn, &project_id, &scope_id, revision))
}

#[tauri::command]
pub(crate) async fn game_release_scope_save(
    db: State<'_, Arc<Db>>,
    input: GameReleaseScopeSaveInput,
) -> AppResult<GameReleaseScope> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || game_release_scope_save_impl(&db, input))
        .await
        .map_err(|error| AppError::Unavailable(format!("保存发行范围失败：{error}")))?
}

#[tauri::command]
pub(crate) async fn game_release_scope_check(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scope_id: String,
    revision: i64,
) -> AppResult<GameReleaseScopeGateSnapshot> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let scope = db.with_read(|conn| {
            game_release_scope_get_in_conn(conn, &project_id, &scope_id, Some(revision))
        })?;
        let _proof = prepare_artifact_evidence(
            &db,
            &project_id,
            ArtifactCheckScope::Build(&scope.build_id),
            false,
        )?;
        db.with_read(|conn| {
            game_release_scope_check_in_conn(
                conn,
                &project_id,
                &scope_id,
                revision,
                &crate::agents::now_iso(),
            )
        })
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("读取发行范围失败：{error}")))?
}

#[tauri::command]
pub(crate) async fn game_test_fact_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameTestFactList> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        game_test_fact_list_impl(&db, &project_id, limit, offset)
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("读取测试事实失败：{error}")))?
}

#[tauri::command]
pub(crate) async fn game_test_artifact_recheck(
    db: State<'_, Arc<Db>>,
    project_id: String,
    run_id: String,
) -> AppResult<GameArtifactCheck> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        recheck_artifact_evidence(&db, &project_id, &run_id)
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("复核构建产物失败：{error}")))?
}

#[tauri::command]
pub(crate) fn game_test_run_import(
    db: State<'_, Arc<Db>>,
    input: GameTestRunImportInput,
) -> AppResult<GameContentTestRun> {
    db.with_transaction(|conn| game_content_test_run_import_in_conn(conn, input))
}

#[tauri::command]
pub(crate) fn game_test_case_automation_set(
    db: State<'_, Arc<Db>>,
    input: GameTestCaseAutomationInput,
) -> AppResult<GameContentTestCase> {
    game_content_test_case_automation_set_impl(&db, &input)
}

#[tauri::command]
pub(crate) fn game_test_execution_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: Option<String>,
) -> AppResult<Vec<GameTestExecution>> {
    db.with_read(|conn| game_test_execution_list_in_conn(conn, &project_id, object_id.as_deref()))
}

#[tauri::command]
pub(crate) fn game_test_execution_request(
    db: State<'_, Arc<Db>>,
    input: GameTestExecutionInput,
) -> AppResult<GameTestExecution> {
    db.with_transaction(|conn| game_test_execution_request_in_conn(conn, input, "local"))
}

#[tauri::command]
pub(crate) async fn game_test_execution_run(
    db: State<'_, Arc<Db>>,
    project_id: String,
    request_id: String,
) -> AppResult<GameTestExecution> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        game_test_execution_run_impl(&db, &project_id, &request_id)
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("无法完成本机构建产物校验：{error}")))?
}

#[cfg(test)]
mod tests;
