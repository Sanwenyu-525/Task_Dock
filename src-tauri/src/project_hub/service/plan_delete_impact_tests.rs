//! Actual Db::open_in_memory integration tests for checked deletion and guarded legacy path.
use super::*;
use crate::project_hub::service::{delete_plan_legacy_guarded as delete_plan, delete_plan_checked, get_project, preview_plan_delete, Db};
use crate::error::AppError;
use rusqlite::types::Value;
fn fixture(with_collab:bool)->Db{
    let db=Db::open_in_memory().unwrap();
    db.with_transaction(|conn|{
        conn.execute_batch("
          INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES
            ('r40-root','Root','development','active','t','t'),('r40-other','Other','development','active','t','t');
          INSERT INTO planning_projects(id,name,workspace_project_id,archived,is_active,created_at,updated_at) VALUES
            ('r40-old','Old','r40-root',0,1,'t','t'),('r40-live','Live','r40-root',0,0,'t','t'),('r40-out','Outside','r40-other',0,1,'t','t');
          UPDATE workspace_projects SET active_plan_id='r40-old' WHERE id='r40-root';
          UPDATE workspace_projects SET active_plan_id='r40-out' WHERE id='r40-other';
          INSERT INTO planning_features(id,project_id,title,created_at,updated_at) VALUES
            ('r40-feature','r40-old','Feature','t','t');
          INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,created_at,updated_at) VALUES
            ('r40-keep','r40-live','r40-root','bug','Keep','t','t'),
            ('r40-external','r40-out','r40-other','bug','Outside','t','t');
        ")?;
        if with_collab {conn.execute_batch("
          INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,created_at,updated_at) VALUES
            ('r40-issue','r40-old','r40-root','bug','Remove','t','t');
          INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,path,sha256,size_bytes,created_at)
            VALUES ('r40-proof','r40-old','r40-root','issue','r40-issue','screenshot','fixture.png','fixture-hash',12,'t');
          INSERT INTO collab_plans(id,project_id,workspace_project_id,issue_id,title,created_at,updated_at)
            VALUES ('r40-cplan','r40-old','r40-root','r40-issue','Plan','t','t'),
                   ('r40-cplan-retained','r40-live','r40-root','r40-issue','Retained','t','t');
          INSERT INTO collab_visual_docs(id,project_id,workspace_project_id,plan_id,title,kind,source_format,renderer,created_at,updated_at)
            VALUES ('r40-doc','r40-old','r40-root','r40-cplan','Visual','bug_annotation','json','image','t','t'),
                   ('r40-doc-retained','r40-live','r40-root','r40-cplan','Retained','bug_annotation','json','image','t','t');
          INSERT INTO collab_visual_assets(id,project_id,workspace_project_id,document_id,path,sha256,size_bytes,created_at)
            VALUES ('r40-asset','r40-old','r40-root','r40-doc','asset.png','asset-hash',20,'t'),
                   ('r40-asset-retained','r40-live','r40-root','r40-doc','other.png','other-hash',21,'t');
          INSERT INTO collab_visual_versions(id,document_id,version,snapshot_json,created_at)
            VALUES ('r40-version','r40-doc',1,'{}','t');
          INSERT INTO collab_ai_jobs(id,project_id,workspace_project_id,plan_id,document_id,kind,provider,prompt,status,created_at,updated_at)
            VALUES ('r40-job','r40-old','r40-root','r40-cplan','r40-doc','text','synthetic','fixture','failed','t','t'),
                   ('r40-job-retained','r40-live','r40-root','r40-cplan','r40-doc','text','synthetic','keep','failed','t','t');
          INSERT INTO collab_visual_links(id,workspace_project_id,document_id,target_kind,target_id,relation,created_at)
            VALUES ('r40-incoming','r40-root','r40-doc-retained','issue','r40-issue','evidence_for','t');
          INSERT INTO collab_issue_feature_links(id,workspace_project_id,issue_id,feature_id,relation,created_by,created_at)
            VALUES ('r40-typed','r40-root','r40-keep','r40-feature','affects','fixture','t');
          INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at)
            VALUES ('r40-release','r40-root','v1','','','[]','fixture','t');
          INSERT INTO development_release_retros(id,release_id,problem,cause,action,issue_id,planning_project_id,actor,created_at)
            VALUES ('r40-retro','r40-release','Fixture','','','r40-issue','r40-old','fixture','t');
        ")?;}
        Ok(())
    }).unwrap();
    db
}
fn preview(db:&Db)->PlanDeletePreview {preview_plan_delete(db,"r40-root","r40-old").unwrap()}
fn confirmation(p:&PlanDeletePreview)->PlanDeleteConfirmation {
    PlanDeleteConfirmation{project_id:p.project_id.clone(),plan_id:p.plan_id.clone(),expected_plan_revision:p.plan_revision,expected_root_revision:p.root_revision,preview_hash:p.preview_hash.clone(),confirm:true}
}
fn count(p:&PlanDeletePreview,key:&str)->u64{p.impact.iter().find(|v|v.key==key).unwrap().count}
fn snapshot(db:&Db)->Vec<Vec<Vec<Value>>>{
    db.with_read(|conn|{
      let mut all=Vec::new();
      for table in ["workspace_projects","planning_projects","planning_features","collab_issues","collab_evidence","collab_plans","collab_visual_docs","collab_visual_versions","collab_visual_assets","collab_visual_links","collab_ai_jobs","collab_issue_feature_links","development_release_retros","project_events"]{
        let mut s=conn.prepare(&format!("SELECT * FROM {table} ORDER BY id"))?;
        let columns=s.column_count();
        let rows=s.query_map([],|row| (0..columns).map(|i|row.get(i)).collect::<rusqlite::Result<Vec<Value>>>())?;
        all.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
      }
      Ok(all)
    }).unwrap()
}
#[test]
fn legacy_delete_cannot_bypass_real_collab_impact_and_empty_plan_stays_compatible(){
    let db=fixture(true);
    let before=snapshot(&db);
    assert!(matches!(delete_plan(&db,"r40-old"),Err(AppError::Conflict(_))));
    assert_eq!(snapshot(&db),before);
    let empty=fixture(false);
    assert!(!preview(&empty).requires_checked);
    delete_plan(&empty,"r40-old").unwrap();
    assert_eq!(get_project(&empty,"r40-root").unwrap().active_plan_id.as_deref(),Some("r40-live"));
}
#[test]
fn exact_counts_and_confirmed_cascade_detach_successor_preserve_other_roots(){
    let db=fixture(true);
    let before=snapshot(&db);
    let p=preview(&db);
    assert_eq!(snapshot(&db),before);
    assert!(p.requires_checked);
    assert_eq!(p.successor_id.as_deref(),Some("r40-live"));
    for key in ["featuresDeleted","issuesDeleted","evidenceDeleted","collabPlansDeleted","visualDocsDeleted","visualVersionsDeleted","visualAssetsDeleted","aiJobsDeleted","visualLinksDeleted","issueFeatureLinksDeleted","collabPlansDetached","visualDocsDetached","visualAssetsDetached","aiJobsDetached","releaseRetrosDetached"]{
        assert_eq!(count(&p,key),1,"{key}");
    }
    delete_plan_checked(&db,&confirmation(&p)).unwrap();
    db.with_read(|c|{
      for (table,id) in [("planning_projects","r40-old"),("collab_issues","r40-issue"),("collab_evidence","r40-proof"),("collab_visual_docs","r40-doc"),("collab_visual_versions","r40-version"),("collab_visual_assets","r40-asset"),("collab_visual_links","r40-incoming"),("collab_ai_jobs","r40-job"),("collab_issue_feature_links","r40-typed")] {
        assert_eq!(c.query_row(&format!("SELECT count(*) FROM {table} WHERE id=?1"),[id],|r|r.get::<_,i64>(0))?,0,"{table}");
      }
      for (table,id,field) in [("collab_plans","r40-cplan-retained","issue_id"),("collab_visual_docs","r40-doc-retained","plan_id"),("collab_visual_assets","r40-asset-retained","document_id"),("collab_ai_jobs","r40-job-retained","plan_id"),("collab_ai_jobs","r40-job-retained","document_id"),("development_release_retros","r40-retro","issue_id"),("development_release_retros","r40-retro","planning_project_id")]{
        assert_eq!(c.query_row(&format!("SELECT {field} FROM {table} WHERE id=?1"),[id],|r|r.get::<_,Option<String>>(0))?,None,"{table}.{field}");
      }
      assert_eq!(c.query_row("SELECT count(*) FROM collab_issues WHERE id IN ('r40-keep','r40-external')",[],|r|r.get::<_,i64>(0))?,2);
      assert_eq!(c.query_row("SELECT count(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);
      Ok(())
    }).unwrap();
    assert_eq!(get_project(&db,"r40-root").unwrap().active_plan_id.as_deref(),Some("r40-live"));
    assert_eq!(get_project(&db,"r40-other").unwrap().active_plan_id.as_deref(),Some("r40-out"));
}
#[test]
fn stale_same_count_replacement_edit_and_new_hidden_record_never_write(){
    let db=fixture(true);
    for sql in [
      "UPDATE collab_evidence SET title='updated' WHERE id='r40-proof'",
      "DELETE FROM collab_evidence WHERE id='r40-proof'; INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,path,sha256,size_bytes,created_at) VALUES ('r40-proof-replacement','r40-old','r40-root','issue','r40-issue','screenshot','other.png','fixture-hash',12,'t')",
      "INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,path,sha256,size_bytes,created_at) VALUES ('r40-proof-added','r40-old','r40-root','issue','r40-issue','screenshot','new.png','different-hash',12,'t')",
    ]{
      let p=preview(&db);
      db.with_transaction(|c|{c.execute_batch(sql)?;Ok(())}).unwrap();
      let before=snapshot(&db);
      assert!(matches!(delete_plan_checked(&db,&confirmation(&p)),Err(AppError::Conflict(_))));
      assert_eq!(snapshot(&db),before);
    }
}
#[test]
fn bad_scope_confirm_false_and_final_delete_failure_leave_state_identical(){
    let db=fixture(true);
    let p=preview(&db);
    let before=snapshot(&db);
    let mut request=confirmation(&p);request.project_id="r40-other".into();
    assert!(delete_plan_checked(&db,&request).is_err());
    assert_eq!(snapshot(&db),before);
    let mut request=confirmation(&p);request.confirm=false;
    assert!(delete_plan_checked(&db,&request).is_err());
    assert_eq!(snapshot(&db),before);
    db.with_transaction(|c|{c.execute_batch("CREATE TRIGGER r40_fail BEFORE DELETE ON planning_projects WHEN OLD.id='r40-old' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;")?;Ok(())}).unwrap();
    assert!(delete_plan_checked(&db,&confirmation(&p)).is_err());
    assert_eq!(snapshot(&db),before);
}
#[test]
fn cross_scope_fk_set_null_is_not_disclosed_or_mutated(){
    let db=fixture(true);
    db.with_transaction(|c|{c.execute_batch("INSERT INTO collab_plans(id,project_id,workspace_project_id,issue_id,title,created_at,updated_at) VALUES ('r40-cross','r40-out','r40-other','r40-issue','Other root legacy link','t','t')")?;Ok(())}).unwrap();
    let before=snapshot(&db);
    assert!(matches!(db.with_read(|c|preview_in_conn(c,"r40-root","r40-old")),Err(AppError::Conflict(_))));
    assert!(delete_plan(&db,"r40-old").is_err());
    assert_eq!(snapshot(&db),before);
}

#[test]
fn restore_epoch_invalidates_identical_preview_and_pending_marker_blocks_guarded_paths() {
    let db=fixture(true);
    let p=preview(&db);
    db.with_transaction(|c|{
        c.execute("INSERT OR REPLACE INTO application_settings(key,value,updated_at) VALUES(?1,?2,'t')",
            params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,serde_json::to_string("r40-next")?])?;
        Ok(())
    }).unwrap();
    let before=snapshot(&db);
    assert!(matches!(delete_plan_checked(&db,&confirmation(&p)),Err(AppError::Conflict(_))));
    assert_eq!(snapshot(&db),before);
    let fresh=preview(&db);
    assert_ne!(fresh.preview_hash,p.preview_hash);
    db.with_transaction(|c|{
        c.execute("INSERT OR REPLACE INTO application_settings(key,value,updated_at) VALUES(?1,?2,'t')",
            params![crate::commands::backup::RESTORE_COMMIT_KEY,"malformed pending marker"])?;
        Ok(())
    }).unwrap();
    assert!(preview_plan_delete(&db,"r40-root","r40-old").is_err());
    assert!(delete_plan_checked(&db,&confirmation(&fresh)).is_err());
    assert!(delete_plan(&db,"r40-old").is_err());
    assert_eq!(snapshot(&db),before);
    db.with_transaction(|c|{
        c.execute("DELETE FROM application_settings WHERE key=?1",[crate::commands::backup::RESTORE_COMMIT_KEY])?;
        c.execute("UPDATE application_settings SET value='malformed' WHERE key=?1",
            [crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY])?;
        Ok(())
    }).unwrap();
    assert!(preview_plan_delete(&db,"r40-root","r40-old").is_err());
    assert!(delete_plan_checked(&db,&confirmation(&fresh)).is_err());
    assert_eq!(snapshot(&db),before);
}
#[test]
fn ordinary_feature_agent_links_do_not_force_checked_and_incoming_visual_links_do() {
    let db=fixture(false);
    db.with_transaction(|c|{
        c.execute_batch("INSERT INTO feature_agent_links(id,feature_id,agent_source,session_id,last_event_at,created_at)
            VALUES('r40-agent','r40-feature','fixture','fixture','t','t')")?;
        Ok(())
    }).unwrap();
    assert!(!preview(&db).requires_checked);
    delete_plan(&db,"r40-old").unwrap();
    let db=fixture(false);
    db.with_transaction(|c|{
        c.execute_batch("INSERT INTO collab_visual_docs(id,project_id,workspace_project_id,title,kind,source_format,renderer,created_at,updated_at)
            VALUES('r40-incoming-doc','r40-live','r40-root','Retained','bug_annotation','json','image','t','t');
            INSERT INTO collab_visual_links(id,workspace_project_id,document_id,target_kind,target_id,relation,created_at)
            VALUES('r40-incoming-feature','r40-root','r40-incoming-doc','planning_feature','r40-feature','evidence_for','t');")?;
        Ok(())
    }).unwrap();
    let p=preview(&db);
    assert!(p.requires_checked);
    assert_eq!(count(&p,"visualLinksDeleted"),1);
    let before=snapshot(&db);
    assert!(delete_plan(&db,"r40-old").is_err());
    assert_eq!(snapshot(&db),before);
    let result=delete_plan_checked(&db,&confirmation(&p)).unwrap();
    assert!(result.deleted);
    assert_eq!(result.project_id,"r40-root");
    assert_eq!(result.plan_id,"r40-old");
    assert_eq!(result.successor_id.as_deref(),Some("r40-live"));
    db.with_read(|c|{
        assert_eq!(c.query_row("SELECT COUNT(*) FROM collab_visual_docs WHERE id='r40-incoming-doc'",[],|r|r.get::<_,i64>(0))?,1);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM collab_visual_links WHERE id='r40-incoming-feature'",[],|r|r.get::<_,i64>(0))?,0);
        Ok(())
    }).unwrap();
}
#[test]
fn successor_order_changes_and_archived_root_fail_before_writes() {
    let db=fixture(true);
    let p=preview(&db);
    db.with_transaction(|c|{
        c.execute_batch("UPDATE planning_projects SET sort_order=9 WHERE id='r40-live'")?;
        Ok(())
    }).unwrap();
    let before=snapshot(&db);
    assert!(delete_plan_checked(&db,&confirmation(&p)).is_err());
    assert_eq!(snapshot(&db),before);
    db.with_transaction(|c|{
        c.execute_batch("UPDATE workspace_projects SET status='archived' WHERE id='r40-root'")?;
        Ok(())
    }).unwrap();
    let blocked=preview(&db);
    assert!(blocked.blocked.is_some());
    let before=snapshot(&db);
    assert!(delete_plan_checked(&db,&confirmation(&blocked)).is_err());
    assert_eq!(snapshot(&db),before);
}

#[test]
fn last_plan_and_no_unarchived_successor_preserve_existing_guards() {
    let db=fixture(true);
    db.with_transaction(|c|{
        c.execute_batch("UPDATE planning_projects SET archived=1 WHERE id='r40-live'")?;
        Ok(())
    }).unwrap();
    let p=preview(&db);
    assert!(p.blocked.is_some());
    let before=snapshot(&db);
    assert!(delete_plan_checked(&db,&confirmation(&p)).is_err());
    assert_eq!(snapshot(&db),before);
    let db=fixture(false);
    db.with_transaction(|c|{
        c.execute_batch("DELETE FROM planning_projects WHERE id='r40-live'")?;
        Ok(())
    }).unwrap();
    let p=preview(&db);
    assert!(p.blocked.is_some());
    let before=snapshot(&db);
    assert!(delete_plan_checked(&db,&confirmation(&p)).is_err());
    assert!(delete_plan(&db,"r40-old").is_err());
    assert_eq!(snapshot(&db),before);
}
