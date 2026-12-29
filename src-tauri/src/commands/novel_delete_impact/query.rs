//! 删除影响聚合核心；调用方持有一致读快照或写事务。
use super::*;

pub(crate) enum ImpactTarget<'a> {
    Chapter(&'a str),
    Volume(&'a str),
}

/// Reject destructive chapter/volume operations before the existing FK can
/// cascade an unhandled local-only manuscript checkpoint. Do not disclose its
/// content, hash, count, or identity, and never clear it on the author's behalf.
pub(crate) fn ensure_no_pending_recovery_in_conn(
    conn: &Connection,
    project: &str,
    target: ImpactTarget,
) -> AppResult<()> {
    let (column, id) = match target {
        ImpactTarget::Chapter(id) => ("id", id),
        ImpactTarget::Volume(id) => ("volume_id", id),
    };
    let exists: bool = conn.query_row(
        &format!("SELECT EXISTS(SELECT 1
          FROM novel_manuscript_recovery_drafts d
          JOIN novel_chapters c ON c.id=d.chapter_id AND c.project_id=d.project_id
          WHERE c.project_id=?1 AND c.{column}=?2 AND d.cleared=0)"),
        params![project, id],
        |row| row.get(0),
    )?;
    reject_pending_recovery(exists)
}

/// Root deletion can cascade every checkpoint with this exact project_id,
/// regardless of volume. Check the root FK directly before any write.
pub(crate) fn ensure_no_pending_project_recovery_in_conn(
    conn: &Connection,
    project: &str,
) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_manuscript_recovery_drafts
                       WHERE project_id=?1 AND cleared=0)",
        [project],
        |row| row.get(0),
    )?;
    reject_pending_recovery(exists)
}

fn reject_pending_recovery(exists: bool) -> AppResult<()> {
    if exists {
        return Err(AppError::Conflict(
            "存在尚未处理的本机恢复草稿，请先恢复并保存、另存，或确认舍弃后再删除".into(),
        ));
    }
    Ok(())
}

pub(super) fn compute_impact(db: &Db, project: &str, target: ImpactTarget) -> AppResult<NovelDeleteImpact> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = compute_impact_in_conn(&tx, project, target)?;
        tx.commit()?;
        Ok(result)
    })
}

pub(super) fn read_structure_deletion_impact(
    db: &Db,
    project: &str,
    target: ImpactTarget,
    with_confirmation: Option<bool>,
) -> AppResult<serde_json::Value> {
    use crate::agent_access::{domains::novel, Principal, Source};

    if !with_confirmation.unwrap_or(false) {
        return Ok(serde_json::json!(compute_impact(db, project, target)?));
    }
    let (kind, id) = match target {
        ImpactTarget::Chapter(id) => (novel::DeleteKind::Chapter, id),
        ImpactTarget::Volume(id) => (novel::DeleteKind::Volume, id),
    };
    novel::preview_deletion(db, &Principal::local(Source::Ui), project, kind, id)
}

pub(crate) fn compute_impact_in_conn(
    conn: &Connection,
    project_id: &str,
    target: ImpactTarget,
) -> AppResult<NovelDeleteImpact> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let target_id = match target {
        ImpactTarget::Chapter(id) => id.trim().to_string(),
        ImpactTarget::Volume(id) => id.trim().to_string(),
    };
    if target_id.is_empty() {
        return Err(AppError::Validation(
            match target {
                ImpactTarget::Chapter(_) => "章节 ID 不能为空",
                ImpactTarget::Volume(_) => "卷 ID 不能为空",
            }
            .into(),
        ));
    }
    let is_volume = matches!(target, ImpactTarget::Volume(_));
    let target_kind = if is_volume { "volume" } else { "chapter" };

    (|| {
        ensure_novel_project_read(conn, &project_id)?;
        match target {
            ImpactTarget::Chapter(_) => ensure_chapter_belongs(conn, &project_id, &target_id)?,
            ImpactTarget::Volume(_) => ensure_volume_belongs(conn, &project_id, &target_id)?,
        }

        // Scope was verified above; use the identical checkpoint protection
        // as the destructive transaction, including old clients' read-only preview.
        let recovery_target = if is_volume {
            ImpactTarget::Volume(&target_id)
        } else {
            ImpactTarget::Chapter(&target_id)
        };
        ensure_no_pending_recovery_in_conn(conn, &project_id, recovery_target)?;

        // 章节与卷共用同一条聚合模板：唯一差异是 CTE 的归属谓词。
        // 章 = 该章；卷 = volume_id 匹配的全部章节。
        let target_column = if is_volume { "volume_id" } else { "id" };
        let cte = format!("WITH target_chapters(project_id, chapter_id, word_count) AS (
               SELECT project_id, id, word_count FROM novel_chapters
               WHERE project_id = ?1 AND {target_column} = ?2
             )");
        // 场景 / 呈现子查询片段（CTE 已按项目过滤章节）。
        let scenes = "(SELECT s.id FROM novel_scene_plans s
                       WHERE s.project_id = ?1
                         AND s.chapter_id IN (SELECT chapter_id FROM target_chapters))";
        let presentations = "(SELECT p.id FROM novel_event_presentations p
                              WHERE p.project_id = ?1
                                AND p.chapter_id IN (SELECT chapter_id FROM target_chapters))";

        let params: &[&dyn rusqlite::ToSql] = &[&project_id, &target_id];
        let protected = query_count(
            conn,
            &format!(
                "{cte} SELECT EXISTS(SELECT 1 FROM novel_chapter_merges m
                 WHERE m.project_id=?1 AND (
                   m.source_chapter_id IN (SELECT chapter_id FROM target_chapters)
                   OR m.target_chapter_id IN (SELECT chapter_id FROM target_chapters)
                 ))"
            ),
            params,
        )?;
        if protected != 0 {
            return Err(AppError::Conflict(if is_volume {
                "该卷含有保留合章记录的章节，无法删除"
            } else {
                "该章用于回查合章前后的版本，无法删除"
            }.into()));
        }

        let (chapter_count, word_count) = query_pair(
            conn,
            &format!("{cte} SELECT COUNT(*), COALESCE(SUM(word_count), 0) FROM target_chapters"),
            params,
        )?;

        let (revisions, revision_word_count) = query_pair(
            conn,
            &format!(
                "{cte} SELECT COUNT(*), COALESCE(SUM(r.word_count), 0)
                 FROM novel_manuscript_revisions r
                 WHERE r.project_id = ?1
                   AND r.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let scenes_count = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_scene_plans s
                 WHERE s.project_id = ?1
                   AND s.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let scene_links = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_scene_links l
                 WHERE l.project_id = ?1 AND l.scene_id IN {scenes}"
            ),
            params,
        )?;

        let presentations_count = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_event_presentations p
                 WHERE p.project_id = ?1
                   AND p.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let (entity_refs, entity_refs_character, entity_refs_worldview) = query_triple(
            conn,
            &format!(
                "{cte} SELECT COUNT(*),
                  COALESCE(SUM(CASE WHEN e.entity_type = 'character' THEN 1 ELSE 0 END), 0),
                  COALESCE(SUM(CASE WHEN e.entity_type = 'worldview' THEN 1 ELSE 0 END), 0)
                 FROM novel_entity_refs e
                 WHERE e.project_id = ?1
                   AND e.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let review_issues = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_review_issues i
                 WHERE i.project_id = ?1 AND (
                   i.chapter_id IN (SELECT chapter_id FROM target_chapters)
                   OR i.revision_id IN (
                     SELECT r.id FROM novel_manuscript_revisions r
                     WHERE r.project_id = ?1
                       AND r.chapter_id IN (SELECT chapter_id FROM target_chapters)
                   )
                 )"
            ),
            params,
        )?;

        // 卷目标：轮次除章节定位外，`scope_volume_id` 也会被 SET NULL。
        let review_rounds_sql = if is_volume {
            format!(
                "{cte} SELECT COUNT(*) FROM novel_review_rounds r
                 WHERE r.project_id = ?1 AND (
                   r.scope_chapter_id IN (SELECT chapter_id FROM target_chapters)
                   OR r.scope_volume_id = ?2
                 )"
            )
        } else {
            format!(
                "{cte} SELECT COUNT(*) FROM novel_review_rounds r
                 WHERE r.project_id = ?1
                   AND r.scope_chapter_id IN (SELECT chapter_id FROM target_chapters)"
            )
        };
        let review_rounds = query_count(conn, &review_rounds_sql, params)?;

        let arc_nodes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_character_arc_nodes n
                 WHERE n.project_id = ?1
                   AND n.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let relation_stages = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_relation_stages s
                 WHERE s.project_id = ?1
                   AND s.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let outline_nodes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_outline_nodes n
                 WHERE n.project_id = ?1
                   AND n.target_chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let thread_status_history = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_story_thread_status_history h
                 WHERE h.project_id = ?1
                   AND h.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let continuity_finding_scopes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_findings f
                 WHERE f.project_id = ?1 AND (
                   f.scope_chapter_id IN (SELECT chapter_id FROM target_chapters)
                   OR f.scope_scene_id IN {scenes}
                 )"
            ),
            params,
        )?;

        let story_thread_link_chapters = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_story_thread_links l
                 WHERE l.project_id = ?1 AND l.target_type = 'chapter'
                   AND l.target_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;
        let story_thread_link_scenes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_story_thread_links l
                 WHERE l.project_id = ?1 AND l.target_type = 'scene'
                   AND l.target_id IN {scenes}"
            ),
            params,
        )?;
        let story_thread_links = story_thread_link_chapters + story_thread_link_scenes;

        let continuity_finding_targets = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_findings f
                 WHERE f.project_id = ?1 AND (
                   (f.target_type = 'chapter'
                     AND f.target_id IN (SELECT chapter_id FROM target_chapters))
                   OR (f.target_type = 'scene' AND f.target_id IN {scenes})
                   OR (f.target_type = 'presentation' AND f.target_id IN {presentations})
                 )"
            ),
            params,
        )?;

        let continuity_evidence = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_finding_evidence e
                 WHERE e.project_id = ?1 AND (
                   (e.ref_type = 'chapter'
                     AND e.ref_id IN (SELECT chapter_id FROM target_chapters))
                   OR (e.ref_type = 'scene' AND e.ref_id IN {scenes})
                   OR (e.ref_type = 'presentation' AND e.ref_id IN {presentations})
                 )"
            ),
            params,
        )?;

        let continuity_runs = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_runs r
                 WHERE r.project_id = ?1 AND (
                   (r.scope_kind = 'chapter'
                     AND r.scope_id IN (SELECT chapter_id FROM target_chapters))
                   OR (r.scope_kind = 'scene' AND r.scope_id IN {scenes})
                 )"
            ),
            params,
        )?;

        let chapter_research = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_chapter_research r
                 WHERE r.project_id=?1 AND r.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let object_research_preserved = query_count(
            conn, &format!(
                "{cte} SELECT COUNT(*) FROM novel_object_research r
                 WHERE r.project_id=?1 AND r.target_kind='scene' AND r.target_id IN {scenes}"
            ), params,
        )?;

        // 失去全部呈现的事件：在目标章节/卷内有呈现，且在目标范围外没有任何呈现。
        let lost_events = format!(
            "SELECT DISTINCT p.event_id FROM novel_event_presentations p
             WHERE p.project_id = ?1
               AND p.chapter_id IN (SELECT chapter_id FROM target_chapters)
               AND NOT EXISTS (
                 SELECT 1 FROM novel_event_presentations q
                 WHERE q.project_id = ?1 AND q.event_id = p.event_id
                   AND q.chapter_id NOT IN (SELECT chapter_id FROM target_chapters)
               )"
        );
        let timeline_events = query_count(
            conn,
            &format!("{cte} SELECT COUNT(*) FROM ({lost_events})"),
            params,
        )?;
        let timeline_event_links = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_timeline_event_links l
                 WHERE l.project_id = ?1 AND l.event_id IN ({lost_events})"
            ),
            params,
        )?;

        let mut pending = conn.prepare(&format!(
            "{cte} SELECT id FROM novel_beta_read_feedback WHERE project_id=?1 AND issue_id IS NULL
             AND chapter_id IN (SELECT chapter_id FROM target_chapters) ORDER BY id"
        ))?;
        let pending_beta_feedback_ids = pending.query_map(params, |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        Ok(NovelDeleteImpact {
            target_kind: target_kind.to_string(),
            chapter_count,
            word_count,
            cascade: NovelDeleteImpactCascade {
                revisions,
                revision_word_count,
                scenes: scenes_count,
                scene_links,
                presentations: presentations_count,
                entity_refs,
                entity_refs_character,
                entity_refs_worldview,
            },
            nulled: NovelDeleteImpactNulled {
                review_issues,
                review_rounds,
                arc_nodes,
                relation_stages,
                outline_nodes,
                thread_status_history,
                continuity_finding_scopes,
            },
            weak_invalid: NovelDeleteImpactWeakInvalid {
                pending_beta_feedback: pending_beta_feedback_ids.len(),
                story_thread_links,
                story_thread_link_chapters,
                story_thread_link_scenes,
                continuity_finding_targets,
                continuity_evidence,
                continuity_runs,
                chapter_research,
                object_research_preserved,
            },
            preserved: NovelDeleteImpactPreserved {
                timeline_events,
                timeline_event_links,
            },
            pending_beta_feedback_ids,
        })
    })()
}
