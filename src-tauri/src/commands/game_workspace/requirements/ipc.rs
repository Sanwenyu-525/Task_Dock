use std::sync::Arc;
use tauri::State;

use super::*;

#[tauri::command(async)]
pub fn game_requirement_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameRequirementList> {
    game_requirement_list_impl(&db, &project_id, limit, offset)
}

#[tauri::command(async)]
pub fn game_requirement_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
) -> AppResult<GameRequirementDetail> {
    game_requirement_get_impl(&db, &project_id, &id)
}

#[tauri::command(async)]
pub fn game_requirement_create(
    db: State<'_, Arc<Db>>,
    input: GameRequirementInput,
) -> AppResult<GameRequirementDetail> {
    game_requirement_create_impl(&db, input)
}

#[tauri::command(async)]
pub fn game_requirement_update(
    db: State<'_, Arc<Db>>,
    input: GameRequirementUpdateInput,
) -> AppResult<GameRequirementDetail> {
    game_requirement_update_impl(&db, input)
}

#[tauri::command(async)]
pub fn game_requirement_link(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    kind: GameRequirementLinkKind,
    target_id: String,
) -> AppResult<GameRequirementDetail> {
    game_requirement_link_impl(&db, &project_id, &id, kind, &target_id)
}

#[tauri::command(async)]
pub fn game_requirement_unlink(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    kind: GameRequirementLinkKind,
    target_id: String,
) -> AppResult<GameRequirementDetail> {
    game_requirement_unlink_impl(&db, &project_id, &id, kind, &target_id)
}

#[tauri::command(async)]
pub fn game_requirement_targets(
    db: State<'_, Arc<Db>>,
    project_id: String,
    kind: GameRequirementLinkKind,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameRequirementTargets> {
    game_requirement_targets_impl(&db, &project_id, kind, limit, offset)
}
