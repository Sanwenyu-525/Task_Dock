//! 游戏内容回归测试的共用内存数据库及造数工具。
use super::*;
use crate::agents::now_iso;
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
use crate::db::Db;
use crate::error::AppError;
use rusqlite::params;

pub(super) fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

pub(super) fn make_project(db: &Db, name: &str, kind: &str) -> WorkspaceProject {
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

pub(super) fn save_input(project_id: &str, object_type: &str, name: &str) -> GameContentSaveInput {
    GameContentSaveInput {
        project_id: project_id.to_string(),
        object_type: object_type.to_string(),
        name: name.to_string(),
        ..Default::default()
    }
}

pub(super) fn parameter_input(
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

pub(super) fn relation_input(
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

pub(super) fn link_input(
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

pub(super) fn make_item(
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

pub(super) fn make_asset(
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

pub(super) fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("td-game-w1-{}-{}", tag, uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

mod acceptance_gate;
mod acceptance_records;
mod backup;
mod characters;
mod design;
mod implementation;
mod links;
mod migrations;
mod object_testing;
mod objects;
mod playtest_observations;
mod playtest_sessions;
