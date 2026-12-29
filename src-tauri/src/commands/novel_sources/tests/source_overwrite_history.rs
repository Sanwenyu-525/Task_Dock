//! Real source scan/preview/apply and SQLite transaction regressions for pre-overwrite history.
use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::{novel_revisions as manuscript, project_workspace::novel_chapter_get_impl};
use crate::mobile_sync::sync::{self, SyncOp};
use serde_json::{json, Map};

struct Fixture {
    db: Arc<Db>,
    project: String,
    dir: TempDir,
    root: String,
    file: String,
    chapter: String,
}

impl Fixture {
    fn new() -> Self {
        let db = memdb();
        let project = novel_project(&db);
        let dir = TempDir::new();
        dir.write("chapter.txt", "第一章 夜\r\n\r\n保留原始正文。\r\n".as_bytes());
        let root = add_root(&db, &project, dir.path());
        run_scan(&db, &project, &root, "full");
        let file = first_file_id(&db, &project);
        let initial = preview(&db, &project, vec![(&file, None)]);
        let result = import::apply_import_impl(&db, &project, &initial.plan_id).unwrap();
        assert_eq!(result.created, 1);
        let chapter = result.chapters[0].chapter_id.clone();
        Self { db, project, dir, root, file, chapter }
    }

    fn current(&self) -> String {
        novel_chapter_get_impl(&self.db, &self.chapter).unwrap().content
    }

    fn source_change(&self) -> NovelImportPlan {
        self.dir.write("chapter.txt", "第一章 夜\r\n\r\n来自文件的新正文，原句被替换。\r\n".as_bytes());
        run_scan(&self.db, &self.project, &self.root, "incremental");
        preview(&self.db, &self.project, vec![(&self.file, None)])
    }

    fn conflict(&self) -> String {
        novel_chapter_save_content_impl(&self.db, &self.chapter, "  本地作者独有的正文。\n\n".into()).unwrap();
        let plan = self.source_change();
        assert_eq!(plan.summary.conflict, 1);
        let result = import::apply_import_impl(&self.db, &self.project, &plan.plan_id).unwrap();
        assert_eq!(result.conflicts, 1);
        let conflicts = conflict::list_conflicts_impl(&self.db, &self.project, Some("open"), None).unwrap();
        assert_eq!(conflicts.items.len(), 1);
        conflicts.items[0].id.clone()
    }

    fn annotation(&self, excerpt: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let opid = uuid::Uuid::new_v4().to_string();
        let body=self.current();
        let paragraph=body.lines().filter(|line|!line.trim().is_empty()).position(|line|line.contains(excerpt))
            .expect("fixture annotation excerpt must exist in the actual chapter");
        let op = SyncOp {
            op_id: opid.clone(), entity:"novel_annotation".into(), id:id.clone(), base_rev:0, deleted:false,
            base_fields:Map::new(),
            patch:json!({
                "projectId":self.project, "chapterId":self.chapter, "paragraphIndex":paragraph,
                "excerpt":excerpt, "note":"原章批注保留",
                "anchorHash":manuscript::content_hash(excerpt), "chapterHash":manuscript::content_hash(&body),
                "timestamp":1766830000000i64
            }).as_object().unwrap().clone(),
        };
        let receipt = sync::apply_push(&self.db, "desktop:local", &[op]).unwrap();
        assert_eq!(receipt.ack, vec![opid]); assert!(receipt.conflicts.is_empty());
        id
    }

    fn annotation_state(&self, id:&str) -> (String,i64,i64,i64) {
        self.db.with_read(|c| Ok(c.query_row(
            "SELECT fields_json,revision,deleted,updated_at FROM novel_annotations WHERE id=?1 AND project_id=?2 AND chapter_id=?3",
            params![id,self.project,self.chapter], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
        )?)).unwrap()
    }

    fn snapshot_rows(&self) -> Vec<(String,String,String,String)> {
        self.db.with_read(|c| {
            let mut stmt=c.prepare("SELECT content,content_sha256,source,created_by FROM novel_manuscript_revisions
                WHERE project_id=?1 AND chapter_id=?2 ORDER BY revision_no")?;
            let rows=stmt.query_map(params![self.project,self.chapter],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        }).unwrap()
    }

    fn state(&self) -> serde_json::Value {
        self.db.with_read(|c|{
            let row:(String,String,String)=c.query_row("SELECT content,content_sha256,updated_at FROM novel_chapters WHERE id=?1",
                [&self.chapter],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            let source:(String,String,i64,String)=c.query_row("SELECT last_imported_source_hash,last_synced_chapter_hash,sync_enabled,updated_at
                FROM novel_chapter_source_provenance WHERE project_id=?1 AND chapter_id=?2",params![self.project,self.chapter],
                |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
            let revision=manuscript::chapter_version(c,&self.chapter,&row.2)?;
            let snapshots:i64=c.query_row("SELECT COUNT(*) FROM novel_manuscript_revisions WHERE chapter_id=?1",[&self.chapter],|r|r.get(0))?;
            let open:i64=c.query_row("SELECT COUNT(*) FROM novel_import_conflicts WHERE project_id=?1 AND status='open'",[&self.project],|r|r.get(0))?;
            let applied:i64=c.query_row("SELECT COUNT(*) FROM novel_import_conflicts WHERE project_id=?1 AND status='resolved'",[&self.project],|r|r.get(0))?;
            let changes:i64=c.query_row("SELECT COUNT(*) FROM sync_changes",[],|r|r.get(0))?;
            Ok(json!([row,source,revision,snapshots,open,applied,changes]))
        }).unwrap()
    }

    fn fail_snapshot(&self) {
        self.db.with_conn(|c| { c.execute_batch("CREATE TRIGGER synthetic_source_snapshot_failure
            BEFORE INSERT ON novel_manuscript_revisions BEGIN SELECT RAISE(ABORT,'synthetic_source_snapshot_failure'); END;")?;Ok(()) }).unwrap();
    }

    fn permit_snapshot(&self) {
        self.db.with_conn(|c| { c.execute_batch("DROP TRIGGER synthetic_source_snapshot_failure;")?;Ok(()) }).unwrap();
    }
}

#[test]
fn source_update_preserves_exact_original_and_annotation_then_replay_does_not_duplicate_snapshot() {
    let f=Fixture::new();let old=f.current();let id=f.annotation("保留原始正文");let note=f.annotation_state(&id);
    assert!(f.snapshot_rows().is_empty());
    let plan=f.source_change();assert_eq!(plan.summary.update,1);
    let applied=import::apply_import_impl(&f.db,&f.project,&plan.plan_id).unwrap();assert_eq!(applied.updated,1);
    assert_ne!(f.current(),old);
    assert_eq!(f.snapshot_rows(),vec![(old.clone(),manuscript::content_hash(&old),"milestone".into(),"author".into())]);
    assert_eq!(f.annotation_state(&id),note);
    let replay=import::apply_import_impl(&f.db,&f.project,&plan.plan_id).unwrap();assert_eq!(replay.updated,1);
    let same=preview(&f.db,&f.project,vec![(&f.file,None)]);assert_eq!(same.summary.skip,1);
    import::apply_import_impl(&f.db,&f.project,&same.plan_id).unwrap();
    assert_eq!(f.snapshot_rows().len(),1);
}

#[test]
fn conflict_use_source_preserves_local_original_and_annotation_and_noop_keeps_history() {
    let f=Fixture::new();let conflict_id=f.conflict();let old=f.current();let id=f.annotation("本地作者独有的正文");let note=f.annotation_state(&id);
    let resolved=conflict::resolve_conflict_impl(&f.db,&f.project,&conflict_id,"use_source").unwrap();
    assert_eq!(resolved.action,"use_source");assert_ne!(f.current(),old);
    assert_eq!(f.snapshot_rows(),vec![(old.clone(),manuscript::content_hash(&old),"milestone".into(),"author".into())]);
    assert_eq!(f.annotation_state(&id),note);
    let current=f.current();
    f.db.with_transaction(|c| { import::protect_chapter_before_source_overwrite(c,&f.project,&f.chapter,&current,&Principal::local(Source::Ui))?;Ok(()) }).unwrap();
    assert_eq!(f.snapshot_rows().len(),1);
}

#[test]
fn source_update_and_conflict_snapshot_write_failure_each_roll_back_exact_state() {
    let f=Fixture::new();let id=f.annotation("保留原始正文");let plan=f.source_change();assert_eq!(plan.summary.update,1);
    let before=f.state();let note=f.annotation_state(&id);f.fail_snapshot();
    let err=import::apply_import_impl(&f.db,&f.project,&plan.plan_id).unwrap_err();
    assert!(err.to_string().contains("synthetic_source_snapshot_failure"));
    assert_eq!(f.state(),before);assert_eq!(f.annotation_state(&id),note);assert!(f.snapshot_rows().is_empty());
    f.permit_snapshot();assert_eq!(import::apply_import_impl(&f.db,&f.project,&plan.plan_id).unwrap().updated,1);
    let f=Fixture::new();let conflict_id=f.conflict();let id=f.annotation("本地作者独有的正文");
    let before=f.state();let note=f.annotation_state(&id);f.fail_snapshot();
    let err=conflict::resolve_conflict_impl(&f.db,&f.project,&conflict_id,"use_source").unwrap_err();
    assert!(err.to_string().contains("synthetic_source_snapshot_failure"));
    assert_eq!(f.state(),before);assert_eq!(f.annotation_state(&id),note);assert!(f.snapshot_rows().is_empty());
    f.permit_snapshot();assert_eq!(conflict::resolve_conflict_impl(&f.db,&f.project,&conflict_id,"use_source").unwrap().action,"use_source");
}

#[test]
fn authorized_cli_actor_is_preserved_in_snapshot_and_chapter_revision() {
    // The CLI's already-authorized transaction passes its real principal into
    // this production PreparedImport/resolve_conflict core. Authorization checks
    // themselves remain in the CLI dispatch and are not replaced by this test.
    let actor=Principal::agent("fixture-agent-row".into(),"fixture-agent".into(),Source::Cli);
    let f=Fixture::new();let old=f.current();let update=f.source_change();assert_eq!(update.summary.update,1);
    let request=NovelImportPreviewRequest {
        selections:vec![NovelImportSelection{file_id:f.file.clone(),section_keys:None}],
        target_volume_id:None,mode:Some("new_chapters".into()),
    };
    let plan=import::preview_cli_import_impl(&f.db,&f.project,request.clone()).unwrap();
    let applied=f.db.with_transaction(|c|{
        let prepared=import::prepare_checked_cli_import_in_conn(c,&f.project,request,&plan.plan_id,&plan.plan_hash)?;
        prepared.apply_authorized_in_conn(c,&f.project,&actor)
    }).unwrap();assert_eq!(applied.updated,1);
    assert_eq!(f.snapshot_rows(),vec![(old.clone(),manuscript::content_hash(&old),"milestone".into(),actor.label())]);
    let check_actor=|f:&Fixture| {
        let row:(String,String,String)=f.db.with_read(|c|Ok(c.query_row("SELECT updated_by,actor_kind,source FROM agent_resource_revisions
            WHERE resource_kind='novel.chapter' AND resource_id=?1",[&f.chapter],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?)).unwrap();
        assert_eq!(row,(actor.label(),actor.actor_kind.as_str().into(),actor.source.as_str().into()));
    };
    check_actor(&f);
    let f=Fixture::new();let conflict_id=f.conflict();let old=f.current();
    let result=f.db.with_transaction(|c| conflict::resolve_conflict_in_conn(c,&f.project,&conflict_id,"use_source",&actor)).unwrap();
    assert_eq!(result.action,"use_source");
    assert_eq!(f.snapshot_rows(),vec![(old.clone(),manuscript::content_hash(&old),"milestone".into(),actor.label())]);
    check_actor(&f);
}

#[test]
fn source_batch_second_snapshot_failure_rolls_back_first_chapter_and_provenance() {
    let db=memdb();let project=novel_project(&db);let dir=TempDir::new();
    dir.write("one.txt","第一章 一\n\n第一段原稿。".as_bytes());
    dir.write("two.txt","第二章 二\n\n第二段原稿。".as_bytes());
    let root=add_root(&db,&project,dir.path());
    run_scan(&db,&project,&root,"full");
    let ids:Vec<String>=files::list_files_impl(&db,&project,None,None,None,None,None).unwrap().items
        .into_iter().filter(|row|row.parse_status!="duplicate").map(|row|row.id).collect();
    assert_eq!(ids.len(),2);
    let selections=ids.iter().map(|id|(id.as_str(),None)).collect();
    let first=preview(&db,&project,selections);
    assert_eq!(import::apply_import_impl(&db,&project,&first.plan_id).unwrap().created,2);
    let read_state=|| db.with_read(|c|{
        let mut chapters=c.prepare("SELECT id,content,content_sha256,updated_at FROM novel_chapters WHERE project_id=?1 ORDER BY id")?;
        let current=chapters.query_map([&project],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut source=c.prepare("SELECT chapter_id,last_imported_source_hash,last_synced_chapter_hash,updated_at FROM novel_chapter_source_provenance WHERE project_id=?1 ORDER BY chapter_id")?;
        let provenance=source.query_map([&project],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let snapshots:i64=c.query_row("SELECT count(*) FROM novel_manuscript_revisions WHERE project_id=?1",[&project],|r|r.get(0))?;
        let changes:i64=c.query_row("SELECT count(*) FROM sync_changes",[],|r|r.get(0))?;
        Ok((current,provenance,snapshots,changes))
    }).unwrap();
    dir.write("one.txt","第一章 一\n\n第一段来源替换，变长。".as_bytes());
    dir.write("two.txt","第二章 二\n\n第二段来源替换，也变长。".as_bytes());
    run_scan(&db,&project,&root,"incremental");
    let selections=ids.iter().map(|id|(id.as_str(),None)).collect();
    let plan=preview(&db,&project,selections);assert_eq!(plan.summary.update,2);
    let before=read_state();
    db.with_conn(|c|{
        c.execute_batch("CREATE TRIGGER synthetic_second_source_snapshot_failure BEFORE INSERT ON novel_manuscript_revisions
            WHEN (SELECT count(*) FROM novel_manuscript_revisions)>=1
            BEGIN SELECT RAISE(ABORT,'synthetic_second_source_snapshot_failure'); END;")?;Ok(())
    }).unwrap();
    let err=import::apply_import_impl(&db,&project,&plan.plan_id).unwrap_err();
    assert!(err.to_string().contains("synthetic_second_source_snapshot_failure"));
    assert_eq!(read_state(),before);
    db.with_conn(|c|{c.execute_batch("DROP TRIGGER synthetic_second_source_snapshot_failure;")?;Ok(())}).unwrap();
    assert_eq!(import::apply_import_impl(&db,&project,&plan.plan_id).unwrap().updated,2);
    assert_eq!(read_state().2,2);
}
