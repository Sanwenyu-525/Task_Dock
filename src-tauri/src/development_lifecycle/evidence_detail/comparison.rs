//! A user chooses one task-owned screenshot to compare with an immutable original.
//! Neither screenshot bytes, report titles nor timestamps establish a fix verdict.
use super::files::checked_collab_bytes;
use crate::{
    collab::{
        actor::Actor, assets::image_dimensions,
        model::{AssetContent, MAX_VISUAL_ASSET_READ_BYTES},
        visual_links::{read_receipt, read_receipt_metadata, ReceiptStatus, ScreenshotReceipt, ScreenshotReceiptRequest},
    },
    db::Db,
    development_lifecycle::links::guard,
    error::{AppError, AppResult},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

const MAX_RECORDS: usize=200;
const SCREENSHOT_FIX_ACTION: &str="issue_work";

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct ScreenshotComparisonRequest {
    pub workspace_project_id:String,
    pub document_id:String,
    pub original_link_id:String,
    #[serde(default)]
    pub offset:usize,
    pub limit:Option<usize>,
    pub selection:Option<ScreenshotSelection>,
}

#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct ScreenshotSelection {
    pub fix_task_id:String,
    pub fix_link_id:String,
    pub fix_operation_id:String,
    pub original_document_revision:i64,
    pub original_version:i64,
    pub original_version_id:String,
    pub original_snapshot_sha256:String,
    pub original_asset_id:String,
    pub original_asset_sha256:String,
    pub evidence_id:String,
    pub evidence_sha256:String,
    pub evidence_size_bytes:i64,
    pub evidence_mime:String,
}

#[derive(Clone,Debug,PartialEq,Eq,Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct CommittedFixResult {
    task_id:String,
    link_id:String,
    screenshot_link_id:String,
    task_reused:bool,
    replayed:bool,
    image_verified:bool,
}

#[derive(Clone,Debug,PartialEq,Eq,Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct FixBinding {
    pub task_id:String,
    pub link_id:String,
    pub operation_id:String,
}

#[derive(Clone,Debug,PartialEq,Eq)]
struct Context {
    original:ScreenshotReceipt,
    binding:FixBinding,
    // The chosen original committed operation, not an ephemeral replay response.
    request_digest:String,
    result:CommittedFixResult,
}

#[derive(Clone,Debug,PartialEq,Eq,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ScreenshotCandidate {
    pub id:String,
    pub title:String,
    pub sha256:String,
    pub size_bytes:i64,
    pub mime:String,
    pub created_at:String,
    pub created_by:String,
    pub source:String,
    pub eligible:bool,
    pub unavailable_reason:Option<String>,
}

#[derive(Clone,Debug,PartialEq,Eq)]
struct CandidateRow {
    public:ScreenshotCandidate,
    plan:String,
    stored_root:String,
    path:String,
}

#[derive(Clone,Debug,PartialEq,Eq,Serialize)]
#[serde(rename_all="snake_case")]
pub enum ComparisonStatus { Candidates, VerifiedPair, Unavailable }

#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ScreenshotComparisonRead {
    pub workspace_project_id:String,
    pub document_id:String,
    pub original_link_id:String,
    pub original:ScreenshotReceipt,
    pub fix:FixBinding,
    pub status:ComparisonStatus,
    pub candidates:Vec<ScreenshotCandidate>,
    pub next_offset:Option<usize>,
    pub truncated:bool,
    pub can_attach_manual:bool,
    pub selection:Option<ScreenshotSelection>,
    pub before:Option<AssetContent>,
    pub after:Option<AssetContent>,
    pub identical_bytes:Option<bool>,
    pub reason:Option<String>,
}

fn conflict()->AppError {
    AppError::Conflict("截图对照的原始证据、修复任务或所选附件已发生变化，需重新核对".into())
}

fn is_sha(value:&str)->bool {
    value.len()==64 && value.bytes().all(|b|b.is_ascii_hexdigit())
}

fn bounded_id(value:&str)->bool {
    !value.trim().is_empty() && value.len()<=200
}

fn receipt_request(r:&ScreenshotComparisonRequest,include_image:bool)->ScreenshotReceiptRequest {
    ScreenshotReceiptRequest{
        workspace_project_id:r.workspace_project_id.clone(),document_id:r.document_id.clone(),
        link_id:r.original_link_id.clone(),include_image,
    }
}

fn resolve_context(c:&Connection,r:&ScreenshotComparisonRequest)->AppResult<Context> {
    let root=&r.workspace_project_id;let actor=Actor::ui();
    guard::root(c,&actor,root,false)?;
    let source=read_receipt_metadata(c,&actor,&receipt_request(r,false))?;
    if source.status!=ReceiptStatus::FrozenMetadata {
        return Err(AppError::Unavailable("原始截图未固定或历史证据不可核对，不能建立对照".into()));
    }
    let proof=source.receipt.ok_or_else(conflict)?;
    if proof.target_kind!="issue" || proof.relation!="evidence_for" || proof.workspace_project_id!=*root
       || proof.link_id!=r.original_link_id || proof.document_id!=r.document_id {
        return Err(conflict());
    }
    let issue=guard::issue(c,root,&proof.target_id,None,false)?;
    if issue.kind!="bug" || issue.project_id!=proof.planning_project_id{return Err(conflict());}

    // R51 stores this exact six-field result only for ScreenshotFix. Old
    // ordinary Fix results have no screenshotLinkId. A malformed operation
    // cannot be silently ignored; distinct historical pairs are ambiguous.
    let mut stmt=c.prepare("SELECT operation_id,request_digest,result_json FROM development_lifecycle_operations
      WHERE workspace_project_id=?1 AND actor_id=?2 AND action=?3
        AND CASE WHEN json_valid(result_json) THEN json_extract(result_json,'$.screenshotLinkId') ELSE ?4 END=?4
      ORDER BY operation_id LIMIT 201")?;
    let rows=stmt.query_map(params![root,actor.id,SCREENSHOT_FIX_ACTION,r.original_link_id],|row|
        Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?)))?
        .collect::<Result<Vec<_>,_>>()?;
    if rows.is_empty() {
        return Err(AppError::Unavailable("暂无与该原始截图明确关联的修复任务回执".into()));
    }
    if rows.len()>MAX_RECORDS{return Err(conflict());}
    let mut chosen:Option<(FixBinding,String,CommittedFixResult)>=None;
    for (operation_id,digest,raw) in rows {
        let result:CommittedFixResult=serde_json::from_str(&raw).map_err(|_|conflict())?;
        if !bounded_id(&operation_id) || !is_sha(&digest) || !bounded_id(&result.task_id) || !bounded_id(&result.link_id)
            || result.screenshot_link_id!=r.original_link_id || result.replayed || !result.image_verified {
            return Err(conflict());
        }
        let live:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM collab_issue_task_links
            WHERE id=?1 AND workspace_project_id=?2 AND issue_id=?3 AND task_id=?4 AND relation='fixed_by')",
            params![result.link_id,root,proof.target_id,result.task_id],|row|row.get(0))?;
        if !live{return Err(conflict());}
        guard::target(c,root,"task",&result.task_id,None,false)?;
        if let Some((prior,_,_))=&chosen {
            if prior.task_id!=result.task_id || prior.link_id!=result.link_id{return Err(conflict());}
        } else {
            let binding=FixBinding{task_id:result.task_id.clone(),link_id:result.link_id.clone(),operation_id};
            chosen=Some((binding,digest,result));
        }
    }
    let (binding,request_digest,result)=chosen.ok_or_else(conflict)?;
    Ok(Context{original:proof,binding,request_digest,result})
}

fn image_mime(mime:&str)->bool {
    matches!(mime,"image/png"|"image/jpeg"|"image/webp"|"image/gif")
}

fn map_candidate(row:&rusqlite::Row<'_>)->rusqlite::Result<CandidateRow>{
    let sha256:String=row.get(2)?;
    let size_bytes:i64=row.get(3)?;
    let mime:String=row.get(4)?;
    let path:String=row.get(10)?;
    let eligible=is_sha(&sha256) && size_bytes>0 && size_bytes as u64<=MAX_VISUAL_ASSET_READ_BYTES
        && image_mime(&mime) && !path.trim().is_empty();
    Ok(CandidateRow{
        public:ScreenshotCandidate{id:row.get(0)?,title:row.get(1)?,sha256,size_bytes,mime,
            created_at:row.get(5)?,created_by:row.get(6)?,source:row.get(7)?,eligible,
            unavailable_reason:(!eligible).then(||"证据图片格式、大小或摘要不符合受控预览条件".into())},
        plan:row.get(8)?,stored_root:row.get(9)?,path,
    })
}

const OWNED_SCREENSHOTS:&str="SELECT e.id,e.title,e.sha256,e.size_bytes,e.mime,e.created_at,e.created_by,e.source,
    e.project_id,e.workspace_project_id,e.path FROM collab_evidence e
    JOIN planning_projects p ON p.id=e.project_id
    WHERE p.workspace_project_id=?1 AND (e.workspace_project_id='' OR e.workspace_project_id=?1)
      AND e.subject_kind='task' AND e.subject_id=?2 AND e.kind='screenshot'";

fn candidate(c:&Connection,r:&ScreenshotComparisonRequest,context:&Context,id:&str)->AppResult<CandidateRow>{
    c.query_row(&format!("{OWNED_SCREENSHOTS} AND e.id=?3"),
        params![r.workspace_project_id,context.binding.task_id,id],map_candidate)
        .optional()?.ok_or_else(conflict)
}

fn list_candidates(c:&Connection,r:&ScreenshotComparisonRequest,context:&Context,limit:usize)
    ->AppResult<(Vec<ScreenshotCandidate>,Option<usize>,bool)> {
    // Order aids browsing only; neither the first nor the newest is selected.
    let mut stmt=c.prepare(&format!("{OWNED_SCREENSHOTS} ORDER BY e.created_at DESC,e.id LIMIT 201"))?;
    let rows=stmt.query_map(params![r.workspace_project_id,context.binding.task_id],map_candidate)?
        .collect::<Result<Vec<_>,_>>()?;
    let truncated=rows.len()>MAX_RECORDS;
    let count=rows.len().min(MAX_RECORDS);
    let next=r.offset.saturating_add(limit);
    Ok((rows.into_iter().take(MAX_RECORDS).skip(r.offset).take(limit).map(|row|row.public).collect(),
        (next<count).then_some(next),truncated))
}

fn exact_selection(context:&Context,after:&CandidateRow)->ScreenshotSelection{
    let original=&context.original;
    let b=&context.binding;
    let a=&after.public;
    ScreenshotSelection{
        fix_task_id:b.task_id.clone(),fix_link_id:b.link_id.clone(),fix_operation_id:b.operation_id.clone(),
        original_document_revision:original.document_revision,original_version:original.version,
        original_version_id:original.version_id.clone(),original_snapshot_sha256:original.snapshot_sha256.clone(),
        original_asset_id:original.asset_id.clone(),original_asset_sha256:original.asset_sha256.clone(),
        evidence_id:a.id.clone(),evidence_sha256:a.sha256.clone(),evidence_size_bytes:a.size_bytes,evidence_mime:a.mime.clone(),
    }
}

fn response(r:&ScreenshotComparisonRequest,ctx:&Context)->ScreenshotComparisonRead{
    ScreenshotComparisonRead{workspace_project_id:r.workspace_project_id.clone(),document_id:r.document_id.clone(),
        original_link_id:r.original_link_id.clone(),original:ctx.original.clone(),fix:ctx.binding.clone(),
        status:ComparisonStatus::Candidates,candidates:Vec::new(),next_offset:None,truncated:false,can_attach_manual:false,
        selection:None,before:None,after:None,identical_bytes:None,reason:None}
}

fn read_after_image(row:&CandidateRow)->AppResult<AssetContent>{
    let a=&row.public;
    if !a.eligible{return Err(AppError::Unavailable("所选任务截图不符合受控预览条件".into()));}
    let size=a.size_bytes as u64;
    let bytes=checked_collab_bytes(Path::new(&row.path),&a.sha256,MAX_VISUAL_ASSET_READ_BYTES,Some(size),true)
        .map_err(|why|AppError::Unavailable(why.into()))?;
    let (format,width,height)=image_dimensions(&bytes).map_err(|_|AppError::Unavailable("所选截图编码无法核对".into()))?;
    let mime=match format {
        image::ImageFormat::Png=>"image/png",image::ImageFormat::Jpeg=>"image/jpeg",
        image::ImageFormat::WebP=>"image/webp",image::ImageFormat::Gif=>"image/gif",
        _=>return Err(AppError::Unavailable("所选截图格式不可预览".into())),
    };
    if mime!=a.mime{return Err(AppError::Unavailable("所选截图格式与入库类型不一致".into()));}
    Ok(AssetContent{id:a.id.clone(),sha256:a.sha256.clone(),mime:a.mime.clone(),size_bytes:a.size_bytes,
        width:Some(width),height:Some(height),base64:STANDARD.encode(bytes)})
}

fn verify_current(c:&Connection,r:&ScreenshotComparisonRequest,previous:&Context,row:&CandidateRow)->AppResult<()>{
    let current=resolve_context(c,r)?;
    if &current!=previous || &candidate(c,r,&current,&row.public.id)?!=row{return Err(conflict());}
    Ok(())
}

pub fn read_comparison(db:&Db,r:&ScreenshotComparisonRequest)->AppResult<ScreenshotComparisonRead>{
    let limit=r.limit.unwrap_or(20);
    if !bounded_id(&r.workspace_project_id)||!bounded_id(&r.document_id)||!bounded_id(&r.original_link_id)
       ||limit==0||limit>30||r.offset>=MAX_RECORDS {
        return Err(AppError::Validation("截图对照查询范围无效".into()));
    }
    if r.selection.is_none() {
        return db.with_read(|c|{
            let tx=c.unchecked_transaction()?;
            let context=resolve_context(&tx,r)?;
            let (rows,next,truncated)=list_candidates(&tx,r,&context,limit)?;
            let can_attach=manual_attach::writable_context(&tx,&context).is_ok();
            tx.commit()?;
            let mut out=response(r,&context);out.can_attach_manual=can_attach;
            out.candidates=rows;out.next_offset=next;out.truncated=truncated;
            Ok(out)
        });
    }
    let selected=r.selection.as_ref().ok_or_else(conflict)?;
    if !bounded_id(&selected.evidence_id){return Err(conflict());}
    let (context,row)=db.with_read(|c|{
        let tx=c.unchecked_transaction()?;
        let context=resolve_context(&tx,r)?;
        let row=candidate(&tx,r,&context,&selected.evidence_id)?;
        if &exact_selection(&context,&row)!=selected{return Err(conflict());}
        tx.commit()?;
        Ok((context,row))
    })?;
    let mut out=response(r,&context);out.selection=Some(selected.clone());
    // The scoped original and task attachment read may access files; no file
    // bytes or image decoder run inside a SQLite transaction.
    let original=read_receipt(db,&Actor::ui(),&receipt_request(r,true))?;
    if original.receipt.as_ref()!=Some(&context.original)||original.status!=ReceiptStatus::VerifiedImage||original.image.is_none(){
        out.status=ComparisonStatus::Unavailable;
        out.reason=Some("原始截图缺失或无法核验，不能建立对照".into());
    } else {
        match read_after_image(&row) {
            Ok(after)=>{
                out.identical_bytes=Some(after.sha256.eq_ignore_ascii_case(&context.original.asset_sha256));
                out.status=ComparisonStatus::VerifiedPair;
                out.before=original.image;
                out.after=Some(after);
            }
            Err(error)=>{out.status=ComparisonStatus::Unavailable;out.reason=Some(error.to_string());}
        }
    }
    // Do not expose a pair if scope, original, durable operation, or exact
    // after row changed while files were being read.
    db.with_read(|c|{
        let tx=c.unchecked_transaction()?;
        verify_current(&tx,r,&context,&row)?;
        tx.commit()?;
        Ok(())
    })?;
    Ok(out)
}

#[tauri::command]
pub async fn development_lifecycle_screenshot_comparison<R:tauri::Runtime>(
    webview:tauri::Webview<R>, db:tauri::State<'_,std::sync::Arc<Db>>, request:ScreenshotComparisonRequest,
)->AppResult<ScreenshotComparisonRead>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"截图证据对照")?;
    let db=db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || read_comparison(&db,&request)).await
        .map_err(|error|AppError::Unavailable(format!("截图证据对照读取失败：{error}")))?
}

pub mod manual_attach;

#[cfg(test)]
mod tests;
