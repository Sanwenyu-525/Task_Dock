//! Preview is read-only. Explicit UI confirmation commits bounded items independently and resumably.
mod parser;
use super::links::{guard, operation_replay, record_operation, request_digest};
use crate::collab::{
    actor::{write_audit, Actor, ActorKind},
    model::{DuplicateCandidate, IssueInput},
    service::Core,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportPreviewRequest {
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub source: String,
    pub text: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub index: usize,
    pub original_text: String,
    pub input: IssueInput,
    pub duplicates: Vec<DuplicateCandidate>,
    pub warnings: Vec<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub source: String,
    pub preview_hash: String,
    pub candidates: Vec<ImportCandidate>,
    pub truncated: bool,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportCommitRequest {
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub source: String,
    pub text: String,
    pub preview_hash: String,
    pub selected_indexes: Vec<usize>,
    pub confirmed: bool,
    pub operation_id: String,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItemResult {
    pub index: usize,
    pub status: String,
    pub issue_id: Option<String>,
    pub error_code: Option<String>,
    pub message: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCommitResult {
    pub results: Vec<ImportItemResult>,
    pub created: usize,
    pub replayed: usize,
    pub failed: usize,
}

fn validate_source(source: &str) -> AppResult<()> {
    crate::collab::util::validate_text(source, "导入来源", 500, true)?;
    Ok(())
}
pub fn preview(db: &Db, actor: &Actor, request: &ImportPreviewRequest) -> AppResult<ImportPreview> {
    validate_source(&request.source)?;
    let parsed = parser::parse(&request.text)?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        guard::root(&tx, actor, &request.workspace_project_id, false)?;
        guard::plan(
            &tx,
            &request.workspace_project_id,
            &request.planning_project_id,
            false,
        )?;
        let core = Core::new(&tx);
        let candidates = parsed
            .into_iter()
            .map(|(index, original_text, input)| {
                let duplicates = core.detect_duplicates(
                    actor,
                    &request.planning_project_id,
                    &input.title,
                    &input.description,
                    &input.kind,
                    None,
                )?;
                let warnings = if input.kind == "bug" && input.repro_steps.is_empty() {
                    vec!["尚未提供复现步骤；导入后仍需补充".into()]
                } else {
                    Vec::new()
                };
                Ok(ImportCandidate {
                    index,
                    original_text,
                    input,
                    duplicates,
                    warnings,
                })
            })
            .collect::<AppResult<Vec<_>>>()?;
        tx.commit()?;
        Ok(ImportPreview {
            workspace_project_id: request.workspace_project_id.clone(),
            planning_project_id: request.planning_project_id.clone(),
            source: request.source.clone(),
            preview_hash: request_digest(request)?,
            candidates,
            truncated: false,
        })
    })
}
pub fn commit(
    db: &Db,
    actor: &Actor,
    request: &ImportCommitRequest,
) -> AppResult<ImportCommitResult> {
    if !request.confirmed || actor.kind != ActorKind::Ui {
        return Err(AppError::Forbidden(
            "导入需要本机用户明确确认预览结果".into(),
        ));
    }
    let input = ImportPreviewRequest {
        workspace_project_id: request.workspace_project_id.clone(),
        planning_project_id: request.planning_project_id.clone(),
        source: request.source.clone(),
        text: request.text.clone(),
    };
    validate_source(&input.source)?;
    if request_digest(&input)? != request.preview_hash {
        return Err(AppError::Conflict(
            "导入内容已改变，请重新预览并确认".into(),
        ));
    }
    let parsed = parser::parse(&input.text)?;
    if request.selected_indexes.len() > 200 {
        return Err(AppError::Validation("每批最多确认 200 条记录".into()));
    }
    let selected: std::collections::BTreeSet<_> =
        request.selected_indexes.iter().copied().collect();
    if selected.is_empty()
        || selected.len() != request.selected_indexes.len()
        || selected
            .iter()
            .any(|index| !parsed.iter().any(|p| p.0 == *index))
    {
        return Err(AppError::Validation(
            "请选择预览中的有效条目，不能重复选择".into(),
        ));
    }
    let digest = request_digest(request)?;
    db.with_transaction(|conn|{
        guard::root(conn,actor,&input.workspace_project_id,true)?;
        guard::plan(conn,&input.workspace_project_id,&input.planning_project_id,true)?;
        if operation_replay::<serde_json::Value>(conn,actor,&input.workspace_project_id,&request.operation_id,"import_batch",&digest)?.is_none() {
            record_operation(conn,actor,&input.workspace_project_id,&request.operation_id,"import_batch",&digest,&serde_json::json!({"previewHash":request.preview_hash,"selectedIndexes":request.selected_indexes}))?;
        }
        Ok(())
    })?;
    let mut results = Vec::new();
    for (index, original_text, mut item) in parsed
        .into_iter()
        .filter(|entry| selected.contains(&entry.0))
    {
        let item_key = format!(
            "import:{}",
            request_digest(&(&actor.id, &request.operation_id, index))?
        );
        let item_digest = request_digest(&(&input, index, &item))?;
        let result=db.with_transaction(|conn|{
            guard::root(conn,actor,&input.workspace_project_id,true)?;
            guard::plan(conn,&input.workspace_project_id,&input.planning_project_id,true)?;
            if let Some(mut result)=operation_replay::<ImportItemResult>(conn,actor,&input.workspace_project_id,&item_key,"import_item",&item_digest)? {
                result.status="replayed".into();return Ok(result);
            }
            item.client_request_id=Some(item_key.clone());
            let created=Core::new(conn).create_issue(actor,&input.planning_project_id,&item)?;
            conn.execute("INSERT INTO development_lifecycle_import_items(id,workspace_project_id,issue_id,source,original_index,original_text,operation_id,created_by,created_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![uuid::Uuid::new_v4().to_string(),input.workspace_project_id,created.issue.id,input.source,index as i64,original_text,request.operation_id,actor.id,crate::agents::now_iso()])?;
            write_audit(conn,&input.planning_project_id,"issue",&created.issue.id,"lifecycle_import",actor,None,Some(created.issue.revision),
                serde_json::json!({"operationId":request.operation_id,"index":index}))?;
            let result=ImportItemResult{index,status:"created".into(),issue_id:Some(created.issue.id),error_code:None,message:None};
            record_operation(conn,actor,&input.workspace_project_id,&item_key,"import_item",&item_digest,&result)?;
            Ok(result)
        });
        results.push(match result {
            Ok(item) => item,
            Err(error) => {
                let serialized = serde_json::to_value(&error)?;
                ImportItemResult {
                    index,
                    status: "failed".into(),
                    issue_id: None,
                    error_code: serialized
                        .get("code")
                        .and_then(|v| v.as_str())
                        .map(str::to_owned),
                    message: serialized
                        .get("message")
                        .and_then(|v| v.as_str())
                        .map(str::to_owned),
                }
            }
        });
    }
    Ok(ImportCommitResult {
        created: results.iter().filter(|i| i.status == "created").count(),
        replayed: results.iter().filter(|i| i.status == "replayed").count(),
        failed: results.iter().filter(|i| i.status == "failed").count(),
        results,
    })
}
#[tauri::command]
pub fn development_lifecycle_import_preview(
    db: State<'_, Arc<Db>>,
    request: ImportPreviewRequest,
) -> AppResult<ImportPreview> {
    preview(&db, &Actor::ui(), &request)
}
#[tauri::command]
pub fn development_lifecycle_import_commit(
    db: State<'_, Arc<Db>>,
    request: ImportCommitRequest,
) -> AppResult<ImportCommitResult> {
    commit(&db, &Actor::ui(), &request)
}
