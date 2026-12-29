//! Metadata-only adapters. No writer, replay-on-miss or manuscript content crosses this boundary.
use super::PendingScope;
use crate::{commands::{novel_annotation_revision::annotation_revision_evidence_in_conn,
    novel_annotation_revision_apply::receipt_in_conn,
    novel_annotation_revision_request::{read_exact_receipt,validate_pending_input,AnnotationRevisionRequestInput}},
    error::{AppError,AppResult}};
use rusqlite::{params,Connection};
use serde::{Deserialize,Serialize};
use serde_json::Value;

#[derive(Deserialize,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ApplyLookup {
    operation_id:String, package_id:String, project_id:String, chapter_id:String, annotation_id:String,
    annotation_revision:i64, chapter_revision_before:i64, chapter_sha256_before:String,
    preview_digest:String, source:String, response_id:Option<String>,
}
fn invalid()->AppError {AppError::Validation("批注待核对操作与来源不符".into())}
fn uuid(s:&str)->bool {uuid::Uuid::parse_str(s).is_ok_and(|u| !u.is_nil() && u.to_string()==s)}
fn hash(s:&str)->bool {s.len()==64 && s.bytes().all(|b|b.is_ascii_digit() || (b'a'..=b'f').contains(&b))}
fn scope_matches(scope:&PendingScope,id:&str,p:&str,c:&str,a:&str,op:&str)->bool {
    scope.target_kind=="annotation" && scope.project_id==p && scope.parent_id==c && scope.target_id==a && id==op && uuid(op)
}
fn handoff(scope:&PendingScope,id:&str,input:&Value)->AppResult<AnnotationRevisionRequestInput> {
    let h:AnnotationRevisionRequestInput=serde_json::from_value(input.clone()).map_err(|_|invalid())?;
    if !scope_matches(scope,id,&h.project_id,&h.chapter_id,&h.annotation_id,&h.operation_id){return Err(invalid());}
    Ok(h)
}
fn apply(scope:&PendingScope,id:&str,input:&Value)->AppResult<ApplyLookup> {
    let a:ApplyLookup=serde_json::from_value(input.clone()).map_err(|_|invalid())?;
    if !scope_matches(scope,id,&a.project_id,&a.chapter_id,&a.annotation_id,&a.operation_id)
        || !uuid(&a.annotation_id) || !hash(&a.package_id) || !hash(&a.chapter_sha256_before) || !hash(&a.preview_digest)
        || a.annotation_revision<=0 || a.chapter_revision_before<0 || input.get("responseId").is_none()
        || !matches!((a.source.as_str(),a.response_id.as_deref()),("manual_import",None))
            && !(a.source=="agent_response" && a.response_id.as_deref().is_some_and(uuid)){return Err(invalid());}
    Ok(a)
}

// Project history uses the immutable journal's identity, not live annotation/Agent
// lookups. A deleted or retired source must remain inspectable without reviving it.
pub(super) fn history_metadata(action:&str,scope:&PendingScope,id:&str,input:&Value)->AppResult<(String,i64,i64)> {
    match action {
        "annotation_handoff"=>{
            let h=handoff(scope,id,input)?;
            if !uuid(&h.annotation_id) || !hash(&h.expected_package_id)
                || !hash(&h.editor_chapter_sha256) || !hash(&h.expected_chapter_sha256)
                || h.expected_annotation_revision<=0 || h.expected_chapter_revision<0 {
                return Err(invalid());
            }
            Ok((h.expected_package_id,h.expected_annotation_revision,h.expected_chapter_revision))
        }
        "annotation_apply"=>{
            let a=apply(scope,id,input)?;
            Ok((a.package_id,a.annotation_revision,a.chapter_revision_before))
        }
        _=>Err(invalid()),
    }
}
pub(super) fn validate(conn:&Connection,action:&str,scope:&PendingScope,id:&str,input:&Value)->AppResult<Value>{
    match action {
        "annotation_handoff"=>{
            let h=handoff(scope,id,input)?;
            validate_pending_input(conn,&h)?;
            Ok(serde_json::to_value(h)?)
        }
        "annotation_apply"=>{
            let a=apply(scope,id,input)?;
            let evidence=annotation_revision_evidence_in_conn(conn,&a.project_id,&a.chapter_id,&a.annotation_id,
                a.annotation_revision,&a.chapter_sha256_before)?;
            if evidence.package_id!=a.package_id || evidence.chapter_revision!=a.chapter_revision_before{return Err(invalid());}
            if let Some(rid)=&a.response_id {
                let found:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_annotation_revision_responses
                    WHERE id=?1 AND owner_project_id=?2 AND chapter_id=?3 AND annotation_id=?4 AND package_id=?5)",
                    params![rid,a.project_id,a.chapter_id,a.annotation_id,a.package_id],|r|r.get(0))?;
                if !found{return Err(invalid());}
            }
            Ok(serde_json::to_value(a)?)
        }
        _=>Err(invalid()),
    }
}
pub(super) fn observed(conn:&Connection,action:&str,scope:&PendingScope,id:&str,input:&Value)->AppResult<bool>{
    match action {
        "annotation_handoff"=>Ok(read_exact_receipt(conn,&handoff(scope,id,input)?)?.is_some()),
        "annotation_apply"=>{
            let a=apply(scope,id,input)?;
            let Some(r)=receipt_in_conn(conn,&a.project_id,&a.chapter_id,&a.annotation_id,&a.package_id)? else{return Ok(false);};
            Ok(r.operation_id==id && r.package_id==a.package_id && r.annotation_revision==a.annotation_revision
                && r.chapter_revision_before==a.chapter_revision_before && r.chapter_sha256_before==a.chapter_sha256_before
                && r.preview_digest==a.preview_digest && r.source==a.source && r.response_id==a.response_id && !r.epoch_changed)
        }
        _=>Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn rejects_body_bearing_or_cross_scope_receipt_lookups() {
        let id="10000000-0000-4000-8000-000000000001";let aid="20000000-0000-4000-8000-000000000001";
        let scope=PendingScope{project_id:"p".into(),target_kind:"annotation".into(),target_id:aid.into(),parent_id:"c".into()};
        let good=json!({"operationId":id,"projectId":"p","chapterId":"c","annotationId":aid,"packageId":"a".repeat(64),
            "chapterSha256Before":"b".repeat(64),"previewDigest":"c".repeat(64),"source":"manual_import","responseId":null,
            "annotationRevision":1,"chapterRevisionBefore":2});
        assert!(apply(&scope,id,&good).is_ok());
        for (key,value) in [("proposalJson",json!("private")),("chapterId",json!("other")),("responseId",json!(id)),
            ("operationId",json!(aid)),("source",json!("other")),("previewDigest",json!("x"))] {
            let mut bad=good.clone();bad[key]=value;assert!(apply(&scope,id,&bad).is_err(),"{key}");
        }
    }

    #[test]
    fn reopen_only_observes_the_original_adoption_and_cannot_rewrite_the_manuscript(){
        use super::super::{generation,list,prepare,resolve,DispatchGuard};
        use crate::{commands::novel_annotation_revision_apply::{guarded_apply,tests::pending_journal_fixture},db::Db};
        struct Temp(std::path::PathBuf);
        impl Drop for Temp{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
        let temp=Temp(std::env::temp_dir().join(format!("td-annotation-journal-{}",uuid::Uuid::new_v4())));
        std::fs::create_dir(&temp.0).unwrap();
        let path=temp.0.join("fixture.db");
        let (db,r,rev,sha)=pending_journal_fixture(Db::open(&path).unwrap());
        let scope=PendingScope{project_id:r.preview.project_id.clone(),parent_id:r.preview.chapter_id.clone(),
            target_id:r.preview.annotation_id.clone(),target_kind:"annotation".into()};
        let input=json!({"operationId":r.operation_id,"packageId":r.package_id,"projectId":scope.project_id,"chapterId":scope.parent_id,
            "annotationId":scope.target_id,"annotationRevision":r.preview.expected_annotation_revision,"chapterRevisionBefore":rev,
            "chapterSha256Before":sha,"source":"manual_import","responseId":null,"previewDigest":r.preview_digest});
        let action="annotation_apply";
        let e=db.with_transaction(|c|prepare(c,&scope,&generation(c)?,action,&r.operation_id,&input)).unwrap();
        drop(db);let db=Db::open(&path).unwrap();
        let page=db.with_read(|c|list(c,&scope)).unwrap();
        assert_eq!(page.items.len(),1);assert_eq!(page.items[0].input.as_ref(),Some(&input));
        let observe=||db.with_transaction(|c|resolve(c,&scope,&e.generation,action,&r.operation_id,&e.digest,"verify"));
        assert_eq!(observe().unwrap().status,"not_observed");
        assert!(db.with_transaction(|c|guarded_apply(c,&r,None)).is_err()); // No downgrade after reservation.
        let g=DispatchGuard{generation:e.generation.clone(),digest:e.digest.clone()};
        let receipt=db.with_transaction(|c|guarded_apply(c,&r,Some(&g))).unwrap();
        assert_eq!(receipt.operation_id,r.operation_id);
        assert_eq!(observe().unwrap().status,"confirmed");
        assert!(db.with_transaction(|c|guarded_apply(c,&r,Some(&g))).is_err()); // Consumed guard cannot dispatch.
        db.with_read(|c|{
            assert!(list(c,&scope)?.items.is_empty());
            assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_annotation_revision_applies",[],|r|r.get::<_,i64>(0))?,1);
            assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_manuscript_revisions",[],|r|r.get::<_,i64>(0))?,1);
            Ok(())
        }).unwrap();
    }
}
