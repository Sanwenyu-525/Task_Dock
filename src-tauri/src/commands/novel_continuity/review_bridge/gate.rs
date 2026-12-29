use super::*;
use crate::commands::novel_revisions::{content_hash, read_review_round_in_conn, NovelReviewRound};
use serde_json::{json, Value};

pub(super) struct Prepared {
    pub preview: ContinuityReviewPreview,
    pub finding: VersionedContinuityFinding,
    pub chapter_id: Option<String>,
    pub scene_id: Option<String>,
    pub content: Option<String>,
}

pub(super) fn id(value: &str) -> AppResult<String> {
    let value = validate_text(value, "连续性审校记录标识", 200, false)?;
    if value.chars().any(char::is_control) {
        return Err(AppError::Validation("记录标识含非法控制字符".into()));
    }
    Ok(value)
}

// 便携恢复即使还原完全相同的业务字段，也会旋转本机代次；旧确认不能跨越恢复。
pub(super) fn review_restore_epoch(conn: &Connection) -> AppResult<Option<String>> {
    let pending: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM application_settings WHERE key=?1)",
        [crate::commands::backup::RESTORE_COMMIT_KEY],|row|row.get(0),
    )?;
    if pending {
        return Err(AppError::Conflict("备份恢复尚未完成，请在恢复结束后重新预览转审校".into()));
    }
    let raw: Option<String> = conn.query_row(
        "SELECT value FROM application_settings WHERE key=?1",
        [crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],|row|row.get(0),
    ).optional()?;
    raw.map(|value| {
        let invalid=||AppError::Conflict("备份恢复代次无法核对，请检查恢复状态后重新预览".into());
        let epoch: String=serde_json::from_str(&value).map_err(|_|invalid())?;
        if epoch.trim().is_empty() { return Err(invalid()); }
        Ok(epoch)
    }).transpose()
}

pub(super) fn prepare(
    conn: &Connection,
    project: &str,
    finding: &str,
    round: &str,
) -> AppResult<Prepared> {
    ensure_project(conn, project, false)?;
    let restore_epoch = review_restore_epoch(conn)?;
    let finding = read_versioned_finding(conn, project, &id(finding)?)?;
    let round = read_review_round_in_conn(conn, project, &id(round)?)?;
    let project_active: bool = conn.query_row(
        "SELECT status='active' FROM workspace_projects WHERE id=?1",
        [project],
        |r| r.get(0),
    )?;
    let existing = store::read_source(conn, project, &finding.finding.id, true)?;
    let data = load_data(conn, project)?;
    let current = &finding.finding;
    let scene_id = current
        .scope_scene_id
        .clone()
        .or_else(|| (current.target_type == "scene").then(|| current.target_id.clone()));
    let chapter_id = current
        .scope_chapter_id
        .clone()
        .or_else(|| {
            scene_id
                .as_ref()
                .and_then(|scene| data.scenes.get(scene).map(|s| s.chapter_id.clone()))
        })
        .or_else(|| (current.target_type == "chapter").then(|| current.target_id.clone()));
    let chapter_state = chapter_id
        .as_deref()
        .map(|chapter| {
            conn.query_row(
                "SELECT content,updated_at FROM novel_active_chapters WHERE project_id=?1 AND id=?2",
                params![project, chapter],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
        })
        .transpose()?
        .flatten();
    let chapter_revision = match (&chapter_id, &chapter_state) {
        (Some(chapter), Some((_, updated_at))) => Some(
            crate::commands::novel_revisions::chapter_version(conn, chapter, updated_at)?,
        ),
        _ => None,
    };
    let content = chapter_state.map(|(content, _)| content);
    let chapter_baseline = match (&chapter_id, &content) {
        (Some(chapter), Some(content)) => {
            let hash = content_hash(content);
            let revision_id = conn
                .query_row(
                    "SELECT id FROM novel_manuscript_revisions
                WHERE project_id=?1 AND chapter_id=?2 AND content_sha256=?3 AND content=?4
                ORDER BY revision_no DESC LIMIT 1",
                    params![project, chapter, hash, content],
                    |r| r.get::<_, String>(0),
                )
                .optional()?;
            Some(ContinuityReviewChapterBaseline {
                chapter_id: chapter.clone(),
                content_sha256: hash,
                will_create_snapshot: revision_id.is_none(),
                revision_id,
            })
        }
        _ => None,
    };
    let blocked_reason = if let Some(link) = &existing {
        if link.review_round_id != round.id {
            "该发现已转入另一个审校轮次，请打开原问题".into()
        } else if !link.issue_available {
            "原审校问题已删除；来源保留，不能重复生成".into()
        } else {
            "该发现已关联审校问题".into()
        }
    } else if !project_active {
        "项目已归档，连续性转审校只读".into()
    } else {
        conversion_block(
            conn,
            current,
            &round,
            &data,
            chapter_id.as_deref(),
            scene_id.as_deref(),
            content.is_some(),
        )?
    };
    let fingerprint = json!({"projectId":project,"restoreEpoch":restore_epoch,"finding":current,"findingRevision":finding.revision,
        "round":round,"chapterBaseline":chapter_baseline,"chapterRevision":chapter_revision,"blockedReason":blocked_reason,
        "existing":existing.as_ref().map(|row|&row.id)});
    let preview_hash = crate::agent_access::domains::idempotency::fingerprint(
        "novel.continuity_finding.convert_review",
        &fingerprint,
    );
    let preview = ContinuityReviewPreview {
        project_id: project.into(),
        finding: ContinuityReviewFindingSummary {
            id: current.id.clone(),
            revision: finding.revision,
            title: current.title.clone(),
            status: current.status.clone(),
            source: current.source.clone(),
        },
        review_round: ContinuityReviewRoundSummary {
            id: round.id,
            revision: round.revision,
            name: round.name,
            status: round.status,
            scope_kind: round.scope_kind,
        },
        chapter_baseline,
        can_convert: blocked_reason.is_empty(),
        blocked_reason,
        preview_hash,
        existing,
    };
    Ok(Prepared {
        preview,
        finding,
        chapter_id,
        scene_id,
        content,
    })
}

fn conversion_block(
    conn: &Connection,
    finding: &NovelContinuityFinding,
    round: &NovelReviewRound,
    data: &ContinuityData,
    chapter: Option<&str>,
    scene: Option<&str>,
    chapter_exists: bool,
) -> AppResult<String> {
    if !matches!(finding.status.as_str(), "new" | "accepted") {
        return Ok("仅待确认或已接受的发现可转入审校；请先重新检查并核实原发现".into());
    }
    if !finding.scope_valid
        || !data.target_exists(&finding.target_type, &finding.target_id)
        || (chapter.is_some() && !chapter_exists)
        || !finding
            .evidence
            .iter()
            .all(|e| data.evidence_ref_exists(&e.ref_type, &e.ref_id))
    {
        return Ok("发现的目标、范围或证据已失效，请重新检查后再转换".into());
    }
    if !round.scope_valid || !matches!(round.status.as_str(), "planned" | "active") {
        return Ok("请选择范围有效且尚未结束的审校轮次".into());
    }
    let matches = match round.scope_kind.as_str() {
        "book" => true,
        "volume" => match chapter {
            Some(chapter) => {
                let volume: Option<String> = conn.query_row(
                    "SELECT volume_id FROM novel_active_chapters WHERE project_id=?1 AND id=?2",
                    params![finding.project_id, chapter],
                    |r| r.get(0),
                )?;
                volume.is_some() && volume == round.scope_volume_id
            }
            None => false,
        },
        "chapter" => chapter.is_some() && chapter == round.scope_chapter_id.as_deref(),
        "scene" => {
            scene.is_some()
                && scene == round.scope_scene_id.as_deref()
                && chapter == round.scope_chapter_id.as_deref()
        }
        _ => false,
    };
    if !matches {
        return Ok("发现与审校范围不匹配；无章节定位的发现请选择全书轮次".into());
    }
    if finding.source != "ai_suggestion" {
        let selected = selected_rules(&[finding.rule_id.clone()])?;
        let candidates = build_candidates(data, &selected);
        let current = candidates
            .iter()
            .find(|row| row.fingerprint == finding.fingerprint);
        if !current.is_some_and(|row| candidate_stamp(row) == finding_stamp(finding)) {
            return Ok("规则输入已变化，原发现需要重新检查；本次不会转换过期证据".into());
        }
    }
    Ok(String::new())
}

fn sorted_evidence(mut values: Vec<Value>) -> Vec<Value> {
    values.sort_by_key(|value| value.to_string());
    values
}
fn candidate_stamp(row: &Candidate) -> Value {
    json!({"ruleVersion":row.rule_version,"title":row.title,"explanation":row.explanation,
        "targetLabel":row.target_label,"chapter":row.scope_chapter_id,"scene":row.scope_scene_id,
        "evidence":sorted_evidence(row.evidence.iter().map(|e|
            json!([e.ref_type,e.ref_id,e.role,e.label,e.excerpt])).collect())})
}
fn finding_stamp(row: &NovelContinuityFinding) -> Value {
    json!({"ruleVersion":row.rule_version,"title":row.title,"explanation":row.explanation,
        "targetLabel":row.target_label,"chapter":row.scope_chapter_id,"scene":row.scope_scene_id,
        "evidence":sorted_evidence(row.evidence.iter().map(|e|
            json!([e.ref_type,e.ref_id,e.role,e.label,e.excerpt])).collect())})
}
