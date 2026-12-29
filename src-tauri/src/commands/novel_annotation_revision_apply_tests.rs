use super::*;
use crate::commands::{
    novel_annotation_revision::annotation_revision_evidence_in_conn,
    novel_annotation_revision_request::{annotation_revision_request_impl, AnnotationRevisionRequestInput},
    novel_annotation_revision_response::annotation_revision_response_submit_impl,
    project_workspace::{novel_chapter_save_content_impl,novel_chapter_save_impl,novel_volume_save_impl,workspace_project_save_impl},
};
use serde_json::json;
const ANNOTATION:&str="00000000-0000-4000-8000-000000000001";
const RAW:&str="杜衡到场\r\n\r\n🙂杜衡到场\r尾声";
const BEFORE:&str="杜衡到场";
const AFTER:&str="杜衡缓缓抬手";
const REASON:&str="仅改写第二段，无其他变更";
const EXPECTED:&str="杜衡到场\r\n\r\n🙂杜衡缓缓抬手\r尾声";
fn id()->String{uuid::Uuid::new_v4().to_string()}
struct Fixture{db:Db,project:String,chapter:String,preview:ApplyPreviewRequest}
impl Fixture{
    fn new()->Self{Self::seed(Db::open_in_memory().unwrap())}
    fn seed(db:Db)->Self{
        let project=workspace_project_save_impl(&db,None,"synthetic annotation apply".into(),"novel".into(),None,None,None).unwrap().id;
        let volume=novel_volume_save_impl(&db,None,project.clone(),"vol".into(),Some(0)).unwrap().id;
        let chapter=novel_chapter_save_impl(&db,None,project.clone(),Some(volume),"ch".into(),Some(0)).unwrap().id;
        novel_chapter_save_content_impl(&db,&chapter,RAW.into()).unwrap();
        let hash=content_hash(&RAW.replace("\r\n","\n").replace('\r',"\n"));
        let fields=json!({"projectId":project,"chapterId":chapter,"paragraphIndex":1,"excerpt":BEFORE,"note":"只修改第二段","kind":"annotation",
            "anchorHash":content_hash(BEFORE),"chapterHash":hash,"timestamp":1});
        db.with_transaction(|conn|{conn.execute("INSERT INTO novel_annotations(id,project_id,chapter_id,fields_json,revision,deleted,updated_at)
          VALUES(?1,?2,?3,?4,9,0,1)",params![ANNOTATION,project,chapter,fields.to_string()])?;Ok(())}).unwrap();
        let evidence=db.with_read(|conn|annotation_revision_evidence_in_conn(conn,&project,&chapter,ANNOTATION,9,&hash)).unwrap();
        let preview=ApplyPreviewRequest{project_id:project.clone(),chapter_id:chapter.clone(),annotation_id:ANNOTATION.into(),
            expected_annotation_revision:9,editor_chapter_sha256:hash,source:ProposalSource::ManualImport{proposal_json:
            json!({"packageId":evidence.package_id,"before":BEFORE,"after":AFTER,"reason":REASON}).to_string()}};
        Self{db,project,chapter,preview}
    }
    fn request(&self)->ApplyRequest{
        let preview=self.db.with_read(|conn|preview_in_conn(conn,&self.preview)).unwrap();
        ApplyRequest{preview:self.preview.clone(),package_id:preview.proposal.package_id,preview_digest:preview.preview_digest,operation_id:id()}
    }
    fn apply(&self,r:&ApplyRequest)->AppResult<ApplyReceipt>{self.db.with_transaction(|conn|apply_in_conn(conn,r))}
    fn counts(&self)->(i64,i64,i64,i64,String){
        self.db.with_read(|conn|{
            let count=|table:&str|conn.query_row(&format!("SELECT COUNT(*) FROM {table}"),[],|r|r.get::<_,i64>(0));
            let (_,_,body,_,at)=read_chapter_state(conn,&self.project,&self.chapter)?;
            Ok((count("novel_manuscript_revisions")?,count("novel_annotation_revision_applies")?,count("novel_writing_activity_events")?,chapter_version(conn,&self.chapter,&at)?,body))
        }).unwrap()
    }
    fn assert_original(&self){assert_eq!(self.counts().4,RAW);assert_eq!(self.counts().0,0);assert_eq!(self.counts().1,0);}
    fn agent_response(&mut self)->String{
        use crate::mcp::{auth,permissions};
        let created=auth::create_agent(&self.db,"apply-fixture-agent","apply-fixture-agent").unwrap();
        let row=created.info.id;
        auth::set_agent_scope(&self.db,&row,"project_rw").unwrap();
        auth::grant_project(&self.db,&row,&self.project).unwrap();
        for cap in ["projects.read","handoffs.read","handoffs.write"]{permissions::grant(&self.db,&row,cap,&self.project).unwrap();}
        let principal=Principal::agent(row.clone(),"apply-fixture-agent".into(),Source::Cli);
        let ev=self.db.with_read(|conn|annotation_revision_evidence_in_conn(conn,&self.project,&self.chapter,ANNOTATION,9,&self.preview.editor_chapter_sha256)).unwrap();
        let ptr=annotation_revision_request_impl(&self.db,AnnotationRevisionRequestInput{
            operation_id:id(),project_id:self.project.clone(),chapter_id:self.chapter.clone(),annotation_id:ANNOTATION.into(),
            expected_annotation_revision:9,editor_chapter_sha256:self.preview.editor_chapter_sha256.clone(),expected_package_id:ev.package_id.clone(),
            expected_chapter_revision:ev.chapter_revision,expected_chapter_sha256:ev.chapter_sha256,target_agent_row_id:row,
            target_agent_id:"apply-fixture-agent".into(),
        }).unwrap();
        let body=json!({"packageId":ev.package_id,"before":BEFORE,"after":AFTER,"reason":REASON}).to_string();
        let response=annotation_revision_response_submit_impl(&self.db,&principal,&created.token,&ptr.handoff_id,&id(),&body).unwrap();
        self.preview.source=ProposalSource::AgentResponse{response_id:response.id.clone()};
        response.id
    }
}
fn paragraph_fixture(body: &str, captured: &str) -> (Fixture, serde_json::Value) {
    use crate::agent_access::{domain_cli, store::NoGuard};
    use crate::mcp::{auth, permissions};

    let mut f = Fixture::new();
    novel_chapter_save_content_impl(&f.db, &f.chapter, body.into()).unwrap();
    let hash = content_hash(captured);
    f.db.with_transaction(|conn| {
        // Keep the same verified human instruction and paragraph 1 in each synthetic chapter.
        conn.execute(
            "UPDATE novel_annotations SET fields_json=json_set(fields_json,'$.chapterHash',?1)
             WHERE id=?2 AND project_id=?3 AND chapter_id=?4",
            params![hash, ANNOTATION, f.project, f.chapter],
        )?;
        Ok(())
    })
    .unwrap();
    f.preview.editor_chapter_sha256 = content_hash(body);

    let agent = auth::create_agent(&f.db, "paragraph-reader", "fixture").unwrap();
    auth::set_agent_scope(&f.db, &agent.info.id, "project_rw").unwrap();
    auth::grant_project(&f.db, &agent.info.id, &f.project).unwrap();
    permissions::grant(&f.db, &agent.info.id, "projects.read", &f.project).unwrap();
    let principal = Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli);
    let mut args = vec![
        "annotations".into(),
        "--project-id".into(),
        f.project.clone(),
        "--chapter-id".into(),
        f.chapter.clone(),
    ];
    let (rows, _) = domain_cli::execute(
        &f.db,
        &principal,
        "novel",
        "chapter",
        &mut args,
        "read-paragraph",
        None,
        None,
        &NoGuard,
    )
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["annotationId"], ANNOTATION);
    (f, rows[0].clone())
}

#[test]
fn cli_and_author_apply_use_the_editors_nonempty_paragraph_index() {
    for (raw, expected) in [
        (
            "\u{feff}\r\n杜衡到场\n🙂杜衡到场",
            "\u{feff}\r\n杜衡到场\n🙂杜衡缓缓抬手",
        ),
        (
            "\u{85}\r\n杜衡到场\n🙂杜衡到场",
            "\u{85}\r\n杜衡缓缓抬手\n🙂杜衡到场",
        ),
    ] {
        let (mut f, row) = paragraph_fixture(raw, raw);
        let start = expected.find(AFTER).unwrap();
        assert_eq!(row["quality"], "verified_current");
        assert_eq!(row["evidence"]["byteStart"], start);
        assert_eq!(row["evidence"]["byteEnd"], start + BEFORE.len());
        let before = f.counts();
        f.agent_response();
        let request = f.request();
        assert_eq!(row["evidence"]["packageId"], request.package_id);
        assert_eq!(f.counts(), before);
        let receipt = f.apply(&request).unwrap();
        let after = f.counts();
        assert_eq!(after.4, expected);
        assert_eq!(after.3, receipt.chapter_revision_after);
        let saved =
            f.db.with_read(|conn| {
                receipt_in_conn(
                    conn,
                    &f.project,
                    &f.chapter,
                    ANNOTATION,
                    &request.package_id,
                )
            })
            .unwrap()
            .unwrap();
        assert_eq!(saved.operation_id, request.operation_id);
        assert!(saved.snapshot_available);
        assert_eq!(saved.chapter_sha256_before, content_hash(raw));
        assert_eq!(saved.chapter_sha256_after, content_hash(expected));
    }
}

#[test]
fn conflicting_lone_cr_paragraphs_stay_readable_without_an_edit_package() {
    let raw = "开场\r杜衡到场\n🙂杜衡到场";
    let (f, row) = paragraph_fixture(raw, raw);
    assert_eq!(row["quote"], BEFORE);
    assert_eq!(row["quality"], "unverified");
    assert!(row["evidence"].is_null());
    let before = f.counts();
    let result = f.db.with_read(|conn| {
        annotation_revision_evidence_in_conn(
            conn,
            &f.project,
            &f.chapter,
            ANNOTATION,
            9,
            &content_hash(raw),
        )
    });
    assert!(matches!(result, Err(AppError::Validation(_))));
    assert_eq!(f.counts(), before);

    // A captured LF source has only one paragraph interpretation, even if the
    // current desktop file uses CR; the returned offsets still address raw UTF-8.
    let (_, normalized) = paragraph_fixture(raw, &raw.replace('\r', "\n"));
    assert_eq!(normalized["quality"], "verified_current");
    assert_eq!(
        normalized["evidence"]["byteStart"],
        raw.find(BEFORE).unwrap()
    );
}

#[test]
fn exact_utf8_range_apply_preserves_every_other_byte_and_original_snapshot(){
    let f=Fixture::new();let initial=f.counts();let request=f.request();
    assert_eq!(f.counts(),initial); // preview is read only
    let receipt=f.apply(&request).unwrap();
    assert_eq!(receipt.source,"manual_import");assert!(receipt.snapshot_available);assert!(!receipt.replayed);
    let after=f.counts();assert_eq!(after.0,initial.0+1);assert_eq!(after.1,initial.1+1);
    assert_eq!(after.2,initial.2+1);assert_eq!(after.3,initial.3+1);assert_eq!(after.4.as_bytes(),EXPECTED.as_bytes());
    assert_eq!(receipt.chapter_sha256_after,content_hash(EXPECTED));
    f.db.with_read(|conn|{
        let saved:(String,String)=conn.query_row("SELECT content,content_sha256 FROM novel_manuscript_revisions WHERE id=?1",[&receipt.pre_snapshot_id],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(saved.0.as_bytes(),RAW.as_bytes());assert_eq!(saved.1,content_hash(RAW));
        let a:(i64,i64)=conn.query_row("SELECT revision,deleted FROM novel_annotations WHERE id=?1",[ANNOTATION],|r|Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(a,(9,0));
        Ok(())
    }).unwrap();
    let public=serde_json::to_string(&receipt).unwrap();assert!(!public.contains(AFTER));assert!(!public.contains(REASON));
    assert!(f.apply(&request).unwrap().replayed);
    let mut retry=request.clone();retry.operation_id=id();assert!(f.apply(&retry).unwrap().replayed);
    assert_eq!(f.counts(),after);
}
#[test]
fn old_preview_or_modified_payload_or_wrong_scope_never_writes(){
    let f=Fixture::new();let request=f.request();
    let mut bad=request.clone();bad.preview_digest="1".repeat(64);assert!(f.apply(&bad).is_err());
    let mut bad=request.clone();bad.preview.project_id="other".into();assert!(f.apply(&bad).is_err());
    let mut bad=request.clone();bad.preview.expected_annotation_revision=8;assert!(f.apply(&bad).is_err());
    let mut bad=request.clone();bad.preview.editor_chapter_sha256=content_hash("edited");assert!(f.apply(&bad).is_err());
    let mut bad=request.clone();if let ProposalSource::ManualImport{proposal_json}=&mut bad.preview.source{*proposal_json=proposal_json.replace(AFTER,"other");}assert!(f.apply(&bad).is_err());
    f.assert_original();
    f.db.with_transaction(|conn|{conn.execute("UPDATE novel_annotations SET revision=10 WHERE id=?1",[ANNOTATION])?;Ok(())}).unwrap();
    assert!(f.apply(&request).is_err());f.assert_original();
}
#[test]
fn editor_source_change_restore_epoch_and_archived_project_are_refused(){
    let f=Fixture::new();let request=f.request();
    novel_chapter_save_content_impl(&f.db,&f.chapter,"new manuscript".into()).unwrap();
    let after=f.counts();assert!(f.apply(&request).is_err());assert_eq!(f.counts(),after);
    let f=Fixture::new();let request=f.request();
    f.db.with_transaction(|conn|{conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,'new-epoch','now')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY])?;Ok(())}).unwrap();
    assert!(f.apply(&request).is_err());f.assert_original();
    let f=Fixture::new();let request=f.request();
    f.db.with_transaction(|conn|{conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&f.project])?;Ok(())}).unwrap();
    assert!(f.apply(&request).is_err());f.assert_original();
}
#[test]
fn transactional_failure_never_leaves_snapshot_body_revision_activity_or_receipt(){
    for (event,table) in [("INSERT","novel_manuscript_revisions"),("UPDATE","novel_chapters"),
        ("INSERT","novel_writing_activity_events"),("INSERT","novel_annotation_revision_applies")] {
        let f=Fixture::new();let request=f.request();let initial=f.counts();
        f.db.with_transaction(|conn|{conn.execute_batch(&format!("CREATE TRIGGER fail_test BEFORE {event} ON {table} BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;"))?;Ok(())}).unwrap();
        assert!(f.apply(&request).is_err(),"{event} {table}");assert_eq!(f.counts(),initial,"{event} {table}");
        f.db.with_transaction(|conn|{conn.execute_batch("DROP TRIGGER fail_test")?;Ok(())}).unwrap();
        assert!(f.apply(&request).unwrap().snapshot_available);
    }
}
#[test]
fn real_agent_response_remains_read_only_until_author_explicitly_applies(){
    let mut f=Fixture::new();let response=f.agent_response();f.assert_original();
    let request=f.request();f.assert_original();
    let receipt=f.apply(&request).unwrap();assert_eq!(receipt.source,"agent_response");assert_eq!(receipt.response_id.as_deref(),Some(response.as_str()));
    assert_eq!(f.counts().4,EXPECTED);assert!(receipt.snapshot_available);
    let mut wrong=request.clone();wrong.preview.source=ProposalSource::AgentResponse{response_id:id()};
    assert!(f.apply(&wrong).is_err());assert_eq!(f.counts().1,1);
}
#[test]
fn durable_receipt_reopens_and_old_epoch_is_history_not_authority(){
    struct Scratch(std::path::PathBuf);
    impl Drop for Scratch {fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
    let temp=Scratch(std::env::temp_dir().join(format!("taskdock-synthetic-apply-{}",id())));
    std::fs::create_dir(&temp.0).unwrap();let path=temp.0.join("synthetic-apply.sqlite");
    let f=Fixture::seed(Db::open(&path).unwrap());let request=f.request();let receipt=f.apply(&request).unwrap();
    let package=receipt.package_id.clone();let project=f.project.clone();let chapter=f.chapter.clone();drop(f);
    let db=Db::open(&path).unwrap();
    let previous=db.with_read(|conn|receipt_in_conn(conn,&project,&chapter,ANNOTATION,&package)).unwrap().unwrap();
    let discovered=db.with_read(|conn|adoption_status_in_conn(conn,&project,&chapter,&content_hash(EXPECTED))).unwrap();
    assert_eq!(discovered.entries.len(),1);assert_eq!(discovered.entries[0].annotation_id,ANNOTATION);
    assert_eq!(discovered.entries[0].status,"applied_current");assert!(discovered.entries[0].snapshot_available);
    assert_eq!(previous.operation_id,receipt.operation_id);assert!(previous.snapshot_available);assert!(!previous.epoch_changed);
    assert!(db.with_transaction(|conn|apply_in_conn(conn,&request)).unwrap().replayed);
    db.with_transaction(|conn|{conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,'restored','now')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY])?;Ok(())}).unwrap();
    assert!(db.with_transaction(|conn|apply_in_conn(conn,&request)).is_err());
    assert!(db.with_read(|conn|receipt_in_conn(conn,&project,&chapter,ANNOTATION,&package)).unwrap().unwrap().epoch_changed);
    assert_eq!(db.with_read(|conn|adoption_status_in_conn(conn,&project,&chapter,&content_hash(EXPECTED))).unwrap().entries[0].status,"historical");
    assert_eq!(db.with_read(|conn|Ok(read_chapter_state(conn,&project,&chapter)?.2)).unwrap(),EXPECTED);
}


#[test]
fn trusted_author_webview_only_can_preview_apply_or_read_receipt(){
    use tauri::{Manager,WebviewUrl};
    use tauri::test::{get_ipc_response,mock_builder,mock_context,noop_assets,MockRuntime,INVOKE_KEY};
    use serde_json::Value;
    struct Child(tauri::Webview<MockRuntime>);
    impl AsRef<tauri::Webview<MockRuntime>> for Child{fn as_ref(&self)->&tauri::Webview<MockRuntime>{&self.0}}
    fn invoke<W:AsRef<tauri::Webview<MockRuntime>>>(view:&W,cmd:&str,body:Value,url:&tauri::Url)->Result<Value,Value>{
        get_ipc_response(view,tauri::webview::InvokeRequest{cmd:cmd.into(),callback:tauri::ipc::CallbackFn(0),error:tauri::ipc::CallbackFn(1),
            url:url.clone(),body:tauri::ipc::InvokeBody::Json(body),headers:Default::default(),invoke_key:INVOKE_KEY.into()}).map(|body|body.deserialize().unwrap())
    }
    let f=Fixture::new();let req=f.request();
    let ProposalSource::ManualImport{proposal_json}=f.preview.source.clone() else{panic!()};
    let preview=json!({"projectId":f.project,"chapterId":f.chapter,"annotationId":ANNOTATION,"expectedAnnotationRevision":9,
        "editorChapterSha256":f.preview.editor_chapter_sha256,"source":{"kind":"manual_import","proposalJson":proposal_json}});
    let apply=json!({"request":{"preview":preview.clone(),"packageId":req.package_id,"previewDigest":req.preview_digest,"operationId":req.operation_id}});
    let receipt=json!({"projectId":f.project,"chapterId":f.chapter,"annotationId":ANNOTATION,"packageId":req.package_id});
    let calls=[("novel_annotation_revision_apply_preview",json!({"request":preview})),("novel_annotation_revision_apply",apply),
        ("novel_annotation_revision_apply_receipt",receipt),
        ("novel_annotation_revision_adoption_list",json!({"projectId":f.project,"chapterId":f.chapter,"editorChapterSha256":content_hash(EXPECTED)}))];
    let mut context=mock_context::<MockRuntime,_>(noop_assets());context.config_mut().build.dev_url=Some("http://localhost:1420".parse().unwrap());
    let app=mock_builder().manage(Arc::new(f.db))
        .register_uri_scheme_protocol("taskdock-preview",|_,_|tauri::http::Response::new(Vec::<u8>::new()))
        .invoke_handler(tauri::generate_handler![novel_annotation_revision_apply_preview,novel_annotation_revision_apply,novel_annotation_revision_apply_receipt,novel_annotation_revision_adoption_list])
        .build(context).unwrap();
    let main=tauri::WebviewWindowBuilder::new(&app,"workspace",WebviewUrl::App("index.html".into())).build().unwrap();
    let app_url:tauri::Url=if cfg!(any(windows,target_os="android")){"http://tauri.localhost/index.html"}else{"tauri://localhost/index.html"}.parse().unwrap();
    let preview_url:tauri::Url=if cfg!(any(windows,target_os="android")){"http://taskdock-preview.localhost/index.html"}else{"taskdock-preview://localhost/index.html"}.parse().unwrap();
    main.navigate(app_url.clone()).unwrap();
    let child=Child(main.as_ref().window().add_child(tauri::WebviewBuilder::new("browser-tab-annotation-apply",WebviewUrl::App("index.html".into())),
        tauri::LogicalPosition::new(0.,0.),tauri::LogicalSize::new(100.,100.)).unwrap());
    child.0.navigate(app_url.clone()).unwrap();
    for (name,payload) in &calls{
        assert_eq!(invoke(&child,name,payload.clone(),&app_url).unwrap_err()["code"],"PERMISSION_DENIED");
        main.navigate(preview_url.clone()).unwrap();
        assert_eq!(invoke(&main,name,payload.clone(),&preview_url).unwrap_err()["code"],"PERMISSION_DENIED");
        main.navigate(app_url.clone()).unwrap();
    }
    let db=app.state::<Arc<Db>>();
    assert_eq!(db.with_read(|conn|Ok(read_chapter_state(conn,&f.project,&f.chapter)?.2)).unwrap(),RAW);
    let result=invoke(&main,calls[0].0,calls[0].1.clone(),&app_url).unwrap();assert_eq!(result["previewDigest"],req.preview_digest);
    assert_eq!(db.with_read(|conn|Ok(read_chapter_state(conn,&f.project,&f.chapter)?.2)).unwrap(),RAW);
    let result=invoke(&main,calls[1].0,calls[1].1.clone(),&app_url).unwrap();assert_eq!(result["chapterSha256After"],content_hash(EXPECTED));
    let read=invoke(&main,calls[2].0,calls[2].1.clone(),&app_url).unwrap();assert_eq!(read["preSnapshotId"],result["preSnapshotId"]);
    let statuses=invoke(&main,calls[3].0,calls[3].1.clone(),&app_url).unwrap();assert_eq!(statuses["entries"][0]["status"],"applied_current");
    assert_eq!(db.with_read(|conn|Ok(read_chapter_state(conn,&f.project,&f.chapter)?.2)).unwrap(),EXPECTED);
}


#[test]
fn protected_pre_snapshot_cannot_be_deleted_even_after_later_snapshot(){
    use crate::commands::novel_revisions::{manuscript_action_preview_in_conn,ManuscriptAction,revision_delete_impl,revision_restore_impl};
    let f=Fixture::new();let request=f.request();let receipt=f.apply(&request).unwrap();
    let later=f.db.with_transaction(|conn|insert_revision_record(conn,&f.project,&f.chapter,EXPECTED,"manual","later",true,&Principal::local(Source::Ui))).unwrap();
    let checked=f.db.with_read(|conn|manuscript_action_preview_in_conn(conn,&f.project,&receipt.pre_snapshot_id,ManuscriptAction::Delete)).unwrap();
    assert_eq!(checked["impact"]["annotationApplyProtected"],true);assert_eq!(checked["impact"]["canDelete"],false);
    assert_eq!(checked["integrityValid"],true);
    assert!(revision_delete_impl(&f.db,&f.project,&receipt.pre_snapshot_id).is_err());
    // Ordinary non-protected historical snapshot removal still works.
    f.db.with_transaction(|conn|{insert_revision_record(conn,&f.project,&f.chapter,EXPECTED,"manual","latest",true,&Principal::local(Source::Ui))?;Ok(())}).unwrap();
    revision_delete_impl(&f.db,&f.project,&later.id).unwrap();
    let checked=f.db.with_read(|conn|receipt_in_conn(conn,&f.project,&f.chapter,ANNOTATION,&receipt.package_id)).unwrap().unwrap();assert!(checked.snapshot_available);
    // Explicit restoration from the protected snapshot remains available.
    revision_restore_impl(&f.db,&f.project,&receipt.pre_snapshot_id,&content_hash(EXPECTED)).unwrap();
    assert_eq!(f.counts().4,RAW);assert!(f.db.with_read(|conn|snapshot_protected(conn,&f.project,&receipt.pre_snapshot_id)).unwrap());
}


// Backup integration fixture uses actual application service, not fabricated receipt rows.
pub(crate) fn applied_backup_fixture(db:Db)->(Db,ApplyReceipt){
    let f=Fixture::seed(db);let request=f.request();let receipt=f.apply(&request).unwrap();(f.db,receipt)
}


#[test]
fn same_package_different_proposal_receipt_exposes_exact_confirmed_preview_digest(){
    let f=Fixture::new();let a=f.request();let mut alternative=a.preview.clone();
    if let ProposalSource::ManualImport{proposal_json}=&mut alternative.source{*proposal_json=proposal_json.replace(AFTER,"杜衡转身离开");}
    let checked=f.db.with_read(|conn|preview_in_conn(conn,&alternative)).unwrap();
    let b=ApplyRequest{preview:alternative,package_id:checked.proposal.package_id,preview_digest:checked.preview_digest,operation_id:id()};
    assert_eq!(a.package_id,b.package_id);assert_ne!(a.preview_digest,b.preview_digest);
    let committed=f.apply(&b).unwrap();assert_eq!(committed.preview_digest,b.preview_digest);
    let historical=f.db.with_read(|conn|receipt_in_conn(conn,&f.project,&f.chapter,ANNOTATION,&a.package_id)).unwrap().unwrap();
    assert_eq!(historical.operation_id,b.operation_id);assert_eq!(historical.preview_digest,b.preview_digest);
    assert_ne!(historical.operation_id,a.operation_id);assert_ne!(historical.preview_digest,a.preview_digest);
    let prior=f.counts();assert!(f.apply(&a).is_err());
    // Reusing B's operation ID with proposal A also conflicts, not a false replay.
    let mut collision=a;collision.operation_id=b.operation_id;assert!(f.apply(&collision).is_err());assert_eq!(f.counts(),prior);
}


#[test]
fn pending_restore_marker_blocks_fresh_preview_apply_and_receipt_until_file_commit(){
    let f=Fixture::new();let request=f.request();let initial=f.counts();
    for marker in ["malformed marker","", "{\"commitId\":\"fixture\"}"] {
        f.db.with_transaction(|conn|{conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,'now')
            ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",params![crate::commands::backup::RESTORE_COMMIT_KEY,marker])?;Ok(())}).unwrap();
        assert!(matches!(f.db.with_read(|conn|preview_in_conn(conn,&f.preview)),Err(AppError::Conflict(_))));
        assert!(matches!(f.apply(&request),Err(AppError::Conflict(_))));
        assert!(matches!(f.db.with_read(|conn|receipt_in_conn(conn,&f.project,&f.chapter,ANNOTATION,&request.package_id)),Err(AppError::Conflict(_))));
        assert_eq!(f.counts(),initial);
    }
    f.db.with_transaction(|conn|{conn.execute("DELETE FROM application_settings WHERE key=?1",[crate::commands::backup::RESTORE_COMMIT_KEY])?;Ok(())}).unwrap();
    let fresh=f.request();let committed=f.apply(&fresh).unwrap();assert!(committed.snapshot_available);
    // Also fail closed for an existing committed receipt while a second restore is pending.
    f.db.with_transaction(|conn|{conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,'pending','now')",[crate::commands::backup::RESTORE_COMMIT_KEY])?;Ok(())}).unwrap();
    assert!(f.db.with_read(|conn|receipt_in_conn(conn,&f.project,&f.chapter,ANNOTATION,&fresh.package_id)).is_err());
    assert!(f.apply(&fresh).is_err());assert_eq!(f.counts().1,1);
}

#[test]
fn adoption_discovery_is_exact_read_only_and_does_not_close_note(){
    let f=Fixture::new();let request=f.request();let before=f.counts();
    let result=f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(RAW))).unwrap();
    assert!(result.entries.is_empty());assert_eq!(f.counts(),before);
    let receipt=f.apply(&request).unwrap();let applied=f.counts();
    let checked=f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(&EXPECTED.replace("\r\n","\n").replace('\r',"\n")))).unwrap();
    assert_eq!(checked.entries.len(),1);assert!(!checked.truncated);assert_eq!(checked.entries[0].annotation_id,ANNOTATION);
    assert_eq!(checked.entries[0].annotation_revision,9);assert_eq!(checked.entries[0].current_annotation_revision,9);
    assert_eq!(checked.entries[0].status,"applied_current");assert!(checked.entries[0].snapshot_available);
    let public=serde_json::to_string(&checked).unwrap();assert!(!public.contains(AFTER));assert!(!public.contains(REASON));assert!(!public.contains(&receipt.package_id));
    assert_eq!(f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash("dirty editor"))).unwrap().entries[0].status,"historical");
    assert!(f.db.with_read(|conn|adoption_status_in_conn(conn,"wrong",&f.chapter,&content_hash(EXPECTED))).is_err());
    assert_eq!(f.counts(),applied);
    let note=f.db.with_read(|conn|Ok(conn.query_row("SELECT revision,deleted FROM novel_annotations WHERE id=?1",[ANNOTATION],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?)))?)).unwrap();
    assert_eq!(note,(9,0));
}

#[test]
fn adoption_history_does_not_claim_changed_annotation_or_reverted_chapter(){
    let f=Fixture::new();let request=f.request();let receipt=f.apply(&request).unwrap();
    f.db.with_transaction(|conn|{conn.execute("UPDATE novel_annotations SET revision=10 WHERE id=?1",[ANNOTATION])?;Ok(())}).unwrap();
    let checked=f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap();
    assert_eq!(checked.entries[0].status,"historical");assert_eq!(checked.entries[0].current_annotation_revision,10);
    f.db.with_transaction(|conn|{conn.execute("UPDATE novel_annotations SET revision=9 WHERE id=?1",[ANNOTATION])?;Ok(())}).unwrap();
    crate::commands::novel_revisions::revision_restore_impl(&f.db,&f.project,&receipt.pre_snapshot_id,&content_hash(EXPECTED)).unwrap();
    let checked=f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(RAW))).unwrap();
    assert_eq!(checked.entries[0].status,"historical");
    novel_chapter_save_content_impl(&f.db,&f.chapter,EXPECTED.into()).unwrap();
    assert_eq!(f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap().entries[0].status,"historical");
    f.db.with_transaction(|conn|{conn.execute("UPDATE novel_annotations SET deleted=1 WHERE id=?1",[ANNOTATION])?;Ok(())}).unwrap();
    assert!(f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap().entries.is_empty());
}

#[test]
fn adoption_missing_or_corrupt_snapshot_and_restore_pending_fail_closed(){
    let f=Fixture::new();let request=f.request();let receipt=f.apply(&request).unwrap();
    // Synthetic fixture only: bypass immutable protection to simulate damaged storage; ordinary writes remain protected.
    f.db.with_transaction(|conn|{conn.execute_batch("DROP TRIGGER novel_manuscript_revisions_immutable")?;conn.execute("UPDATE novel_manuscript_revisions SET content='damaged' WHERE id=?1",[&receipt.pre_snapshot_id])?;Ok(())}).unwrap();
    let result=f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap();
    assert_eq!(result.entries[0].status,"snapshot_unverified");assert!(!result.entries[0].snapshot_available);
    f.db.with_transaction(|conn|{conn.execute("DELETE FROM novel_manuscript_revisions WHERE id=?1",[&receipt.pre_snapshot_id])?;Ok(())}).unwrap();
    assert_eq!(f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap().entries[0].status,"snapshot_unverified");
    f.db.with_transaction(|conn|{conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,'pending','now')",
        [crate::commands::backup::RESTORE_COMMIT_KEY])?;Ok(())}).unwrap();
    assert!(f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).is_err());
}

#[test]
fn archived_project_or_retired_source_only_displays_historical_adoption(){
    let f=Fixture::new();let request=f.request();let receipt=f.apply(&request).unwrap();
    f.db.with_transaction(|conn|{conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&f.project])?;Ok(())}).unwrap();
    assert_eq!(f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap().entries[0].status,"historical");
    f.db.with_transaction(|conn|{conn.execute("UPDATE workspace_projects SET status='active' WHERE id=?1",[&f.project])?;Ok(())}).unwrap();
    assert_eq!(f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap().entries[0].status,"applied_current");
    let target=novel_chapter_save_impl(&f.db,None,f.project.clone(),None,"merge target".into(),None).unwrap().id;
    f.db.with_transaction(|conn|{
        let actor=Principal::local(Source::Ui);
        let before=insert_revision_record(conn,&f.project,&target,"target before","manual","",true,&actor)?;
        let after=insert_revision_record(conn,&f.project,&target,"target after","manual","",true,&actor)?;
        conn.execute("INSERT INTO novel_chapter_merges(id,project_id,source_chapter_id,target_chapter_id,target_title,source_title,
            target_volume_title,source_volume_title,target_before_revision_id,source_before_revision_id,target_after_revision_id,
            separator,join_offset_scalar,join_offset_utf16,created_at) VALUES(?1,?2,?3,?4,'target','source','','',?5,?6,?7,'',0,0,'now')",
            params![id(),f.project,f.chapter,target,before.id,receipt.pre_snapshot_id,after.id])?;
        Ok(())
    }).unwrap();
    let history=f.db.with_read(|conn|adoption_status_in_conn(conn,&f.project,&f.chapter,&content_hash(EXPECTED))).unwrap();
    assert_eq!(history.entries[0].status,"historical");assert!(history.entries[0].snapshot_available);
    assert_eq!(f.counts().4,EXPECTED);
}

#[test]
fn absent_durable_guard_cannot_write_even_with_valid_source_preview() {
    let f=Fixture::new();
    let request=f.request();
    let before=f.counts();
    let guard=DispatchGuard{generation:"a".repeat(64),digest:"b".repeat(64)};
    assert!(f.db.with_transaction(|c|guarded_apply(c,&request,Some(&guard))).is_err());
    assert_eq!(f.counts(),before);
    f.assert_original();
}

/// Reuse the real mixed-line-ending manuscript fixture for a clean database
/// reopen and the same guarded transaction as the author command.
pub(crate) fn pending_journal_fixture(db:Db)->(Db,ApplyRequest,i64,String) {
    let f=Fixture::seed(db);let request=f.request();
    let checked=f.db.with_read(|c|preview_in_conn(c,&request.preview)).unwrap();
    (f.db,request,checked.proposal.chapter_revision,checked.proposal.chapter_sha256)
}
