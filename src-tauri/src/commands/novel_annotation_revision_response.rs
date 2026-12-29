//! Private, device-local annotation Agent responses. No generic report, model
//! dispatch, manuscript write, annotation mutation or portable export path.
use crate::{
    agent_access::{Identity, Principal, Source},
    agents::now_iso,
    commands::{
        novel_annotation_revision::{
            annotation_revision_evidence_in_conn, annotation_revision_proposal_preview_in_conn,
            annotation_revision_restore_epoch, parse_external_proposal, validate_external_proposal,
            AnnotationRevisionProposalPreview,
        },
        novel_annotation_revision_request::{
            annotation_revision_handoff_evidence_in_conn, authorized_revision_request_in_conn,
            AnnotationRevisionRequestReceipt,
        },
        novel_revisions::content_hash,
    },
    db::Db,
    error::{AppError, AppResult},
    mcp::auth,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

pub const MIGRATION_180: (i64, &str) = (180, r#"
CREATE TABLE novel_annotation_revision_responses (
 id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=36),
 request_id TEXT NOT NULL UNIQUE CHECK(length(request_id)=36),
 handoff_id TEXT NOT NULL UNIQUE,
 project_id TEXT NOT NULL,
 owner_project_id TEXT REFERENCES workspace_projects(id) ON DELETE CASCADE
   CHECK(owner_project_id IS NULL OR owner_project_id=project_id),
 chapter_id TEXT NOT NULL,
 annotation_id TEXT NOT NULL CHECK(length(annotation_id)=36),
 annotation_revision INTEGER NOT NULL CHECK(annotation_revision>0),
 package_id TEXT NOT NULL CHECK(length(package_id)=64 AND package_id NOT GLOB '*[^0-9a-f]*'),
 chapter_revision INTEGER NOT NULL CHECK(chapter_revision>=0),
 chapter_sha256 TEXT NOT NULL CHECK(length(chapter_sha256)=64 AND chapter_sha256 NOT GLOB '*[^0-9a-f]*'),
 epoch_sha256 TEXT NOT NULL CHECK(length(epoch_sha256)=64 AND epoch_sha256 NOT GLOB '*[^0-9a-f]*'),
 target_agent_row_id TEXT NOT NULL,
 target_agent_id TEXT NOT NULL,
 proposal_sha256 TEXT NOT NULL CHECK(length(proposal_sha256)=64 AND proposal_sha256 NOT GLOB '*[^0-9a-f]*'),
 proposal_json TEXT NOT NULL CHECK(length(CAST(proposal_json AS BLOB))<=32768 AND json_valid(proposal_json)),
 received_at TEXT NOT NULL
);
CREATE INDEX idx_novel_annotation_revision_response_scope
 ON novel_annotation_revision_responses(owner_project_id,chapter_id,annotation_id,received_at,id);
CREATE TRIGGER novel_annotation_revision_responses_immutable
 BEFORE UPDATE OF id,request_id,handoff_id,project_id,chapter_id,annotation_id,annotation_revision,package_id,
 chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,target_agent_id,proposal_sha256,proposal_json,received_at
 ON novel_annotation_revision_responses
 BEGIN SELECT RAISE(ABORT,'私有修改建议不可覆盖'); END;
CREATE TRIGGER novel_annotation_revision_responses_no_rebind
 BEFORE UPDATE OF owner_project_id ON novel_annotation_revision_responses
 WHEN NEW.owner_project_id IS NOT NULL AND NEW.owner_project_id IS NOT OLD.owner_project_id
 BEGIN SELECT RAISE(ABORT,'历史建议不得自动重新绑定项目'); END;
"#);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionResponseReceipt {
    pub id: String,
    pub request_id: String,
    pub handoff_id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub annotation_id: String,
    pub annotation_revision: i64,
    pub package_id: String,
    pub chapter_revision: i64,
    pub chapter_sha256: String,
    pub target_agent_row_id: String,
    pub target_agent_id: String,
    pub received_at: String,
    pub status: &'static str,
}

struct StoredResponse {
    receipt: AnnotationRevisionResponseReceipt,
    owner_project_id: Option<String>,
    epoch_sha256: String,
    proposal_sha256: String,
    proposal_json: String,
}
const FIELDS: &str = "id,request_id,handoff_id,project_id,owner_project_id,chapter_id,annotation_id,
 annotation_revision,package_id,chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,
 target_agent_id,proposal_sha256,proposal_json,received_at";
// Metadata queries deliberately do not load the private proposal payload.
const METADATA_FIELDS: &str = "id,request_id,handoff_id,project_id,owner_project_id,chapter_id,annotation_id,
 annotation_revision,package_id,chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,
 target_agent_id,proposal_sha256,'' AS proposal_json,received_at";
fn row_response(row: &Row<'_>) -> rusqlite::Result<StoredResponse> {
    Ok(StoredResponse {
        receipt: AnnotationRevisionResponseReceipt {
            id: row.get(0)?, request_id: row.get(1)?, handoff_id: row.get(2)?, project_id: row.get(3)?,
            chapter_id: row.get(5)?, annotation_id: row.get(6)?, annotation_revision: row.get(7)?,
            package_id: row.get(8)?, chapter_revision: row.get(9)?, chapter_sha256: row.get(10)?,
            target_agent_row_id: row.get(12)?, target_agent_id: row.get(13)?, received_at: row.get(16)?,
            status: "recorded",
        },
        owner_project_id: row.get(4)?, epoch_sha256: row.get(11)?,
        proposal_sha256: row.get(14)?, proposal_json: row.get(15)?,
    })
}
fn get_response(conn: &Connection, id: &str) -> AppResult<Option<StoredResponse>> {
    let sql = format!("SELECT {FIELDS} FROM novel_annotation_revision_responses WHERE id=?1");
    Ok(conn.query_row(&sql,[id],row_response).optional()?)
}
fn exact_uuid(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|value| !value.is_nil() && value.to_string()==id)
}
fn forbidden() -> AppError { AppError::Forbidden("该私有修改建议不可提交或访问".into()) }

/// Re-resolve the actual token in the write transaction, not merely the
/// previously resolved principal, so token rotation closes the write boundary.
fn fresh_recipient(conn: &Connection, principal: &Principal, token: &str) -> AppResult<()> {
    if principal.identity!=Identity::RegisteredAgent || principal.source!=Source::Cli
        || principal.import.is_some() || principal.read_only || token.trim().is_empty() || token.len()>1024 {
        return Err(forbidden());
    }
    let actual=auth::find_agent_by_token(conn,token.trim())?.ok_or_else(forbidden)?;
    if principal.agent_row_id.as_deref()!=Some(actual.row_id.as_str()) || principal.agent_id!=actual.agent_id {
        return Err(forbidden());
    }
    Ok(())
}
fn same_request(stored: &StoredResponse, original:&AnnotationRevisionRequestReceipt) -> bool {
    let r=&stored.receipt;
    r.request_id==original.id && r.handoff_id==original.handoff_id && r.project_id==original.project_id
        && r.chapter_id==original.chapter_id && r.annotation_id==original.annotation_id
        && r.annotation_revision==original.annotation_revision && r.package_id==original.package_id
        && r.chapter_revision==original.chapter_revision && r.chapter_sha256==original.chapter_sha256
        && r.target_agent_row_id==original.target_agent_row_id && r.target_agent_id==original.target_agent_id
}
fn epoch_hash(conn:&Connection)->AppResult<String> {
    Ok(content_hash(&annotation_revision_restore_epoch(conn)?))
}
fn active_project(conn:&Connection,id:&str)->AppResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1 AND kind='novel' AND status='active')",
        [id],|r|r.get(0))?)
}
/// Known domain staleness is metadata status; unexpected DB failures propagate.
fn source_status(conn:&Connection, stored:&StoredResponse, editor_hash:&str)->AppResult<&'static str> {
    let r=&stored.receipt;
    if stored.owner_project_id.as_deref()!=Some(r.project_id.as_str()) {
        return Ok("orphaned");
    }
    if stored.epoch_sha256!=epoch_hash(conn)? { return Ok("stale"); }
    let evidence=match annotation_revision_evidence_in_conn(conn,&r.project_id,&r.chapter_id,&r.annotation_id,
        r.annotation_revision,editor_hash) {
        Ok(evidence)=>evidence,
        Err(AppError::Conflict(_) | AppError::NotFound(_) | AppError::Validation(_))=>return Ok("stale"),
        Err(error)=>return Err(error),
    };
    if evidence.package_id!=r.package_id || evidence.chapter_sha256!=r.chapter_sha256 ||
        evidence.chapter_revision!=r.chapter_revision {
        return Ok("stale");
    }
    Ok("recorded")
}

/// Caller must supply the authenticated CLI principal and actual process
/// token. No generic report mutation or IPC registration at this layer.
pub fn annotation_revision_response_submit_impl(db:&Db,principal:&Principal,token:&str,
    handoff_id:&str,operation_id:&str,proposal_json:&str)->AppResult<AnnotationRevisionResponseReceipt> {
    if !exact_uuid(operation_id) || handoff_id.trim().is_empty() || handoff_id.len()>200 {
        return Err(AppError::Validation("私有修改建议标识无效".into()));
    }
    let proposal=parse_external_proposal(proposal_json)?;
    // Field ordering/whitespace are not a second logical response.
    let canonical=serde_json::to_string(&proposal)?;
    if canonical.len()>32*1024 {return Err(AppError::Validation("修改建议超过大小限制".into()));}
    let digest=content_hash(&canonical);
    db.with_transaction(|conn| {
        fresh_recipient(conn,principal,token)?;
        let (request,_status)=authorized_revision_request_in_conn(conn,principal,handoff_id)?;
        if !active_project(conn,&request.project_id)? {return Err(forbidden());}
        if let Some(mut previous)=get_response(conn,operation_id)? {
            if !same_request(&previous,&request) || previous.proposal_sha256!=digest || previous.proposal_json!=canonical {
                return Err(AppError::Conflict("该修改建议操作标识已被其他请求使用".into()));
            }
            let status=source_status(conn,&previous,&previous.receipt.chapter_sha256)?;
            previous.receipt.status=status;
            return Ok(previous.receipt);
        }
        let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_annotation_revision_responses WHERE handoff_id=?1 OR request_id=?2)",
            params![handoff_id,request.id],|r|r.get(0))?;
        if exists {return Err(AppError::Conflict("该交接已记录私有建议；请重试原操作或由作者新建交接".into()));}
        let evidence=annotation_revision_handoff_evidence_in_conn(conn,principal,handoff_id)?;
        // Same exact strict validation used by manual proposal preview.
        validate_external_proposal(evidence,proposal)?;
        let epoch=epoch_hash(conn)?;
        let received_at=now_iso();
        conn.execute("INSERT INTO novel_annotation_revision_responses
            (id,request_id,handoff_id,project_id,owner_project_id,chapter_id,annotation_id,annotation_revision,
             package_id,chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,target_agent_id,
             proposal_sha256,proposal_json,received_at)
            VALUES(?1,?2,?3,?4,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![operation_id,request.id,request.handoff_id,request.project_id,request.chapter_id,request.annotation_id,
                request.annotation_revision,request.package_id,request.chapter_revision,request.chapter_sha256,epoch,
                request.target_agent_row_id,request.target_agent_id,digest,canonical,received_at])?;
        Ok(get_response(conn,operation_id)?.ok_or_else(||AppError::Conflict("缺少修改建议回执".into()))?.receipt)
    })
}

/// Future local-author IPC must require actual trusted WebView/origin. Never
/// register for Agent/MCP or generic context. Bounded metadata only.
pub fn annotation_revision_response_list_in_conn(conn:&Connection,project_id:&str,chapter_id:&str,
    annotation_id:&str,expected_annotation_revision:i64,editor_chapter_sha256:&str)
    ->AppResult<Vec<AnnotationRevisionResponseReceipt>> {
    let sql=format!("SELECT {METADATA_FIELDS} FROM novel_annotation_revision_responses WHERE owner_project_id=?1
        AND project_id=?1 AND chapter_id=?2 AND annotation_id=?3 ORDER BY received_at DESC,id DESC LIMIT 50");
    let mut stmt=conn.prepare(&sql)?;
    let rows=stmt.query_map(params![project_id,chapter_id,annotation_id],row_response)?;
    let mut result=Vec::new();
    for row in rows {
        let mut row=row?;
        row.receipt.status=if row.receipt.annotation_revision!=expected_annotation_revision {"stale"}
            else {source_status(conn,&row,editor_chapter_sha256)?};
        result.push(row.receipt);
    }
    Ok(result)
}

/// Exact live-source preview. Historical rows remain intact but are never
/// exposed by this current-source endpoint.
pub fn annotation_revision_response_preview_in_conn(conn:&Connection,project_id:&str,chapter_id:&str,
    annotation_id:&str,expected_annotation_revision:i64,editor_chapter_sha256:&str,response_id:&str)
    ->AppResult<AnnotationRevisionProposalPreview> {
    let sql=format!("SELECT {FIELDS} FROM novel_annotation_revision_responses WHERE id=?1 AND owner_project_id=?2
        AND project_id=?2 AND chapter_id=?3 AND annotation_id=?4 AND annotation_revision=?5");
    let stored=conn.query_row(&sql,params![response_id,project_id,chapter_id,annotation_id,expected_annotation_revision],
        row_response).optional()?.ok_or_else(forbidden)?;
    if source_status(conn,&stored,editor_chapter_sha256)?!="recorded" {
        return Err(AppError::Conflict("建议属于历史正文或批注版本，不能作为当前修改预览".into()));
    }
    if content_hash(&stored.proposal_json)!=stored.proposal_sha256 {
        return Err(AppError::Validation("本机私有建议记录损坏".into()));
    }
    annotation_revision_proposal_preview_in_conn(conn,project_id,chapter_id,annotation_id,
        expected_annotation_revision,editor_chapter_sha256,&stored.proposal_json)
}


/// Current-source metadata only, restricted to actual trusted author WebView.
#[tauri::command]
pub fn novel_annotation_revision_response_list<R: tauri::Runtime>(
    webview: tauri::Webview<R>, db: tauri::State<'_, std::sync::Arc<Db>>,
    project_id: String, chapter_id: String, annotation_id: String,
    expected_annotation_revision: i64, editor_chapter_sha256: String,
) -> AppResult<Vec<AnnotationRevisionResponseReceipt>> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "私有修改建议")?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = annotation_revision_response_list_in_conn(&tx, &project_id, &chapter_id,
            &annotation_id, expected_annotation_revision, &editor_chapter_sha256)?;
        tx.commit()?;
        Ok(result)
    })
}

/// Author explicitly opens an exact current-source response. Never applies it.
#[tauri::command]
pub fn novel_annotation_revision_response_preview<R: tauri::Runtime>(
    webview: tauri::Webview<R>, db: tauri::State<'_, std::sync::Arc<Db>>,
    project_id: String, chapter_id: String, annotation_id: String,
    expected_annotation_revision: i64, editor_chapter_sha256: String, response_id: String,
) -> AppResult<AnnotationRevisionProposalPreview> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "私有修改建议")?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = annotation_revision_response_preview_in_conn(&tx, &project_id, &chapter_id,
            &annotation_id, expected_annotation_revision, &editor_chapter_sha256, &response_id)?;
        tx.commit()?;
        Ok(result)
    })
}


/// Historical private rows are deliberately detached from all live projects.
/// Do not resolve original IDs against the current imported project catalog.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionHistoryMetadata {
    #[serde(flatten)]
    pub receipt: AnnotationRevisionResponseReceipt,
    pub proposal_sha256: String,
    pub epoch_changed: bool,
}

#[derive(Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnnotationRevisionHistoryCursor {
    pub received_at: String,
    pub id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionHistoryPage {
    pub items: Vec<AnnotationRevisionHistoryMetadata>,
    pub next_cursor: Option<AnnotationRevisionHistoryCursor>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnnotationRevisionHistoryInput {
    pub response_id: String,
    pub request_id: String,
    pub handoff_id: String,
    pub expected_project_id: String,
    pub expected_chapter_id: String,
    pub expected_annotation_id: String,
    pub expected_package_id: String,
    pub expected_proposal_sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionHistoryDetail {
    pub metadata: AnnotationRevisionHistoryMetadata,
    pub proposal_json: String,
    pub status: &'static str,
}

fn history_metadata(mut stored: StoredResponse, current_epoch: &str) -> AnnotationRevisionHistoryMetadata {
    stored.receipt.status = "orphaned";
    AnnotationRevisionHistoryMetadata {
        receipt: stored.receipt, proposal_sha256: stored.proposal_sha256,
        epoch_changed: stored.epoch_sha256 != current_epoch,
    }
}

pub fn annotation_revision_history_list_in_conn(
    conn: &Connection, cursor: Option<&AnnotationRevisionHistoryCursor>,
) -> AppResult<AnnotationRevisionHistoryPage> {
    if let Some(cursor) = cursor {
        if !exact_uuid(&cursor.id) || cursor.received_at.len() > 64
            || chrono::DateTime::parse_from_rfc3339(&cursor.received_at).is_err() {
            return Err(AppError::Validation("历史建议分页标识无效".into()));
        }
    }
    let epoch = epoch_hash(conn)?;
    let sql = format!("SELECT {METADATA_FIELDS} FROM novel_annotation_revision_responses
        WHERE owner_project_id IS NULL AND (?1 IS NULL OR received_at<?1 OR (received_at=?1 AND id<?2))
        ORDER BY received_at DESC,id DESC LIMIT 51");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![cursor.map(|c| c.received_at.as_str()), cursor.map(|c| c.id.as_str())], row_response,
    )?;
    let mut items = rows.map(|row| row.map(|stored| history_metadata(stored, &epoch)))
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let next_cursor = if items.len() > 50 {
        items.pop();
        items.last().map(|item| AnnotationRevisionHistoryCursor {
            received_at: item.receipt.received_at.clone(), id: item.receipt.id.clone(),
        })
    } else { None };
    Ok(AnnotationRevisionHistoryPage { items, next_cursor })
}

pub fn annotation_revision_history_detail_in_conn(
    conn: &Connection, input: &AnnotationRevisionHistoryInput,
) -> AppResult<AnnotationRevisionHistoryDetail> {
    let hash = |value: &str| value.len() == 64 && value.bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if ![&input.response_id, &input.request_id, &input.handoff_id, &input.expected_annotation_id]
        .iter().all(|id| exact_uuid(id))
        || ![&input.expected_package_id, &input.expected_proposal_sha256].iter().all(|v| hash(v))
        || [&input.expected_project_id, &input.expected_chapter_id].iter().any(|id| {
            id.is_empty() || id.len() > 200 || id.trim() != id.as_str() || id.chars().any(char::is_control)
        }) {
        return Err(AppError::Validation("历史建议标识无效".into()));
    }
    let sql = format!("SELECT {FIELDS} FROM novel_annotation_revision_responses
        WHERE owner_project_id IS NULL AND id=?1 AND request_id=?2 AND handoff_id=?3 AND project_id=?4
        AND chapter_id=?5 AND annotation_id=?6 AND package_id=?7 AND proposal_sha256=?8");
    let stored = conn.query_row(&sql, params![input.response_id,input.request_id,input.handoff_id,
        input.expected_project_id,input.expected_chapter_id,input.expected_annotation_id,
        input.expected_package_id,input.expected_proposal_sha256], row_response).optional()?.ok_or_else(forbidden)?;
    let corrupt = || AppError::Validation("本机历史建议记录损坏".into());
    if content_hash(&stored.proposal_json) != stored.proposal_sha256 { return Err(corrupt()); }
    // Strict parser rejects duplicates/unknown fields/invalid text. Require the
    // stored canonical serialization and the exact historical package identity,
    // but do not pretend the old source is currently available or applicable.
    let proposal = parse_external_proposal(&stored.proposal_json).map_err(|_|corrupt())?;
    let value = serde_json::to_value(&proposal).map_err(|_|corrupt())?;
    if value.get("packageId").and_then(|v|v.as_str()) != Some(stored.receipt.package_id.as_str())
        || serde_json::to_string(&proposal).map_err(|_|corrupt())? != stored.proposal_json {
        return Err(corrupt());
    }
    let proposal_json = stored.proposal_json.clone();
    let metadata = history_metadata(stored, &epoch_hash(conn)?);
    Ok(AnnotationRevisionHistoryDetail { metadata, proposal_json, status: "historical_detached" })
}

#[tauri::command]
pub fn novel_annotation_revision_history_list<R: tauri::Runtime>(
    webview: tauri::Webview<R>, db: tauri::State<'_, std::sync::Arc<Db>>,
    cursor: Option<AnnotationRevisionHistoryCursor>,
) -> AppResult<AnnotationRevisionHistoryPage> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "本机小说修改建议历史")?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let page = annotation_revision_history_list_in_conn(&tx, cursor.as_ref())?;
        tx.commit()?;
        Ok(page)
    })
}

#[tauri::command]
pub fn novel_annotation_revision_history_detail<R: tauri::Runtime>(
    webview: tauri::Webview<R>, db: tauri::State<'_, std::sync::Arc<Db>>,
    input: AnnotationRevisionHistoryInput,
) -> AppResult<AnnotationRevisionHistoryDetail> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "本机小说修改建议历史")?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let detail = annotation_revision_history_detail_in_conn(&tx, &input)?;
        tx.commit()?;
        Ok(detail)
    })
}

#[cfg(test)]
#[path="novel_annotation_revision_response_tests.rs"]
mod tests;
