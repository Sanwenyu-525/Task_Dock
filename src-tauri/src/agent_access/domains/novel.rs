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
pub use deletion::{preview_deletion, delete_resource, DeleteInput, DeleteKind};
mod objects;
pub use objects::{get_character, get_worldview, save_character, save_worldview, SaveCharacterInput, SaveWorldviewInput};
mod structure;
pub use structure::{get_volume, list_volumes, save_volume, save_chapter, SaveVolumeInput, SaveChapterInput};
mod overview;
pub use overview::{overview_stats, save_goal, SaveGoalInput};

mod plotlines;
pub use plotlines::{get_plotline, save_plotline, reorder_plotlines, SavePlotlineInput, ReorderPlotlinesInput};
mod plotline_deletion;
pub use plotline_deletion::{preview_plotline_deletion, delete_plotline};
mod outline;
pub use outline::{get_outline_node,save_outline_node,move_outline_node,reorder_outline,set_outline_plotlines,SaveOutlineInput,MoveOutlineInput,ReorderOutlineInput,SetOutlinePlotlinesInput};
mod outline_deletion;
pub use outline_deletion::{preview_outline_deletion,delete_outline_node,DeleteOutlineInput};
mod brief;
pub use brief::{get_brief, save_brief, SaveBriefInput};
mod operations;
mod manuscripts;
pub use manuscripts::{list_manuscripts,get_manuscript,diff_manuscript,create_manuscript,CreateManuscriptInput};
mod manuscript_actions;
pub use manuscript_actions::{preview_manuscript_action,restore_manuscript,delete_manuscript,ManuscriptAction,RestoreManuscriptInput};
mod threads;
pub use threads::{get_thread, save_thread, set_thread_links, SaveThreadInput, SetThreadLinksInput};
mod thread_deletion;
pub use thread_deletion::{preview_thread_deletion, delete_thread};
pub use operations::OPERATIONS;

mod chapter_reads;
use chapter_reads::chapter_dto;
pub use chapter_reads::{AgentChapterSummary, AgentChapterContent, list_chapters, get_chapter, read_chapter_content};

mod queries;
pub use queries::{list_characters, list_worldview, list_refs};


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
    let snapshot = read_revision_snapshot(
        conn,
        "novel.chapter",
        chapter_id,
        &summary.updated_at,
    )?;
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

mod snapshots;
mod reviews;
mod continuity;
pub use continuity::{RunContinuityInput, ImportContinuityInput, UpdateContinuityInput, run_continuity, import_continuity, update_continuity_finding, get_continuity_finding};
mod continuity_deletion;
pub use continuity_deletion::{preview_continuity_finding_deletion, delete_continuity_finding};
pub use reviews::{ReviewKind, SaveReviewInput, get_review, save_review};
mod review_deletion;
pub use review_deletion::{preview_review_deletion, delete_review};
pub use snapshots::{read_project_snapshot, SnapshotKind};
mod relations;
pub use relations::{get_relation, list_relations, save_relation, SaveRelationInput};
mod relation_deletion;
pub use relation_deletion::{preview_relation_deletion, delete_relation};
mod arc_resources;
pub use arc_resources::{ArcResourceKind, SaveArcResourceInput, get_arc_resource, save_arc_resource};
mod arc_deletion;
pub use arc_deletion::{preview_arc_resource_deletion, delete_arc_resource};

mod timeline;
mod scenes;
pub use scenes::*;
pub use timeline::{TimelineResourceKind,SaveTimelineInput,SaveTimelineEventInput,SetTimelineLinksInput,get_timeline_resource,save_timeline_event,save_timeline_relation,save_event_presentation,set_timeline_event_links};
mod timeline_deletion;
pub use timeline_deletion::{DeleteTimelineInput,preview_timeline_deletion,delete_timeline_resource};

mod entity_refs;
pub use entity_refs::*;

mod entity_deletion;
pub use entity_deletion::*;

mod projections;
pub use projections::*;
