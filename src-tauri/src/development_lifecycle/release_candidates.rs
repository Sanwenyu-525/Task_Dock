//! Search project-owned release objects independently of the legacy recent-200 snapshot.

use super::{release_manifest::Trace, scope, LifecycleRequest};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tauri::State;

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CandidateRequest {
    pub workspace_project_id: String,
    pub kind: String,
    pub query: Option<String>,
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidatePage {
    pub items: Vec<Trace>,
    pub total: i64,
    pub next_cursor: Option<String>,
    pub read_only: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    fingerprint: String,
    updated_at: String,
    id: String,
}

pub fn read(db: &Db, request: &CandidateRequest) -> AppResult<CandidatePage> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let page = read_page(&tx, request)?;
        tx.commit()?;
        Ok(page)
    })
}

fn source(kind: &str) -> AppResult<&'static str> {
    match kind {
        "deliverable" => Ok("SELECT id,title,
            status||CASE WHEN target_path<>'' THEN ' · '||target_path ELSE '' END||
            CASE WHEN external_url<>'' THEN ' · '||external_url ELSE '' END||
            CASE WHEN evidence<>'' THEN ' · '||evidence ELSE '' END AS detail,updated_at,
            title||char(10)||target_path||char(10)||external_url||char(10)||evidence AS search_text
            FROM project_deliverables WHERE project_id=?1"),
        "build" => Ok("SELECT l.id,l.build_id AS title,
            '构建关联 '||coalesce(d.name,'')||' · '||coalesce(d.root_path,'')||' · '||l.note AS detail,
            l.updated_at,l.build_id||char(10)||coalesce(d.name,'')||char(10)||
            coalesce(d.root_path,'')||char(10)||l.note AS search_text
            FROM dws_task_links l JOIN workspace_projects w ON w.id=l.project_id
            LEFT JOIN dev_projects d ON d.id=COALESCE(l.dev_project_id,w.dev_project_id)
            WHERE l.project_id=?1 AND l.build_id<>''"),
        "item" => Ok("SELECT id,title,
            status||CASE WHEN stage<>'' THEN ' · '||stage ELSE '' END||' · 更新 '||updated_at AS detail,updated_at,
            title||char(10)||stage||char(10)||status AS search_text
            FROM workspace_items WHERE project_id=?1 AND status<>'archived'"),
        _ => Err(AppError::Validation("不支持的版本候选类型".into())),
    }
}

fn read_page(conn: &Connection, request: &CandidateRequest) -> AppResult<CandidatePage> {
    let source = source(&request.kind)?;
    let query = request.query.as_deref().unwrap_or_default().trim();
    if query.chars().count() > 500 {
        return Err(AppError::Validation("搜索词过长".into()));
    }
    let limit = request.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(AppError::Validation("每页数量必须为 1 至 100".into()));
    }
    // Deliverables and build links belong to the workspace root, not a planning project.
    // Resolve the ordinary project scope so guard, root kind/status and plan integrity agree.
    let scope = scope::resolve(
        conn,
        &LifecycleRequest {
            workspace_project_id: request.workspace_project_id.clone(),
            ..Default::default()
        },
    )?;
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(&scope.root, &request.kind, query,))?)
    );
    let cursor = decode_cursor(request.cursor.as_deref(), &fingerprint)?;
    // instr is literal: %, _ and backslashes in paths never act as SQL wildcards.
    let filtered = format!(
        "WITH candidates AS ({source})
        SELECT * FROM candidates WHERE (?2='' OR instr(lower(search_text),lower(?2))>0)"
    );
    let total = conn.query_row(
        &format!("SELECT COUNT(*) FROM ({filtered})"),
        params![scope.root, query],
        |row| row.get(0),
    )?;
    let page_sql = format!(
        "SELECT id,title,detail,updated_at FROM ({filtered})
        WHERE (?3 IS NULL OR updated_at<?3 OR (updated_at=?3 AND id>?4))
        ORDER BY updated_at DESC,id LIMIT ?5"
    );
    let mut stmt = conn.prepare(&page_sql)?;
    let mut rows = stmt.query(params![
        scope.root,
        query,
        cursor.as_ref().map(|c| &c.updated_at),
        cursor.as_ref().map(|c| &c.id),
        limit + 1
    ])?;
    let mut items = Vec::new();
    let mut last = None;
    let mut has_more = false;
    while let Some(row) = rows.next()? {
        if items.len() == limit as usize {
            has_more = true;
            break;
        }
        let id: String = row.get(0)?;
        last = Some(Cursor {
            fingerprint: fingerprint.clone(),
            updated_at: row.get(3)?,
            id: id.clone(),
        });
        items.push(Trace {
            kind: request.kind.clone(),
            id,
            title: row.get(1)?,
            detail: row.get(2)?,
        });
    }
    let next_cursor = if has_more {
        last.map(|cursor| serde_json::to_vec(&cursor).map(|bytes| URL_SAFE_NO_PAD.encode(bytes)))
            .transpose()?
    } else {
        None
    };
    Ok(CandidatePage {
        items,
        total,
        next_cursor,
        read_only: scope.read_only,
    })
}

fn decode_cursor(raw: Option<&str>, fingerprint: &str) -> AppResult<Option<Cursor>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let invalid = || AppError::Validation("候选分页游标失效，请重新查找".into());
    if raw.is_empty() || raw.len() > 2048 {
        return Err(invalid());
    }
    let cursor: Cursor =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(raw).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
    if cursor.fingerprint != fingerprint || cursor.id.is_empty() || cursor.id.len() > 200 {
        return Err(invalid());
    }
    Ok(Some(cursor))
}

#[tauri::command]
pub async fn development_lifecycle_release_candidates(
    db: State<'_, Arc<Db>>,
    request: CandidateRequest,
) -> AppResult<CandidatePage> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || read(&db, &request))
        .await
        .map_err(|error| AppError::Unavailable(format!("版本候选查询任务失败：{error}")))?
}
