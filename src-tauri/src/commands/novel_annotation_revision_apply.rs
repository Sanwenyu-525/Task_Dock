//! Author-only, explicitly confirmed application of a source-verified local proposal.
//! The existing read/Agent paths never call this write service. Snapshot, body,
//! revision, activity and metadata receipt share one database transaction.
use crate::{
    agent_access::{Principal, Source},
    commands::{
        novel_annotation_revision::{annotation_revision_proposal_preview_in_conn, annotation_revision_restore_epoch,
            parse_external_proposal, AnnotationRevisionProposalPreview},
        novel_annotation_revision_response::annotation_revision_response_preview_in_conn,
        novel_revisions::{chapter_version, content_hash, insert_revision_record, read_chapter_state},
        project_workspace::{count_chapter_words, novel_chapter_save_content_in_conn, validate_chapter_body},
    },
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

pub const MIGRATION_181: (i64, &str) = (181, r#"
CREATE TABLE novel_annotation_revision_applies (
 operation_id TEXT PRIMARY KEY NOT NULL CHECK(length(operation_id)=36),
 package_id TEXT NOT NULL UNIQUE CHECK(length(package_id)=64 AND package_id NOT GLOB '*[^0-9a-f]*'),
 project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
 chapter_id TEXT NOT NULL,
 annotation_id TEXT NOT NULL CHECK(length(annotation_id)=36),
 annotation_revision INTEGER NOT NULL CHECK(annotation_revision>0),
 chapter_revision_before INTEGER NOT NULL CHECK(chapter_revision_before>=0),
 chapter_sha256_before TEXT NOT NULL CHECK(length(chapter_sha256_before)=64 AND chapter_sha256_before NOT GLOB '*[^0-9a-f]*'),
 preview_sha256 TEXT NOT NULL CHECK(length(preview_sha256)=64 AND preview_sha256 NOT GLOB '*[^0-9a-f]*'),
 request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
 epoch_sha256 TEXT NOT NULL CHECK(length(epoch_sha256)=64 AND epoch_sha256 NOT GLOB '*[^0-9a-f]*'),
 source TEXT NOT NULL CHECK(source IN ('manual_import','agent_response')),
 response_id TEXT CHECK((source='manual_import' AND response_id IS NULL) OR
                       (source='agent_response' AND response_id IS NOT NULL AND length(response_id)=36)),
 pre_snapshot_id TEXT NOT NULL CHECK(length(pre_snapshot_id)=36),
 chapter_revision_after INTEGER NOT NULL CHECK(chapter_revision_after>chapter_revision_before),
 chapter_sha256_after TEXT NOT NULL CHECK(length(chapter_sha256_after)=64 AND chapter_sha256_after NOT GLOB '*[^0-9a-f]*'
                                           AND chapter_sha256_after<>chapter_sha256_before),
 applied_at TEXT NOT NULL
);
CREATE INDEX idx_novel_annotation_revision_apply_scope
 ON novel_annotation_revision_applies(project_id,chapter_id,annotation_id,applied_at);
CREATE INDEX idx_novel_annotation_revision_apply_snapshot ON novel_annotation_revision_applies(pre_snapshot_id);
CREATE TRIGGER novel_annotation_revision_applies_immutable BEFORE UPDATE ON novel_annotation_revision_applies
 BEGIN SELECT RAISE(ABORT,'批注采纳回执不可覆盖'); END;
"#);

#[derive(Debug, Clone, Deserialize)]
#[serde(tag="kind", rename_all="snake_case", deny_unknown_fields)]
pub enum ProposalSource {
    ManualImport { #[serde(rename="proposalJson")] proposal_json: String },
    AgentResponse { #[serde(rename="responseId")] response_id: String },
}
impl ProposalSource {
    fn kind(&self) -> &'static str { match self { Self::ManualImport{..} => "manual_import", Self::AgentResponse{..} => "agent_response" } }
    fn response_id(&self) -> Option<&str> { match self { Self::ManualImport{..} => None, Self::AgentResponse{response_id} => Some(response_id) } }
    fn input_hash(&self) -> AppResult<String> {
        match self {
            Self::ManualImport{proposal_json} => Ok(content_hash(&serde_json::to_string(&parse_external_proposal(proposal_json)?)?)),
            Self::AgentResponse{response_id} if exact_uuid(response_id) => Ok(content_hash(response_id)),
            _ => Err(AppError::Validation("修改建议来源标识无效".into())),
        }
    }
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct ApplyPreviewRequest {
    pub project_id: String,
    pub chapter_id: String,
    pub annotation_id: String,
    pub expected_annotation_revision: i64,
    pub editor_chapter_sha256: String,
    pub source: ProposalSource,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct ApplyRequest {
    pub preview: ApplyPreviewRequest,
    pub package_id: String,
    pub preview_digest: String,
    pub operation_id: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct ApplyPreview {
    pub proposal: AnnotationRevisionProposalPreview,
    pub preview_digest: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct ApplyReceipt {
    pub operation_id: String,
    pub package_id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub annotation_id: String,
    pub annotation_revision: i64,
    pub chapter_revision_before: i64,
    pub chapter_sha256_before: String,
    pub preview_digest: String,
    pub source: String,
    pub response_id: Option<String>,
    pub pre_snapshot_id: String,
    pub chapter_revision_after: i64,
    pub chapter_sha256_after: String,
    pub applied_at: String,
    pub replayed: bool,
    pub epoch_changed: bool,
    pub snapshot_available: bool,
}
struct StoredReceipt { receipt: ApplyReceipt, request_sha256: String, epoch_sha256: String }
const FIELDS: &str = "operation_id,package_id,project_id,chapter_id,annotation_id,annotation_revision,
 chapter_revision_before,chapter_sha256_before,source,response_id,pre_snapshot_id,chapter_revision_after,
 chapter_sha256_after,applied_at,request_sha256,epoch_sha256,preview_sha256";
fn row_receipt(row: &Row<'_>) -> rusqlite::Result<StoredReceipt> {
    Ok(StoredReceipt { receipt: ApplyReceipt {
        operation_id:row.get(0)?,package_id:row.get(1)?,project_id:row.get(2)?,chapter_id:row.get(3)?,annotation_id:row.get(4)?,
        annotation_revision:row.get(5)?,chapter_revision_before:row.get(6)?,chapter_sha256_before:row.get(7)?,preview_digest:row.get(16)?,
        source:row.get(8)?,response_id:row.get(9)?,pre_snapshot_id:row.get(10)?,chapter_revision_after:row.get(11)?,
        chapter_sha256_after:row.get(12)?,applied_at:row.get(13)?,replayed:false,epoch_changed:false,snapshot_available:false,
    },request_sha256:row.get(14)?,epoch_sha256:row.get(15)? })
}
fn exact_uuid(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok_and(|id| id.to_string()==value)
}
fn exact_hash(value: &str) -> bool {
    value.len()==64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn valid_scope(project: &str, chapter: &str, annotation: &str) -> AppResult<()> {
    if project.is_empty() || project.len()>200 || chapter.is_empty() || chapter.len()>200 ||
       project.trim()!=project || chapter.trim()!=chapter || !exact_uuid(annotation) {
        return Err(AppError::Validation("批注采纳范围标识无效".into()));
    }
    Ok(())
}
fn scope_exists(conn: &Connection, project: &str, chapter: &str, write: bool) -> AppResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM workspace_projects p
      JOIN novel_chapters c ON c.project_id=p.id WHERE p.id=?1 AND c.id=?2 AND p.kind='novel'
      AND (?3=0 OR (p.status='active' AND EXISTS(SELECT 1 FROM novel_active_chapters a WHERE a.id=c.id AND a.project_id=p.id))))",
      params![project,chapter,i64::from(write)],|r|r.get(0))?)
}
fn require_scope(conn: &Connection, project: &str, chapter: &str, write: bool) -> AppResult<()> {
    if !scope_exists(conn,project,chapter,write)? { return Err(AppError::Validation("小说项目或章节已不可用".into())); }
    Ok(())
}
/// During restore the DB replacement may already be committed but the file
/// replacement can still fail and roll back. No new application or receipt
/// may claim a stable result in this window, even for a freshly read epoch.
fn require_restore_idle(conn:&Connection)->AppResult<()> {
    let pending:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM application_settings WHERE key=?1)",
        [crate::commands::backup::RESTORE_COMMIT_KEY],|row|row.get(0))?;
    if pending {return Err(AppError::Conflict("备份恢复尚未完成，请在恢复结束后重新核对批注建议".into()));}
    Ok(())
}
fn epoch_hash(conn:&Connection)->AppResult<String>{Ok(content_hash(&annotation_revision_restore_epoch(conn)?))}
fn validate_preview_request(request:&ApplyPreviewRequest)->AppResult<String>{
    valid_scope(&request.project_id,&request.chapter_id,&request.annotation_id)?;
    if request.expected_annotation_revision<=0 || !exact_hash(&request.editor_chapter_sha256){
        return Err(AppError::Validation("缺少当前正文或批注校验值".into()));
    }
    request.source.input_hash()
}
fn preview_in_conn(conn:&Connection,request:&ApplyPreviewRequest)->AppResult<ApplyPreview>{
    require_restore_idle(conn)?;
    let input_hash=validate_preview_request(request)?;
    let (p,c,a,r,h)=(&request.project_id,&request.chapter_id,&request.annotation_id,request.expected_annotation_revision,&request.editor_chapter_sha256);
    let proposal=match &request.source {
        ProposalSource::ManualImport{proposal_json}=>annotation_revision_proposal_preview_in_conn(conn,p,c,a,r,h,proposal_json)?,
        ProposalSource::AgentResponse{response_id}=>annotation_revision_response_preview_in_conn(conn,p,c,a,r,h,response_id)?,
    };
    // Derived entirely from the checked persisted evidence; caller supplies no byte ranges.
    let preview_digest=content_hash(&serde_json::to_string(&serde_json::json!([
        "annotation-author-apply-preview-v1",epoch_hash(conn)?,request.source.kind(),input_hash,h,&proposal
    ]))?);
    Ok(ApplyPreview { proposal, preview_digest })
}
fn request_hash(request:&ApplyRequest)->AppResult<String>{
    let input_hash=validate_preview_request(&request.preview)?;
    if !exact_uuid(&request.operation_id) || !exact_hash(&request.package_id) || !exact_hash(&request.preview_digest){
        return Err(AppError::Validation("采纳请求标识或预览校验值无效".into()));
    }
    // Deliberately excludes operation ID: an exact retry recovered by package after a
    // lost acknowledgement/restart may use a new UUID but cannot change any input.
    Ok(content_hash(&serde_json::json!(["annotation-author-apply-request-v1",request.preview.project_id,
        request.preview.chapter_id,request.preview.annotation_id,request.preview.expected_annotation_revision,
        request.preview.editor_chapter_sha256,request.preview.source.kind(),input_hash,request.package_id,request.preview_digest]).to_string()))
}
fn finalize_receipt(conn:&Connection,mut stored:StoredReceipt,replayed:bool)->AppResult<ApplyReceipt>{
    let r=&mut stored.receipt;
    r.replayed=replayed;
    r.epoch_changed=epoch_hash(conn)?!=stored.epoch_sha256;
    let found:Option<(String,String)>=conn.query_row("SELECT content_sha256,content FROM novel_manuscript_revisions
        WHERE id=?1 AND project_id=?2 AND chapter_id=?3",params![r.pre_snapshot_id,r.project_id,r.chapter_id],|row|Ok((row.get(0)?,row.get(1)?))).optional()?;
    r.snapshot_available=found.is_some_and(|(hash,body)|hash==r.chapter_sha256_before && content_hash(&body)==hash);
    Ok(stored.receipt)
}
fn stored_by_operation(conn:&Connection,id:&str)->AppResult<Option<StoredReceipt>>{
    Ok(conn.query_row(&format!("SELECT {FIELDS} FROM novel_annotation_revision_applies WHERE operation_id=?1"),[id],row_receipt).optional()?)
}
fn stored_by_package(conn:&Connection,id:&str)->AppResult<Option<StoredReceipt>>{
    Ok(conn.query_row(&format!("SELECT {FIELDS} FROM novel_annotation_revision_applies WHERE package_id=?1"),[id],row_receipt).optional()?)
}
use super::novel_pending_operations::{check_annotation_dispatch,DispatchGuard};
#[cfg(test)]
fn apply_in_conn(conn:&Connection,request:&ApplyRequest)->AppResult<ApplyReceipt>{guarded_apply(conn,request,None)}
pub(super) fn guarded_apply(conn:&Connection,request:&ApplyRequest,journal:Option<&DispatchGuard>)->AppResult<ApplyReceipt>{
    require_restore_idle(conn)?;
    let digest=request_hash(request)?;
    let r=&request.preview;
    require_scope(conn,&r.project_id,&r.chapter_id,true)?;
    let epoch=epoch_hash(conn)?;
    let check_guard=|revision:i64,sha:&str|->AppResult<()>{
        if let Some(g)=journal {
            let lookup=serde_json::json!({"operationId":request.operation_id,"packageId":request.package_id,"projectId":r.project_id,
                "chapterId":r.chapter_id,"annotationId":r.annotation_id,"annotationRevision":r.expected_annotation_revision,
                "chapterRevisionBefore":revision,"chapterSha256Before":sha,"previewDigest":request.preview_digest,
                "source":r.source.kind(),"responseId":r.source.response_id()});
            check_annotation_dispatch(conn,&r.project_id,&r.chapter_id,&r.annotation_id,"annotation_apply",&request.operation_id,g,&lookup)?;
        }
        else {super::novel_pending_operations::reject_missing_guard_for_reserved(conn,"annotation_apply",&request.operation_id)?;}
        Ok(())
    };
    // Replay before source validation: a committed write necessarily changed the
    // source hash. Scope, epoch, request fingerprint and package must still match.
    let operation=stored_by_operation(conn,&request.operation_id)?;
    let package=stored_by_package(conn,&request.package_id)?;
    if let (Some(a),Some(b))=(&operation,&package){
        if a.receipt.operation_id!=b.receipt.operation_id {return Err(AppError::Conflict("采纳操作标识已用于其他请求".into()));}
    }
    if let Some(old)=operation.or(package){
        let saved=&old.receipt;
        if old.request_sha256!=digest || old.epoch_sha256!=epoch || saved.package_id!=request.package_id || saved.preview_digest!=request.preview_digest ||
           saved.project_id!=r.project_id || saved.chapter_id!=r.chapter_id || saved.annotation_id!=r.annotation_id {
            return Err(AppError::Conflict("采纳请求已变化或来自历史版本，请重新核对".into()));
        }
        if journal.is_some() && saved.operation_id!=request.operation_id {
            return Err(AppError::Conflict("该证据已有其他操作回执，不能代替原操作".into()));
        }
        check_guard(saved.chapter_revision_before,&saved.chapter_sha256_before)?;
        return finalize_receipt(conn,old,true);
    }
    let checked=preview_in_conn(conn,r)?;
    let p=checked.proposal;
    if checked.preview_digest!=request.preview_digest || p.package_id!=request.package_id {
        return Err(AppError::Conflict("修改建议或正文已变化，请重新核对预览".into()));
    }
    check_guard(p.chapter_revision,&p.chapter_sha256)?;
    let (_,_,old,old_words,old_at)=read_chapter_state(conn,&r.project_id,&r.chapter_id)?;
    if content_hash(&old)!=p.chapter_sha256 || chapter_version(conn,&r.chapter_id,&old_at)?!=p.chapter_revision ||
        old.get(p.byte_start..p.byte_end)!=Some(p.before.as_str()) || p.byte_start>=p.byte_end {
        return Err(AppError::Conflict("原文位置或版本已变化，未修改正文".into()));
    }
    // byte offsets are from the actual persisted UTF-8 body, not a normalized
    // JS string or a first-match replace. Preserve all untouched bytes verbatim.
    let mut next=String::with_capacity(old.len()-p.before.len()+p.after.len());
    next.push_str(&old[..p.byte_start]);next.push_str(&p.after);next.push_str(&old[p.byte_end..]);
    let next=validate_chapter_body(&next)?;
    let new_hash=content_hash(&next);
    if new_hash==p.chapter_sha256 {return Err(AppError::Validation("修改建议未产生正文变化".into()));}
    let actor=Principal::local(Source::Ui);
    let snapshot=insert_revision_record(conn,&r.project_id,&r.chapter_id,&old,"manual",
        "批注修改建议采纳前原稿（自动保护）",true,&actor)?;
    let new_words=count_chapter_words(&next);
    let (saved_project,saved_at)=novel_chapter_save_content_in_conn(conn,&r.chapter_id,next)?;
    if saved_project!=r.project_id {return Err(AppError::Conflict("章节归属已变化".into()));}
    let revision=crate::agent_access::domains::revision::bump_revision_from(conn,"novel.chapter",&r.chapter_id,
        Some(p.chapter_revision),&actor,&old_at,&saved_at,"")?;
    crate::commands::novel_writing_activity::record_desktop_save_in_conn(conn,&r.project_id,&r.chapter_id,old_words,new_words,&saved_at)?;
    // The author accepted an external suggestion; never credit AI text as a
    // daily writing goal increment, close the annotation or dispatch an Agent.
    conn.execute("INSERT INTO novel_annotation_revision_applies(operation_id,package_id,project_id,chapter_id,annotation_id,
        annotation_revision,chapter_revision_before,chapter_sha256_before,preview_sha256,request_sha256,epoch_sha256,source,response_id,
        pre_snapshot_id,chapter_revision_after,chapter_sha256_after,applied_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
        params![request.operation_id,request.package_id,r.project_id,r.chapter_id,r.annotation_id,r.expected_annotation_revision,
            p.chapter_revision,p.chapter_sha256,request.preview_digest,digest,epoch,r.source.kind(),r.source.response_id(),snapshot.id,
            revision,new_hash,saved_at])?;
    let committed=stored_by_operation(conn,&request.operation_id)?.ok_or_else(||AppError::Conflict("采纳回执未写入".into()))?;
    finalize_receipt(conn,committed,false)
}
/// Shared single-snapshot deletion guard. An existing receipt binding protects
/// even corrupted original bytes: don't destroy the last recoverable material.
/// Whole chapter/project deletion and restore keep their prior semantics.
pub(crate) fn snapshot_protected(conn:&Connection,project:&str,snapshot:&str)->AppResult<bool>{
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_annotation_revision_applies a
        JOIN novel_manuscript_revisions r ON r.id=a.pre_snapshot_id AND r.project_id=a.project_id AND r.chapter_id=a.chapter_id
        WHERE a.project_id=?1 AND a.pre_snapshot_id=?2)",params![project,snapshot],|row|row.get(0))?)
}
pub(super) fn receipt_in_conn(conn:&Connection,project:&str,chapter:&str,annotation:&str,package:&str)->AppResult<Option<ApplyReceipt>>{
    require_restore_idle(conn)?;
    valid_scope(project,chapter,annotation)?;
    require_scope(conn,project,chapter,false)?;
    if !exact_hash(package){return Err(AppError::Validation("采纳包标识无效".into()));}
    let Some(stored)=stored_by_package(conn,package)? else{return Ok(None)};
    if stored.receipt.project_id!=project || stored.receipt.chapter_id!=chapter || stored.receipt.annotation_id!=annotation {
        return Ok(None); // Never reveal another project's receipt by ID.
    }
    Ok(Some(finalize_receipt(conn,stored,false)?))
}
#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct AnnotationAdoptionStatus {
    annotation_id: String,
    annotation_revision: i64,
    current_annotation_revision: i64,
    applied_at: String,
    status: &'static str,
    snapshot_available: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct AnnotationAdoptionList {
    project_id: String,
    chapter_id: String,
    editor_chapter_sha256: String,
    entries: Vec<AnnotationAdoptionStatus>,
    truncated: bool,
}

/// Discover existing author receipts without requiring a previously memorized
/// package ID. It is never a resolution, remap, or mutation of the synced note.
fn adoption_status_in_conn(conn:&Connection,project:&str,chapter:&str,editor_hash:&str)->AppResult<AnnotationAdoptionList>{
    require_restore_idle(conn)?;
    if project.is_empty()||project.len()>200||chapter.is_empty()||chapter.len()>200||
        project.trim()!=project||chapter.trim()!=chapter||!exact_hash(editor_hash) {
        return Err(AppError::Validation("批注采纳查询范围无效".into()));
    }
    require_scope(conn,project,chapter,false)?;
    let active=scope_exists(conn,project,chapter,true)?;
    let (_,_,body,_,updated_at)=read_chapter_state(conn,project,chapter)?;
    let chapter_revision=chapter_version(conn,chapter,&updated_at)?;
    let chapter_hash=content_hash(&body);
    // The workbench permits the exact raw text or its complete LF representation.
    let editor_exact=chapter_hash==editor_hash||
        content_hash(&body.replace("\r\n","\n").replace('\r',"\n"))==editor_hash;
    let epoch=epoch_hash(conn)?;
    const LIMIT:usize=200;
    let sql=format!("WITH ranked AS (
        SELECT r.*,a.revision AS live_revision,
         ROW_NUMBER() OVER(PARTITION BY r.annotation_id ORDER BY
            (r.epoch_sha256=?3 AND r.chapter_revision_after=?4 AND r.chapter_sha256_after=?5
              AND r.annotation_revision=a.revision) DESC,
            r.chapter_revision_after DESC,r.applied_at DESC,r.operation_id DESC) AS ranking
        FROM novel_annotation_revision_applies r
        JOIN novel_annotations a ON a.id=r.annotation_id AND a.project_id=r.project_id AND a.chapter_id=r.chapter_id
        WHERE r.project_id=?1 AND r.chapter_id=?2 AND a.deleted=0)
        SELECT {FIELDS},live_revision FROM ranked WHERE ranking=1 ORDER BY annotation_id LIMIT 201");
    let stored={
        let mut statement=conn.prepare(&sql)?;
        let rows=statement.query_map(params![project,chapter,epoch,chapter_revision,chapter_hash],
            |row|Ok((row_receipt(row)?,row.get::<_,i64>(17)?)))?;
        rows.collect::<Result<Vec<_>,_>>()?
    };
    let truncated=stored.len()>LIMIT;
    let mut entries=Vec::with_capacity(stored.len().min(LIMIT));
    for (stored,live_revision) in stored.into_iter().take(LIMIT){
        let r=&stored.receipt;
        let current=active&&editor_exact&&stored.epoch_sha256==epoch&&r.chapter_revision_after==chapter_revision&&
            r.chapter_sha256_after==chapter_hash&&r.annotation_revision==live_revision;
        let r=finalize_receipt(conn,stored,false)?;
        let status=if !current {"historical"}else if !r.snapshot_available {"snapshot_unverified"}else {"applied_current"};
        entries.push(AnnotationAdoptionStatus{annotation_id:r.annotation_id,annotation_revision:r.annotation_revision,
            current_annotation_revision:live_revision,applied_at:r.applied_at,status,snapshot_available:r.snapshot_available});
    }
    Ok(AnnotationAdoptionList{project_id:project.into(),chapter_id:chapter.into(),editor_chapter_sha256:editor_hash.into(),entries,truncated})
}

// Author UI only; no Agent/CLI/MCP dispatcher calls these services. The actual
// trusted Webview label/origin check is the same gate as the private proposal read.
#[tauri::command]
pub fn novel_annotation_revision_apply_preview<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,request:ApplyPreviewRequest)->AppResult<ApplyPreview>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"批注建议采纳")?;
    db.with_read(|conn|{let tx=conn.unchecked_transaction()?;let result=preview_in_conn(&tx,&request)?;tx.commit()?;Ok(result)})
}
#[tauri::command]
pub fn novel_annotation_revision_apply<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,request:ApplyRequest,journal:Option<DispatchGuard>)->AppResult<ApplyReceipt>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"批注建议采纳")?;
    db.with_transaction(|conn|guarded_apply(conn,&request,journal.as_ref()))
}
#[tauri::command]
pub fn novel_annotation_revision_apply_receipt<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,
    project_id:String,chapter_id:String,annotation_id:String,package_id:String)->AppResult<Option<ApplyReceipt>>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"批注建议采纳")?;
    db.with_read(|conn|{let tx=conn.unchecked_transaction()?;let result=receipt_in_conn(&tx,&project_id,&chapter_id,&annotation_id,&package_id)?;tx.commit()?;Ok(result)})
}

#[tauri::command]
pub fn novel_annotation_revision_adoption_list<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,
    project_id:String,chapter_id:String,editor_chapter_sha256:String)->AppResult<AnnotationAdoptionList>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"批注采纳记录")?;
    db.with_read(|conn|{let tx=conn.unchecked_transaction()?;let result=adoption_status_in_conn(&tx,&project_id,&chapter_id,&editor_chapter_sha256)?;tx.commit()?;Ok(result)})
}

#[cfg(test)]
#[path="novel_annotation_revision_apply_tests.rs"]
pub(crate) mod tests;
