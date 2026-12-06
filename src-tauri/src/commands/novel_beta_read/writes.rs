use rusqlite::{params, Connection};

use crate::agents::now_iso;
use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{gate, store, types::*};

fn ensure_capacity(conn: &Connection, table: &str, project: &str, max: usize) -> AppResult<()> {
    let count: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
        [project],
        |r| r.get(0),
    )?;
    if count >= max as i64 {
        return Err(AppError::Validation(format!("试读记录已达 {max} 条上限")));
    }
    Ok(())
}

pub fn round_create_impl(
    db: &Db,
    project: &str,
    export: &str,
    reader: &str,
) -> AppResult<BetaReadRound> {
    let export = gate::id(export)?;
    let reader = gate::text(reader, "试读者", 160, false)?;
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project, true)?;
        gate::ensure_export(conn, project, &export)?;
        ensure_capacity(conn, "novel_beta_read_rounds", project, MAX_ROUNDS)?;
        let row = BetaReadRound {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: project.into(),
            export_id: export,
            reader,
            created_at: now_iso(),
        };
        conn.execute(
            "INSERT INTO novel_beta_read_rounds(id,project_id,export_id,reader,created_at)
             VALUES (?1,?2,?3,?4,?5)",
            params![
                row.id,
                row.project_id,
                row.export_id,
                row.reader,
                row.created_at
            ],
        )?;
        Ok(row)
    })
}

pub fn feedback_create_impl(
    db: &Db,
    project: &str,
    round: &str,
    chapter: Option<&str>,
    title: &str,
    body: &str,
) -> AppResult<BetaReadFeedback> {
    let round = gate::id(round)?;
    // 显式空标识不能悄悄变成全书意见，避免改变作者所选范围。
    let chapter = chapter.map(gate::id).transpose()?;
    let title = gate::text(title, "反馈标题", 200, false)?;
    let body = gate::text(body, "反馈内容", 4000, true)?;
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project, true)?;
        let source = store::read_round(conn, project, &round)?;
        gate::ensure_export(conn, project, &source.export_id)?;
        if let Some(chapter) = chapter.as_deref() {
            gate::exported_chapter(conn, project, &source.export_id, chapter)?;
        }
        ensure_capacity(conn, "novel_beta_read_feedback", project, MAX_FEEDBACK)?;
        let source_available = gate::source_available(conn, project, &source.export_id, chapter.as_deref())?;
        let row = BetaReadFeedback {
            id: uuid::Uuid::new_v4().to_string(), project_id: project.into(), round_id: round,
            chapter_id: chapter, title, body, created_at: now_iso(), issue_id: None,
            issue_available: false,
            source_available,
        };
        conn.execute(
            "INSERT INTO novel_beta_read_feedback(id,project_id,round_id,chapter_id,title,body,created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![row.id,row.project_id,row.round_id,row.chapter_id,row.title,row.body,row.created_at],
        )?;
        Ok(row)
    })
}
