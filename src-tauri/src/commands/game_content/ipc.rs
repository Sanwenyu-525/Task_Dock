//! 游戏内容 Tauri 命令入口；命令名称和参数保持不变。

use crate::db::Db;
use crate::error::{AppError, AppResult};
use std::sync::Arc;
use tauri::{AppHandle, State};

use super::acceptance_decisions::{
    game_content_acceptance_decision_create_impl, game_content_acceptance_overview_impl,
    game_release_ref_create_impl,
};
use super::acceptance_types::{
    GameAcceptanceBlocker, GameAcceptanceBlockerInput, GameAcceptanceDecision,
    GameAcceptanceDecisionInput, GameAcceptanceOverview, GameAcceptanceWaiverInput,
    GameAcceptanceWaiverRecord, GameReleaseRef, GameReleaseRefInput,
};
use super::acceptance_updates::{
    game_content_acceptance_blocker_save_impl, game_content_acceptance_waiver_create_impl,
};
use super::design_restore::{
    game_content_design_version_compare_impl, game_content_design_version_restore_impl,
};
use super::design_types::{
    GameContentDesignCompare, GameContentDesignRestoreInput, GameContentDesignRestoreResult,
    GameContentDesignVersion, GameContentDesignVersionInput, GameContentDesignVersionList,
    GameContentImpact,
};
use super::design_versions::{
    game_content_design_version_approve_impl, game_content_design_version_create_impl,
    game_content_design_version_list_impl,
};
use super::impact::game_content_impact_analysis_impl;
use super::implementation::{
    game_content_implementation_create_impl, game_content_implementation_delete_impl,
    game_content_implementation_list_impl, game_content_implementation_resolve_impl,
};
use super::link_types::{
    GameContentImplementationInput, GameContentImplementationList,
    GameContentImplementationOpenResult, GameContentImplementationRef, GameContentLink,
    GameContentLinkInput, GameContentLinkList,
};
use super::links::{
    game_content_link_create_impl, game_content_link_delete_impl, game_content_link_list_impl,
};
use super::object_queries::{game_content_get_impl, game_content_list_impl};
use super::object_save::{game_content_save_impl, game_content_set_lifecycle_impl};
use super::object_types::{
    GameContentDetail, GameContentEdge, GameContentList, GameContentObject,
    GameContentRelationInput, GameContentSaveInput,
};
use super::playtest_observations::{
    game_content_playtest_observation_create_impl, game_content_playtest_observation_status_impl,
};
use super::playtest_queries::game_content_playtest_session_list_impl;
use super::playtest_sessions::game_content_playtest_session_create_impl;
use super::playtest_types::{
    GamePlaytestObservation, GamePlaytestObservationCreateInput,
    GamePlaytestObservationStatusInput, GamePlaytestSession, GamePlaytestSessionCreateInput,
    GamePlaytestSessionList,
};
use super::relations::{
    game_content_relation_create_impl, game_content_relation_delete_impl,
    game_content_relation_list_impl,
};
use super::test_cases::{game_content_test_case_list_impl, game_content_test_case_save_impl};
use super::test_runs::{game_content_test_run_create_impl, game_content_test_run_list_impl};
use super::test_types::{
    GameContentTestCase, GameContentTestCaseInput, GameContentTestCaseList, GameContentTestRun,
    GameContentTestRunInput, GameContentTestRunList,
};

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
pub async fn game_content_test_run_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestRunList> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        game_content_test_run_list_impl(&db, &project_id, &object_id, limit, offset)
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("读取对象测试运行失败：{error}")))?
}

#[tauri::command]
pub fn game_content_test_run_create(
    db: State<'_, Arc<Db>>,
    input: GameContentTestRunInput,
) -> AppResult<GameContentTestRun> {
    game_content_test_run_create_impl(&db, input)
}

#[tauri::command]
pub async fn game_content_acceptance_overview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    object_id: String,
    design_version_id: Option<String>,
    build_id: Option<String>,
) -> AppResult<GameAcceptanceOverview> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        game_content_acceptance_overview_impl(
            &db,
            &project_id,
            &object_id,
            design_version_id,
            build_id,
        )
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("读取对象验收失败：{error}")))?
}

#[tauri::command]
pub async fn game_content_acceptance_decision_create(
    db: State<'_, Arc<Db>>,
    input: GameAcceptanceDecisionInput,
) -> AppResult<GameAcceptanceDecision> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        game_content_acceptance_decision_create_impl(&db, input)
    })
    .await
    .map_err(|error| AppError::Unavailable(format!("保存验收决定失败：{error}")))?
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
pub async fn game_release_ref_create(
    db: State<'_, Arc<Db>>,
    input: GameReleaseRefInput,
) -> AppResult<GameReleaseRef> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || game_release_ref_create_impl(&db, input))
        .await
        .map_err(|error| AppError::Unavailable(format!("保存对象发行引用失败：{error}")))?
}
