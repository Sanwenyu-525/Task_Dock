use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{gate, types::*};

pub(super) const ROUND_SELECT: &str =
    "SELECT id,project_id,export_id,reader,created_at FROM novel_beta_read_rounds";
const FEEDBACK_SELECT: &str = "SELECT f.id,f.project_id,f.round_id,f.chapter_id,f.title,f.body,
    f.created_at,f.issue_id,EXISTS(SELECT 1 FROM novel_review_issues i
    WHERE i.id=f.issue_id AND i.project_id=f.project_id) FROM novel_beta_read_feedback f";

pub(super) fn round_from_row(row: &Row<'_>) -> rusqlite::Result<BetaReadRound> {
    Ok(BetaReadRound {
        id: row.get(0)?,
        project_id: row.get(1)?,
        export_id: row.get(2)?,
        reader: row.get(3)?,
        created_at: row.get(4)?,
    })
}

fn feedback_from_row(row: &Row<'_>) -> rusqlite::Result<BetaReadFeedback> {
    Ok(BetaReadFeedback {
        id: row.get(0)?,
        project_id: row.get(1)?,
        round_id: row.get(2)?,
        chapter_id: row.get(3)?,
        title: row.get(4)?,
        body: row.get(5)?,
        created_at: row.get(6)?,
        issue_id: row.get(7)?,
        issue_available: row.get(8)?,
        source_available: false,
    })
}

pub(super) fn read_round(conn: &Connection, project: &str, id: &str) -> AppResult<BetaReadRound> {
    let row = conn
        .query_row(
            &format!("{ROUND_SELECT} WHERE project_id=?1 AND id=?2"),
            params![project, id],
            round_from_row,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("试读登记不存在或不属于当前作品".into()))?;
    gate::id(&row.export_id)?;
    gate::text(&row.reader, "试读者", 160, false)?;
    Ok(row)
}

pub(super) fn read_feedback(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<BetaReadFeedback> {
    let row = conn
        .query_row(
            &format!("{FEEDBACK_SELECT} WHERE f.project_id=?1 AND f.id=?2"),
            params![project, id],
            feedback_from_row,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("试读反馈不存在或不属于当前作品".into()))?;
    validate_feedback(&row)?;
    Ok(row)
}

pub(super) fn validate_feedback(row: &BetaReadFeedback) -> AppResult<()> {
    gate::id(&row.id)?;
    gate::id(&row.project_id)?;
    gate::id(&row.round_id)?;
    if let Some(chapter) = row.chapter_id.as_deref() {
        gate::id(chapter)?;
    }
    if let Some(issue) = row.issue_id.as_deref() {
        gate::id(issue)?;
    }
    gate::text(&row.title, "反馈标题", 200, false)?;
    gate::text(&row.body, "反馈内容", 4000, true)?;
    Ok(())
}

pub fn snapshot_impl(db: &Db, project: &str) -> AppResult<BetaReadSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = snapshot_in_conn(&tx, project)?;
        tx.commit()?;
        Ok(result)
    })
}

fn snapshot_in_conn(conn: &Connection, project: &str) -> AppResult<BetaReadSnapshot> {
    ensure_novel_project(conn, project, false)?;
    let mut stmt = conn.prepare(&format!(
        "{ROUND_SELECT} WHERE project_id=?1 ORDER BY created_at DESC,id DESC LIMIT ?2"
    ))?;
    let rounds = stmt
        .query_map(params![project, (MAX_ROUNDS + 1) as i64], round_from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    let mut stmt = conn.prepare(&format!(
        "{FEEDBACK_SELECT} WHERE f.project_id=?1 ORDER BY f.created_at DESC,f.id DESC LIMIT ?2"
    ))?;
    let mut feedback = stmt
        .query_map(
            params![project, (MAX_FEEDBACK + 1) as i64],
            feedback_from_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    if rounds.len() > MAX_ROUNDS || feedback.len() > MAX_FEEDBACK {
        return Err(AppError::Validation(
            "试读历史超过读取上限，请先检查数据完整性".into(),
        ));
    }
    for round in &rounds {
        gate::id(&round.id)?;
        gate::id(&round.export_id)?;
        gate::text(&round.reader, "试读者", 160, false)?;
    }
    let by_id: HashMap<_, _> = rounds.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut availability = HashMap::new();
    for row in &mut feedback {
        validate_feedback(row)?;
        if let Some(round) = by_id.get(row.round_id.as_str()) {
            let key = (round.export_id.clone(), row.chapter_id.clone());
            row.source_available = if let Some(known) = availability.get(&key) {
                *known
            } else {
                let value = gate::source_available(
                    conn,
                    project,
                    &round.export_id,
                    row.chapter_id.as_deref(),
                )?;
                availability.insert(key, value);
                value
            };
        }
    }
    Ok(BetaReadSnapshot { rounds, feedback })
}
