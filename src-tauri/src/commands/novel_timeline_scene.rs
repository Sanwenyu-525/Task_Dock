//! 小说工作空间 v1.1 Phase 2：故事时间线事件 + 场景规划（v103）。
//!
//! ## 边界
//! - **故事时间**（`novel_timeline_events`）记录世界内发生顺序，不存正文。
//! - **叙事呈现**（`novel_event_presentations`）独立记录读者在哪个章节/场景、
//!   按什么顺序获知事件；不得把叙事顺序写回事件时间字段。
//! - **场景规划**（`novel_scene_plans`）只是章节内的计划单位，正文仍在
//!   `novel_chapters.content`；第一阶段不保存字符 offset。
//! - 所有多态关联写独立关联行并由命令层校验归属，不把实体塞进无校验 JSON。
//!
//! ## 兼容
//! v103 只追加表/索引/延迟外键；不修改 v58/v59/v95/v102 已发布迁移。
//! 直接删除带相对锚点的事件会被拒绝，避免锚点静默丢失；项目删除仍由外键级联。

pub(crate) use crate::agents::now_iso;
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};
pub(crate) use rusqlite::{params, Connection, OptionalExtension, Row};
pub(crate) use serde::{Deserialize, Serialize};
pub(crate) use std::collections::HashMap;
pub(crate) use std::sync::Arc;
pub(crate) use tauri::State;

mod character_events;
mod events;
mod read;
mod scene_delete;
mod scenes;
mod schema;
mod snapshots;
mod types;
mod validation;

pub use character_events::character_events_in_conn;
pub use events::*;
pub(crate) use read::*;
pub use scene_delete::{scene_delete_impl, scene_delete_in_conn};
pub(crate) use scenes::{map_scene, read_scene};
pub use scenes::{
    scene_chapter_impact_impl, scene_links_set_impl, scene_reorder_impl, scene_save_impl,
};
pub use schema::{
    DISCLOSURE_LEVELS, EVENT_LINK_ENTITY_TYPES, EVENT_STATUSES, MIGRATION_103, PRESENTATION_MODES,
    RELATION_TYPES, SCENE_LINK_ENTITY_TYPES, SCENE_STATUSES, TIME_KINDS, TIME_PRECISIONS,
};
pub(crate) use schema::{
    MAX_CALENDAR_CHARS, MAX_EMOTION_CHARS, MAX_LINKS, MAX_LONG_TEXT_CHARS, MAX_NOTE_CHARS,
    MAX_SCENES_PER_CHAPTER, MAX_SHORT_CHARS, MAX_SORT_ORDER, MAX_SUMMARY_CHARS, MAX_TITLE_CHARS,
};
pub use snapshots::{
    recent_timeline_events_impl, recent_timeline_events_in_conn, scene_planning_snapshot_impl,
    scene_planning_snapshot_in_conn, timeline_snapshot_impl, timeline_snapshot_in_conn,
};
pub use types::*;
pub(crate) use validation::*;

#[cfg(test)]
mod tests;
#[tauri::command]
pub fn novel_timeline_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
    delete_kind: Option<String>,
    delete_id: Option<String>,
    character_id: Option<String>,
    offset: Option<u32>,
) -> AppResult<serde_json::Value> {
    if let Some(character) = character_id {
        if delete_kind.is_some() || delete_id.is_some() {
            return Err(AppError::Validation("人物事件与删除预览不能同时查询".into()));
        }
        return db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let page = character_events_in_conn(&tx, &project_id, &character, 25, offset.unwrap_or(0).into())?;
            tx.commit()?;
            Ok(page)
        });
    }
    timeline_read_impl(
        &db,
        &project_id,
        delete_kind.as_deref(),
        delete_id.as_deref(),
    )
}

/// 概览轻量入口：只返回最近更新的事件，不读关系 / 展示 / 事件关联。
#[tauri::command]
pub fn novel_timeline_recent_events(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: Option<u32>,
) -> AppResult<Vec<NovelTimelineEvent>> {
    recent_timeline_events_impl(&db, &project_id, limit)
}

#[tauri::command]
pub fn novel_timeline_event_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelTimelineEventDraft,
    expected_revision: Option<i64>,
    links: Option<Vec<NovelEventLinkDraft>>,
) -> AppResult<serde_json::Value> {
    db.with_transaction(|conn| {
        let saved = timeline_event_save_in_conn(
            conn,
            &project_id,
            id,
            draft,
            expected_revision,
            links,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )?;
        timeline_detail_in_conn(conn, &project_id, TimelineResourceKind::Event, &saved.id)
    })
}

#[tauri::command]
pub fn novel_timeline_event_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelTimelineSceneOk> {
    db.with_transaction(|conn| {
        timeline_delete_in_conn(
            conn,
            &project_id,
            TimelineResourceKind::Event,
            &id,
            expected_revision,
            preview_hash.as_deref(),
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_timeline_relation_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelTimelineRelationDraft,
    expected_revision: Option<i64>,
) -> AppResult<serde_json::Value> {
    db.with_transaction(|conn| {
        let saved = timeline_relation_save_in_conn(
            conn,
            &project_id,
            id,
            draft,
            expected_revision,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )?;
        timeline_detail_in_conn(conn, &project_id, TimelineResourceKind::Relation, &saved.id)
    })
}

#[tauri::command]
pub fn novel_timeline_relation_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelTimelineSceneOk> {
    db.with_transaction(|conn| {
        timeline_delete_in_conn(
            conn,
            &project_id,
            TimelineResourceKind::Relation,
            &id,
            expected_revision,
            preview_hash.as_deref(),
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_timeline_event_links_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    event_id: String,
    links: Vec<NovelEventLinkDraft>,
    expected_revision: Option<i64>,
) -> AppResult<Vec<NovelEventLink>> {
    db.with_transaction(|conn| {
        timeline_event_links_set_in_conn(
            conn,
            &project_id,
            &event_id,
            links,
            expected_revision,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

#[tauri::command]
pub fn novel_event_presentation_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelEventPresentationDraft,
    expected_revision: Option<i64>,
) -> AppResult<serde_json::Value> {
    db.with_transaction(|conn| {
        let saved = event_presentation_save_in_conn(
            conn,
            &project_id,
            id,
            draft,
            expected_revision,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )?;
        timeline_detail_in_conn(
            conn,
            &project_id,
            TimelineResourceKind::Presentation,
            &saved.id,
        )
    })
}

#[tauri::command]
pub fn novel_event_presentation_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelTimelineSceneOk> {
    db.with_transaction(|conn| {
        timeline_delete_in_conn(
            conn,
            &project_id,
            TimelineResourceKind::Presentation,
            &id,
            expected_revision,
            preview_hash.as_deref(),
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_scene_planning_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scene_delete_id: Option<String>,
    worldview_id: Option<String>,
    outline_node_id: Option<String>,
    offset: Option<u32>,
) -> AppResult<serde_json::Value> {
    let target = match (scene_delete_id.as_deref(), worldview_id.as_deref(), outline_node_id.as_deref()) {
        (delete_id, None, None) => return scene_read_impl(&db, &project_id, delete_id),
        (None, Some(id), None) => SceneReferenceTarget::Worldview(id),
        (None, None, Some(id)) => SceneReferenceTarget::OutlineNode(id),
        _ => return Err(AppError::Validation("一次只能查询一个场景引用来源或删除预览".into())),
    };
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = referenced_scenes_in_conn(&tx, &project_id, target, 25, i64::from(offset.unwrap_or(0)))?;
        tx.commit()?;
        Ok(value)
    })
}

#[tauri::command]
pub fn novel_scene_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: Option<String>,
    draft: NovelScenePlanDraft,
    expected_revision: Option<i64>,
    links: Option<Vec<NovelSceneLinkDraft>>,
) -> AppResult<serde_json::Value> {
    db.with_transaction(|conn| {
        let saved = scene_save_in_conn(
            conn,
            &project_id,
            id,
            draft,
            expected_revision,
            links,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )?;
        scene_detail_in_conn(conn, &project_id, &saved.id)
    })
}

#[tauri::command]
pub fn novel_scene_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelTimelineSceneOk> {
    db.with_transaction(|conn| {
        scene_delete_checked_in_conn(
            conn,
            &project_id,
            &id,
            expected_revision,
            preview_hash.as_deref(),
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })?;
    Ok(NovelTimelineSceneOk { ok: true })
}

#[tauri::command]
pub fn novel_scene_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    ordered_ids: Vec<String>,
    expected_revision: Option<i64>,
) -> AppResult<Vec<NovelScenePlan>> {
    db.with_transaction(|conn| {
        scene_reorder_in_conn(
            conn,
            &project_id,
            &chapter_id,
            ordered_ids,
            expected_revision,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

#[tauri::command]
pub fn novel_scene_links_set(
    db: State<'_, Arc<Db>>,
    project_id: String,
    scene_id: String,
    links: Vec<NovelSceneLinkDraft>,
    expected_revision: Option<i64>,
) -> AppResult<Vec<NovelSceneLink>> {
    db.with_transaction(|conn| {
        scene_links_set_in_conn(
            conn,
            &project_id,
            &scene_id,
            links,
            expected_revision,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

#[tauri::command]
pub fn novel_scene_chapter_impact(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
) -> AppResult<(i64, i64)> {
    scene_chapter_impact_impl(&db, &project_id, &chapter_id)
}

// ── 自测 ────────────────────────────────────────────────────────────

mod timeline_deletion;
mod timeline_event_data;
mod timeline_presentation_data;
mod timeline_reads;
mod timeline_relation_data;
mod timeline_versions;
mod timeline_writes;
pub use timeline_deletion::*;
use timeline_event_data::*;
use timeline_presentation_data::*;
pub use timeline_reads::*;
use timeline_relation_data::*;
pub use timeline_versions::*;
pub use timeline_writes::*;

mod scene_data;
mod scene_parent_change;
mod scene_reads;
mod scene_versions;
mod scene_writes;
mod scene_references;
pub(crate) use scene_references::{referenced_scenes_in_conn, SceneReferenceTarget};
use scene_data::*;
pub use scene_reads::*;
pub use scene_versions::*;
pub use scene_writes::*;
