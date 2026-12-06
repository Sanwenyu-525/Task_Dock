use rusqlite::{params, Connection, OptionalExtension};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::types::{CandidateDecision, NovelCandidate, SaveCandidate};

pub(super) fn identifier(raw: &str) -> AppResult<String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
        return Err(AppError::Validation("笔记标识非法".into()));
    }
    Ok(id.to_owned())
}

pub(super) fn reason(raw: &str) -> AppResult<String> {
    let reason = raw.trim();
    if reason.chars().count() > 4000 || reason.contains('\0') {
        return Err(AppError::Validation(
            "候选原因超过 4000 字符或含非法字符".into(),
        ));
    }
    Ok(reason.into())
}

pub(super) fn note_exists(conn: &Connection, id: &str) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM notes WHERE id=?1)",
        [id],
        |r| r.get(0),
    )?)
}

pub(super) fn get_in_conn(conn: &Connection, id: &str) -> AppResult<Option<NovelCandidate>> {
    let row: Option<(String, String, String, String, String, Option<String>, i64, String)> = conn.query_row(
        "SELECT note_id,sample,research_note_ids,status,reason,project_id,revision,decisions_json
         FROM novel_candidates WHERE note_id=?1", [id],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?)),
    ).optional()?;
    row.map(|row| {
        Ok(NovelCandidate {
            note_id: row.0,
            sample: row.1,
            research_note_ids: serde_json::from_str(&row.2)?,
            status: row.3,
            reason: row.4,
            project_id: row.5,
            revision: row.6,
            history: serde_json::from_str(&row.7)?,
        })
    })
    .transpose()
}

pub fn get_impl(db: &Db, note_id: &str) -> AppResult<Option<NovelCandidate>> {
    let id = identifier(note_id)?;
    db.with_read(|conn| get_in_conn(conn, &id))
}

pub fn save_impl(db: &Db, mut input: SaveCandidate) -> AppResult<NovelCandidate> {
    input.note_id = identifier(&input.note_id)?;
    input.reason = reason(&input.reason)?;
    crate::commands::project_workspace::validate_chapter_body(&input.sample)?;
    if !matches!(input.status.as_str(), "candidate" | "shelved") {
        return Err(AppError::Validation("只能保存为候选或搁置状态".into()));
    }
    if input.status == "shelved" && input.reason.is_empty() {
        return Err(AppError::Validation("搁置候选需要填写原因".into()));
    }
    if input.expected_revision < 0 || input.research_note_ids.len() > 100 {
        return Err(AppError::Validation(
            "候选版本非法或调研笔记超过 100 条".into(),
        ));
    }
    let mut research = Vec::new();
    for id in &input.research_note_ids {
        let id = identifier(id)?;
        if id == input.note_id {
            return Err(AppError::Validation(
                "灵感笔记不能同时作为其调研笔记".into(),
            ));
        }
        if !research.contains(&id) {
            research.push(id);
        }
    }
    db.with_transaction(|conn| {
        let previous = get_in_conn(conn, &input.note_id)?;
        let current_revision = previous.as_ref().map(|v| v.revision).unwrap_or(0);
        if input.expected_revision != current_revision {
            return Err(AppError::Conflict("候选已在其他位置更新，请重新读取后保存".into()));
        }
        if previous.as_ref().is_some_and(|v| v.status == "adopted") {
            return Err(AppError::Conflict("候选已正式立项，原样稿保持只读".into()));
        }
        if previous.is_none() && !note_exists(conn, &input.note_id)? {
            return Err(AppError::NotFound("灵感笔记不存在，不能建立新候选".into()));
        }
        for id in &research {
            let retained = previous.as_ref().is_some_and(|v| v.research_note_ids.contains(id));
            if !retained && !note_exists(conn, id)? {
                return Err(AppError::NotFound("所选调研笔记不存在，请重新选择".into()));
            }
        }
        if let Some(current) = previous.as_ref() {
            if current.sample == input.sample && current.research_note_ids == research
                && current.status == input.status && current.reason == input.reason {
                return Ok(current.clone());
            }
        }
        let now = now_iso();
        let mut history = previous.as_ref().map(|v| v.history.clone()).unwrap_or_default();
        if input.status == "shelved" && previous.as_ref().is_none_or(|v| v.status != input.status || v.reason != input.reason) {
            history.push(CandidateDecision { status: input.status.clone(), reason: input.reason.clone() });
        }
        conn.execute("INSERT INTO novel_candidates(note_id,sample,research_note_ids,status,reason,revision,created_at,updated_at,decisions_json)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?7,?8) ON CONFLICT(note_id) DO UPDATE SET sample=excluded.sample,
            research_note_ids=excluded.research_note_ids,status=excluded.status,reason=excluded.reason,
            revision=excluded.revision,updated_at=excluded.updated_at,decisions_json=excluded.decisions_json",
            params![input.note_id,input.sample,serde_json::to_string(&research)?,input.status,input.reason,current_revision+1,now,serde_json::to_string(&history)?])?;
        get_in_conn(conn, &input.note_id)?.ok_or_else(|| AppError::NotFound("候选保存后读取失败".into()))
    })
}
