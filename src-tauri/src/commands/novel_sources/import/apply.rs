use std::collections::HashMap;
use std::time::Instant;

use rusqlite::params;

use crate::agents::now_iso;
use crate::agent_access::{Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::super::files::{read_file_content, read_file_record, section_content};
use super::super::gate::ensure_project_writable;
use super::super::types::{NovelImportAppliedChapter, NovelImportResult};
use super::matching::truncate_title;
use super::project_workspace;
use super::store::{query_provenance_id, upsert_provenance, verify_plan_against_db};
use super::{APPLY_LOCK, PLAN_CACHE};
pub(super) fn apply_import_impl(
    db: &Db,
    project_id: &str,
    plan_id: &str,
) -> AppResult<NovelImportResult> {
    let _apply_guard = APPLY_LOCK
        .lock()
        .map_err(|_| AppError::Validation("import_apply_lock: 导入锁不可用".into()))?;
    // 回执是历史结果读回，不是重新导入；仍需核对现在的项目和恢复代次。
    let restore_epoch = super::super::gate::read_source_snapshot(db, |conn| {
        ensure_project_writable(conn, project_id)?;
        super::source_restore_epoch(conn)
    })?;
    let cached = {
        let cache = PLAN_CACHE
            .lock()
            .map_err(|_| AppError::Validation("import_plan_cache: 计划缓存不可用".into()))?;
        if let Some(result) = cache.replay_receipt(project_id, plan_id, restore_epoch.as_deref(), Instant::now())? {
            return Ok(result);
        }
        cache
            .pending
            .get(plan_id)
            .cloned()
            .ok_or_else(|| AppError::NotFound("导入计划不存在或已过期，请重新预览".into()))?
    };
    if cached.project_id != project_id {
        return Err(AppError::NotFound("导入计划不属于当前项目".into()));
    }
    if cached.expires_at <= Instant::now() {
        return Err(AppError::Validation(
            "import_plan_expired: 导入计划已过期，请重新预览".into(),
        ));
    }

    let result = db.with_transaction(|conn| apply_prepared_in_conn(conn, project_id, &cached))?;

    // 已提交结果必须留回执，即使事务期间新预览已挤掉原计划；回执不持有原文与来源。
    let mut cache = PLAN_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    cache.insert_receipt(project_id, cached.restore_epoch.clone(), result.clone(), Instant::now());
    Ok(result)
}

/// 调用方已持有写事务；再次构造计划，阻止准备和写入之间的章节或来源变化。
pub(super) fn apply_prepared_in_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
    expected: &super::CachedPlan,
) -> AppResult<NovelImportResult> {
    apply_prepared_as_in_conn(conn, project_id, expected, &Principal::local(Source::Ui))
}

pub(super) fn apply_prepared_as_in_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
    expected: &super::CachedPlan,
    actor: &Principal,
) -> AppResult<NovelImportResult> {
    ensure_project_writable(conn, project_id)?;
    if expected.project_id != project_id {
        return Err(AppError::NotFound("导入计划不属于当前项目".into()));
    }
    if super::source_restore_epoch(conn)? != expected.restore_epoch {
        return Err(super::stale_restore_epoch());
    }
    if expected.expires_at <= Instant::now() {
        return Err(AppError::Conflict(
            "import_plan_expired: 导入计划已过期，请重新预览".into(),
        ));
    }
    let mut cached =
        super::plan::build_import_plan_in_conn(conn, project_id, expected.request.clone())?;
    if cached.plan.plan_hash != expected.plan.plan_hash {
        return Err(AppError::Conflict(
            "import_plan_stale: 预览内容或章节已变化，请重新预览".into(),
        ));
    }
    cached.plan.plan_id = expected.plan.plan_id.clone();
    verify_plan_against_db(conn, project_id, &cached.plan)?;
    let mut contents: HashMap<String, String> = HashMap::new();
    for (file_id, file) in &cached.files {
        let record = read_file_record(conn, project_id, file_id)?;
        let content =
            read_file_content(&record.absolute_path, Some(&file.content_hash)).map_err(|_| {
                AppError::Conflict("import_plan_stale: 源文件在预览后发生变化，请重新预览".into())
            })?;
        contents.insert(file_id.clone(), content.text);
    }
    let now = now_iso();
    let mut chapters = Vec::new();
    let mut created = 0i64;
    let mut updated = 0i64;
    let mut linked = 0i64;
    let mut skipped = 0i64;
    let mut conflicts = 0i64;

    for item in &cached.plan.items {
        match item.action.as_str() {
            "create" | "update" | "link" => {
                let file = cached.files.get(&item.file_id).ok_or_else(|| {
                    AppError::Validation("import_plan_stale: 计划缺少来源文件".into())
                })?;
                let section = file
                    .sections
                    .iter()
                    .find(|section| section.key == item.section_key)
                    .ok_or_else(|| {
                        AppError::Validation("import_plan_stale: 计划缺少分节".into())
                    })?;
                let content = section_content(
                    contents
                        .get(&item.file_id)
                        .map(String::as_str)
                        .unwrap_or_default(),
                    section.start_scalar,
                    section.end_scalar,
                    &section.content_hash,
                )?;

                let chapter_id = match item.action.as_str() {
                    "create" => {
                        let title = truncate_title(&item.title);
                        let previous = project_workspace::novel_chapter_save_in_conn(
                            conn,
                            None,
                            project_id.to_string(),
                            cached.plan.target_volume_id.clone(),
                            title,
                            None,
                        )?;
                        let (_, saved_at) = project_workspace::novel_chapter_save_content_in_conn(
                            conn,
                            &previous.id,
                            content,
                        )?;
                        let _ = saved_at;
                        created += 1;
                        previous.id
                    }
                    "update" => {
                        let chapter_id = item.chapter_id.clone().ok_or_else(|| {
                            AppError::Validation("import_plan_stale: 更新项缺少章节".into())
                        })?;
                        let previous_at = super::protect_chapter_before_source_overwrite(
                            conn, project_id, &chapter_id, &content, actor,
                        )?;
                        let (_, saved_at) = project_workspace::novel_chapter_save_content_in_conn(
                            conn,
                            &chapter_id,
                            content,
                        )?;
                        crate::agent_access::domains::revision::bump_revision_from(
                            conn, "novel.chapter", &chapter_id, None, actor,
                            &previous_at, &saved_at, "",
                        )?;
                        updated += 1;
                        chapter_id
                    }
                    "link" => {
                        linked += 1;
                        item.chapter_id.clone().ok_or_else(|| {
                            AppError::Validation("import_plan_stale: 关联项缺少章节".into())
                        })?
                    }
                    _ => unreachable!(),
                };

                upsert_provenance(
                    conn,
                    project_id,
                    &chapter_id,
                    file,
                    section,
                    &item.source_hash,
                )?;
                if item.action != "link" {
                    let title: String = conn.query_row(
                        "SELECT title FROM novel_chapters WHERE id = ?1",
                        params![chapter_id],
                        |row| row.get(0),
                    )?;
                    chapters.push(NovelImportAppliedChapter {
                        chapter_id: chapter_id.clone(),
                        title,
                        action: item.action.clone(),
                    });
                } else {
                    let title: String = conn.query_row(
                        "SELECT title FROM novel_chapters WHERE id = ?1",
                        params![chapter_id],
                        |row| row.get(0),
                    )?;
                    chapters.push(NovelImportAppliedChapter {
                        chapter_id: chapter_id.clone(),
                        title,
                        action: item.action.clone(),
                    });
                }
            }
            "conflict" => {
                let file = cached.files.get(&item.file_id);
                let provenance_id =
                    query_provenance_id(conn, project_id, &item.file_id, &item.section_key)?;
                conn.execute(
                    "INSERT INTO novel_import_conflicts
                     (id, project_id, provenance_id, chapter_id, source_file_id, source_hash,
                      local_hash, base_source_hash, base_local_hash, kind, status, resolution,
                      detail, operation_id, detected_at, resolved_at)
                     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                            'source_changed_local_changed', 'open', NULL, ?10, ?11, ?12, NULL
                     WHERE NOT EXISTS (
                         SELECT 1 FROM novel_import_conflicts
                         WHERE project_id=?2 AND provenance_id IS ?3 AND chapter_id IS ?4
                           AND source_file_id IS ?5 AND source_hash IS ?6 AND local_hash IS ?7
                           AND base_source_hash IS ?8 AND base_local_hash IS ?9
                           AND kind='source_changed_local_changed' AND status='open'
                     )",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        project_id,
                        provenance_id,
                        item.chapter_id,
                        file.map(|f| f.file_id.clone()),
                        item.source_hash,
                        item.local_hash,
                        item.base_source_hash,
                        item.base_local_hash,
                        item.reason.clone().unwrap_or_default(),
                        cached.plan.plan_id,
                        now
                    ],
                )?;
                // 结果统计仍以本次计划的待处理项目为准，不重复建立相同冲突。
                conflicts += 1;
            }
            "skip" => skipped += 1,
            other => {
                return Err(AppError::Validation(format!(
                    "import_action_unknown: {other}"
                )))
            }
        }
    }

    for file_id in cached.files.keys() {
        conn.execute(
            "UPDATE novel_source_files
             SET imported_chapter_count =
               (SELECT COUNT(*) FROM novel_chapter_source_provenance p
                 WHERE p.source_file_id = ?1)
             WHERE id = ?1",
            params![file_id],
        )?;
    }

    Ok(NovelImportResult {
        plan_id: cached.plan.plan_id.clone(),
        applied_at: now,
        created,
        updated,
        linked,
        skipped,
        conflicts,
        chapters,
    })
}
