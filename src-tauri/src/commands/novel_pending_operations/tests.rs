use super::*;
use crate::commands::restore::{restore_bundle, RestoreOptions, RestoreState};
use crate::commands::{
    backup::{self, BackupKind, BackupSources},
    novel_object_research, project_workspace as workspace, workspace_resources,
};
use crate::notes::store::{self as notes, CreateNoteInput};
use serde_json::json;
use std::path::PathBuf;
const A: &str = "object_research";
const ID: &str = "11111111-1111-4111-8111-111111111111";
const TEXT: &str = "LOCAL-INTENT-PRIVATE-NEVER-EXPORT";
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("td-journal-only-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&p).unwrap();
        Self(p)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn seed(db: &Db) -> (PendingScope, Value) {
    let p = workspace::workspace_project_save_impl(
        db,
        None,
        "journal fixture".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    db.with_transaction(|c|{c.execute("INSERT INTO novel_worldview_entries(id,project_id,kind,name,created_at,updated_at) VALUES ('target',?1,'location','fixture','2026','2026')",[&p])?;Ok(())}).unwrap();
    let n = notes::create(
        db,
        CreateNoteInput {
            title: Some("fixture".into()),
            content: Some("source excerpt".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(db, &p, "note", &n.id, "", "").unwrap();
    let input = json!({"projectId":p,"targetKind":"worldview","targetId":"target","source":{"linkId":link.id,"noteId":n.id,
        "noteRevision":n.revision,"sourceExcerpts":["source excerpt"],"appliedText":TEXT}});
    (
        PendingScope {
            project_id: p,
            target_kind: "worldview".into(),
            target_id: "target".into(),
            parent_id: "".into(),
        },
        input,
    )
}
fn stage(db: &Db, s: &PendingScope, input: &Value) -> PendingEntry {
    db.with_transaction(|c| prepare(c, s, &generation(c)?, A, ID, input))
        .unwrap()
}
#[test]
fn restart_preserves_original_only_exact_business_id_and_original_payload_can_ack() {
    let t = Temp::new();
    let path = t.0.join("database.db");
    let db = Db::open(&path).unwrap();
    let (s, i) = seed(&db);
    let e = stage(&db, &s, &i);
    let other = uuid::Uuid::new_v4().to_string();
    assert!(db
        .with_transaction(|c| prepare(c, &s, &e.generation, A, &other, &i))
        .is_err());
    let mut bad = i.clone();
    bad["source"]["appliedText"] = json!("different");
    assert!(db
        .with_transaction(|c| prepare(c, &s, &e.generation, A, ID, &bad))
        .is_err());
    drop(db);
    let db = Db::open(&path).unwrap();
    let page = db.with_read(|c| list(c, &s)).unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].input.as_ref(), Some(&i));
    // An identical legacy business row lacks the original request ID. Never match by content.
    let source: crate::commands::novel_research_source::ResearchSourceDraft =
        serde_json::from_value(i["source"].clone()).unwrap();
    novel_object_research::save_object_research_impl(
        &db,
        &s.project_id,
        "worldview",
        "target",
        source.clone(),
    )
    .unwrap();
    assert_eq!(
        db.with_transaction(|c| resolve(c, &s, &e.generation, A, ID, &e.digest, "verify"))
            .unwrap()
            .status,
        "not_observed"
    );
    assert!(
        novel_object_research::save_object_research_with_request_impl(
            &db,
            &s.project_id,
            "worldview",
            "target",
            source.clone(),
            Some(ID)
        )
        .is_err(),
        "registered IDs can never fall back to the legacy unguarded command"
    );
    let g = DispatchGuard {
        generation: e.generation.clone(),
        digest: e.digest.clone(),
    };
    db.with_read(|c| {
        check_research_dispatch(c, &s.project_id, "worldview", "target", A, ID, &g, &i)
    })
    .unwrap();
    assert!(db
        .with_read(|c| check_research_dispatch(
            c,
            &s.project_id,
            "worldview",
            "target",
            A,
            ID,
            &g,
            &bad
        ))
        .is_err());
    assert!(db
        .with_read(|c| check_research_dispatch(
            c,
            &s.project_id,
            "worldview",
            "wrong",
            A,
            ID,
            &g,
            &i
        ))
        .is_err());
    novel_object_research::store::save_object_research_guarded(
        &db,
        &s.project_id,
        "worldview",
        "target",
        source,
        Some(ID),
        Some(&g),
    )
    .unwrap();
    assert!(db
        .with_transaction(|c| resolve(c, &s, &e.generation, A, ID, "wrong", "verify"))
        .is_err());
    let barrier=std::sync::Barrier::new(2);
    let run=||{barrier.wait();db.with_transaction(|c|resolve(c,&s,&e.generation,A,ID,&e.digest,"verify")).unwrap()};
    std::thread::scope(|threads| {
        let first=threads.spawn(&run);let second=run();
        let first=first.join().unwrap();assert_eq!(first.status,"confirmed");assert_eq!(second.status,"confirmed");
        assert_ne!(first.previously_confirmed,second.previously_confirmed);assert_eq!(first.confirmed_at,second.confirmed_at);
    });
    let prior=db.with_transaction(|c|resolve(c,&s,&e.generation,A,ID,&e.digest,"verify")).unwrap();
    assert!(prior.previously_confirmed && prior.confirmed_at.is_some());
    db.with_read(|c|{let raw:String=c.query_row("SELECT input FROM novel_pending_operations WHERE action=?1 AND request_id=?2",
      params![A,ID],|r|r.get(0))?;assert_eq!(raw,"null");Ok(())}).unwrap();
    assert!(db.with_read(|c| list(c, &s)).unwrap().items.is_empty());
    db.with_transaction(|c|{c.execute("INSERT OR REPLACE INTO application_settings(key,value,updated_at) VALUES(?1,?2,'t')",params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"new-epoch\""])?;Ok(())}).unwrap();
    assert!(db.with_transaction(|c|resolve(c,&s,&e.generation,A,ID,&e.digest,"verify")).is_err());
}
#[test]
fn archive_restore_and_new_generation_cannot_dispatch_old_intent() {
    let db = Db::open_in_memory().unwrap();
    let (s, i) = seed(&db);
    let e = stage(&db, &s, &i);
    db.with_transaction(|c| {
        c.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&s.project_id],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(db.with_read(|c| list(c, &s)).unwrap().items.len(), 1);
    assert!(db
        .with_transaction(|c| resolve(c, &s, &e.generation, A, ID, &e.digest, "dismiss"))
        .is_err());
    db.with_transaction(|c|{c.execute("INSERT OR REPLACE INTO application_settings(key,value,updated_at) VALUES(?1,?2,'fixture')",
        params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"restored\""])?;Ok(())}).unwrap();
    let p = db.with_read(|c| list(c, &s)).unwrap();
    assert_ne!(p.generation, e.generation);
    assert!(p.items.is_empty());
    assert_eq!(p.older_count, 1);
    assert!(db
        .with_transaction(|c| resolve(c, &s, &e.generation, A, ID, &e.digest, "verify"))
        .is_err());
}
#[test]
fn full_and_quick_exclude_identity_and_journal_and_restore_does_not_rebind() {
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let t = Temp::new();
        let src_dir = t.0.join("source");
        let target_dir = t.0.join("target");
        let db = Db::open(&src_dir.join("task.db")).unwrap();
        let (s, i) = seed(&db);
        let e = stage(&db, &s, &i);
        let file = t.0.join("test.jsonl");
        let meta = backup::write_bundle(&db, BackupSources::default(), &file, kind).unwrap();
        assert_eq!(meta.counts["novel_pending_operations"], 0);
        assert_eq!(meta.counts["novel_pending_origin"], 0);
        let bytes = std::fs::read_to_string(&file).unwrap();
        assert!(!bytes.contains(TEXT));
        assert!(!bytes.contains(&e.digest));
        let other = Db::open(&target_dir.join("task.db")).unwrap();
        let options = RestoreOptions {
            allow_partial: kind == BackupKind::Quick,
            ..Default::default()
        };
        let result = restore_bundle(&target_dir, &other, &file, &options).unwrap();
        assert_eq!(result.state, RestoreState::Completed);
        assert!(other.with_read(|c| list(c, &s)).unwrap().items.is_empty());
        let res = restore_bundle(&src_dir, &db, &file, &options).unwrap();
        assert_eq!(res.state, RestoreState::Completed);
        let page = db.with_read(|c| list(c, &s)).unwrap();
        assert!(page.items.is_empty());
        assert_eq!(page.older_count, 1);
        assert_ne!(page.generation, e.generation);
    }
}
#[test]
fn migration_186_is_incremental_idempotent_and_rolls_back_ddl_on_failure() {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch(
        "CREATE TABLE workspace_projects(id TEXT PRIMARY KEY); PRAGMA user_version=185;",
    )
    .unwrap();
    let m = [(
        186,
        include_str!("../../db/migrations/novel_pending_operations.sql"),
    )];
    c.execute_batch("CREATE TABLE novel_pending_operations(conflict INTEGER);")
        .unwrap();
    assert!(crate::db::apply_migrations(&c, 185, &m).is_err());
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        185
    );
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='novel_pending_origin'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    c.execute_batch("DROP TABLE novel_pending_operations;")
        .unwrap();
    crate::db::apply_migrations(&c, 185, &m).unwrap();
    crate::db::apply_migrations(&c, 186, &m).unwrap();
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM novel_pending_origin", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(available(&c).unwrap());
    c.execute_batch("DROP INDEX novel_pending_scope").unwrap();
    assert!(available(&c).is_err());
}


/// A previously applied package can have an unknown answer even though the
/// author's later annotation now describes a different, valid evidence package.
/// Merely reopening the application must not authorize a new action.
#[test]
fn annotation_retention_is_explicit_durable_and_does_not_confirm_an_old_package() {
    use crate::commands::{
        novel_annotation_revision::annotation_revision_evidence_in_conn,
        novel_annotation_revision_apply::{guarded_apply,tests::pending_journal_fixture},
    };
    let t=Temp::new();
    let path=t.0.join("retained.db");
    let (db,r,revision,sha)=pending_journal_fixture(Db::open(&path).unwrap());
    let scope=PendingScope{project_id:r.preview.project_id.clone(),target_kind:"annotation".into(),
        target_id:r.preview.annotation_id.clone(),parent_id:r.preview.chapter_id.clone()};
    let action="annotation_apply";
    let input=json!({"operationId":r.operation_id,"packageId":r.package_id,"projectId":scope.project_id,
        "chapterId":scope.parent_id,"annotationId":scope.target_id,"annotationRevision":r.preview.expected_annotation_revision,
        "chapterRevisionBefore":revision,"chapterSha256Before":sha,"previewDigest":r.preview_digest,
        "source":"manual_import","responseId":null});
    let old=db.with_transaction(|c|prepare(c,&scope,&generation(c)?,action,&r.operation_id,&input)).unwrap();
    assert!(!old.retained);
    // At this point an actual business receipt commits, but the UI's response is lost.
    let receipt=db.with_transaction(|c|guarded_apply(c,&r,Some(&DispatchGuard{generation:old.generation.clone(),digest:old.digest.clone()}))).unwrap();
    let next_revision=r.preview.expected_annotation_revision+1;
    db.with_transaction(|c|{
        // A new, explicit annotation revision now points to the first paragraph.
        // Keep all original evidence and receipt rows unchanged.
        c.execute("UPDATE novel_annotations SET revision=?1, fields_json=json_set(fields_json,'$.paragraphIndex',0,'$.chapterHash',?2)
            WHERE project_id=?3 AND chapter_id=?4 AND id=?5",
            params![next_revision,receipt.chapter_sha256_after,scope.project_id,scope.parent_id,scope.target_id])?;
        Ok(())
    }).unwrap();
    let next=db.with_read(|c|annotation_revision_evidence_in_conn(c,&scope.project_id,&scope.parent_id,&scope.target_id,
        next_revision,&receipt.chapter_sha256_after)).unwrap();
    assert_ne!(next.package_id,r.package_id);
    let new_id=uuid::Uuid::new_v4().to_string();
    let new_input=json!({"operationId":new_id,"packageId":next.package_id,"projectId":scope.project_id,
        "chapterId":scope.parent_id,"annotationId":scope.target_id,"annotationRevision":next.annotation_revision,
        "chapterRevisionBefore":next.chapter_revision,"chapterSha256Before":next.chapter_sha256,
        "previewDigest":"f".repeat(64),"source":"manual_import","responseId":null});
    drop(db);
    let db=Db::open(&path).unwrap();
    let page=db.with_read(|c|list(c,&scope)).unwrap();
    assert!(page.supports_retain && page.items.len()==1 && !page.items[0].retained);
    assert_eq!(page.items[0].input.as_ref(),Some(&input));
    let failure=db.with_transaction(|c|prepare(c,&scope,&page.generation,action,&new_id,&new_input)).err().expect("different package requires author decision");
    assert!(failure.to_string().contains("未明确保留"),"{failure}");
    let wrong_scope=PendingScope{parent_id:"other-chapter".into(),..scope.clone()};
    assert!(db.with_transaction(|c|retain(c,&wrong_scope,&old.generation,action,&old.request_id,&old.digest)).is_err());
    assert!(db.with_transaction(|c|retain(c,&scope,&old.generation,action,&old.request_id,"invalid")).is_err());
    let mark=db.with_transaction(|c|retain(c,&scope,&old.generation,action,&old.request_id,&old.digest)).unwrap();
    let same=db.with_transaction(|c|retain(c,&scope,&old.generation,action,&old.request_id,&old.digest)).unwrap();
    assert_eq!(mark.status,"retained");
    assert_eq!(mark.retained_at,same.retained_at);
    let ticket=DispatchGuard{generation:old.generation.clone(),digest:old.digest.clone()};
    db.with_read(|c|check_annotation_read(c,&scope.project_id,&scope.parent_id,&scope.target_id,action,&old.request_id,&ticket,&input)).unwrap();
    assert!(db.with_transaction(|c|check_annotation_dispatch(c,&scope.project_id,&scope.parent_id,&scope.target_id,action,&old.request_id,&ticket,&input)).is_err());
    assert!(db.with_transaction(|c|guarded_apply(c,&r,Some(&ticket))).is_err(),
        "even an exact old business dispatch ticket cannot dispatch a retained request");
    drop(db);
    let db=Db::open(&path).unwrap();
    let page=db.with_read(|c|list(c,&scope)).unwrap();
    assert_eq!(page.items.len(),1);
    assert!(page.items[0].retained);
    assert_eq!(page.items[0].digest,old.digest);
    assert_eq!(page.items[0].input.as_ref(),Some(&input));
    let fresh=db.with_transaction(|c|prepare(c,&scope,&page.generation,action,&new_id,&new_input)).unwrap();
    assert!(!fresh.retained);
    assert_eq!(db.with_read(|c|list(c,&scope)).unwrap().items.len(),2);
    // Retaining does not confirm anything, and the exact old receipt remains
    // independently verifiable without altering the new intent.
    let confirmed=db.with_transaction(|c|resolve(c,&scope,&old.generation,action,&old.request_id,&old.digest,"verify")).unwrap();
    assert_eq!(confirmed.status,"confirmed");
    assert!(!confirmed.previously_confirmed);
    let previous=db.with_transaction(|c|resolve(c,&scope,&old.generation,action,&old.request_id,&old.digest,"verify")).unwrap();
    assert!(previous.previously_confirmed);
    // The consumed confirmation contains no original payload, but the exact
    // caller tuple can still be checked against its original digest for real
    // read-only receipt lookup. A changed input or write attempt cannot pass.
    db.with_read(|c|check_annotation_read(c,&scope.project_id,&scope.parent_id,&scope.target_id,action,&old.request_id,&ticket,&input)).unwrap();
    let mut bad=input.clone();bad["previewDigest"]=json!("0".repeat(64));
    assert!(db.with_read(|c|check_annotation_read(c,&scope.project_id,&scope.parent_id,&scope.target_id,action,&old.request_id,&ticket,&bad)).is_err());
    assert!(db.with_transaction(|c|check_annotation_dispatch(c,&scope.project_id,&scope.parent_id,&scope.target_id,action,&old.request_id,&ticket,&input)).is_err());
    let p=db.with_read(|c|list(c,&scope)).unwrap();
    assert_eq!(p.items.len(),1);
    assert_eq!(p.items[0].request_id,fresh.request_id);
    assert_eq!(p.items[0].input.as_ref(),Some(&new_input));
    assert_eq!(db.with_transaction(|c|resolve(c,&scope,&fresh.generation,action,&fresh.request_id,&fresh.digest,"verify")).unwrap().status,"not_observed");
    db.with_transaction(|c|retain(c,&scope,&fresh.generation,action,&fresh.request_id,&fresh.digest)).unwrap();
    let dup_id=uuid::Uuid::new_v4().to_string();
    let mut dup=new_input.clone();dup["operationId"]=json!(dup_id);
    assert!(db.with_transaction(|c|prepare(c,&scope,&page.generation,action,&dup_id,&dup)).is_err(),
        "same package cannot be replaced by a new UUID even when retained");
    db.with_read(|c|{
        assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_annotation_revision_applies",[],|r|r.get::<_,i64>(0))?,1);
        assert_eq!(c.query_row("SELECT input FROM novel_pending_operations WHERE action=?1 AND request_id=?2",params![action,old.request_id],|r|r.get::<_,String>(0))?,"null");
        Ok(())
    }).unwrap();
    db.with_transaction(|c|{
        c.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&scope.project_id])?;
        Ok(())
    }).unwrap();
    assert!(db.with_transaction(|c|retain(c,&scope,&fresh.generation,action,&fresh.request_id,&fresh.digest)).is_err());
    db.with_transaction(|c|{
        c.execute("INSERT OR REPLACE INTO application_settings(key,value,updated_at) VALUES(?1,?2,'t')",
            params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"another-generation\""])?;
        Ok(())
    }).unwrap();
    let p=db.with_read(|c|list(c,&scope)).unwrap();
    assert_eq!(p.older_count,1);assert!(p.items.is_empty());
    assert!(db.with_transaction(|c|retain(c,&scope,&fresh.generation,action,&fresh.request_id,&fresh.digest)).is_err());
    assert!(db.with_transaction(|c|resolve(c,&scope,&old.generation,action,&old.request_id,&old.digest,"verify")).is_err());
    assert!(db.with_read(|c|check_annotation_read(c,&scope.project_id,&scope.parent_id,&scope.target_id,action,&old.request_id,&ticket,&input)).is_err());
}

#[test]
fn migration_187_adds_retention_without_changing_v186_original_rows() {
    let c=Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE workspace_projects(id TEXT PRIMARY KEY); INSERT INTO workspace_projects VALUES('book'); PRAGMA user_version=185;").unwrap();
    let v186=[(186,include_str!("../../db/migrations/novel_pending_operations.sql"))];
    let v187=[(187,include_str!("../../db/migrations/novel_pending_retain.sql"))];
    crate::db::apply_migrations(&c,185,&v186).unwrap();
    assert!(available(&c).unwrap());
    assert!(!retention_available(&c).unwrap());
    c.execute("INSERT INTO novel_pending_operations(project_id,target_kind,target_id,parent_id,action,request_id,generation,digest,input,created_at)
        VALUES('book','annotation','a','c','annotation_handoff',?1,?2,?3,?4,'time')",
        params![ID,"a".repeat(64),"b".repeat(64),r#"{"expectedPackageId":"fixture"}"#]).unwrap();
    crate::db::apply_migrations(&c,186,&v187).unwrap();
    crate::db::apply_migrations(&c,187,&v187).unwrap();
    assert!(retention_available(&c).unwrap());
    let row=c.query_row("SELECT request_id,digest,input,state,retained_at FROM novel_pending_operations",
        [], |r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<String>>(4)?))).unwrap();
    assert_eq!(row,(ID.to_string(),"b".repeat(64),r#"{"expectedPackageId":"fixture"}"#.to_string(),"pending".to_string(),None));
    let conflict=Connection::open_in_memory().unwrap();
    conflict.execute_batch("CREATE TABLE workspace_projects(id TEXT PRIMARY KEY); PRAGMA user_version=185;").unwrap();
    crate::db::apply_migrations(&conflict,185,&v186).unwrap();
    conflict.execute_batch("ALTER TABLE novel_pending_operations ADD COLUMN retained_at TEXT;").unwrap();
    assert!(crate::db::apply_migrations(&conflict,186,&v187).is_err());
    assert_eq!(conflict.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),186);
}
