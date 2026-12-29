use super::*;
fn fixture() -> Connection {
    let c=Connection::open_in_memory().unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE workspace_projects (id TEXT PRIMARY KEY,kind TEXT,status TEXT);
        CREATE TABLE application_settings(key TEXT PRIMARY KEY,value TEXT);
        CREATE TABLE novel_chapters (id TEXT,project_id TEXT,content TEXT);
        CREATE VIEW novel_active_chapters AS SELECT * FROM novel_chapters;
        CREATE TABLE novel_manuscript_revisions (id TEXT,project_id TEXT,chapter_id TEXT,revision_no INTEGER,source TEXT,content TEXT,content_sha256 TEXT);
        CREATE TABLE novel_characters (id TEXT,project_id TEXT,name TEXT,status TEXT,updated_at TEXT);
        CREATE TABLE novel_timeline_events (id TEXT,project_id TEXT,title TEXT,status TEXT,updated_at TEXT);
        CREATE TABLE novel_story_threads (id TEXT,project_id TEXT,title TEXT,status TEXT,updated_at TEXT);
        CREATE TABLE agent_resource_revisions (resource_kind TEXT,resource_id TEXT,revision INTEGER,updated_at TEXT,content_hash TEXT);
        INSERT INTO workspace_projects VALUES('p','novel','active'),('foreign','novel','active');
        INSERT INTO novel_chapters VALUES('c','p','甲🌊乙');
        INSERT INTO novel_characters VALUES('person','p','甲','unknown','t1'),('foreign-person','foreign','甲','unknown','t1');
        INSERT INTO novel_timeline_events VALUES('event','p','event','planned','t1');
        INSERT INTO novel_story_threads VALUES('thread','p','thread','planned','t1');").unwrap();
    c.execute_batch(MIGRATION_182.1).unwrap();
    c.execute("INSERT INTO novel_manuscript_revisions VALUES('r','p','c',1,'milestone',?1,?2)",params!["甲🌊乙",content_hash("甲🌊乙")]).unwrap();c
}
fn sample(c:&Connection) -> AnalysisReturn {
    let p=analysis_package_in_conn(c,"p","c","r").unwrap();
    let mk=|kind,target| ReturnedProposal{kind,target,title:"candidate".into(),explanation:"not canon".into(),byte_start:3,byte_end:7,quote:"🌊".into()};
    AnalysisReturn{schema_version:1,package_id:p.package_id,source:p.source,proposals:vec![
        mk(ProposalKind::Event,TargetBinding::Unbound {}),
        mk(ProposalKind::PersonState,TargetBinding::Existing{target_id:"person".into(),expected_revision:0,expected_updated_at:"t1".into()}),
        mk(ProposalKind::Foreshadow,TargetBinding::Existing{target_id:"thread".into(),expected_revision:0,expected_updated_at:"t1".into()}),
    ]}
}
fn check(c:&Connection,r:&AnalysisReturn)->AppResult<ValidatedReturn>{validate_analysis_return_in_conn(c,"p","c","r",&serde_json::to_string(r).unwrap())}
#[test]
fn exact_three_kinds_acceptance_is_repeatable_and_does_not_change_canon() {
    let c=fixture();let r=sample(&c);let result=check(&c,&r).unwrap();assert_eq!(result.candidates.len(),3);
    assert_eq!(result.candidates[0].provenance,"external_import_unverified");
    let selected=&result.candidates[1].id;
    assert_eq!(validate_author_acceptance_in_conn(&c,"p","c","r",&serde_json::to_string(&r).unwrap(),selected).unwrap().id,*selected);
    assert_eq!(check(&c,&r).unwrap().candidates[1].id,*selected);
    assert_eq!(c.query_row("SELECT status FROM novel_characters WHERE id='person'",[],|r|r.get::<_,String>(0)).unwrap(),"unknown");
    assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_timeline_events",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(c.query_row("SELECT status FROM novel_story_threads WHERE id='thread'",[],|r|r.get::<_,String>(0)).unwrap(),"planned");
}
#[test]
fn malformed_quote_scope_kind_and_duplicate_fail_closed() {
    let c=fixture();let base=sample(&c);
    for (start,end,quote) in [(4,7,"🌊"),(3,8,"🌊"),(3,7,"乙"),(7,3,"🌊")] {
        let mut r=base.clone();r.proposals[0].byte_start=start;r.proposals[0].byte_end=end;r.proposals[0].quote=quote.into();assert!(check(&c,&r).is_err());
    }
    let mut r=base.clone();r.source.project_id="foreign".into();assert!(check(&c,&r).is_err());
    let mut r=base.clone();r.proposals[1].kind=ProposalKind::Event;assert!(check(&c,&r).is_err());
    let mut r=base.clone();r.proposals[1].target=TargetBinding::Existing{target_id:"foreign-person".into(),expected_revision:0,expected_updated_at:"t1".into()};assert!(check(&c,&r).is_err());
    let mut r=base.clone();r.proposals.push(r.proposals[0].clone());assert!(check(&c,&r).is_err());
    let raw=serde_json::to_string(&base).unwrap().replace("\"mode\":\"unbound\"","\"mode\":\"unbound\",\"targetId\":\"person\"");assert!(parse_analysis_return(&raw).is_err());
    let clean=serde_json::to_string(&base).unwrap();
    let duplicate=clean.replace("\"mode\":\"unbound\"","\"mode\":\"unbound\",\"mode\":\"unbound\"");assert!(parse_analysis_return(&duplicate).is_err());
    let unknown=clean.replacen("{","{\"unexpected\":true,",1);assert!(parse_analysis_return(&unknown).is_err());
    assert!(parse_analysis_return(&"x".repeat(MAX_RETURN_BYTES+1)).is_err());
}
#[test]
fn changed_catalog_body_archival_and_nonmilestone_reject_acceptance() {
    for sql in ["UPDATE novel_characters SET updated_at='t2' WHERE id='person'","UPDATE novel_chapters SET content='changed'","UPDATE workspace_projects SET status='archived' WHERE id='p'","UPDATE novel_manuscript_revisions SET source='manual'","UPDATE novel_manuscript_revisions SET content='corrupt'"] {
        let c=fixture();let r=sample(&c);c.execute_batch(sql).unwrap();assert!(check(&c,&r).is_err(),"{sql}");
    }
}

const OP_IMPORT:&str="10000000-0000-4000-8000-000000000001";
const OP_REVIEW:&str="10000000-0000-4000-8000-000000000002";
const OP_OTHER:&str="10000000-0000-4000-8000-000000000003";
fn recorded(c:&Connection)->MaterialProposalImportReceipt{let raw=serde_json::to_string(&sample(c)).unwrap();material_proposal_import_in_conn(c,"p","c","r",OP_IMPORT,&raw).unwrap()}
#[test]
fn durable_import_review_replay_and_canon_unchanged(){
    let c=fixture();let raw=serde_json::to_string(&sample(&c)).unwrap();let imported=recorded(&c);let id=&imported.candidates[0].id;
    let replay=material_proposal_import_in_conn(&c,"p","c","r",OP_IMPORT,&raw).unwrap();assert_eq!(replay.id,imported.id);assert!(!replay.stale);
    assert!(material_proposal_import_in_conn(&c,"p","c","r",OP_OTHER,&raw).is_err());
    let accepted=material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_REVIEW,MaterialProposalDecision::AcceptedProposal,"author").unwrap();assert_eq!(accepted.decision,"accepted_proposal");
    assert_eq!(material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_REVIEW,MaterialProposalDecision::AcceptedProposal,"author").unwrap().id,OP_REVIEW);
    assert!(material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_REVIEW,MaterialProposalDecision::Dismissed,"other").is_err());
    assert!(material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_OTHER,MaterialProposalDecision::Dismissed,"other").is_err());
    let history=material_proposal_history_in_conn(&c,"p","c",None).unwrap();assert_eq!(history.items.len(),1);assert_eq!(history.items[0].reviews.len(),1);
    assert_eq!(c.query_row("SELECT status FROM novel_timeline_events",[],|r|r.get::<_,String>(0)).unwrap(),"planned");
    assert_eq!(c.query_row("SELECT content FROM novel_chapters",[],|r|r.get::<_,String>(0)).unwrap(),"甲🌊乙");
    assert!(c.execute("UPDATE novel_material_proposal_imports SET return_json='{}'",[]).is_err());assert!(c.execute("UPDATE novel_material_proposal_reviews SET reason='oops'",[]).is_err());
    assert!(material_proposal_history_in_conn(&c,"foreign","c",None).unwrap().items.is_empty());
    assert!(material_proposal_review_in_conn(&c,"foreign","c",OP_IMPORT,id,OP_OTHER,MaterialProposalDecision::Dismissed,"").is_err());
}
#[test]
fn stale_target_source_epoch_and_restore_pending_fail_closed(){
    for sql in ["UPDATE novel_characters SET updated_at='t2' WHERE id='person'","UPDATE novel_chapters SET content='new'","DELETE FROM novel_manuscript_revisions","INSERT INTO application_settings VALUES('novel_preview_restore_epoch','new')"]{
        let c=fixture();let imported=recorded(&c);let id=&imported.candidates[1].id;c.execute_batch(sql).unwrap();
        assert!(material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_REVIEW,MaterialProposalDecision::AcceptedProposal,"").is_err(),"{sql}");
        assert!(material_proposal_history_in_conn(&c,"p","c",None).unwrap().items[0].imported.stale);
        assert_eq!(material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_REVIEW,MaterialProposalDecision::Dismissed,"").unwrap().decision,"dismissed");
    }
    let c=fixture();let raw=serde_json::to_string(&sample(&c)).unwrap();let imported=recorded(&c);c.execute("INSERT INTO application_settings VALUES('restore_commit_id','pending')",[]).unwrap();
    assert!(material_proposal_import_in_conn(&c,"p","c","r",OP_IMPORT,&raw).is_err());assert!(material_proposal_history_in_conn(&c,"p","c",None).is_err());
    assert!(material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,&imported.candidates[0].id,OP_REVIEW,MaterialProposalDecision::Dismissed,"").is_err());
    c.execute("DELETE FROM application_settings",[]).unwrap();c.execute("UPDATE workspace_projects SET status='archived' WHERE id='p'",[]).unwrap();
    assert!(material_proposal_history_in_conn(&c,"p","c",None).unwrap().items[0].imported.stale);
    assert!(material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,&imported.candidates[0].id,OP_REVIEW,MaterialProposalDecision::Dismissed,"").is_err());
}
#[test]
fn rollback_and_reopen_preserve_only_committed_receipts(){
    let mut c=fixture();let raw=serde_json::to_string(&sample(&c)).unwrap();
    {let tx=c.transaction().unwrap();material_proposal_import_in_conn(&tx,"p","c","r",OP_IMPORT,&raw).unwrap();tx.rollback().unwrap();}
    assert!(material_proposal_history_in_conn(&c,"p","c",None).unwrap().items.is_empty());
    let imported={let tx=c.transaction().unwrap();let r=material_proposal_import_in_conn(&tx,"p","c","r",OP_IMPORT,&raw).unwrap();tx.commit().unwrap();r};
    c.execute_batch("CREATE TRIGGER injected_review_failure BEFORE INSERT ON novel_material_proposal_reviews BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    {let tx=c.transaction().unwrap();assert!(material_proposal_review_in_conn(&tx,"p","c",OP_IMPORT,&imported.candidates[0].id,OP_REVIEW,MaterialProposalDecision::AcceptedProposal,"").is_err());tx.rollback().unwrap();}
    assert!(material_proposal_history_in_conn(&c,"p","c",None).unwrap().items[0].reviews.is_empty());
    c.execute_batch("DROP TRIGGER injected_review_failure;").unwrap();
    {let tx=c.transaction().unwrap();material_proposal_review_in_conn(&tx,"p","c",OP_IMPORT,&imported.candidates[0].id,OP_REVIEW,MaterialProposalDecision::AcceptedProposal,"").unwrap();tx.commit().unwrap();}
    // Disposable synthetic file: verify the committed data through a new connection.
    struct ScratchDb(std::path::PathBuf);
    impl Drop for ScratchDb{fn drop(&mut self){let _=std::fs::remove_file(&self.0);}}
    let path=ScratchDb(std::env::temp_dir().join(format!("taskdock-p2-material-{}.db",uuid::Uuid::new_v4())));
    assert!(!path.0.exists());
    c.execute("VACUUM INTO ?1",[path.0.to_str().unwrap()]).unwrap();drop(c);
    let c=Connection::open(&path.0).unwrap();
    let fresh=material_proposal_history_in_conn(&c,"p","c",None).unwrap(); assert_eq!(fresh.items[0].reviews[0].id,OP_REVIEW);
    assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0)).unwrap(),0);
}

#[test]
fn legacy_restore_retains_exact_surviving_import_and_review_but_not_rebinds(){
    for change in [false,true] {
        let c=fixture();let imported=recorded(&c);let id=&imported.candidates[0].id;
        material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_REVIEW,MaterialProposalDecision::AcceptedProposal,"").unwrap();
        prepare_proposal_restore(&c,true,true).unwrap();
        c.execute("DELETE FROM novel_material_proposal_imports",[]).unwrap();
        if change {c.execute("UPDATE novel_manuscript_revisions SET content='other',content_sha256=?1",[content_hash("other")]).unwrap();}
        finish_proposal_restore(&c,true,true).unwrap();
        let history=material_proposal_history_in_conn(&c,"p","c",None).unwrap();
        assert_eq!(history.items.len(),usize::from(!change));
        if !change{assert_eq!(history.items[0].reviews[0].id,OP_REVIEW);}
    }
}
#[test]
fn explicit_sections_authoritative_missing_review_section_match_only_and_invalid_restore_rolls_back(){
    let mut c=fixture();let imported=recorded(&c);let id=&imported.candidates[0].id;
    material_proposal_review_in_conn(&c,"p","c",OP_IMPORT,id,OP_REVIEW,MaterialProposalDecision::AcceptedProposal,"").unwrap();
    prepare_proposal_restore(&c,false,true).unwrap();c.execute("DELETE FROM novel_material_proposal_reviews",[]).unwrap();finish_proposal_restore(&c,false,true).unwrap();
    assert_eq!(material_proposal_history_in_conn(&c,"p","c",None).unwrap().items[0].reviews[0].id,OP_REVIEW);
    assert!(prepare_proposal_restore(&c,true,false).is_err());
    {let tx=c.transaction().unwrap();tx.execute("UPDATE novel_manuscript_revisions SET content='corrupt'",[]).unwrap();
        assert!(finish_proposal_restore(&tx,false,false).is_err());tx.rollback().unwrap();}
    assert_eq!(material_proposal_history_in_conn(&c,"p","c",None).unwrap().items.len(),1);
    prepare_proposal_restore(&c,false,false).unwrap();c.execute("DELETE FROM novel_material_proposal_imports",[]).unwrap();finish_proposal_restore(&c,false,false).unwrap();
    assert!(material_proposal_history_in_conn(&c,"p","c",None).unwrap().items.is_empty());
}

#[test]
fn history_reuses_only_verified_package_within_read_transaction(){
    let mut c=fixture();let first=recorded(&c);let mut second=sample(&c);second.proposals[0].explanation="different analysis".into();
    let other=material_proposal_import_in_conn(&c,"p","c","r",OP_OTHER,&serde_json::to_string(&second).unwrap()).unwrap();
    assert_eq!(first.package_id,other.package_id);assert_ne!(first.payload_sha256,other.payload_sha256);
    let read=|conn:&Connection|{let mut calls=0;let h=material_proposal_history_with_loader(conn,"p","c",None,|conn,p,c,r|{calls+=1;analysis_package_in_conn(conn,p,c,r)}).unwrap();(h,calls)};
    {let tx=c.transaction().unwrap();let (history,calls)=read(&tx);assert_eq!(calls,1);assert_eq!(history.items.len(),2);assert!(history.items.iter().all(|i|!i.imported.stale));tx.commit().unwrap();}
    c.execute("UPDATE novel_characters SET updated_at='t2' WHERE id='person'",[]).unwrap();
    {let tx=c.transaction().unwrap();let (history,calls)=read(&tx);assert_eq!(calls,1);assert!(history.items.iter().all(|i|i.imported.stale));tx.commit().unwrap();}
    c.execute("INSERT INTO application_settings VALUES('novel_preview_restore_epoch','changed')",[]).unwrap();
    {let tx=c.transaction().unwrap();let (history,calls)=read(&tx);assert_eq!(calls,0);assert!(history.items.iter().all(|i|i.imported.stale));tx.commit().unwrap();}
}
