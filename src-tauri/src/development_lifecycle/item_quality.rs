//! 开发事项的逐条人工验收（v168）。
//!
//! 事项没有 Planning 的固定验收标准字段，验收条目由本次登记人列明并随记录保存；
//! 记录只追加不可覆盖，事项内容或修订变化后旧结论标为待复验。

use super::links;
use crate::{
    collab::{
        actor::Actor,
        util::{new_id, now_iso, sha256_bytes, validate_text},
    },
    commands::development_workspace::ensure_development_project,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemCriterionResult {
    pub criterion: String,
    pub verdict: String,
    pub note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemReview {
    pub id: String,
    pub item_revision: String,
    pub criteria_version: String,
    pub code_snapshot: String,
    pub results: Vec<ItemCriterionResult>,
    pub actor: String,
    pub at: String,
    pub current: bool,
    pub stale_reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemQuality {
    pub item_id: String,
    pub title: String,
    pub stage: String,
    pub status: String,
    pub status_label: String,
    pub revision: String,
    pub scope_version: String,
    pub code_snapshot: Option<String>,
    pub history: Vec<ItemReview>,
    pub truncated: bool,
    pub read_only: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemAcceptanceInput {
    pub operation_id: String,
    pub expected_revision: String,
    pub expected_scope_version: String,
    pub code_snapshot: String,
    pub results: Vec<ItemCriterionResult>,
}

pub(super) fn status_label(status: &str) -> &str {
    match status {
        "todo" => "待办",
        "doing" => "进行中",
        "blocked" => "受阻",
        "done" => "已完成",
        "archived" => "归档",
        other => other,
    }
}

pub(super) fn scope_version(title: &str, stage: &str, status: &str, updated_at: &str) -> String {
    let payload = serde_json::to_vec(&(title, stage, status, updated_at)).unwrap_or_default();
    sha256_bytes(&payload)
}

struct Snapshot {
    title: String,
    stage: String,
    status: String,
    revision: String,
    scope_version: String,
    read_only: bool,
}

fn snapshot(conn: &Connection, root: &str, item_id: &str) -> AppResult<Snapshot> {
    let (_, project_status) = ensure_development_project(conn, root, false)?;
    let row: Option<(String, String, String, String)> = conn
        .query_row(
            "SELECT title,stage,status,updated_at FROM workspace_items WHERE id=?1 AND project_id=?2",
            params![item_id, root],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let (title, stage, status, revision) =
        row.ok_or_else(|| AppError::NotFound("开发事项不存在或不属于该项目".into()))?;
    let scope_version = scope_version(&title, &stage, &status, &revision);
    let read_only = project_status != "active" || status == "archived";
    Ok(Snapshot {
        title,
        stage,
        status,
        revision,
        scope_version,
        read_only,
    })
}

pub fn read_item(db: &Db, root: &str, item_id: &str) -> AppResult<ItemQuality> {
    db.with_read(|conn| {
        let snap = snapshot(conn, root, item_id)?;
        let mut stmt = conn.prepare(
            "SELECT id,item_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at
             FROM development_item_reviews WHERE workspace_project_id=?1 AND item_id=?2
             ORDER BY created_at DESC,rowid DESC LIMIT 101",
        )?;
        let mut rows = stmt.query(params![root, item_id])?;
        let mut history = Vec::new();
        let mut truncated = false;
        while let Some(row) = rows.next()? {
            if history.len() == 100 {
                truncated = true;
                break;
            }
            let id: String = row.get(0)?;
            let item_revision: String = row.get(1)?;
            let criteria_version: String = row.get(2)?;
            let saved_scope: String = row.get(3)?;
            let code_snapshot: String = row.get(4)?;
            let raw_results: String = row.get(5)?;
            let results: Vec<ItemCriterionResult> = serde_json::from_str(&raw_results)?;
            let current = item_revision == snap.revision && saved_scope == snap.scope_version;
            history.push(ItemReview {
                id,
                item_revision,
                criteria_version,
                code_snapshot,
                results,
                actor: row.get(6)?,
                at: row.get(7)?,
                current,
                stale_reason: if current {
                    None
                } else {
                    Some("事项内容或修订已变化，待复验".into())
                },
            });
        }
        drop(rows);
        drop(stmt);
        let code_snapshot = history.first().map(|r| r.code_snapshot.clone());
        Ok(ItemQuality {
            item_id: item_id.to_string(),
            title: snap.title,
            stage: snap.stage,
            status: snap.status.clone(),
            status_label: status_label(&snap.status).into(),
            revision: snap.revision,
            scope_version: snap.scope_version,
            code_snapshot,
            history,
            truncated,
            read_only: snap.read_only,
        })
    })
}

pub fn accept_item(
    db: &Db,
    root: &str,
    item_id: &str,
    input: &ItemAcceptanceInput,
) -> AppResult<String> {
    let actor = Actor::ui();
    let digest = links::request_digest(&(item_id, input))?;
    let op = validate_text(&input.operation_id, "操作标识", 180, true)?;
    db.with_transaction(|conn| {
        let snap = snapshot(conn, root, item_id)?;
        if snap.read_only {
            return Err(AppError::Forbidden(if snap.status == "archived" {
                "已归档事项只能查看验收历史".into()
            } else {
                "项目已归档，验收只读".into()
            }));
        }
        if let Some(id) = links::operation_replay(conn, &actor, root, &op, "item_accept", &digest)? {
            return Ok(id);
        }
        if snap.revision != input.expected_revision || snap.scope_version != input.expected_scope_version
        {
            return Err(AppError::Conflict(
                "事项内容或修订已更新，请刷新并重新核对".into(),
            ));
        }
        let code = validate_text(&input.code_snapshot, "代码或构建快照", 256, true)?;
        if input.results.is_empty() || input.results.len() > 100 {
            return Err(AppError::Validation(
                "请先列出验收条目，再逐项记录结论（1 至 100 条）".into(),
            ));
        }
        let mut seen = std::collections::HashSet::new();
        let mut criteria = Vec::with_capacity(input.results.len());
        let mut saved = Vec::with_capacity(input.results.len());
        for result in &input.results {
            let criterion = validate_text(&result.criterion, "验收条目", 500, true)?;
            if !seen.insert(criterion.clone()) {
                return Err(AppError::Validation("验收条目不能重复".into()));
            }
            if !matches!(result.verdict.as_str(), "pass" | "fail" | "blocked" | "waived") {
                return Err(AppError::Validation("标准或验收结论不匹配".into()));
            }
            let note = validate_text(&result.note, "验收说明", 3000, result.verdict != "pass")?;
            criteria.push(criterion.clone());
            saved.push(ItemCriterionResult {
                criterion,
                verdict: result.verdict.clone(),
                note,
            });
        }
        let criteria_version = links::request_digest(&criteria)?;
        let id = new_id("item_review");
        conn.execute(
            "INSERT INTO development_item_reviews(id,workspace_project_id,item_id,item_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                id,
                root,
                item_id,
                snap.revision,
                criteria_version,
                snap.scope_version,
                code,
                serde_json::to_string(&saved)?,
                actor.id,
                now_iso()
            ],
        )?;
        links::record_operation(conn, &actor, root, &op, "item_accept", &digest, &id)?;
        Ok(id)
    })
}

#[tauri::command]
pub async fn development_lifecycle_item_quality<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    item_id: String,
) -> AppResult<ItemQuality> {
    super::artifact_tests::desktop(window, db, move |db| {
        read_item(db, &workspace_project_id, &item_id)
    })
    .await
}

#[tauri::command]
pub async fn development_lifecycle_accept_item<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    item_id: String,
    input: ItemAcceptanceInput,
) -> AppResult<String> {
    super::artifact_tests::desktop(window, db, move |db| {
        accept_item(db, &workspace_project_id, &item_id, &input)
    })
    .await
}