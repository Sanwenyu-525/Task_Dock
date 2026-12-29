use super::*;
use crate::collab::visual_links::add_link_checked;
use serde_json::json;

fn fixture(with_fix:bool)->(Db,ScreenshotComparisonRequest){
    let db=Db::open_in_memory().unwrap();
    let link=db.with_transaction(|c|{
        c.execute_batch("
            INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES
              ('root-a','A','development','active','t','t'),('root-b','B','development','active','t','t');
            INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at) VALUES
              ('plan-a','A','root-a',1,0,'t','t'),('plan-b','B','root-b',1,0,'t','t');
            UPDATE workspace_projects SET active_plan_id='plan-a' WHERE id='root-a';
            UPDATE workspace_projects SET active_plan_id='plan-b' WHERE id='root-b';
            INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,created_at,updated_at)
              VALUES('bug','plan-a','root-a','bug','UI issue','t','t');
            INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES
              ('task','Repair','pending','t','t'),('task2','Other repair','pending','t','t'),
              ('foreign','Other root','pending','t','t');
            INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES
              ('root-a','task','t'),('root-a','task2','t'),('root-b','foreign','t');
            INSERT INTO collab_issue_task_links(id,workspace_project_id,issue_id,task_id,relation,created_by,created_at)
              VALUES('fix-link','root-a','bug','task','fixed_by','local-user','t');
            INSERT INTO collab_visual_docs(id,project_id,workspace_project_id,title,kind,source_format,renderer,created_at,updated_at)
              VALUES('doc','plan-a','root-a','Before','bug_annotation','json','image-annotation','t','t');
        ")?;
        let source=json!({"assetId":"before-asset","annotations":[]}).to_string();
        let snapshot=json!({"kind":"bug_annotation","normalized":true,"sourceContent":source}).to_string();
        c.execute("UPDATE collab_visual_docs SET source_content=?1 WHERE id='doc'",[&source])?;
        c.execute("INSERT INTO collab_visual_versions(id,document_id,version,snapshot_json,created_at)
          VALUES('original-v1','doc',1,?1,'t')",[snapshot])?;
        c.execute("INSERT INTO collab_visual_assets(id,project_id,workspace_project_id,path,sha256,size_bytes,mime,ext,created_at)
          VALUES('before-asset','plan-a','root-a','r52-original-missing.png',?1,10,'image/png','png','t')",["a".repeat(64)])?;
        let link=add_link_checked(c,&Actor::ui(),"root-a","doc",1,"issue","bug",Some("evidence_for"))?;
        // Synthetic durable operation fixture uses the exact committed result
        // contract of ScreenshotFix. No actual task or Agent action is invoked.
        if with_fix{store_fix(c,&Actor::ui(),"fix-op",&link.id,"task","fix-link",false)?;}
        for (id,plan,root,subject_kind,subject_id,kind,sha,size,mime,at) in [
            ("after-a","plan-a","root-a","task","task","screenshot","b",10,"image/png","2026-12-28T03:00:00Z"),
            ("after-b","plan-a","root-a","task","task","screenshot","c",11,"image/jpeg","2026-12-28T02:00:00Z"),
            ("bad-mime","plan-a","root-a","task","task","screenshot","d",12,"text/plain","2026-12-28T01:00:00Z"),
            ("wrong-kind","plan-a","root-a","task","task","log","e",10,"image/png","2026-12-29T00:00:00Z"),
            ("wrong-subject","plan-a","root-a","issue","task","screenshot","f",10,"image/png","2026-12-29T00:00:00Z"),
            ("wrong-task","plan-a","root-a","task","task2","screenshot","1",10,"image/png","2026-12-29T00:00:00Z"),
            ("wrong-root","plan-b","root-b","task","task","screenshot","2",10,"image/png","2026-12-29T00:00:00Z"),
        ]{
            c.execute("INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,created_at)
              VALUES(?1,?2,?3,?4,?5,?6,?1,'r52-after-missing.png',?7,?8,?9,?10)",
              params![id,plan,root,subject_kind,subject_id,kind,sha.repeat(64),size,mime,at])?;
        }
        Ok(link)
    }).unwrap();
    let r=ScreenshotComparisonRequest{workspace_project_id:"root-a".into(),document_id:"doc".into(),original_link_id:link.id,
        offset:0,limit:Some(20),selection:None};
    (db,r)
}
fn store_fix(c:&Connection,actor:&Actor,op:&str,screenshot:&str,task:&str,link:&str,reused:bool)->AppResult<()>{
    let result=CommittedFixResult{task_id:task.into(),link_id:link.into(),screenshot_link_id:screenshot.into(),
        task_reused:reused,replayed:false,image_verified:true};
    crate::development_lifecycle::links::record_operation(c,actor,"root-a",op,SCREENSHOT_FIX_ACTION,&"3".repeat(64),&result)
}
fn choose(db:&Db,r:&ScreenshotComparisonRequest,id:&str)->ScreenshotSelection{
    db.with_read(|c|{let ctx=resolve_context(c,r)?;let row=candidate(c,r,&ctx,id)?;Ok(exact_selection(&ctx,&row))}).unwrap()
}
#[test]
fn only_direct_task_screenshot_candidates_are_listed_never_auto_selected(){
    let (db,mut r)=fixture(true);r.limit=Some(2);
    let first=read_comparison(&db,&r).unwrap();
    assert_eq!(first.status,ComparisonStatus::Candidates);
    assert_eq!(first.fix.task_id,"task");
    assert_eq!(first.candidates.iter().map(|a|a.id.as_str()).collect::<Vec<_>>(),vec!["after-a","after-b"]);
    assert_eq!(first.next_offset,Some(2));assert!(first.selection.is_none()&&first.before.is_none()&&first.after.is_none());
    r.offset=2;
    let second=read_comparison(&db,&r).unwrap();
    assert_eq!(second.candidates.len(),1);assert_eq!(second.candidates[0].id,"bad-mime");
    assert!(!second.candidates[0].eligible);assert!(second.next_offset.is_none());
    let mut outside=r.clone();outside.workspace_project_id="root-b".into();assert!(read_comparison(&db,&outside).is_err());
    r.offset=200;assert!(read_comparison(&db,&r).is_err());
}
#[test]
fn ordinary_fix_without_durable_screenshot_binding_and_malformed_receipts_fail_closed(){
    let (db,r)=fixture(false);
    db.with_transaction(|c|{
        crate::development_lifecycle::links::record_operation(c,&Actor::ui(),"root-a","ordinary",SCREENSHOT_FIX_ACTION,&"3".repeat(64),
            &json!({"taskId":"task","linkId":"fix-link"}))
    }).unwrap();
    assert!(read_comparison(&db,&r).is_err());
    db.with_transaction(|c|crate::development_lifecycle::links::record_operation(c,&Actor::ui(),"root-a","malformed",SCREENSHOT_FIX_ACTION,&"3".repeat(64),
        &json!({"taskId":"task","linkId":"fix-link","screenshotLinkId":r.original_link_id}))).unwrap();
    assert!(read_comparison(&db,&r).is_err());
}
#[test]
fn equivalent_original_receipts_reuse_binding_but_ambiguous_live_pairs_fail_closed(){
    let (db,r)=fixture(true);
    db.with_transaction(|c|store_fix(c,&Actor::ui(),"later-op",&r.original_link_id,"task","fix-link",true)).unwrap();
    let first=read_comparison(&db,&r).unwrap();assert_eq!(first.fix.operation_id,"fix-op");
    db.with_transaction(|c|{
        c.execute("INSERT INTO collab_issue_task_links(id,workspace_project_id,issue_id,task_id,relation,created_by,created_at)
          VALUES('fix2','root-a','bug','task2','fixed_by','local-user','t')",[])?;
        store_fix(c,&Actor::ui(),"different-op",&r.original_link_id,"task2","fix2",false)
    }).unwrap();
    assert!(read_comparison(&db,&r).is_err());
}
#[test]
fn exact_user_selection_rejects_wrong_kind_hash_size_mime_and_missing_original(){
    let (db,mut r)=fixture(true);
    let selected=choose(&db,&r,"after-a");
    let mut wrong=selected.clone();wrong.evidence_id="wrong-kind".into();r.selection=Some(wrong);
    assert!(read_comparison(&db,&r).is_err());
    let mut wrong=selected.clone();wrong.evidence_size_bytes+=1;r.selection=Some(wrong);
    assert!(read_comparison(&db,&r).is_err());
    let mut wrong=selected.clone();wrong.evidence_sha256="e".repeat(64);r.selection=Some(wrong);
    assert!(read_comparison(&db,&r).is_err());
    let mut wrong=selected.clone();wrong.evidence_mime="image/jpeg".into();r.selection=Some(wrong);
    assert!(read_comparison(&db,&r).is_err());
    r.selection=Some(selected);
    let missing=read_comparison(&db,&r).unwrap();
    assert_eq!(missing.status,ComparisonStatus::Unavailable);
    assert!(missing.before.is_none()&&missing.after.is_none()&&missing.identical_bytes.is_none());
    assert!(missing.reason.unwrap().contains("原始截图"));
}
#[test]
fn late_record_scope_fix_or_original_changes_invalidate_pair_before_return(){
    let (db,r)=fixture(true);
    let (context,row)=db.with_read(|c|{let ctx=resolve_context(c,&r)?;let row=candidate(c,&r,&ctx,"after-a")?;Ok((ctx,row))}).unwrap();
    db.with_read(|c|verify_current(c,&r,&context,&row)).unwrap();
    db.with_transaction(|c|{c.execute("UPDATE collab_evidence SET path='different.png' WHERE id='after-a'",[])?;Ok(())}).unwrap();
    assert!(db.with_read(|c|verify_current(c,&r,&context,&row)).is_err());
    db.with_transaction(|c|{c.execute("UPDATE collab_evidence SET path='r52-after-missing.png' WHERE id='after-a'",[])?;
        c.execute("DELETE FROM collab_issue_task_links WHERE id='fix-link'",[])?;Ok(())}).unwrap();
    assert!(db.with_read(|c|verify_current(c,&r,&context,&row)).is_err());
}


fn manual_request(db:&Db,r:&ScreenshotComparisonRequest)->super::manual_attach::ManualScreenshotRequest{
    let ctx=db.with_read(|c|resolve_context(c,r)).unwrap();
    let mut png=std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(3,2).write_to(&mut png,image::ImageFormat::Png).unwrap();
    super::manual_attach::ManualScreenshotRequest{original:ctx.original,fix:ctx.binding,file_name:"manual.png".into(),base64:STANDARD.encode(png.into_inner())}
}
struct ManualRoot(std::path::PathBuf);
impl ManualRoot{
    fn new()->Self{let p=std::env::temp_dir().join(format!("taskdock-manual-shot-test-{}",uuid::Uuid::new_v4()));std::fs::create_dir(&p).unwrap();Self(p)}
}
impl Drop for ManualRoot{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
#[test]
fn manual_screenshot_attach_exact_live_binding_and_reuse_real_image(){
    let (db,r)=fixture(true);let root=ManualRoot::new();let req=manual_request(&db,&r);
    assert!(read_comparison(&db,&r).unwrap().can_attach_manual);
    let saved=super::manual_attach::attach_at(&db,&req,&root.0).unwrap();assert!(!saved.reused);assert!(saved.candidate.eligible);
    assert_eq!(saved.original,req.original);assert_eq!(saved.fix,req.fix);
    let row=db.with_read(|c|candidate(c,&r,&resolve_context(c,&r)?,&saved.candidate.id)).unwrap();
    assert_eq!(std::fs::read(&row.path).unwrap(),STANDARD.decode(&req.base64).unwrap());
    assert_eq!(row.stored_root,"root-a");assert_eq!(row.plan,"plan-a");
    let reused=super::manual_attach::attach_at(&db,&req,&root.0).unwrap();assert!(reused.reused);assert_eq!(reused.candidate.id,saved.candidate.id);
    std::fs::write(&row.path,b"tampered").unwrap();
    assert!(super::manual_attach::attach_at(&db,&req,&root.0).is_err());
}
#[test]
fn manual_screenshot_stale_fix_archived_issue_and_wrong_kind_fail_closed(){
    let (db,r)=fixture(true);let root=ManualRoot::new();let req=manual_request(&db,&r);
    let mut stale=req.clone();stale.fix.task_id="task2".into();
    assert!(super::manual_attach::attach_at(&db,&stale,&root.0).is_err());
    db.with_transaction(|c|{c.execute("UPDATE collab_issues SET status='archived' WHERE id='bug'",[])?;Ok(())}).unwrap();
    assert!(!read_comparison(&db,&r).unwrap().can_attach_manual);assert!(super::manual_attach::attach_at(&db,&req,&root.0).is_err());
    db.with_transaction(|c|{c.execute("UPDATE collab_issues SET status='open' WHERE id='bug'",[])?;Ok(())}).unwrap();
    let mut malformed=req.clone();malformed.file_name="manual.jpg".into();assert!(super::manual_attach::attach_at(&db,&malformed,&root.0).is_err());
    let saved=super::manual_attach::attach_at(&db,&req,&root.0).unwrap();
    db.with_transaction(|c|{c.execute("UPDATE collab_evidence SET kind='log' WHERE id=?1",[&saved.candidate.id])?;Ok(())}).unwrap();
    assert!(super::manual_attach::attach_at(&db,&req,&root.0).is_err());
}
#[test]
fn manual_screenshot_sqlite_failure_removes_only_new_file(){
    let (db,r)=fixture(true);let root=ManualRoot::new();let req=manual_request(&db,&r);
    db.with_transaction(|c|{c.execute_batch("CREATE TRIGGER reject_manual_screenshot BEFORE INSERT ON collab_evidence WHEN NEW.title='manual.png' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;")?;Ok(())}).unwrap();
    assert!(super::manual_attach::attach_at(&db,&req,&root.0).is_err());
    assert_eq!(std::fs::read_dir(root.0.join("plan-a").join("task").join("task")).unwrap().count(),0);
    assert_eq!(read_comparison(&db,&r).unwrap().candidates.len(),3);
}
