//! 快速笔记命令层：列表 / 详情 / 新建 / 更新 / 删除 / 置顶收藏 / 关联 / 搜索 /
//! 模板 / 收集箱转笔记。
//!
//! 所有业务校验在 `notes::store` 内完成；命令层只做参数归一与状态注入。

use std::sync::Arc;

use tauri::State;

use crate::db::Db;
use crate::error::AppResult;
use crate::notes::store::{
    self, AppendCapturesResult, ConvertResult, CreateNoteInput, ListFilter, Note,
    NoteCaptureSource, NoteCategory, NoteShelfLinkView, NoteSummary, NoteTagCount, NoteTemplate,
    UpdateNoteInput,
};

#[tauri::command]
pub fn notes_list(
    db: State<'_, Arc<Db>>,
    query: Option<String>,
    pinned_only: Option<bool>,
    favorite_only: Option<bool>,
    task_id: Option<String>,
    workspace_id: Option<String>,
    category_id: Option<String>,
    tag: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<Vec<NoteSummary>> {
    let filter = ListFilter {
        query,
        pinned_only: pinned_only.unwrap_or(false),
        favorite_only: favorite_only.unwrap_or(false),
        task_id,
        workspace_id,
        category_id,
        tag,
        limit,
        offset,
    };
    store::list(&db, &filter)
}

#[tauri::command]
pub fn notes_count(
    db: State<'_, Arc<Db>>,
    query: Option<String>,
    pinned_only: Option<bool>,
    favorite_only: Option<bool>,
    task_id: Option<String>,
    workspace_id: Option<String>,
    category_id: Option<String>,
    tag: Option<String>,
) -> AppResult<u32> {
    let filter = ListFilter {
        query,
        pinned_only: pinned_only.unwrap_or(false),
        favorite_only: favorite_only.unwrap_or(false),
        task_id,
        workspace_id,
        category_id,
        tag,
        limit: None,
        offset: None,
    };
    store::count(&db, &filter)
}

#[tauri::command]
pub fn notes_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<Note> {
    store::get(&db, &id)
}

#[tauri::command]
pub fn notes_create(db: State<'_, Arc<Db>>, input: CreateNoteInput) -> AppResult<Note> {
    store::create(&db, input)
}

#[tauri::command]
pub fn notes_update(db: State<'_, Arc<Db>>, id: String, input: UpdateNoteInput) -> AppResult<Note> {
    store::update(&db, &id, input)
}

#[tauri::command]
pub fn notes_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<bool> {
    store::delete(&db, &id)
}

#[tauri::command]
pub fn notes_set_flags(
    db: State<'_, Arc<Db>>,
    id: String,
    pinned: Option<bool>,
    favorite: Option<bool>,
) -> AppResult<Note> {
    store::set_flags(&db, &id, pinned, favorite)
}

#[tauri::command]
pub fn notes_set_task(
    db: State<'_, Arc<Db>>,
    id: String,
    task_id: Option<String>,
) -> AppResult<Note> {
    store::set_task_link(&db, &id, task_id)
}

#[tauri::command]
pub fn notes_set_workspace(
    db: State<'_, Arc<Db>>,
    id: String,
    workspace_id: Option<String>,
) -> AppResult<Note> {
    store::set_workspace_link(&db, &id, workspace_id)
}

#[tauri::command]
pub fn notes_templates() -> Vec<NoteTemplate> {
    store::templates()
}

#[tauri::command]
pub fn notes_search(
    db: State<'_, Arc<Db>>,
    query: String,
    limit: Option<u32>,
) -> AppResult<Vec<NoteSummary>> {
    store::search(&db, &query, limit)
}

#[tauri::command]
pub fn notes_convert_capture(
    db: State<'_, Arc<Db>>,
    capture_id: String,
) -> AppResult<ConvertResult> {
    store::convert_capture(&db, &capture_id)
}

#[tauri::command]
pub fn notes_categories(db: State<'_, Arc<Db>>) -> AppResult<Vec<NoteCategory>> {
    store::list_categories(&db)
}

#[tauri::command]
pub fn notes_category_create(
    db: State<'_, Arc<Db>>,
    name: String,
    icon_key: String,
    color_token: String,
) -> AppResult<NoteCategory> {
    store::create_category(&db, &name, &icon_key, &color_token)
}

#[tauri::command]
pub fn notes_category_update(
    db: State<'_, Arc<Db>>,
    id: String,
    name: String,
    icon_key: String,
    color_token: String,
) -> AppResult<()> {
    store::update_category(&db, &id, &name, &icon_key, &color_token)
}

#[tauri::command]
pub fn notes_category_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    store::delete_category(&db, &id)
}

#[tauri::command]
pub fn notes_category_reorder(db: State<'_, Arc<Db>>, ids: Vec<String>) -> AppResult<()> {
    store::reorder_categories(&db, &ids)
}

#[tauri::command]
pub fn notes_set_category(
    db: State<'_, Arc<Db>>,
    id: String,
    category_id: Option<String>,
) -> AppResult<Note> {
    store::set_note_category(&db, &id, category_id)
}

#[tauri::command]
pub fn notes_tags(db: State<'_, Arc<Db>>) -> AppResult<Vec<NoteTagCount>> {
    store::list_tags(&db)
}

#[tauri::command]
pub fn notes_set_tags(db: State<'_, Arc<Db>>, id: String, tags: Vec<String>) -> AppResult<Note> {
    store::set_note_tags(&db, &id, &tags)
}

#[tauri::command]
pub fn notes_append_captures(
    db: State<'_, Arc<Db>>,
    id: String,
    capture_ids: Vec<String>,
    expected_revision: Option<i64>,
) -> AppResult<AppendCapturesResult> {
    store::append_captures(&db, &id, &capture_ids, expected_revision)
}

#[tauri::command]
pub fn notes_capture_sources(
    db: State<'_, Arc<Db>>,
    note_id: String,
) -> AppResult<Vec<NoteCaptureSource>> {
    store::list_capture_sources(&db, &note_id)
}

#[tauri::command]
pub fn notes_shelf_links(db: State<'_, Arc<Db>>, id: String) -> AppResult<Vec<NoteShelfLinkView>> {
    store::list_shelf_links(&db, &id)
}

#[tauri::command]
pub fn notes_link_shelf(
    db: State<'_, Arc<Db>>,
    id: String,
    shelf_item_id: String,
) -> AppResult<()> {
    store::link_shelf(&db, &id, &shelf_item_id)
}

#[tauri::command]
pub fn notes_unlink_shelf(
    db: State<'_, Arc<Db>>,
    id: String,
    shelf_item_id: String,
) -> AppResult<bool> {
    store::unlink_shelf(&db, &id, &shelf_item_id)
}
