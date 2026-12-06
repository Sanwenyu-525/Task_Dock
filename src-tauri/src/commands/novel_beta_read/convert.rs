use rusqlite::{params, OptionalExtension};

use crate::agent_access::{Principal, Source};
use crate::commands::novel_revisions::{review_issue_save_in_conn, NovelReviewIssueDraft};
use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{gate, store, types::*};

pub fn feedback_convert_impl(
    db: &Db,
    project: &str,
    feedback: &str,
    review_round: &str,
) -> AppResult<BetaReadConversion> {
    let feedback = gate::id(feedback)?;
    let review_round = gate::id(review_round)?;
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project, true)?;
        let row = store::read_feedback(conn, project, &feedback)?;
        let source = store::read_round(conn, project, &row.round_id)?;
        if let Some(issue) = row.issue_id {
            let saved_round: Option<String> = conn
                .query_row(
                    "SELECT round_id FROM novel_review_issues WHERE project_id=?1 AND id=?2",
                    params![project, issue],
                    |r| r.get(0),
                )
                .optional()?;
            return match saved_round {
                Some(round) if round == review_round => Ok(BetaReadConversion {
                    issue_id: issue,
                    created: false,
                }),
                Some(_) => Err(AppError::Conflict(
                    "反馈已转入另一个审校轮次，请打开原问题".into(),
                )),
                None => Err(AppError::Conflict(
                    "反馈曾转换的问题已删除；历史关联保留，不能重复生成".into(),
                )),
            };
        }
        gate::ensure_export(conn, project, &source.export_id)?;
        let revision = row
            .chapter_id
            .as_deref()
            .map(|chapter| {
                let original = gate::exported_chapter(conn, project, &source.export_id, chapter)?;
                gate::ensure_live_revision(conn, project, chapter, &original, true)?;
                Ok::<_, AppError>(original.revision_id)
            })
            .transpose()?;
        gate::ensure_review_scope(conn, project, &review_round, row.chapter_id.as_deref())?;
        let saved = review_issue_save_in_conn(
            conn,
            project,
            None,
            NovelReviewIssueDraft {
                round_id: review_round,
                issue_type: "other".into(),
                severity: "medium".into(),
                title: row.title,
                description: row.body,
                status: "open".into(),
                chapter_id: row.chapter_id,
                scene_id: None,
                revision_id: revision,
                evidence: String::new(),
                suggested_action: String::new(),
                source: "human".into(),
                source_detail: format!("{SOURCE_MARKER}{}", row.id),
                status_reason: "作者将试读反馈转为审校问题".into(),
            },
            None,
            &Principal::local(Source::Ui),
        )?;
        let changed = conn.execute(
            "UPDATE novel_beta_read_feedback SET issue_id=?3
             WHERE project_id=?1 AND id=?2 AND issue_id IS NULL",
            params![project, feedback, saved.id],
        )?;
        if changed != 1 {
            return Err(AppError::Conflict("试读反馈关联已变化，请重新读取".into()));
        }
        Ok(BetaReadConversion {
            issue_id: saved.id,
            created: true,
        })
    })
}
