//! 小说工作空间专业后端（B2，2026-11-16）：人物档案 / 人物关系 / 世界观设定 / 章节引用。
//!
//! ## 归属
//! 本文件由**小说线**独占编写；`commands/mod.rs` 的声明、`db/mod.rs` 的迁移登记、
//! `lib.rs` 的命令注册、`backup.rs` 的备份登记全部由集成负责人完成，本文件不得修改它们。
//!
//! ## 约定
//! - 迁移 DDL 写在本文件的 `MIGRATION_59` 常量里，已由集成负责人在 MIGRATIONS 末尾引用；
//!   修改 SQL 等于修改 v59 迁移，**只能在集成完成前**进行。
//! - 命令命名前缀 `novel_`，形参见 `project_workspace.rs`（`*_impl(db, ...)` + 薄 `#[tauri::command]`）。
//! - 所有写入必须经 `ensure_novel_project` 等价门禁：`kind = novel` 且 `status = active`；
//!   读取允许归档项目（归档 = 只读）。
//! - 本文件不得删除或改写既有卷/章表结构（v58 已发布，不可改）。

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

use crate::agent_access::{domains::novel as agent_novel, store::NoGuard, Principal, Source};
use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

mod chapters;
pub mod character_adoptions;
mod character_text;
mod character_writes;
mod characters;
mod faction_membership;
mod gate;
mod overview;
mod relations;
mod schema;
mod types;
mod worldview;

pub use chapters::*;
pub use characters::*;
pub use character_writes::*;
pub use faction_membership::FactionBinding;
pub(crate) use faction_membership::unique_legacy_faction_entry;
pub use gate::*;
pub use overview::*;
pub use relations::*;
pub use schema::*;
pub use types::*;
pub use worldview::*;
// ── Tauri 薄包装（注册进 lib.rs 由集成负责人完成） ──────────────────────

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn novel_character_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    query: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    faction: Option<String>,
    order: Option<String>,
    faction_entry_id: Option<String>,
) -> AppResult<NovelCharactersList> {
    let window = normalize_list_window(limit, offset);
    novel_character_list_with_faction_impl(
        &db,
        &project_id,
        query.as_deref(),
        faction.as_deref(),
        order.as_deref(),
        window,
        faction_entry_id.as_deref(),
    )
}

#[tauri::command]
pub fn novel_character_get(
    db: State<'_, Arc<Db>>,
    id: String,
    project_id: Option<String>,
    delete_preview: Option<bool>,
) -> AppResult<serde_json::Value> {
    if delete_preview.unwrap_or(false) {
        let project =
            project_id.ok_or_else(|| AppError::Validation("删除预览必须指定项目".into()))?;
        return entity_delete_preview_impl(&db, &project, "character", &id);
    }
    Ok(serde_json::json!({"character":novel_character_get_impl(&db,&id)?}))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn novel_character_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    name: String,
    aliases: String,
    intro: String,
    appearance: String,
    background: String,
    motivation: String,
    faction: String,
    status: String,
    notes: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
    expected_revision: Option<i64>,
    faction_binding: Option<FactionBinding>,
) -> AppResult<NovelCharacterSaved> {
    Ok(NovelCharacterSaved {
        character: novel_character_save_with_faction_checked_impl(
            &db,
            id,
            project_id,
            name,
            aliases,
            intro,
            appearance,
            background,
            motivation,
            faction,
            status,
            notes,
            tags,
            sort_order,
            expected_revision,
            faction_binding,
        )?,
    })
}

#[tauri::command]
pub fn novel_character_delete(
    db: State<'_, Arc<Db>>,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelOk> {
    entity_delete_checked_impl(
        &db,
        NovelEntityKind::Character,
        &id,
        expected_revision,
        preview_hash.as_deref(),
    )?;
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_character_relation_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    character_id: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    delete_id: Option<String>,
) -> AppResult<serde_json::Value> {
    if let Some(id) = delete_id {
        return agent_novel::preview_relation_deletion(
            &db,
            &Principal::local(Source::Ui),
            &project_id,
            &id,
        );
    }
    Ok(serde_json::json!(novel_character_relation_list_response(
        &db,
        &project_id,
        character_id.as_deref(),
        limit,
        offset,
    )?))
}

#[tauri::command]
pub fn novel_character_relation_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    from_character_id: String,
    to_character_id: String,
    relation_type: String,
    description: String,
    expected_revision: Option<i64>,
) -> AppResult<NovelRelationSaved> {
    Ok(NovelRelationSaved {
        relation: novel_character_relation_save_checked_impl(
            &db,
            id,
            project_id,
            from_character_id,
            to_character_id,
            relation_type,
            description,
            expected_revision,
        )?,
    })
}

#[tauri::command]
pub fn novel_character_relation_delete(
    db: State<'_, Arc<Db>>,
    id: String,
    expected_revision: Option<i64>,
    project_id: Option<String>,
    preview_hash: Option<String>,
) -> AppResult<NovelOk> {
    if let Some(preview_hash) = preview_hash {
        let project_id = project_id
            .ok_or_else(|| AppError::Validation("解除关系必须指定预览项目".into()))?;
        let expected_revision = expected_revision
            .ok_or_else(|| AppError::Validation("解除关系必须指定预览版本".into()))?;
        agent_novel::delete_relation(
            &db,
            &Principal::local(Source::Ui),
            &project_id,
            agent_novel::DeleteInput {
                id,
                expected_revision,
                preview_hash,
                confirm: true,
            },
            &uuid::Uuid::new_v4().to_string(),
            &NoGuard,
        )?;
    } else {
        novel_character_relation_delete_checked_impl(&db, &id, expected_revision)?;
    }
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_worldview_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    kind: Option<String>,
    query: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    order: Option<String>,
    include_kind_counts: Option<bool>,
) -> AppResult<NovelWorldviewList> {
    let window = normalize_list_window(limit, offset);
    novel_worldview_list_impl(
        &db,
        &project_id,
        kind.as_deref(),
        query.as_deref(),
        order.as_deref(),
        include_kind_counts.unwrap_or(false),
        window,
    )
}

#[tauri::command]
pub fn novel_worldview_get(
    db: State<'_, Arc<Db>>,
    id: String,
    project_id: Option<String>,
    delete_preview: Option<bool>,
) -> AppResult<serde_json::Value> {
    if delete_preview.unwrap_or(false) {
        let project =
            project_id.ok_or_else(|| AppError::Validation("删除预览必须指定项目".into()))?;
        return entity_delete_preview_impl(&db, &project, "worldview", &id);
    }
    Ok(serde_json::json!({"entry":novel_worldview_get_impl(&db,&id)?}))
}

#[tauri::command]
pub fn novel_worldview_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    kind: String,
    name: String,
    description: String,
    tags: Vec<String>,
    sort_order: Option<i64>,
    expected_revision: Option<i64>,
) -> AppResult<NovelWorldviewSaved> {
    Ok(NovelWorldviewSaved {
        entry: novel_worldview_save_checked_impl(
            &db,
            id,
            project_id,
            kind,
            name,
            description,
            tags,
            sort_order,
            expected_revision,
        )?,
    })
}

#[tauri::command]
pub fn novel_worldview_delete(
    db: State<'_, Arc<Db>>,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelOk> {
    entity_delete_checked_impl(
        &db,
        NovelEntityKind::Worldview,
        &id,
        expected_revision,
        preview_hash.as_deref(),
    )?;
    Ok(NovelOk { ok: true })
}

#[tauri::command]
pub fn novel_entity_ref_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    entity_type: Option<String>,
    entity_id: Option<String>,
    chapter_id: Option<String>,
) -> AppResult<serde_json::Value> {
    crate::agent_access::domains::policy::read_snapshot(&db, |conn| {
        entity_refs_snapshot_in_conn(
            conn,
            &project_id,
            entity_type.as_deref(),
            entity_id.as_deref(),
            chapter_id.as_deref(),
        )
    })
}

#[tauri::command]
pub fn novel_entity_ref_add(
    db: State<'_, Arc<Db>>,
    project_id: String,
    entity_type: String,
    entity_id: String,
    chapter_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
    expected_revision: Option<i64>,
) -> AppResult<NovelRefSaved> {
    db.with_transaction(|conn| {
        Ok(NovelRefSaved {
            reference: entity_ref_add_in_conn(
                conn,
                project_id,
                entity_type,
                entity_id,
                chapter_id,
                note,
                appearance_type,
                sort_order,
                expected_revision,
                &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
            )?,
        })
    })
}

#[tauri::command]
pub fn novel_entity_ref_update(
    db: State<'_, Arc<Db>>,
    id: String,
    project_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
    expected_revision: Option<i64>,
) -> AppResult<NovelRefSaved> {
    db.with_transaction(|conn| {
        Ok(NovelRefSaved {
            reference: entity_ref_update_in_conn(
                conn,
                &id,
                &project_id,
                note,
                appearance_type,
                sort_order,
                expected_revision,
                &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
            )?,
        })
    })
}

#[tauri::command]
pub fn novel_entity_ref_delete(
    db: State<'_, Arc<Db>>,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelOk> {
    db.with_transaction(|conn| {
        let project = ref_scope(conn, &id)?.0;
        entity_ref_delete_checked_in_conn(
            conn,
            &project,
            &id,
            expected_revision,
            preview_hash.as_deref(),
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )?;
        Ok(NovelOk { ok: true })
    })
}

/// 章节资料整组重排：单事务提交，返回提交后的真实顺序。
#[tauri::command]
pub fn novel_entity_ref_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    entity_type: String,
    entity_kind: Option<String>,
    ordered_ref_ids: Vec<String>,
    expected_revision: Option<i64>,
) -> AppResult<serde_json::Value> {
    db.with_transaction(|conn|{let refs=entity_ref_reorder_in_conn(conn,&project_id,&chapter_id,&entity_type,entity_kind.as_deref(),&ordered_ref_ids,expected_revision,&crate::agent_access::Principal::local(crate::agent_access::Source::Ui))?;Ok(serde_json::json!({"refs":refs,"refsRevision":entity_refs_revision_in_conn(conn,&project_id)?}))})
}

/// 小说项目概览统计（分卷 / 章节 / 总字数 / 人物 / 地点 / 世界观 / 最近编辑 / 目标）。
#[tauri::command]
pub fn novel_overview_stats(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<NovelOverviewStats> {
    novel_overview_stats_impl(&db, &project_id)
}

/// 保存全书目标字数（0 = 清除目标，概览随即不再显示完成率）。
#[tauri::command]
pub fn novel_project_goal_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    target_words: i64,
    expected_revision: Option<i64>,
) -> AppResult<NovelOk> {
    novel_project_goal_save_checked_impl(&db, &project_id, target_words, expected_revision)?;
    Ok(NovelOk { ok: true })
}

#[cfg(test)]
mod tests;

mod entity_ref_data;
mod entity_ref_order_data;
mod entity_ref_writes;
use entity_ref_data::*;
use entity_ref_order_data::*;
pub use entity_ref_writes::*;

mod entity_ref_reads;
pub use entity_ref_reads::*;

mod entity_delete_data;
mod entity_delete_reads;
mod entity_deletion;
use entity_delete_data::*;
pub use entity_delete_reads::*;
pub use entity_deletion::*;

mod worldview_references;
pub use worldview_references::*;

mod entity_native;
pub use entity_native::*;
