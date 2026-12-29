//! Explicit human-selected task screenshot, never a repair/acceptance verdict.
use super::*;
use crate::collab::{assets::{PendingVisualFiles,PreparedVisualImage},actor::Capability,evidence::insert_checked_task_screenshot,util::collab_evidence_root,visual::load_accessible_document};
use super::super::files::checked_collab_bytes_in_root;

#[derive(Debug,Clone,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct ManualScreenshotRequest {
    pub original:ScreenshotReceipt,
    pub fix:FixBinding,
    pub file_name:String,
    pub base64:String,
}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ManualScreenshotResult {
    pub original:ScreenshotReceipt,
    pub fix:FixBinding,
    pub candidate:ScreenshotCandidate,
    pub reused:bool,
}

pub(super) fn writable_context(c:&Connection,ctx:&Context)->AppResult<()> {
    let actor=Actor::ui();let r=&ctx.original;
    actor.require(Capability::EvidenceWrite)?;
    guard::root(c,&actor,&r.workspace_project_id,true)?;
    // The active plan/root and the exact historical original plan remain authoritative.
    guard::plan(c,&r.workspace_project_id,&r.planning_project_id,true)?;
    let active=crate::collab::actor::resolve_workspace_scope(c,&r.workspace_project_id)?;
    active.ensure_writable()?;
    if active.planning_project_id!=r.planning_project_id{return Err(conflict());}
    let issue=guard::issue(c,&r.workspace_project_id,&r.target_id,None,true)?;
    if issue.project_id!=r.planning_project_id||issue.kind!="bug"{return Err(conflict());}
    let document=load_accessible_document(c,&actor,&r.document_id,true)?;
    if document.status=="archived"||document.project_id!=r.planning_project_id||document.kind!="bug_annotation"{return Err(conflict());}
    guard::target(c,&r.workspace_project_id,"task",&ctx.binding.task_id,None,true)?;
    Ok(())
}

fn prepare(r:&ManualScreenshotRequest)->AppResult<PreparedVisualImage>{
    if r.file_name.chars().count()>200||r.base64.is_empty()||r.base64.len() > ((MAX_VISUAL_ASSET_READ_BYTES as usize+2)/3)*4{
        return Err(AppError::Validation("请选择不超过 8 MiB 的图片".into()));
    }
    let bytes=STANDARD.decode(&r.base64).map_err(|_|AppError::Validation("图片编码无效".into()))?;
    PreparedVisualImage::from_bytes(&r.file_name,bytes)
}

pub(super) fn attach_at(db:&Db,r:&ManualScreenshotRequest,root:&Path)->AppResult<ManualScreenshotResult>{
    let image=prepare(r)?; // bounded image validation before acquiring single writer
    let query=ScreenshotComparisonRequest{workspace_project_id:r.original.workspace_project_id.clone(),document_id:r.original.document_id.clone(),
        original_link_id:r.original.link_id.clone(),offset:0,limit:Some(20),selection:None};
    let mut pending=PendingVisualFiles::default();
    let result=db.with_transaction(|c|{
        let ctx=resolve_context(c,&query)?;
        if ctx.original!=r.original||ctx.binding!=r.fix{return Err(conflict());}
        writable_context(c,&ctx)?;
        let (row,reused)=insert_checked_task_screenshot(c,&Actor::ui(),&r.original.workspace_project_id,
            &r.original.planning_project_id,&ctx.binding.task_id,root,&image,&mut pending)?;
        let row=candidate(c,&query,&ctx,&row.id)?;
        let (_,bytes,_,mime,sha)=image.evidence_parts();
        if row.plan!=r.original.planning_project_id||!row.public.eligible||row.public.mime!=mime||row.public.sha256!=sha{return Err(conflict());}
        let stored=checked_collab_bytes_in_root(root,Path::new(&row.path),sha,MAX_VISUAL_ASSET_READ_BYTES,Some(bytes.len() as u64),true)
            .map_err(|why|AppError::Unavailable(why.into()))?;
        if stored!=bytes{return Err(conflict());}
        Ok(ManualScreenshotResult{original:ctx.original,fix:ctx.binding,candidate:row.public,reused})
    })?;
    pending.commit();
    Ok(result)
}

#[tauri::command]
pub async fn development_lifecycle_attach_repair_screenshot<R:tauri::Runtime>(
    webview:tauri::Webview<R>,db:tauri::State<'_,std::sync::Arc<Db>>,request:ManualScreenshotRequest,
)->AppResult<ManualScreenshotResult>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"添加修复截图")?;
    let db=db.inner().clone();
    tauri::async_runtime::spawn_blocking(move||attach_at(&db,&request,&collab_evidence_root())).await
        .map_err(|e|AppError::Unavailable(format!("添加修复截图失败：{e}")))?
}
