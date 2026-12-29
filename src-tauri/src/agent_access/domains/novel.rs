//! 小说领域用例：复用业务事务核心，统一权限、归属、版本与幂等。
//! CLI 写入由领域幂等包装持有唯一事务；MCP/import 复用调用方连接。
//! 子模块分别维护操作清单、对象读写、卷章结构与安全删除。

use rusqlite::Connection;
use serde::Serialize;

use crate::agent_access::store::WriteGuard;
use crate::agent_access::{Page, Principal};
use crate::commands::project_workspace::{
    chapter_project_id, novel_chapter_list_page_in_conn, novel_chapter_save_content_in_conn,
    read_chapter_in_project, read_chapter_summary, read_chapter_summary_in_project,
    NovelChapterSummary,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::policy::{
    hide_missing_resource, page_window, read_snapshot, resolve_authorized_project,
    resource_owner_scope,
};
use super::registry::DomainKind;
use super::revision::{bump_revision_from, read_revision_snapshot};

const MAX_CHAPTER_BYTES: usize = 256 * 1024;

mod deletion;
mod exports;
pub use exports::{create_export, get_export, list_exports, CreateExportInput};
pub use deletion::{delete_resource, preview_deletion, DeleteInput, DeleteKind};
mod objects;
mod character_adoptions;
pub use character_adoptions::{
    get_character_adoption_note, list_character_adoptions, save_character_with_adoptions,
    SaveCharacterWithAdoptionsInput,
};
pub use objects::{
    get_character, get_worldview, save_character, save_worldview, SaveCharacterInput,
    SaveWorldviewInput,
};
mod structure;
pub use structure::{
    get_volume, list_volumes, save_chapter, save_chapter_goal, save_volume, SaveChapterGoalInput,
    SaveChapterInput, SaveVolumeInput,
};
mod overview;
pub use overview::{overview_stats, save_goal, SaveGoalInput};

mod plotlines;
pub use plotlines::{
    get_plotline, reorder_plotlines, save_plotline, ReorderPlotlinesInput, SavePlotlineInput,
};
mod plotline_deletion;
pub use plotline_deletion::{delete_plotline, preview_plotline_deletion};
mod outline;
pub use outline::{
    get_outline_node, move_outline_node, reorder_outline, save_outline_node, set_outline_plotlines,
    MoveOutlineInput, ReorderOutlineInput, SaveOutlineInput, SetOutlinePlotlinesInput,
};
mod outline_deletion;
pub use outline_deletion::{delete_outline_node, preview_outline_deletion, DeleteOutlineInput};
mod brief;
pub use brief::{
    get_brief, get_brief_adoption_note, get_brief_source_note, list_brief_adoptions,
    list_brief_source_notes, save_brief, save_brief_with_adoptions, SaveBriefInput,
    SaveBriefWithAdoptionsInput,
};
mod manuscripts;
mod operations;
pub use manuscripts::{
    create_manuscript, diff_manuscript, get_manuscript, list_manuscripts, CreateManuscriptInput,
};
mod manuscript_actions;
pub use manuscript_actions::{
    delete_manuscript, preview_manuscript_action, restore_manuscript, ManuscriptAction,
    RestoreManuscriptInput,
};
mod threads;
pub use threads::{
    get_thread, save_thread, set_thread_links, SaveThreadInput, SetThreadLinksInput,
};
mod thread_deletion;
pub use operations::OPERATIONS;
pub use thread_deletion::{delete_thread, preview_thread_deletion};

mod chapter_reads;
mod annotations;
mod creative_rules;
pub use creative_rules::{get_creative_rules, save_creative_rules, SaveCreativeRulesInput};
pub use annotations::{list_chapter_annotations,AgentChapterAnnotation};
mod chapter_research;
mod object_research;
pub(crate) mod writing_activity;
pub use object_research::{
    get_object_research_note, list_object_research, save_object_research,
    SaveObjectResearchInput,
};
pub use chapter_research::{
    get_chapter_research_note, list_chapter_research, save_chapter_research,
    SaveChapterResearchInput,
};
use chapter_reads::chapter_dto;
pub use chapter_reads::{
    get_chapter, list_chapters, read_chapter_content, AgentChapterContent, AgentChapterSummary,
};

mod queries;
pub use queries::{list_characters, list_characters_filtered, list_refs, list_worldview};

/// 正文更新（REST / 独立调用）：入口已持有守卫，本函数负责唯一业务事务。
pub fn update_chapter_content_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    chapter_id: &str,
    content: String,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentChapterSummary, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let (summary, revision) = update_chapter_content_in_conn(
            conn,
            principal,
            project_ref,
            chapter_id,
            content,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok((summary, revision))
    })
}

/// CLI 入口：幂等占位 + 外层 OperationGuard 叠加在同一事务。
pub fn update_chapter_content_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    chapter_id: &str,
    content: String,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentChapterSummary, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "chapterId": chapter_id,
        "content": content,
        "expectedRevision": expected_revision,
    });
    super::idempotency::execute(
        db,
        principal,
        "novel.chapter.content.update",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_update(conn, principal, project_ref, id),
        |conn, stacked| {
            update_chapter_content_in_conn(
                conn,
                principal,
                project_ref,
                chapter_id,
                content,
                expected_revision,
                stacked,
            )
        },
    )
}

/// REST 幂等恢复：只读已提交章节，重建 `{ summary, revision }`。
///
/// 章节由操作记录里的资源 ID 定位，归属项目因此是**服务端反查**得到的；
/// 资源不存在、归属项目未授权都统一为「资源不可访问」，不回显项目 ID。
pub fn rebuild_committed(
    db: &Db,
    principal: &Principal,
    chapter_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project = chapter_project_id(conn, chapter_id).map_err(hide_missing_resource)?;
        let (summary, revision) =
            resource_owner_scope(recover_update(conn, principal, &project, chapter_id))?;
        Ok(serde_json::json!({ "summary": summary, "revision": revision }))
    })
}

/// `Committed` 恢复：只读已提交章节，重建与首次成功相同的响应。
fn recover_update(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    chapter_id: &str,
) -> AppResult<(AgentChapterSummary, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
    let summary = read_chapter_summary_in_project(conn, &project, chapter_id)
        .map_err(hide_missing_resource)?;
    let snapshot = read_revision_snapshot(conn, "novel.chapter", chapter_id, &summary.updated_at)?;
    Ok((
        AgentChapterSummary {
            chapter: summary,
            revision: snapshot.revision,
        },
        snapshot.revision,
    ))
}

/// 正文更新的事务内核心：MCP、REST、CLI、文件导入共用同一套权限/归属/版本语义。
///
/// 调用方负责事务边界与 `guard.check` / `guard.complete`；本函数只做业务写入、
/// revision 推进与 `guard.record_operation`，不得再开嵌套事务或 `db.with_read`。
pub(crate) fn update_chapter_content_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    chapter_id: &str,
    content: String,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentChapterSummary, i64)> {
    if content.len() > MAX_CHAPTER_BYTES {
        return Err(AppError::Validation(format!(
            "正文超过 {} 字节上限",
            MAX_CHAPTER_BYTES
        )));
    }
    // 顺序固定：授权与领域类型通过后，才按项目作用域读取资源。
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, true)?;
    let before = read_chapter_summary_in_project(conn, &project, chapter_id)
        .map_err(hide_missing_resource)?
        .updated_at;
    let snapshot = read_revision_snapshot(conn, "novel.chapter", chapter_id, &before)?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    let (_owner, saved_at) = novel_chapter_save_content_in_conn(conn, chapter_id, content)?;
    let revision = bump_revision_from(
        conn,
        "novel.chapter",
        chapter_id,
        Some(expected_revision),
        principal,
        &before,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "novel.chapter", chapter_id)?;
    // 刚写入的版本必须采用本次返回值，避免同一秒内多次写入时
    // 快照口径与返回值不一致（不再额外读一次计数器）。
    let summary = read_chapter_summary(conn, chapter_id)?;
    Ok((
        AgentChapterSummary {
            chapter: summary,
            revision,
        },
        revision,
    ))
}

/// 供读取响应附加版本信息（文档 §7.2）。
pub fn chapter_revision(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    chapter_id: &str,
) -> AppResult<super::revision::RevisionSnapshot> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        let summary = read_chapter_summary_in_project(conn, &project, chapter_id)
            .map_err(hide_missing_resource)?;
        read_revision_snapshot(conn, "novel.chapter", chapter_id, &summary.updated_at)
    })
}

#[cfg(test)]
mod tests;

mod continuity;
mod reviews;
mod snapshots;
pub use continuity::{
    get_continuity_finding, get_continuity_observation, import_continuity,
    list_continuity_observations, run_continuity, update_continuity_finding,
    ImportContinuityInput, RunContinuityInput, UpdateContinuityInput,
};
mod continuity_deletion;
pub use continuity_deletion::{delete_continuity_finding, preview_continuity_finding_deletion};
mod continuity_review;
pub use continuity_review::{convert_continuity_review, preview_continuity_review, read_continuity_review_source};
pub use reviews::{get_review, get_review_workflow, save_review, ReviewKind, SaveReviewInput};
mod review_deletion;
pub use review_deletion::{delete_review, preview_review_deletion};
pub use snapshots::{read_character_events, read_project_snapshot, read_thread_locations, scenes_using_outline_node, scenes_using_worldview, SnapshotKind};
mod relations;
pub use relations::{get_relation, list_relations, save_relation, SaveRelationInput};
mod relation_deletion;
pub use relation_deletion::{delete_relation, preview_relation_deletion};
mod arc_resources;
pub use arc_resources::{
    get_arc_resource, save_arc_resource, ArcResourceKind, SaveArcResourceInput,
};
mod arc_deletion;
pub use arc_deletion::{delete_arc_resource, preview_arc_resource_deletion};

mod scenes;
mod timeline;
pub use scenes::*;
pub use timeline::{
    get_timeline_resource, save_event_presentation, save_timeline_event, save_timeline_relation,
    set_timeline_event_links, SaveTimelineEventInput, SaveTimelineInput, SetTimelineLinksInput,
    TimelineResourceKind,
};
mod timeline_deletion;
pub use timeline_deletion::{
    delete_timeline_resource, preview_timeline_deletion, DeleteTimelineInput,
};

mod entity_refs;
pub use entity_refs::*;

mod entity_deletion;
pub use entity_deletion::*;

mod projections;
pub use projections::*;
pub(crate) mod source_operations;
pub(crate) mod source_access;
