//! Explicit local author submission of a private evidence pointer to a registered Agent.
//! Generic project-visible handoff contains no quote, note or manuscript payload.
use crate::{
    agent_access::{handoff, permissions, store::{HandoffInput, WriteGuard}, Identity, Principal, Source},
    agents::now_iso,
    commands::{novel_annotation_revision::{annotation_revision_evidence_in_conn, AnnotationRevisionEvidence}, novel_revisions::content_hash},
    db::Db,
    error::{AppError, AppResult},
    mcp::permissions::Capability,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

pub const MIGRATION_178: (i64, &str) = (178, r#"
CREATE TABLE novel_annotation_revision_requests (
 id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=36),
 request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
 project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
 chapter_id TEXT NOT NULL,
 annotation_id TEXT NOT NULL CHECK(length(annotation_id)=36),
 annotation_revision INTEGER NOT NULL CHECK(annotation_revision>0),
 package_id TEXT NOT NULL CHECK(length(package_id)=64 AND package_id NOT GLOB '*[^0-9a-f]*'),
 chapter_revision INTEGER NOT NULL CHECK(chapter_revision>=0),
 chapter_sha256 TEXT NOT NULL CHECK(length(chapter_sha256)=64 AND chapter_sha256 NOT GLOB '*[^0-9a-f]*'),
 target_agent_row_id TEXT NOT NULL,
 target_agent_id TEXT NOT NULL,
 handoff_id TEXT NOT NULL UNIQUE,
 created_at TEXT NOT NULL
);
CREATE INDEX idx_novel_annotation_revision_request_scope ON novel_annotation_revision_requests(project_id,chapter_id,annotation_id);
CREATE TRIGGER novel_annotation_revision_requests_immutable BEFORE UPDATE ON novel_annotation_revision_requests
BEGIN SELECT RAISE(ABORT,'批注修改请求回执不可修改'); END;
"#);

const SUMMARY: &str = "小说批注修改建议（私有证据仅指定且当前获授权的 Agent 可读取）";
const NEXT: &str = "凭自身 Agent token 执行 agent handoff evidence <handoff_id>。将仅含 packageId、before、after、reason 四字段的 JSON 经非交互 stdin 提交给 agent handoff proposal-submit <handoff_id> --operation-id <uuid> --stdin（重试沿用同一 UUID）。也可在作者私有会话返回 JSON 供手动导入。不得写入通用报告、拒绝原因或共享位置；不写正文、不关闭批注。";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionAgent {
    pub row_id: String,
    pub agent_id: String,
    pub display_name: String,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnnotationRevisionRequestInput {
    pub operation_id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub annotation_id: String,
    pub expected_annotation_revision: i64,
    pub editor_chapter_sha256: String,
    pub expected_package_id: String,
    pub expected_chapter_revision: i64,
    pub expected_chapter_sha256: String,
    pub target_agent_row_id: String,
    pub target_agent_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionRequestReceipt {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub annotation_id: String,
    pub annotation_revision: i64,
    pub package_id: String,
    pub chapter_revision: i64,
    pub chapter_sha256: String,
    pub target_agent_row_id: String,
    pub target_agent_id: String,
    pub handoff_id: String,
    pub created_at: String,
}

const FIELDS: &str = "id,project_id,chapter_id,annotation_id,annotation_revision,package_id,chapter_revision,chapter_sha256,target_agent_row_id,target_agent_id,handoff_id,created_at";
fn receipt_row(row: &Row<'_>) -> rusqlite::Result<AnnotationRevisionRequestReceipt> {
    Ok(AnnotationRevisionRequestReceipt {
        id: row.get(0)?, project_id:row.get(1)?, chapter_id:row.get(2)?, annotation_id:row.get(3)?,
        annotation_revision:row.get(4)?,package_id:row.get(5)?,chapter_revision:row.get(6)?,chapter_sha256:row.get(7)?,
        target_agent_row_id:row.get(8)?,target_agent_id:row.get(9)?,handoff_id:row.get(10)?,created_at:row.get(11)?,
    })
}
fn hash_valid(s:&str)->bool {s.len()==64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))}
fn valid_uuid(s:&str)->bool {uuid::Uuid::parse_str(s).is_ok_and(|v|!v.is_nil() && v.to_string()==s)}
fn validate(input:&AnnotationRevisionRequestInput)->AppResult<()> {
    if !valid_uuid(&input.operation_id) || !valid_uuid(&input.annotation_id)
        || !hash_valid(&input.editor_chapter_sha256) || !hash_valid(&input.expected_package_id)
        || !hash_valid(&input.expected_chapter_sha256) || input.expected_annotation_revision<=0
        || input.expected_chapter_revision<0
        || [&input.project_id,&input.chapter_id,&input.target_agent_row_id,&input.target_agent_id].iter()
            .any(|id|id.is_empty() || id.len()>200 || id.as_str()!=id.trim() || id.chars().any(char::is_control)) {
        return Err(AppError::Validation("批注修改交接参数无效".into()));
    }
    Ok(())
}
fn request_hash(i:&AnnotationRevisionRequestInput)->String {
    content_hash(&serde_json::json!([
        "annotation-revision-request-v1", i.project_id,i.chapter_id,i.annotation_id,i.expected_annotation_revision,
        i.editor_chapter_sha256,i.expected_package_id,i.expected_chapter_revision,i.expected_chapter_sha256,
        i.target_agent_row_id,i.target_agent_id
    ]).to_string())
}
fn active_project(conn:&Connection, project:&str)->AppResult<()> {
    let active:bool=conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1 AND kind='novel' AND status='active')",
        [project],|r|r.get(0))?;
    if !active {return Err(AppError::Validation("小说项目不存在或已归档".into()));}
    Ok(())
}
fn require_target(conn:&Connection,project:&str,row_id:&str,name:&str)->AppResult<()> {
    let actual:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM mcp_agents WHERE id=?1 AND agent_id=?2 AND revoked_at IS NULL)",
        params![row_id,name],|r|r.get(0))?;
    if !actual {return Err(AppError::Forbidden("目标 Agent 身份已失效".into()));}
    for capability in [Capability::ProjectsRead,Capability::HandoffsRead,Capability::HandoffsWrite] {
        permissions::require_agent_in_conn(conn,row_id,capability,project)?;
    }
    Ok(())
}
pub fn annotation_revision_agents_impl(db:&Db,project:&str)->AppResult<Vec<AnnotationRevisionAgent>> {
    db.with_read(|conn| {
        let tx=conn.unchecked_transaction()?;
        active_project(&tx,project)?;
        let mut agents=Vec::new();
        {
            let mut stmt=tx.prepare("SELECT id,agent_id,display_name FROM mcp_agents WHERE revoked_at IS NULL ORDER BY display_name,agent_id,id")?;
            let rows=stmt.query_map([],|r| Ok(AnnotationRevisionAgent{row_id:r.get(0)?,agent_id:r.get(1)?,display_name:r.get(2)?}))?;
            for row in rows {
                let row=row?;
                match require_target(&tx,project,&row.row_id,&row.agent_id) {
                    Ok(())=>agents.push(row),
                    Err(AppError::Forbidden(_) | AppError::Agent(_))=>continue,
                    Err(error)=>return Err(error),
                }
            }
        }
        tx.commit()?;
        Ok(agents)
    })
}

fn check_evidence(conn:&Connection,input:&AnnotationRevisionRequestInput)->AppResult<AnnotationRevisionEvidence> {
    let evidence=annotation_revision_evidence_in_conn(conn,&input.project_id,&input.chapter_id,
        &input.annotation_id,input.expected_annotation_revision,&input.editor_chapter_sha256)?;
    if evidence.package_id!=input.expected_package_id || evidence.chapter_sha256!=input.expected_chapter_sha256
        || evidence.chapter_revision!=input.expected_chapter_revision {
        return Err(AppError::Conflict("批注修改证据已变化，请重新核对".into()));
    }
    Ok(evidence)
}
fn replay_in_conn(conn:&Connection,input:&AnnotationRevisionRequestInput,digest:&str)->AppResult<Option<AnnotationRevisionRequestReceipt>> {
    let sql=format!("SELECT {FIELDS},request_sha256 FROM novel_annotation_revision_requests WHERE id=?1");
    let row=conn.query_row(&sql,[&input.operation_id],|row|Ok((receipt_row(row)?,row.get::<_,String>(12)?))).optional()?;
    if let Some((row,old))=row {
        if old!=digest || row.project_id!=input.project_id || row.chapter_id!=input.chapter_id
            || row.annotation_id!=input.annotation_id || row.annotation_revision!=input.expected_annotation_revision
            || row.package_id!=input.expected_package_id || row.chapter_revision!=input.expected_chapter_revision
            || row.chapter_sha256!=input.expected_chapter_sha256 || row.target_agent_row_id!=input.target_agent_row_id
            || row.target_agent_id!=input.target_agent_id {
            return Err(AppError::Conflict("修改交接操作标识已被其他请求使用".into()));
        }
        return Ok(Some(row));
    }
    Ok(None)
}
/// Author-only history lookup. A missing receipt is an observation, never authority
/// to create a handoff, remap a stale target or regenerate an evidence package.
pub(super) fn read_exact_receipt(conn:&Connection,input:&AnnotationRevisionRequestInput)->AppResult<Option<AnnotationRevisionRequestReceipt>> {
    validate(input)?;
    super::novel_annotation_revision::current_annotation_revision_restore_epoch(conn)?;
    replay_in_conn(conn,input,&request_hash(input))
}

pub(super) fn validate_pending_input(conn:&Connection,input:&AnnotationRevisionRequestInput)->AppResult<()> {
    validate(input)?;
    check_evidence(conn,input)?;
    require_target(conn,&input.project_id,&input.target_agent_row_id,&input.target_agent_id)
}

use super::novel_pending_operations::{check_annotation_dispatch,check_annotation_read,DispatchGuard};
fn require_dispatch(c:&Connection,i:&AnnotationRevisionRequestInput,guard:Option<&DispatchGuard>)->AppResult<()>{
    if let Some(g)=guard {check_annotation_dispatch(c,&i.project_id,&i.chapter_id,&i.annotation_id,
        "annotation_handoff",&i.operation_id,g,&serde_json::to_value(i)?)?;}
    else {super::novel_pending_operations::reject_missing_guard_for_reserved(c,"annotation_handoff",&i.operation_id)?;}
    Ok(())
}
struct RevisionRequestGuard<'a> {input:&'a AnnotationRevisionRequestInput,digest:&'a str,journal:Option<&'a DispatchGuard>}
impl WriteGuard for RevisionRequestGuard<'_> {
    fn check(&self,conn:&Connection)->AppResult<()> {
        let i=self.input;
        require_dispatch(conn,i,self.journal)?;
        if replay_in_conn(conn,i,self.digest)?.is_some() {
            return Err(AppError::Conflict("本次修改交接已存在".into()));
        }
        check_evidence(conn,i)?;
        require_target(conn,&i.project_id,&i.target_agent_row_id,&i.target_agent_id)
    }
    fn complete(&self,_:&Connection)->AppResult<()> {Ok(())}
    fn record_operation(&self,conn:&Connection,kind:&str,id:&str)->AppResult<()> {
        let i=self.input;
        // The legacy generic resolver may accept an agent name or an ID.
        // Require the *actual persisted row* to match exact authorized target
        // before transaction commit. A resolver race cannot spill content.
        let exact:bool=conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_handoffs WHERE id=?1 AND project_id=?2 AND project_kind='project'
            AND to_agent_row_id=?3 AND to_agent_id=?4 AND status='pending' AND task_id IS NULL
            AND from_agent_row_id IS NULL AND summary=?5)",
            params![id,i.project_id,i.target_agent_row_id,i.target_agent_id,SUMMARY],|r|r.get(0))?;
        if kind!="handoff" || !exact {
            return Err(AppError::Conflict("实际交接归属或接收身份不一致".into()));
        }
        conn.execute("INSERT INTO novel_annotation_revision_requests
            (id,request_sha256,project_id,chapter_id,annotation_id,annotation_revision,package_id,chapter_revision,
             chapter_sha256,target_agent_row_id,target_agent_id,handoff_id,created_at)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![i.operation_id,self.digest,i.project_id,i.chapter_id,i.annotation_id,i.expected_annotation_revision,
                i.expected_package_id,i.expected_chapter_revision,i.expected_chapter_sha256,i.target_agent_row_id,
                i.target_agent_id,id,now_iso()])?;
        Ok(())
    }
}
#[cfg(test)]
pub fn annotation_revision_request_impl(db:&Db,input:AnnotationRevisionRequestInput)->AppResult<AnnotationRevisionRequestReceipt> {
    dispatch_request(db,input,None)
}
fn dispatch_request(db:&Db,input:AnnotationRevisionRequestInput,journal:Option<&DispatchGuard>)->AppResult<AnnotationRevisionRequestReceipt> {
    validate(&input)?;
    let digest=request_hash(&input);
    if let Some(receipt)=db.with_read(|conn|{
        let tx=conn.unchecked_transaction()?;
        require_dispatch(&tx,&input,journal)?;
        let receipt=replay_in_conn(&tx,&input,&digest)?;
        tx.commit()?;Ok(receipt)
    })? {return Ok(receipt);}
    // Private evidence validation and target grants run inside the same write
    // transaction as the real handoff creation. Generic body is pointer only.
    let created=handoff::create_handoff_guarded(db,&Principal::local(Source::Ui),HandoffInput {
        to_agent_id:input.target_agent_row_id.clone(), summary:SUMMARY.into(), task_id:None,
        project_id:Some(input.project_id.clone()),project_kind:None,
        completed_items:Vec::new(),pending_items:Vec::new(),decisions:Vec::new(),
        files_changed:Vec::new(),risks:Vec::new(),next_steps:vec![NEXT.into()],
    },&RevisionRequestGuard{input:&input,digest:&digest,journal});
    // The guard recorded a durable receipt in the same transaction. Recover
    // it even after an unknown post-commit readback or concurrent exact retry.
    if let Some(receipt)=db.with_read(|conn|{
        let tx=conn.unchecked_transaction()?;
        require_dispatch(&tx,&input,journal)?;
        let receipt=replay_in_conn(&tx,&input,&digest)?;
        tx.commit()?;Ok(receipt)
    })? {return Ok(receipt);}
    created?;
    Err(AppError::Conflict("交接缺少提交回执".into()))
}

/// CLI retrieval is authenticated through the existing TASKDOCK_AGENT_TOKEN
/// resolver. No caller-supplied role or target is accepted; local/no-token
/// CLI intentionally cannot use this designated-recipient endpoint.
pub fn annotation_revision_handoff_evidence_impl(db:&Db,principal:&Principal,handoff_id:&str)->AppResult<AnnotationRevisionEvidence> {
    db.with_read(|conn| {
        let tx=conn.unchecked_transaction()?;
        let result=annotation_revision_handoff_evidence_in_conn(&tx,principal,handoff_id)?;
        tx.commit()?;
        Ok(result)
    })
}
/// Metadata-only current recipient authorization. Terminal handoff status is
/// returned to allow an exact, already-committed private-response receipt replay;
/// evidence access and new proposal submission must separately require active status.
pub(crate) fn authorized_revision_request_in_conn(
    conn:&Connection,principal:&Principal,handoff_id:&str,
)->AppResult<(AnnotationRevisionRequestReceipt,String)> {
    let forbidden=||AppError::Forbidden("该修改交接证据不可访问".into());
    if principal.identity!=Identity::RegisteredAgent || principal.source!=Source::Cli || principal.import.is_some() {
        return Err(forbidden());
    }
    let row_id=principal.agent_row_id.as_deref().ok_or_else(forbidden)?;
    let sql=format!("SELECT {FIELDS} FROM novel_annotation_revision_requests WHERE handoff_id=?1 AND target_agent_row_id=?2 AND target_agent_id=?3");
    let row=conn.query_row(&sql,params![handoff_id,row_id,principal.agent_id],receipt_row)
        .optional()?.ok_or_else(forbidden)?;
    require_target(conn,&row.project_id,row_id,&principal.agent_id).map_err(|_|forbidden())?;
    let status:String=conn.query_row("SELECT status FROM agent_handoffs WHERE id=?1 AND project_id=?2
        AND project_kind='project' AND to_agent_row_id=?3 AND to_agent_id=?4
        AND task_id IS NULL AND from_agent_row_id IS NULL AND summary=?5",
        params![handoff_id,row.project_id,row_id,principal.agent_id,SUMMARY],|r|r.get(0)).optional()?.ok_or_else(forbidden)?;
    Ok((row,status))
}

pub fn annotation_revision_handoff_evidence_in_conn(conn:&Connection,principal:&Principal,handoff_id:&str)->AppResult<AnnotationRevisionEvidence> {
    let (row,status)=authorized_revision_request_in_conn(conn,principal,handoff_id)?;
    if !matches!(status.as_str(),"pending"|"accepted") {
        return Err(AppError::Forbidden("该修改交接证据不可访问".into()));
    }
    let evidence=annotation_revision_evidence_in_conn(conn,&row.project_id,&row.chapter_id,&row.annotation_id,
        row.annotation_revision,&row.chapter_sha256)?;
    if evidence.package_id!=row.package_id || evidence.chapter_sha256!=row.chapter_sha256
        || evidence.chapter_revision!=row.chapter_revision {
        return Err(AppError::Conflict("批注或正文已变化，原修改交接已失效".into()));
    }
    Ok(evidence)
}

#[tauri::command]
pub fn novel_annotation_revision_agents<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,project_id:String)->AppResult<Vec<AnnotationRevisionAgent>> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "批注修改交接")?;
    annotation_revision_agents_impl(&db,&project_id)
}
#[tauri::command]
pub fn novel_annotation_revision_request<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,input:AnnotationRevisionRequestInput, journal:Option<DispatchGuard>)->AppResult<AnnotationRevisionRequestReceipt> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "批注修改交接")?;
    dispatch_request(&db,input,journal.as_ref())
}

#[tauri::command]
pub fn novel_annotation_revision_request_receipt<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,input:AnnotationRevisionRequestInput,journal:Option<DispatchGuard>)->AppResult<Option<AnnotationRevisionRequestReceipt>> {
    crate::development_lifecycle::links::require_receipt_webview(&webview,"批注修改交接回执")?;
    db.with_read(|conn|{
        let tx=conn.unchecked_transaction()?;
        // Historical author inspection predates the device journal. The exact
        // old tuple may still be read without a fabricated guard; never create.
        if let Some(g)=journal.as_ref(){check_annotation_read(&tx,&input.project_id,&input.chapter_id,&input.annotation_id,
            "annotation_handoff",&input.operation_id,g,&serde_json::to_value(&input)?)?;}
        let receipt=read_exact_receipt(&tx,&input)?;
        tx.commit()?;
        Ok(receipt)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{commands::project_workspace::{
        novel_chapter_save_content_impl, novel_chapter_save_impl, novel_volume_save_impl,
        workspace_project_save_impl,
    }, mcp::{auth, permissions as capability_permissions}};

    fn agent(db:&Db,name:&str,project:&str,granted:bool)->(String,Principal,String) {
        let created=auth::create_agent(db,name,name).unwrap();
        let row=created.info.id;
        auth::set_agent_scope(db,&row,"project_rw").unwrap();
        for capability in ["projects.read","handoffs.read","handoffs.write"] {
            capability_permissions::grant(db,&row,capability,project).unwrap();
        }
        if granted {auth::grant_project(db,&row,project).unwrap();}
        let actual=db.with_read(|conn|auth::find_agent_by_token(conn,&created.token)).unwrap().unwrap();
        (row,Principal::agent(actual.row_id,actual.agent_id,Source::Cli),created.token)
    }

    #[test]
    fn private_pending_handoff_is_atomic_idempotent_and_exactly_recipient_scoped() {
        let db=Db::open_in_memory().unwrap();
        let p=workspace_project_save_impl(&db,None,"novel-request".into(),"novel".into(),None,None,None).unwrap();
        let v=novel_volume_save_impl(&db,None,p.id.clone(),"vol".into(),Some(0)).unwrap();
        let chapter=novel_chapter_save_impl(&db,None,p.id.clone(),Some(v.id),"ch".into(),Some(0)).unwrap();
        let raw="甲\n\n私有原文杜衡";
        novel_chapter_save_content_impl(&db,&chapter.id,raw.into()).unwrap();
        let hash=content_hash(raw);
        let annotation="00000000-0000-4000-8000-000000000001";
        let fields=serde_json::json!({"projectId":p.id,"chapterId":chapter.id,"paragraphIndex":1,
            "excerpt":"私有原文杜衡","note":"私有改写想法","kind":"annotation","anchorHash":content_hash("私有原文杜衡"),"chapterHash":hash,"timestamp":1});
        db.with_transaction(|conn| {
            conn.execute("INSERT INTO novel_annotations(id,project_id,chapter_id,fields_json,revision,deleted,updated_at) VALUES(?1,?2,?3,?4,9,0,1)",
                params![annotation,p.id,chapter.id,fields.to_string()])?;
            Ok(())
        }).unwrap();
        let (target,principal,target_token)=agent(&db,"target-agent",&p.id,true);
        let (other,other_principal,_)=agent(&db,"other-agent",&p.id,true);
        let (ungranted,_,_)=agent(&db,"ungranted-agent",&p.id,false);
        let eligible=annotation_revision_agents_impl(&db,&p.id).unwrap();
        assert!(eligible.iter().any(|a|a.row_id==target));
        assert!(eligible.iter().any(|a|a.row_id==other));
        assert!(!eligible.iter().any(|a|a.row_id==ungranted));
        let evidence=db.with_read(|conn|annotation_revision_evidence_in_conn(conn,&p.id,&chapter.id,annotation,9,&hash)).unwrap();
        let input=AnnotationRevisionRequestInput{
            operation_id:uuid::Uuid::new_v4().to_string(),project_id:p.id.clone(),chapter_id:chapter.id.clone(),
            annotation_id:annotation.into(),expected_annotation_revision:9,editor_chapter_sha256:hash.clone(),
            expected_package_id:evidence.package_id.clone(),expected_chapter_revision:evidence.chapter_revision,
            expected_chapter_sha256:hash.clone(),target_agent_row_id:target.clone(),target_agent_id:"target-agent".into(),
        };
        let mut incorrect=input.clone();
        incorrect.target_agent_row_id=ungranted;
        incorrect.target_agent_id="ungranted-agent".into();
        assert!(annotation_revision_request_impl(&db,incorrect).is_err());
        let foreign=workspace_project_save_impl(&db,None,"other-novel".into(),"novel".into(),None,None,None).unwrap();
        auth::grant_project(&db,&target,&foreign.id).unwrap();
        for capability in ["projects.read","handoffs.read","handoffs.write"] {
            capability_permissions::grant(&db,&target,capability,&foreign.id).unwrap();
        }
        let mut foreign_scope=input.clone();foreign_scope.project_id=foreign.id;
        assert!(annotation_revision_request_impl(&db,foreign_scope).is_err());
        db.with_read(|conn|{
            let before=conn.total_changes();
            assert!(read_exact_receipt(conn,&input)?.is_none());
            assert_eq!(conn.total_changes(),before);
            Ok(())
        }).unwrap();
        let receipt=annotation_revision_request_impl(&db,input.clone()).unwrap();
        db.with_read(|conn|{
            let before=conn.total_changes();
            assert_eq!(read_exact_receipt(conn,&input)?.unwrap().handoff_id,receipt.handoff_id);
            let mut wrong=input.clone();
            wrong.editor_chapter_sha256=content_hash("different input");
            assert!(read_exact_receipt(conn,&wrong).is_err());
            assert_eq!(conn.total_changes(),before);
            Ok(())
        }).unwrap();
        let replay=annotation_revision_request_impl(&db,input.clone()).unwrap();
        assert_eq!(receipt.handoff_id,replay.handoff_id);
        let mut clash=input.clone();clash.target_agent_row_id=other;clash.target_agent_id="other-agent".into();
        assert!(annotation_revision_request_impl(&db,clash).is_err());
        db.with_read(|conn| {
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM agent_handoffs",[],|r|r.get::<_,i64>(0))?,1);
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM novel_annotation_revision_requests",[],|r|r.get::<_,i64>(0))?,1);
            let body:String=conn.query_row("SELECT summary||next_steps||pending_items||completed_items||decisions||files_changed||risks FROM agent_handoffs WHERE id=?1",
                [&receipt.handoff_id],|r|r.get(0))?;
            assert!(!body.contains("私有原文"));assert!(!body.contains("私有改写"));
            Ok(())
        }).unwrap();
        assert!(annotation_revision_handoff_evidence_impl(&db,&other_principal,&receipt.handoff_id).is_err());
        assert!(annotation_revision_handoff_evidence_impl(&db,&Principal::local(Source::Cli),&receipt.handoff_id).is_err());
        let actual=annotation_revision_handoff_evidence_impl(&db,&principal,&receipt.handoff_id).unwrap();
        assert_eq!(actual.quote,"私有原文杜衡");assert_eq!(actual.note,"私有改写想法");

        // The intended recipient must not accidentally return the private
        // proposal through any generic project-visible report transport.
        let private_report=crate::agent_access::store::ReportInput {
            summary:"私有原文杜衡 → 私有修改结果".into(), result:Some("completed".into()),
            handoff_id:Some(receipt.handoff_id.clone()),project_id:Some(p.id.clone()),task_id:None,
            completed_items:vec!["私有改写想法".into()],pending_items:Vec::new(),files_changed:Vec::new(),
            evidence:vec![serde_json::json!({"before":"私有原文杜衡"})],risks:Vec::new(),
        };
        assert!(matches!(handoff::create_report(&db,&principal,private_report),Err(AppError::Forbidden(_))));
        assert!(matches!(handoff::reject_handoff(&db,&principal,&receipt.handoff_id,1,"私有改写想法"),Err(AppError::Forbidden(_))));
        let published=handoff::get_handoff(&db,&other_principal,&receipt.handoff_id).unwrap();
        assert_eq!(published.status,"pending");
        assert_eq!(published.revision,1);
        assert!(!serde_json::to_string(&published).unwrap().contains("私有原文杜衡"));
        assert!(!serde_json::to_string(&published).unwrap().contains("私有改写想法"));
        let (published_reports,_)=handoff::list_reports(&db,&other_principal,None,Some(&receipt.handoff_id),20,0).unwrap();
        assert!(published_reports.is_empty());
        db.with_read(|conn| {
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM agent_work_reports WHERE handoff_id=?1",[&receipt.handoff_id],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();
        auth::revoke_project(&db,&target,&p.id).unwrap();
        assert!(annotation_revision_handoff_evidence_impl(&db,&principal,&receipt.handoff_id).is_err());
        auth::grant_project(&db,&target,&p.id).unwrap();
        // Restore capabilities too if grant revocation removed them.
        for capability in ["projects.read","handoffs.read","handoffs.write"] {
            capability_permissions::grant(&db,&target,capability,&p.id).unwrap();
        }
        assert!(annotation_revision_handoff_evidence_impl(&db,&principal,&receipt.handoff_id).is_ok());
        // Simulate the exact server-owned epoch mutation within restore,
        // while keeping annotation sequence, chapter version and bytes identical.
        // Rollback only the test fixture savepoint so the separate stale-source
        // regression below still starts from a valid package.
        db.with_transaction(|conn| {
            conn.execute_batch("SAVEPOINT epoch_fixture")?;
            conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,?3)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"new-epoch\"","now"])?;
            assert!(annotation_revision_handoff_evidence_in_conn(conn,&principal,&receipt.handoff_id).is_err());
            conn.execute_batch("ROLLBACK TO epoch_fixture; RELEASE epoch_fixture")?;
            assert!(annotation_revision_handoff_evidence_in_conn(conn,&principal,&receipt.handoff_id).is_ok());
            Ok(())
        }).unwrap();
        novel_chapter_save_content_impl(&db,&chapter.id,"正文已经修改".into()).unwrap();
        assert!(annotation_revision_handoff_evidence_impl(&db,&principal,&receipt.handoff_id).is_err());
        let old=annotation_revision_request_impl(&db,input.clone()).unwrap();
        assert_eq!(old.handoff_id,receipt.handoff_id);
        let mut fresh=input;fresh.operation_id=uuid::Uuid::new_v4().to_string();
        assert!(annotation_revision_request_impl(&db,fresh).is_err());
        // Refusing a private request remains possible, without any shared
        // free-text reason, even after its source has become stale.
        let rejected=handoff::reject_handoff(&db,&principal,&receipt.handoff_id,1,"").unwrap();
        assert_eq!(rejected.status,"rejected");
        assert_eq!(rejected.revision,2);
        auth::revoke_agent(&db,&target).unwrap();
        assert!(db.with_read(|conn|auth::find_agent_by_token(conn,&target_token)).unwrap().is_none());
        assert!(!annotation_revision_agents_impl(&db,&p.id).unwrap().iter().any(|a|a.row_id==target));
        db.with_read(|conn| {
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM agent_handoffs",[],|r|r.get::<_,i64>(0))?,1);
            assert_eq!(conn.query_row("SELECT deleted FROM novel_annotations WHERE id=?1",[annotation],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();

        // Positive control: ordinary handoffs keep their existing report and
        // free-text rejection workflow even in the same novel project.
        let ordinary=handoff::create_handoff(&db,&Principal::local(Source::Ui),HandoffInput {
            to_agent_id:other_principal.agent_row_id.as_ref().unwrap().clone(),summary:"普通交接".into(),
            task_id:None,project_id:Some(p.id.clone()),project_kind:None,completed_items:Vec::new(),
            pending_items:Vec::new(),decisions:Vec::new(),files_changed:Vec::new(),risks:Vec::new(),next_steps:Vec::new(),
        }).unwrap().handoff;
        let report=handoff::create_report(&db,&other_principal,crate::agent_access::store::ReportInput {
            summary:"普通报告".into(),result:Some("partial".into()),handoff_id:Some(ordinary.id.clone()),
            project_id:Some(p.id),task_id:None,completed_items:Vec::new(),pending_items:Vec::new(),
            files_changed:Vec::new(),evidence:Vec::new(),risks:Vec::new(),
        }).unwrap();
        assert_eq!(report.report.summary,"普通报告");
        let ordinary_rejected=handoff::reject_handoff(&db,&other_principal,&ordinary.id,1,"普通拒绝说明").unwrap();
        assert_eq!(ordinary_rejected.status,"rejected");
        assert!(serde_json::to_string(&ordinary_rejected).unwrap().contains("普通拒绝说明"));
    }
}
