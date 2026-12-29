use super::*;
use crate::{
    agent_access::handoff,
    commands::{
        novel_annotation_revision_request::{annotation_revision_request_impl, AnnotationRevisionRequestInput},
        project_workspace::{novel_chapter_save_content_impl, novel_chapter_save_impl, novel_volume_save_impl, workspace_project_save_impl},
    },
    mcp::permissions,
};

const ANNOTATION:&str="00000000-0000-4000-8000-000000000001";
const RAW:&str="甲\n\n私有原文杜衡";
const BEFORE:&str="私有原文杜衡";
const AFTER:&str="私有替换文本杜衡抬手";
const NOTE:&str="私有改写意见";
const REASON:&str="私有建议原因";
struct Fixture {
    db:Db, project:String, chapter:String, hash:String, annotation:String,
    target:Principal, token:String, other:Principal, other_token:String,
}
fn create_agent(db:&Db,name:&str,project:&str)->(Principal,String) {
    let created=auth::create_agent(db,name,name).unwrap();
    let row=created.info.id;
    auth::set_agent_scope(db,&row,"project_rw").unwrap();
    auth::grant_project(db,&row,project).unwrap();
    for cap in ["projects.read","handoffs.read","handoffs.write"] {
        permissions::grant(db,&row,cap,project).unwrap();
    }
    (Principal::agent(row,name.into(),Source::Cli),created.token)
}
impl Fixture {
    fn new()->Self { Self::new_with_annotation(ANNOTATION) }
    fn new_with_annotation(annotation:&str)->Self {
        let db=Db::open_in_memory().unwrap();
        let p=workspace_project_save_impl(&db,None,"private-response".into(),"novel".into(),None,None,None).unwrap();
        let vol=novel_volume_save_impl(&db,None,p.id.clone(),"vol".into(),Some(0)).unwrap();
        let chapter=novel_chapter_save_impl(&db,None,p.id.clone(),Some(vol.id),"ch".into(),Some(0)).unwrap();
        novel_chapter_save_content_impl(&db,&chapter.id,RAW.into()).unwrap();
        let hash=content_hash(RAW);
        let fields=serde_json::json!({"projectId":p.id,"chapterId":chapter.id,"paragraphIndex":1,
            "excerpt":BEFORE,"note":NOTE,"kind":"annotation","anchorHash":content_hash(BEFORE),"chapterHash":hash,"timestamp":1});
        db.with_transaction(|conn| {
            conn.execute("INSERT INTO novel_annotations(id,project_id,chapter_id,fields_json,revision,deleted,updated_at)
                VALUES(?1,?2,?3,?4,9,0,1)",params![annotation,p.id,chapter.id,fields.to_string()])?;
            Ok(())
        }).unwrap();
        let (target,token)=create_agent(&db,"private-target",&p.id);
        let (other,other_token)=create_agent(&db,"private-other",&p.id);
        Self { db,project:p.id,chapter:chapter.id,hash,annotation:annotation.into(),target,token,other,other_token }
    }
    fn request(&self)->AnnotationRevisionRequestReceipt {
        let e=self.db.with_read(|conn|annotation_revision_evidence_in_conn(conn,&self.project,&self.chapter,&self.annotation,9,&self.hash)).unwrap();
        annotation_revision_request_impl(&self.db,AnnotationRevisionRequestInput {
            operation_id:uuid::Uuid::new_v4().to_string(),project_id:self.project.clone(),chapter_id:self.chapter.clone(),
            annotation_id:self.annotation.clone(),expected_annotation_revision:9,editor_chapter_sha256:self.hash.clone(),
            expected_package_id:e.package_id,expected_chapter_revision:e.chapter_revision,expected_chapter_sha256:e.chapter_sha256,
            target_agent_row_id:self.target.agent_row_id.clone().unwrap(),target_agent_id:self.target.agent_id.clone(),
        }).unwrap()
    }
    fn payload(&self,r:&AnnotationRevisionRequestReceipt)->String {
        serde_json::json!({"packageId":r.package_id,"before":BEFORE,"after":AFTER,"reason":REASON}).to_string()
    }
    fn submit(&self,r:&AnnotationRevisionRequestReceipt,id:&str,payload:&str)->AppResult<AnnotationRevisionResponseReceipt> {
        annotation_revision_response_submit_impl(&self.db,&self.target,&self.token,&r.handoff_id,id,payload)
    }
    fn count(&self)->i64 {
        self.db.with_read(|conn|Ok(conn.query_row("SELECT COUNT(*) FROM novel_annotation_revision_responses",[],|r|r.get(0))?)).unwrap()
    }
    fn preview(&self,id:&str)->AppResult<AnnotationRevisionProposalPreview> {
        self.db.with_read(|conn|annotation_revision_response_preview_in_conn(conn,&self.project,&self.chapter,&self.annotation,9,&self.hash,id))
    }
}
fn id()->String {uuid::Uuid::new_v4().to_string()}

#[test]
fn private_response_exact_target_token_strict_payload_and_idempotent_receipt() {
    let mut f=Fixture::new();
    let r=f.request(); let second=f.request(); let op=id(); let body=f.payload(&r);
    // Same-project Agent permissions are not the designated-recipient identity.
    assert!(matches!(annotation_revision_response_submit_impl(&f.db,&f.other,&f.other_token,&r.handoff_id,&op,&body),Err(AppError::Forbidden(_))));
    assert!(matches!(annotation_revision_response_submit_impl(&f.db,&f.target,&f.other_token,&r.handoff_id,&op,&body),Err(AppError::Forbidden(_))));
    assert!(annotation_revision_response_submit_impl(&f.db,&Principal::local(Source::Cli),&f.token,&r.handoff_id,&op,&body).is_err());
    let mut read_only=f.target.clone();read_only.read_only=true;
    assert!(annotation_revision_response_submit_impl(&f.db,&read_only,&f.token,&r.handoff_id,&op,&body).is_err());
    let wrong_source=Principal::agent(f.target.agent_row_id.clone().unwrap(),f.target.agent_id.clone(),Source::Mcp);
    assert!(annotation_revision_response_submit_impl(&f.db,&wrong_source,&f.token,&r.handoff_id,&op,&body).is_err());
    // Even a principal captured before token rotation cannot write with the old token.
    let target_row=f.target.agent_row_id.as_deref().unwrap();
    let rotated=auth::rotate_agent_token(&f.db,target_row).unwrap();
    assert!(f.submit(&r,&op,&body).is_err());
    f.token=rotated.token;
    assert!(f.submit(&r,&op,&body.replace(BEFORE,"错误原文")).is_err());
    assert!(f.submit(&r,&op,&body.replace(AFTER,BEFORE)).is_err());
    let duplicate=format!("{{\"packageId\":\"bad\",{}", &body[1..]);
    assert!(f.submit(&r,&op,&duplicate).is_err());
    let unknown=format!("{{\"unrecognized\":true,{}", &body[1..]);
    assert!(f.submit(&r,&op,&unknown).is_err());
    let oversized=serde_json::json!({"packageId":r.package_id,"before":BEFORE,"after":"x".repeat(40000),"reason":REASON}).to_string();
    assert!(f.submit(&r,&op,&oversized).is_err());
    auth::revoke_project(&f.db,target_row,&f.project).unwrap();
    assert!(f.submit(&r,&op,&body).is_err());
    auth::grant_project(&f.db,target_row,&f.project).unwrap();
    for cap in ["projects.read","handoffs.read","handoffs.write"] {
        permissions::grant(&f.db,target_row,cap,&f.project).unwrap();
    }
    auth::set_agent_scope(&f.db,target_row,"readonly").unwrap();
    assert!(f.submit(&r,&op,&body).is_err());
    auth::set_agent_scope(&f.db,target_row,"project_rw").unwrap();
    f.db.with_transaction(|conn|{
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&f.project])?;
        Ok(())
    }).unwrap();
    assert!(f.submit(&r,&op,&body).is_err());
    f.db.with_transaction(|conn|{
        conn.execute("UPDATE workspace_projects SET status='active' WHERE id=?1",[&f.project])?;
        Ok(())
    }).unwrap();
    assert_eq!(f.count(),0);

    let receipt=f.submit(&r,&op,&body).unwrap();
    assert_eq!(receipt.id,op);assert_eq!(receipt.status,"recorded");
    assert_eq!(receipt.request_id,r.id);assert_eq!(receipt.handoff_id,r.handoff_id);
    let public=serde_json::to_string(&receipt).unwrap();
    for secret in [BEFORE,AFTER,REASON,NOTE,&f.token] {assert!(!public.contains(secret));}
    // Canonical JSON retries survive whitespace and object ordering changes.
    let canonical_retry=format!("{{\"reason\":{},\"after\":{},\"before\":{},\"packageId\":{}}}\n",
        serde_json::to_string(REASON).unwrap(),serde_json::to_string(AFTER).unwrap(),
        serde_json::to_string(BEFORE).unwrap(),serde_json::to_string(&r.package_id).unwrap());
    assert_eq!(f.submit(&r,&op,&canonical_retry).unwrap().id,op);
    assert!(f.submit(&r,&op,&body.replace(AFTER,"不同建议")).is_err());
    assert!(f.submit(&r,&id(),&body).is_err());
    assert!(f.submit(&second,&op,&f.payload(&second)).is_err());
    assert_eq!(f.count(),1);

    f.db.with_read(|conn| {
        let list=annotation_revision_response_list_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash)?;
        assert_eq!(list.len(),1);assert_eq!(list[0].status,"recorded");
        let meta=serde_json::to_string(&list)?;
        assert!(!meta.contains(BEFORE));assert!(!meta.contains(AFTER));assert!(!meta.contains(REASON));
        assert!(annotation_revision_response_list_in_conn(conn,"foreign",&f.chapter,ANNOTATION,9,&f.hash)?.is_empty());
        assert!(annotation_revision_response_preview_in_conn(conn,"foreign",&f.chapter,ANNOTATION,9,&f.hash,&op).is_err());
        assert!(annotation_revision_response_preview_in_conn(conn,&f.project,&f.chapter,ANNOTATION,8,&f.hash,&op).is_err());
        assert!(annotation_revision_response_preview_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&content_hash("编辑缓冲区"),&op).is_err());
        assert_eq!(conn.query_row("SELECT content FROM novel_chapters WHERE id=?1",[&f.chapter],|r|r.get::<_,String>(0))?,RAW);
        assert_eq!(conn.query_row("SELECT revision FROM novel_annotations WHERE id=?1",[ANNOTATION],|r|r.get::<_,i64>(0))?,9);
        assert_eq!(conn.query_row("SELECT status FROM agent_handoffs WHERE id=?1",[&r.handoff_id],|r|r.get::<_,String>(0))?,"pending");
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM agent_work_reports",[],|r|r.get::<_,i64>(0))?,0);
        Ok(())
    }).unwrap();
    let preview=f.preview(&op).unwrap();
    assert_eq!(preview.before,BEFORE);assert_eq!(preview.after,AFTER);assert_eq!(preview.reason,REASON);
}

#[test]
fn stale_source_epoch_orphan_and_terminal_handoff_do_not_publish_or_rebind() {
    let f=Fixture::new();
    let r=f.request();let fresh=f.request();let op=id();let body=f.payload(&r);
    f.submit(&r,&op,&body).unwrap();
    // Independently exercise the identical-bytes, identical annotation revision
    // restore-epoch change. Roll the synthetic savepoint back so the following
    // source-drift test starts with a valid epoch.
    f.db.with_transaction(|conn|{
        conn.execute_batch("SAVEPOINT response_epoch_fixture")?;
        conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,?3)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
            params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"rotated-only\"","now"])?;
        let metadata=annotation_revision_response_list_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash)?;
        assert_eq!(metadata[0].status,"stale");
        assert!(annotation_revision_response_preview_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash,&op).is_err());
        assert!(annotation_revision_handoff_evidence_in_conn(conn,&f.target,&fresh.handoff_id).is_err());
        conn.execute_batch("ROLLBACK TO response_epoch_fixture; RELEASE response_epoch_fixture")?;
        assert!(annotation_revision_response_preview_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash,&op).is_ok());
        Ok(())
    }).unwrap();
    // Exact historical result remains metadata even after persisted source drift.
    novel_chapter_save_content_impl(&f.db,&f.chapter,"新正文".into()).unwrap();
    assert_eq!(f.submit(&r,&op,&body).unwrap().status,"stale");
    assert!(f.submit(&fresh,&id(),&f.payload(&fresh)).is_err());
    assert!(f.preview(&op).is_err());
    f.db.with_read(|conn| {
        let list=annotation_revision_response_list_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&content_hash("新正文"))?;
        assert_eq!(list[0].status,"stale");Ok(())
    }).unwrap();
    // Simulate the exact local archive action + epoch rotation done by the
    // shared restore transaction; the full restore test is separate.
    f.db.with_transaction(|conn|{
        conn.execute("UPDATE novel_annotation_revision_responses SET owner_project_id=NULL WHERE owner_project_id IS NOT NULL",[])?;
        conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,?3)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
            params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"new-private-epoch\"","now"])?;
        assert!(conn.execute("UPDATE novel_annotation_revision_responses SET owner_project_id=?1 WHERE id=?2",params![f.project,op]).is_err());
        assert!(conn.execute("UPDATE novel_annotation_revision_responses SET proposal_json='{}' WHERE id=?1",[&op]).is_err());
        let raw:String=conn.query_row("SELECT proposal_json FROM novel_annotation_revision_responses WHERE id=?1",[&op],|r|r.get(0))?;
        assert!(raw.contains(AFTER));
        Ok(())
    }).unwrap();
    assert_eq!(f.count(),1);
    assert!(f.preview(&op).is_err());
    assert_eq!(f.submit(&r,&op,&body).unwrap().status,"orphaned");
    assert!(f.db.with_read(|conn|annotation_revision_response_list_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash)).unwrap().is_empty());
}

#[test]
fn concurrent_responses_same_handoff_only_one_commits_and_terminal_rejects_new() {
    let f=Fixture::new();
    let r=f.request(); let body=f.payload(&r);
    let terminal=f.request();
    let rejected=handoff::reject_handoff(&f.db,&f.target,&terminal.handoff_id,1,"").unwrap();
    assert_eq!(rejected.status,"rejected");
    assert!(f.submit(&terminal,&id(),&f.payload(&terminal)).is_err());
    let gate=std::sync::Barrier::new(2);
    let op_a=id();let op_b=id();
    let (a,b)=std::thread::scope(|scope|{
        let one=scope.spawn(||{gate.wait();f.submit(&r,&op_a,&body)});
        let two=scope.spawn(||{gate.wait();f.submit(&r,&op_b,&body)});
        (one.join().unwrap(),two.join().unwrap())
    });
    assert_eq!(a.is_ok() as usize+b.is_ok() as usize,1);
    let winner=a.or(b).unwrap();
    assert_eq!(f.submit(&r,&winner.id,&body).unwrap().id,winner.id);
    assert_eq!(f.count(),1);
    // Explicit confirmed project deletion uses the owning FK cascade, whereas
    // restore unbinds the owner before any project replacement.
    f.db.with_transaction(|conn|{
        conn.execute("DELETE FROM workspace_projects WHERE id=?1",[&f.project])?;
        Ok(())
    }).unwrap();
    assert_eq!(f.count(),0);
}

struct ResponseScratch(std::path::PathBuf);
impl ResponseScratch {
    fn new()->Self {
        let dir=std::env::temp_dir().join(format!("td-private-response-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();Self(dir)
    }
    fn path(&self)->&std::path::Path { &self.0 }
}
impl Drop for ResponseScratch {
    fn drop(&mut self) {
        // Only remove this unique synthetic test directory, never any user path.
        if let (Ok(actual),Ok(base))=(self.0.canonicalize(),std::env::temp_dir().canonicalize()) {
            if actual.parent()==Some(base.as_path()) && actual.file_name().is_some_and(|name|name.to_string_lossy().starts_with("td-private-response-")) {
                let _=std::fs::remove_dir_all(actual);
            }
        }
    }
}

#[test]
fn private_responses_portable_full_quick_omit_payload_and_restore_archives_exact_local_history() {
    use crate::commands::{
        backup::{write_bundle,BackupKind,BackupSources},
        restore::{restore_bundle,RestoreOptions,RestoreState},
    };
    const TABLE:&str="novel_annotation_revision_responses";
    let scratch=ResponseScratch::new();
    // Restore each bundle over the exact same project IDs: an incoming copy
    // cannot reauthorize the local payload, even when manuscript bytes match.
    for kind in [BackupKind::Full,BackupKind::Quick] {
        let f=Fixture::new();let r=f.request();let op=id();
        f.submit(&r,&op,&f.payload(&r)).unwrap();
        let dir=scratch.path().join(kind.as_str());std::fs::create_dir(&dir).unwrap();
        let bundle=dir.join("portable.jsonl");
        let result=write_bundle(&f.db,BackupSources::default(),&bundle,kind).unwrap();
        assert_eq!(result.counts[TABLE].as_u64(),Some(0));
        let portable=std::fs::read_to_string(&bundle).unwrap();
        for secret in [AFTER,REASON,op.as_str()] {assert!(!portable.contains(secret));}
        let previous=f.db.with_read(|conn|Ok(conn.query_row(
            "SELECT proposal_json,proposal_sha256,epoch_sha256 FROM novel_annotation_revision_responses WHERE id=?1",[&op],
            |row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?)))?)).unwrap();
        let outcome=restore_bundle(&dir,&f.db,&bundle,&RestoreOptions {allow_partial:kind==BackupKind::Quick,..Default::default()}).unwrap();
        assert_eq!(outcome.state,RestoreState::Completed);
        assert_eq!(f.count(),1);
        f.db.with_read(|conn|{
            let after=conn.query_row("SELECT proposal_json,proposal_sha256,epoch_sha256,owner_project_id,project_id
                 FROM novel_annotation_revision_responses WHERE id=?1",[&op],|row|Ok((row.get::<_,String>(0)?,
                     row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,Option<String>>(3)?,row.get::<_,String>(4)?)))?;
            assert_eq!((after.0,after.1,after.2),previous);
            assert_eq!(after.3,None);assert_eq!(after.4,f.project);
            assert_ne!(epoch_hash(conn)?,previous.2);
            assert!(annotation_revision_response_list_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash)?.is_empty());
            assert!(annotation_revision_response_preview_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash,&op).is_err());
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();
    }
}

#[test]
fn private_response_same_machine_failed_restore_retains_original_owner_but_epoch_is_stale() {
    use crate::commands::{
        backup::{write_bundle,BackupKind,BackupSources},
        restore::{restore_bundle,RestoreOptions,RestoreFaults,RestoreState,read_journal},
    };
    let scratch=ResponseScratch::new();
    let f=Fixture::new();let r=f.request();let op=id();
    f.submit(&r,&op,&f.payload(&r)).unwrap();
    let original=f.db.with_read(|conn|Ok(conn.query_row(
        "SELECT proposal_json,proposal_sha256,epoch_sha256 FROM novel_annotation_revision_responses WHERE id=?1",[&op],
        |row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?)))?)).unwrap();
    let foreign=Fixture::new_with_annotation("00000000-0000-4000-8000-000000000002");
    let fr=foreign.request();let foreign_id=id();
    foreign.submit(&fr,&foreign_id,&foreign.payload(&fr)).unwrap();
    let source=scratch.path().join("foreign.jsonl");
    let written=write_bundle(&foreign.db,BackupSources::default(),&source,BackupKind::Full).unwrap();
    assert_eq!(written.counts["novel_annotation_revision_responses"].as_u64(),Some(0));
    let target=scratch.path().join("target");std::fs::create_dir(&target).unwrap();
    let result=restore_bundle(&target,&f.db,&source,&RestoreOptions {
        faults:RestoreFaults{fail_after_db_commit:true,..Default::default()},..Default::default()
    });
    assert!(result.is_err());
    assert_eq!(read_journal(&target).unwrap().unwrap().state,RestoreState::RolledBack);
    assert_eq!(f.count(),1);
    f.db.with_read(|conn|{
        let row=conn.query_row("SELECT proposal_json,proposal_sha256,epoch_sha256,owner_project_id
            FROM novel_annotation_revision_responses WHERE id=?1",[&op],|row|Ok((row.get::<_,String>(0)?,
            row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,Option<String>>(3)?)))?;
        assert_eq!((row.0,row.1,row.2.clone()),original);
        assert_eq!(row.3.as_deref(),Some(f.project.as_str()));
        assert_ne!(epoch_hash(conn)?,row.2);
        assert!(get_response(conn,&foreign_id)?.is_none());
        let list=annotation_revision_response_list_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash)?;
        assert_eq!(list.len(),1);assert_eq!(list[0].status,"stale");
        assert!(annotation_revision_response_preview_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash,&op).is_err());
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);
        Ok(())
    }).unwrap();
}

#[test]
fn private_response_legacy_missing_section_or_forged_portable_rows_never_replace_local_archive() {
    use crate::commands::{backup::{write_bundle,BackupKind,BackupSources},
        restore::{restore_bundle,RestoreOptions,RestoreState}};
    const TABLE:&str="novel_annotation_revision_responses";
    const FORGED:&str="PRIVATE_IMPORTED_FORGERY_MUST_NEVER_BE_RETAINED";
    let scratch=ResponseScratch::new();
    for legacy_missing in [true,false] {
        let f=Fixture::new();let r=f.request();let op=id();
        f.submit(&r,&op,&f.payload(&r)).unwrap();
        let name=if legacy_missing{"legacy"}else{"forged"};
        let dir=scratch.path().join(name);std::fs::create_dir(&dir).unwrap();
        let source=dir.join("source.jsonl");
        write_bundle(&f.db,BackupSources::default(),&source,BackupKind::Full).unwrap();
        let original=std::fs::read_to_string(&source).unwrap();
        let mut lines:Vec<serde_json::Value>=original.lines().map(|s|serde_json::from_str(s).unwrap()).collect();
        if legacy_missing {
            lines.first_mut().unwrap()["registry"].as_array_mut().unwrap().retain(|rule|rule["table"].as_str()!=Some(TABLE));
            lines.first_mut().unwrap()["totals"].as_object_mut().unwrap().remove(TABLE);
            lines.last_mut().unwrap()["counts"].as_object_mut().unwrap().remove(TABLE);
            lines.retain(|record|record["table"].as_str()!=Some(TABLE));
        }else{
            // This valid-count portable section claims a device-local payload.
            // The transient-table parser must ignore every incoming row,
            // including data that does not satisfy the local table schema.
            let section=lines.iter_mut().find(|record|record["table"].as_str()==Some(TABLE)).unwrap();
            section["rows"]=serde_json::json!([{"proposal_json":FORGED}]);
            lines.first_mut().unwrap()["totals"][TABLE]=serde_json::json!(1);
            lines.last_mut().unwrap()["counts"][TABLE]=serde_json::json!(1);
        }
        let mut footer=lines.pop().unwrap();
        let mut encoded=String::new();
        for line in lines {encoded.push_str(&serde_json::to_string(&line).unwrap());encoded.push('\n');}
        footer["sha256"]=serde_json::json!(content_hash(&encoded));
        encoded.push_str(&serde_json::to_string(&footer).unwrap());encoded.push('\n');
        let altered=dir.join("altered.jsonl");std::fs::write(&altered,encoded).unwrap();
        let result=restore_bundle(&dir,&f.db,&altered,&RestoreOptions::default()).unwrap();
        assert_eq!(result.state,RestoreState::Completed);
        assert_eq!(f.count(),1);
        f.db.with_read(|conn|{
            let (stored,owner):(String,Option<String>)=conn.query_row(
                "SELECT proposal_json,owner_project_id FROM novel_annotation_revision_responses WHERE id=?1",[&op],
                |row|Ok((row.get(0)?,row.get(1)?)))?;
            assert!(stored.contains(AFTER));assert!(!stored.contains(FORGED));assert_eq!(owner,None);
            assert!(annotation_revision_response_preview_in_conn(conn,&f.project,&f.chapter,ANNOTATION,9,&f.hash,&op).is_err());
            Ok(())
        }).unwrap();
    }
}


#[test]
fn private_annotation_ipc_real_command_dispatch_requires_trusted_author_webview() {
    use serde_json::{json, Value};
    use std::sync::Arc;
    use tauri::{Manager, LogicalPosition, LogicalSize, WebviewUrl};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
    use crate::commands::{novel_annotation_revision as evidence, novel_annotation_revision_request as request};

    struct Child(tauri::Webview<MockRuntime>);
    impl AsRef<tauri::Webview<MockRuntime>> for Child {
        fn as_ref(&self) -> &tauri::Webview<MockRuntime> { &self.0 }
    }
    fn invoke<W: AsRef<tauri::Webview<MockRuntime>>>(view: &W, command: &str,
        body: Value, url: &tauri::Url) -> Result<Value,Value> {
        get_ipc_response(view, tauri::webview::InvokeRequest {
            cmd:command.into(), callback:tauri::ipc::CallbackFn(0), error:tauri::ipc::CallbackFn(1),
            url:url.clone(), body:tauri::ipc::InvokeBody::Json(body), headers:Default::default(),
            invoke_key:INVOKE_KEY.into(),
        }).map(|body|body.deserialize().unwrap())
    }

    let f=Fixture::new();
    let r=f.request(); let op=id(); let body=f.payload(&r);
    f.submit(&r,&op,&body).unwrap();
    let base=json!({"projectId":f.project,"chapterId":f.chapter,"annotationId":ANNOTATION,
        "expectedAnnotationRevision":9,"editorChapterSha256":f.hash});
    let mut manual=base.clone(); manual["proposalJson"]=json!(body);
    let mut stored=base.clone(); stored["responseId"]=json!(op);
    let request_input=json!({"operationId":r.id,"projectId":r.project_id,"chapterId":r.chapter_id,
        "annotationId":r.annotation_id,"expectedAnnotationRevision":r.annotation_revision,
        "editorChapterSha256":f.hash,"expectedPackageId":r.package_id,"expectedChapterRevision":r.chapter_revision,
        "expectedChapterSha256":r.chapter_sha256,"targetAgentRowId":r.target_agent_row_id,"targetAgentId":r.target_agent_id});
    let calls=[
        ("novel_annotation_revision_evidence",base.clone()),
        ("novel_annotation_revision_proposal_preview",manual),
        ("novel_annotation_revision_agents",json!({"projectId":f.project})),
        ("novel_annotation_revision_request",json!({"input":request_input})),
        ("novel_annotation_revision_response_list",base),
        ("novel_annotation_revision_response_preview",stored),
    ];
    let mut context=mock_context::<MockRuntime,_>(noop_assets());
    context.config_mut().build.dev_url=Some("http://localhost:1420".parse().unwrap());
    let app=mock_builder().manage(Arc::new(f.db))
        .register_uri_scheme_protocol("taskdock-preview", |_,_|tauri::http::Response::new(Vec::<u8>::new()))
        .invoke_handler(tauri::generate_handler![
            evidence::novel_annotation_revision_evidence, evidence::novel_annotation_revision_proposal_preview,
            request::novel_annotation_revision_agents, request::novel_annotation_revision_request,
            novel_annotation_revision_response_list, novel_annotation_revision_response_preview,
            novel_annotation_revision_history_list, novel_annotation_revision_history_detail,
        ]).build(context).unwrap();
    let main=tauri::WebviewWindowBuilder::new(&app,"workspace",WebviewUrl::App("index.html".into())).build().unwrap();
    let app_url:tauri::Url=if cfg!(any(windows,target_os="android")){"http://tauri.localhost/index.html"}
        else {"tauri://localhost/index.html"}.parse().unwrap();
    main.navigate(app_url.clone()).unwrap();
    let db=app.state::<Arc<Db>>();
    let counts=||db.with_read(|conn|Ok((
        conn.query_row("SELECT COUNT(*) FROM novel_annotation_revision_requests",[],|r|r.get::<_,i64>(0))?,
        conn.query_row("SELECT COUNT(*) FROM novel_annotation_revision_responses",[],|r|r.get::<_,i64>(0))?,
    ))).unwrap();
    // All six real commands work in the trusted bundled author view.
    let expected=counts();
    for (command,args) in &calls {
        let value=invoke(&main,command,args.clone(),&app_url).unwrap_or_else(|e|panic!("{command}: {e}"));
        if *command=="novel_annotation_revision_response_list" {
            assert_eq!(value[0]["id"],op);
            assert!(!value.to_string().contains(AFTER));
        }
        if *command=="novel_annotation_revision_response_preview" {assert_eq!(value["after"],AFTER);}
    }
    assert_eq!(counts(),expected);
    // A child browser tab sharing the OS workspace window must not inherit trust.
    let child=Child(main.as_ref().window().add_child(
        tauri::WebviewBuilder::new("browser-tab-private-annotation",WebviewUrl::App("index.html".into())),
        LogicalPosition::new(0.0,0.0),LogicalSize::new(100.0,100.0),
    ).unwrap());
    for (command,args) in &calls {
        assert_eq!(invoke(&child,command,args.clone(),&app_url).unwrap_err()["code"],"PERMISSION_DENIED","{command}");
    }
    // Even the real workspace label is denied once navigated to a registered preview origin.
    let preview_url:tauri::Url=if cfg!(any(windows,target_os="android")){"http://taskdock-preview.localhost/test-token"}
        else {"taskdock-preview://localhost/test-token"}.parse().unwrap();
    main.navigate(preview_url.clone()).unwrap();
    for (command,args) in &calls {
        assert_eq!(invoke(&main,command,args.clone(),&preview_url).unwrap_err()["code"],"PERMISSION_DENIED","{command}");
    }
    assert_eq!(counts(),expected);

    // The orphaned history is separate from current-source responses. Only
    // trusted author IPC can list metadata and explicitly read raw history.
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_annotation_revision_responses SET owner_project_id=NULL WHERE id=?1",[&op])?;
        Ok(())
    }).unwrap();
    main.navigate(app_url.clone()).unwrap();
    let history=invoke(&main,"novel_annotation_revision_history_list",json!({"cursor":null}),&app_url).unwrap();
    assert_eq!(history["items"][0]["id"],op);
    assert!(!history.to_string().contains(AFTER));
    let item=&history["items"][0];
    let detail_args=json!({"input":{"responseId":item["id"],"requestId":item["requestId"],"handoffId":item["handoffId"],
        "expectedProjectId":item["projectId"],"expectedChapterId":item["chapterId"],"expectedAnnotationId":item["annotationId"],
        "expectedPackageId":item["packageId"],"expectedProposalSha256":item["proposalSha256"]}});
    let detail=invoke(&main,"novel_annotation_revision_history_detail",detail_args.clone(),&app_url).unwrap();
    assert_eq!(detail["status"],"historical_detached");
    assert_eq!(serde_json::from_str::<Value>(detail["proposalJson"].as_str().unwrap()).unwrap()["after"],AFTER);
    for (command, args) in [
        ("novel_annotation_revision_history_list",json!({"cursor":null})),
        ("novel_annotation_revision_history_detail",detail_args),
    ] {
        assert_eq!(invoke(&child,command,args.clone(),&app_url).unwrap_err()["code"],"PERMISSION_DENIED");
        main.navigate(preview_url.clone()).unwrap();
        assert_eq!(invoke(&main,command,args,&preview_url).unwrap_err()["code"],"PERMISSION_DENIED");
        main.navigate(app_url.clone()).unwrap();
    }
    assert_eq!(counts(),expected);
}


fn history_input(item:&AnnotationRevisionHistoryMetadata)->AnnotationRevisionHistoryInput {
    AnnotationRevisionHistoryInput {
        response_id:item.receipt.id.clone(), request_id:item.receipt.request_id.clone(),
        handoff_id:item.receipt.handoff_id.clone(), expected_project_id:item.receipt.project_id.clone(),
        expected_chapter_id:item.receipt.chapter_id.clone(), expected_annotation_id:item.receipt.annotation_id.clone(),
        expected_package_id:item.receipt.package_id.clone(), expected_proposal_sha256:item.proposal_sha256.clone(),
    }
}

#[test]
fn private_orphan_history_strict_metadata_pagination_and_exact_historical_detail() {
    let f=Fixture::new(); let r=f.request(); let op=id();
    f.submit(&r,&op,&f.payload(&r)).unwrap();
    assert!(f.db.with_read(|conn|annotation_revision_history_list_in_conn(conn,None)).unwrap().items.is_empty());
    f.db.with_transaction(|conn| {
        conn.execute("UPDATE novel_annotation_revision_responses SET owner_project_id=NULL WHERE id=?1",[&op])?;
        conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,?3)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
            params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,serde_json::to_string(&id())?,now_iso()])?;
        // Historical metadata must be available when the original project is gone.
        conn.execute("DELETE FROM workspace_projects WHERE id=?1",[&f.project])?;
        // Same timestamp ties must not skip/duplicate rows. Fixtures duplicate
        // only immutable synthetic payload to exercise the actual list bounds.
        for _ in 0..50 {
            conn.execute("INSERT INTO novel_annotation_revision_responses
                (id,request_id,handoff_id,project_id,owner_project_id,chapter_id,annotation_id,annotation_revision,
                 package_id,chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,target_agent_id,
                 proposal_sha256,proposal_json,received_at)
                SELECT ?1,?2,?3,project_id,NULL,chapter_id,annotation_id,annotation_revision,
                 package_id,chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,target_agent_id,
                 proposal_sha256,proposal_json,received_at FROM novel_annotation_revision_responses WHERE id=?4",
                params![id(),id(),id(),op])?;
        }
        Ok(())
    }).unwrap();
    let first=f.db.with_read(|conn|annotation_revision_history_list_in_conn(conn,None)).unwrap();
    assert_eq!(first.items.len(),50);
    assert!(first.items.iter().all(|item|item.receipt.status=="orphaned" && item.epoch_changed
        && item.receipt.project_id==f.project));
    let serialized=serde_json::to_string(&first).unwrap();
    assert!(!serialized.contains(BEFORE)); assert!(!serialized.contains(AFTER)); assert!(!serialized.contains(REASON));
    let second=f.db.with_read(|conn|annotation_revision_history_list_in_conn(conn,first.next_cursor.as_ref())).unwrap();
    assert_eq!(second.items.len(),1);
    assert!(second.next_cursor.is_none());
    let mut unique=std::collections::HashSet::new();
    for item in first.items.iter().chain(second.items.iter()) {assert!(unique.insert(&item.receipt.id));}
    let chosen=first.items.iter().chain(second.items.iter()).find(|item|item.receipt.id==op).unwrap();
    let detail=f.db.with_read(|conn|annotation_revision_history_detail_in_conn(conn,&history_input(chosen))).unwrap();
    let payload:serde_json::Value=serde_json::from_str(&detail.proposal_json).unwrap();
    assert_eq!(payload["before"],BEFORE);assert_eq!(payload["after"],AFTER);assert_eq!(payload["reason"],REASON);
    assert_eq!(detail.status,"historical_detached");assert!(detail.metadata.epoch_changed);
    let mut wrong=history_input(chosen);wrong.expected_project_id="other".into();
    assert!(f.db.with_read(|conn|annotation_revision_history_detail_in_conn(conn,&wrong)).is_err());
    let mut wrong=history_input(chosen);wrong.expected_proposal_sha256="0".repeat(64);
    assert!(f.db.with_read(|conn|annotation_revision_history_detail_in_conn(conn,&wrong)).is_err());
    assert!(f.preview(&op).is_err()); // never rebind or masquerade as current source.
    let invalid=AnnotationRevisionHistoryCursor{received_at:"bad".into(),id:op.clone()};
    assert!(f.db.with_read(|conn|annotation_revision_history_list_in_conn(conn,Some(&invalid))).is_err());
    assert_eq!(f.count(),51);
}

#[test]
fn private_orphan_history_refuses_valid_hash_with_wrong_or_corrupt_payload() {
    let f=Fixture::new();let r=f.request();let op=id();
    f.submit(&r,&op,&f.payload(&r)).unwrap();
    let mut corrupt_ids=Vec::new();
    f.db.with_transaction(|conn| {
        // Deliberately malformed synthetic historical records: valid digest of
        // the wrong package, or canonical JSON violating the strict schema.
        for payload in [
            serde_json::json!({"packageId":"wrong","before":BEFORE,"after":AFTER,"reason":REASON}).to_string(),
            serde_json::json!({"unexpected":AFTER}).to_string(),
        ] {
            let corrupt_id=id();
            conn.execute("INSERT INTO novel_annotation_revision_responses
                (id,request_id,handoff_id,project_id,owner_project_id,chapter_id,annotation_id,annotation_revision,
                 package_id,chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,target_agent_id,
                 proposal_sha256,proposal_json,received_at)
                SELECT ?1,?2,?3,project_id,NULL,chapter_id,annotation_id,annotation_revision,
                 package_id,chapter_revision,chapter_sha256,epoch_sha256,target_agent_row_id,target_agent_id,
                 ?4,?5,received_at FROM novel_annotation_revision_responses WHERE id=?6",
                params![corrupt_id,id(),id(),content_hash(&payload),payload,op])?;
            corrupt_ids.push(corrupt_id);
        }
        Ok(())
    }).unwrap();
    let page=f.db.with_read(|conn|annotation_revision_history_list_in_conn(conn,None)).unwrap();
    assert_eq!(page.items.len(),2);
    assert!(page.items.iter().all(|item|corrupt_ids.contains(&item.receipt.id)));
    for item in &page.items {
        let err=f.db.with_read(|conn|annotation_revision_history_detail_in_conn(conn,&history_input(item))).unwrap_err();
        assert!(!err.user_message().contains(AFTER));
        assert!(matches!(err,AppError::Validation(_)));
    }
    assert_eq!(f.count(),3);
}
