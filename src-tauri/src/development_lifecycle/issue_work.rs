//! 工作项正文快照、修复任务和附件均在工作项所属项目内操作。
use super::links::{self, guard};
use crate::{
    collab::{
        actor::Actor,
        model::{EvidenceInput, Issue, IssuePatch},
        service::Core,
        visual_links::{read_receipt, read_receipt_metadata, ReceiptStatus, ScreenshotReceipt, ScreenshotReceiptRequest},
    },
    commands::{
        project_workspace::workspace_task_link_add_tx,
        tasks::{create_task_tx, TaskInput},
    },
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::State;

const SNAPSHOT: &str = "issue_content_version";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Version {
    issue_id: String,
    plan_id: String,
    revision: i64,
    before: IssuePatch,
    after: IssuePatch,
}

fn content(i: &Issue) -> IssuePatch {
    IssuePatch {
        title: Some(i.title.clone()),
        description: Some(i.description.clone()),
        impact: Some(i.impact.clone()),
        acceptance: Some(i.acceptance.clone()),
        repro_steps: Some(i.repro_steps.clone()),
        expected_result: Some(i.expected_result.clone().unwrap_or_default()),
        actual_result: Some(i.actual_result.clone().unwrap_or_default()),
        environment: Some(i.environment.clone().unwrap_or_default()),
        related_files: Some(i.related_files.clone()),
        ..Default::default()
    }
}

pub(crate) fn snapshot(c: &Connection, root: &str, before: &Issue, after: &Issue) -> AppResult<()> {
    let record = Version {
        issue_id: before.id.clone(),
        plan_id: before.project_id.clone(),
        revision: after.revision,
        before: content(before),
        after: content(after),
    };
    if serde_json::to_value(&record.before)? == serde_json::to_value(&record.after)? {
        return Ok(());
    }
    links::record_operation(
        c,
        &Actor::ui(),
        root,
        &uuid::Uuid::new_v4().to_string(),
        SNAPSHOT,
        &links::request_digest(&record)?,
        &record,
    )
}

fn version(c: &Connection, root: &str, i: &Issue, revision: i64) -> AppResult<Version> {
    let raw: String = c.query_row(
        "SELECT result_json FROM development_lifecycle_operations
      WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.issueId')=?3
      AND json_extract(result_json,'$.planId')=?4 AND json_extract(result_json,'$.revision')=?5",
        params![root, SNAPSHOT, i.id, i.project_id, revision],
        |r| r.get(0),
    )?;
    Ok(serde_json::from_str(&raw)?)
}

fn scoped(
    c: &Connection,
    root: &str,
    plan: &str,
    id: &str,
    expected: Option<i64>,
    write: bool,
) -> AppResult<Issue> {
    guard::root(c, &Actor::ui(), root, write)?;
    let issue = guard::issue(c, root, id, expected, write)?;
    if issue.project_id != plan {
        return Err(AppError::Forbidden("工作项不属于所选计划".into()));
    }
    Ok(issue)
}

fn progress(c: &Connection, root: &str, i: &Issue) -> AppResult<Value> {
    let pending = super::sql::pending_bug_predicate();
    let sql=format!("WITH features AS (
      SELECT DISTINCT f.id,f.status FROM collab_issue_feature_links l JOIN planning_features f ON f.id=l.feature_id
      JOIN planning_projects p ON p.id=f.project_id AND p.workspace_project_id=?1
      WHERE l.workspace_project_id=?1 AND l.issue_id=?2 AND l.relation='implemented_by'
    ), related AS (
      SELECT task_id FROM collab_issue_task_links WHERE workspace_project_id=?1 AND issue_id=?2 AND relation IN ('handled_by','fixed_by')
      UNION SELECT l.task_id FROM planning_feature_task_links l JOIN features f ON f.id=l.feature_id WHERE l.workspace_project_id=?1
    ), work AS (
      SELECT t.id,t.status FROM tasks t JOIN related r ON r.task_id=t.id WHERE
       EXISTS(SELECT 1 FROM workspace_task_links w WHERE w.project_id=?1 AND w.task_id=t.id)
       OR EXISTS(SELECT 1 FROM task_plan_links w WHERE w.project_id=?1 AND w.task_id=t.id)
    )
    SELECT (SELECT count(*) FROM features),(SELECT count(*) FROM features WHERE status='completed'),
    (SELECT count(*) FROM work),(SELECT count(*) FROM work WHERE status='completed'),
    (SELECT count(DISTINCT i.id) FROM features f JOIN collab_issue_feature_links l ON l.feature_id=f.id
     JOIN collab_issues i ON i.id=l.issue_id JOIN planning_projects p ON p.id=i.project_id
     WHERE l.workspace_project_id=?1 AND l.relation='affects' AND p.workspace_project_id=?1
     AND (i.workspace_project_id='' OR i.workspace_project_id=?1) AND ({pending}))");
    let counts = c.query_row(&sql, params![root, i.id], |r| {
        Ok([
            r.get::<_, i64>(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
        ])
    })?;
    Ok(
        json!({"features":counts[0],"completedFeatures":counts[1],"tasks":counts[2],"completedTasks":counts[3],"bugs":counts[4]}),
    )
}

pub fn read(db: &Db, root: &str, plan: &str, id: &str, revision: Option<i64>) -> AppResult<Value> {
    db.with_read(|c| {
        let tx = c.unchecked_transaction()?;
        let i = scoped(&tx, root, plan, id, None, false)?;
        if let Some(rev) = revision {
            let v = version(&tx, root, &i, rev)?;
            return Ok(json!({"version":v,"current":content(&i),"revision":i.revision}));
        }
        let mut stmt = tx.prepare(
            "SELECT json_extract(result_json,'$.revision') FROM development_lifecycle_operations
          WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.issueId')=?3
          AND json_extract(result_json,'$.planId')=?4 ORDER BY 1 DESC",
        )?;
        let versions = stmt
            .query_map(params![root, SNAPSHOT, id, plan], |r| r.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({"progress":progress(&tx,root,&i)?,"versions":versions}))
    })
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Operation {
    Restore { revision: i64 },
    Fix,
    ScreenshotFix { document_id: String, link_id: String, document_revision: i64,
        version_id: String, version: i64, snapshot_sha256: String, asset_id: String, asset_sha256: String },
    Attach { path: String },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    operation_id: String,
    issue_id: String,
    plan_id: String,
    expected_revision: i64,
    operation: Operation,
}

fn require_fixable(c:&Connection,root:&str,i:&Issue)->AppResult<()> {
    if i.kind!="bug" || !matches!(i.status.as_str(),"open"|"triaged"|"in_progress"){
        return Err(AppError::Conflict("仅未修复的 Bug 可以创建修复任务".into()))
    }
    super::triage::require_not_duplicate(c,root,i)
}

fn create_fix_task(c:&Connection,actor:&Actor,root:&str,i:&Issue,operation_id:&str)->AppResult<Value> {
    let task_id=create_task_tx(c,TaskInput{
        title:format!("修复：{}",i.title).chars().take(200).collect(),
        description:format!("来源 Bug {} · {}\n{}\n复现步骤：{}\n预期：{}\n实际：{}\n环境：{}\n验收要求：{}",i.id,i.title,i.description,i.repro_steps.join("\n"),i.expected_result.as_deref().unwrap_or_default(),i.actual_result.as_deref().unwrap_or_default(),i.environment.as_deref().unwrap_or_default(),i.acceptance),
        priority:Some(match i.priority.as_str(){"P0"=>0,"P1"=>1,"P3"=>3,_=>2}),..Default::default()
    })?;
    workspace_task_link_add_tx(c,root,&task_id)?;
    let updated:String=c.query_row("SELECT updated_at FROM tasks WHERE id=?1",[&task_id],|row|row.get(0))?;
    let (link,_)=links::insert_link(c,actor,&links::LinkRequest{
        workspace_project_id:root.into(),issue_id:i.id.clone(),target_kind:"task".into(),target_id:task_id.clone(),
        relation:"fixed_by".into(),expected_issue_revision:i.revision,expected_target_revision:json!(updated),operation_id:operation_id.into()
    })?;
    Ok(json!({"taskId":task_id,"linkId":link.id}))
}

fn screenshot_conflict()->AppError {
    AppError::Conflict("原截图证据或修复任务关联无法核对，请刷新后重试".into())
}

fn screenshot_lookup(root:&str,operation:&Operation,include_image:bool)->Option<ScreenshotReceiptRequest>{
    let Operation::ScreenshotFix{document_id,link_id,..}=operation else{return None};
    Some(ScreenshotReceiptRequest{workspace_project_id:root.into(),document_id:document_id.clone(),link_id:link_id.clone(),include_image})
}

fn matches_screenshot(root:&str,r:&Request,proof:&ScreenshotReceipt)->bool{
    let Operation::ScreenshotFix{document_id,link_id,document_revision,version_id,version,snapshot_sha256,asset_id,asset_sha256}=&r.operation else{return false};
    proof.schema_version==1 && proof.workspace_project_id==root && proof.planning_project_id==r.plan_id &&
      proof.target_kind=="issue" && proof.target_id==r.issue_id && proof.relation=="evidence_for" &&
      proof.document_id==*document_id && proof.link_id==*link_id && proof.document_revision==*document_revision &&
      proof.version_id==*version_id && proof.version==*version && proof.snapshot_sha256==*snapshot_sha256 &&
      proof.asset_id==*asset_id && proof.asset_sha256==*asset_sha256
}

/// Do not guess a task by name or hide a malformed link through a join/filter.
/// Ordinary Fix remains free to create multiple tasks; only this path reuses.
fn existing_screenshot_fix(c:&Connection,root:&str,issue:&str)->AppResult<Option<Value>>{
    let mut statement=c.prepare("SELECT id,workspace_project_id,task_id FROM collab_issue_task_links WHERE issue_id=?1 AND relation='fixed_by' ORDER BY id LIMIT 2")?;
    let rows=statement.query_map([issue],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?)))?
        .collect::<Result<Vec<_>,_>>()?;
    match rows.as_slice(){
        []=>Ok(None),
        [(link,owner,task)] if owner==root && !link.is_empty() && !task.is_empty()=>{
            match guard::target(c,root,"task",task,None,false){
                Ok(_)=>Ok(Some(json!({"taskId":task,"linkId":link}))),
                Err(AppError::NotFound(_) | AppError::Forbidden(_))=>Err(screenshot_conflict()),
                Err(error)=>Err(error),
            }
        },
        _=>Err(screenshot_conflict()),
    }
}

fn check_replay(c:&Connection,root:&str,i:&Issue,mut old:Value,screenshot:bool)->AppResult<Value>{
    if let Some(id)=old["taskId"].as_str(){
        guard::target(c,root,"task",id,None,false)?;
        let valid:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM collab_issue_task_links WHERE workspace_project_id=?1 AND issue_id=?2 AND task_id=?3 AND relation='fixed_by' AND id=?4)",params![root,i.id,id,old["linkId"].as_str()],|row|row.get(0))?;
        if !valid{return Err(AppError::Conflict("任务关联已改变，请刷新核对".into()))}
    }else if screenshot{return Err(screenshot_conflict())}
    if screenshot{
        // Original operation receipt is not a new verification of image bytes.
        old["replayed"]=json!(true);
        old["imageVerified"]=json!(false);
    }
    Ok(old)
}

pub fn execute(db: &Db, root: &str, r: Request) -> AppResult<Value> {
    let actor = Actor::ui();
    let digest = links::request_digest(&r)?;
    let action = "issue_work";
    let screenshot=matches!(&r.operation,Operation::ScreenshotFix{..});
    // An exact committed operation is recoverable even if original file bytes
    // are no longer available. No new mutation is possible on this branch.
    let preverified=if let Some(lookup)=screenshot_lookup(root,&r.operation,true){
        let replay=db.with_read(|c|{
            let i=scoped(c,root,&r.plan_id,&r.issue_id,None,true)?;
            let saved=links::operation_replay::<Value>(c,&actor,root,&r.operation_id,action,&digest)?;
            saved.map(|old|check_replay(c,root,&i,old,true)).transpose()
        })?;
        if let Some(old)=replay{return Ok(old)}
        // Filesystem IO is outside the write transaction. The exact immutable
        // metadata is rechecked inside; this is not a lifetime file lease.
        let proof=read_receipt(db,&actor,&lookup)?;
        if proof.status!=ReceiptStatus::VerifiedImage || proof.image.is_none(){return Err(screenshot_conflict())}
        let proof=proof.receipt.ok_or_else(screenshot_conflict)?;
        if !matches_screenshot(root,&r,&proof){return Err(screenshot_conflict())}
        Some(proof)
    }else{None};
    db.with_transaction(|c|{
        let i=scoped(c,root,&r.plan_id,&r.issue_id,None,true)?;
        let saved=links::operation_replay::<Value>(c,&actor,root,&r.operation_id,action,&digest)?;
        if let Some(old)=saved{
            return check_replay(c,root,&i,old,screenshot);
        }
        if i.revision!=r.expected_revision{return Err(AppError::Conflict("工作项已更新，请重新核对".into()))}
        let core=Core::new(c);
        let result=match &r.operation{
            Operation::Restore{revision}=>{
                let v=version(c,root,&i,*revision)?;
                let mut patch=v.before;
                patch.change_reason=Some(format!("恢复至修订 {revision} 修改前的正文"));
                let next=core.update_issue(&actor,&i.id,i.revision,&patch)?;
                snapshot(c,root,&i,&next)?;
                json!({"revision":next.revision})
            }
            Operation::Fix=>{
                require_fixable(c,root,&i)?;
                create_fix_task(c,&actor,root,&i,&r.operation_id)?
            }
            Operation::ScreenshotFix{..}=>{
                require_fixable(c,root,&i)?;
                let active:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM planning_projects p JOIN workspace_projects w ON w.id=p.workspace_project_id AND w.active_plan_id=p.id WHERE p.id=?1 AND p.workspace_project_id=?2 AND p.archived=0)",params![i.project_id,root],|row|row.get(0))?;
                if !active{return Err(AppError::Conflict("截图所属计划不再是当前可写计划".into()))}
                let proof=preverified.as_ref().ok_or_else(screenshot_conflict)?;
                let lookup=screenshot_lookup(root,&r.operation,false).ok_or_else(screenshot_conflict)?;
                let frozen=read_receipt_metadata(c,&actor,&lookup)?;
                if frozen.status!=ReceiptStatus::FrozenMetadata || frozen.receipt.as_ref()!=Some(proof){
                    return Err(screenshot_conflict());
                }
                let existing=existing_screenshot_fix(c,root,&i.id)?;
                let reused=existing.is_some();
                let mut value=match existing{
                    Some(value)=>value,
                    None=>create_fix_task(c,&actor,root,&i,&r.operation_id)?,
                };
                value["screenshotLinkId"]=json!(proof.link_id);
                value["taskReused"]=json!(reused);
                value["replayed"]=json!(false);
                value["imageVerified"]=json!(true);
                value
            }
            Operation::Attach{path}=>{
                if i.kind!="bug"{return Err(AppError::Validation("请选择 Bug".into()))}
                let ext=std::path::Path::new(path).extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
                let kind=match ext.as_str(){"png"|"jpg"|"jpeg"|"gif"|"webp"=>"screenshot","txt"|"log"=>"log","mp4"|"webm"=>"video","json"|"md"=>"report",_=>"other"};
                let file=core.attach_evidence_path(&actor,&i.project_id,&EvidenceInput{subject_kind:"issue".into(),subject_id:i.id.clone(),kind:kind.into(),title:String::new(),path:Some(path.clone()),text:None,mime:None,meta:None})?;
                json!({"evidenceId":file.id})
            }
        };
        links::record_operation(c,&actor,root,&r.operation_id,action,&digest,&result)?;
        Ok(result)
    })
}

#[tauri::command(async)]
pub fn development_issue_work(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    plan_id: String,
    issue_id: String,
    revision: Option<i64>,
) -> AppResult<Value> {
    read(&db, &workspace_project_id, &plan_id, &issue_id, revision)
}
#[tauri::command]
pub async fn development_issue_execute<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    request: Request,
) -> AppResult<Value> {
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        execute(db, &workspace_project_id, request)
    })
    .await
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::collab::{util::sha256_bytes, visual_links::add_link_checked};
    use std::path::PathBuf;

    fn request(proof:&ScreenshotReceipt, operation_id:&str, revision:i64)->Request{
        Request{operation_id:operation_id.into(),issue_id:proof.target_id.clone(),plan_id:proof.planning_project_id.clone(),
            expected_revision:revision,operation:Operation::ScreenshotFix{document_id:proof.document_id.clone(),link_id:proof.link_id.clone(),
              document_revision:proof.document_revision,version_id:proof.version_id.clone(),version:proof.version,
              snapshot_sha256:proof.snapshot_sha256.clone(),asset_id:proof.asset_id.clone(),asset_sha256:proof.asset_sha256.clone()}}
    }

    // Parent dispatches the actual tests in a distinct process with explicit
    // synthetic managed asset root, avoiding process-global env mutation in
    // the ordinary parallel test harness and never using the installed app.
    #[test]
    fn screenshot_fix_real_image_and_transaction_contract(){
        let dir=std::env::temp_dir().join(format!("taskdock-screenshot-fix-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        struct Scratch(PathBuf);
        impl Drop for Scratch{
            fn drop(&mut self){
                if self.0.file_name().and_then(|s|s.to_str()).is_some_and(|s|s.starts_with("taskdock-screenshot-fix-")){
                    let _=std::fs::remove_dir_all(&self.0);
                }
            }
        }
        let dir=Scratch(dir);
        let module=module_path!().split_once("::").unwrap().1;
        let test=format!("{module}::screenshot_fix_isolated_child");
        let out=std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored","--exact",test.as_str(),"--test-threads=1"])
            .env("TASK_DOCK_DATA_DIR",&dir.0).env("TASKDOCK_SCREENSHOT_FIX_TEST_ROOT",&dir.0)
            .output().unwrap();
        let stdout=String::from_utf8_lossy(&out.stdout);
        let stderr=String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success()&&stdout.contains("1 passed"),"child: {stdout}\n{stderr}");
    }

    #[test]
    #[ignore="only parent test launches this with its exact synthetic data root"]
    fn screenshot_fix_isolated_child(){
        let dir=PathBuf::from(std::env::var_os("TASKDOCK_SCREENSHOT_FIX_TEST_ROOT").expect("isolated test root required"));
        assert_eq!(std::env::var_os("TASK_DOCK_DATA_DIR").as_deref(),Some(dir.as_os_str()));
        assert!(dir.is_absolute()&&dir.file_name().and_then(|s|s.to_str()).is_some_and(|s|s.starts_with("taskdock-screenshot-fix-")));
        assert_eq!(dir.parent().unwrap().canonicalize().unwrap(),std::env::temp_dir().canonicalize().unwrap());
        let assets=dir.join("collab-assets");
        std::fs::create_dir(&assets).unwrap();
        let path=assets.join("synthetic.png");
        image::RgbaImage::from_pixel(2,2,image::Rgba([0,128,255,255])).save(&path).unwrap();
        let bytes=std::fs::read(&path).unwrap();
        let db=Db::open_in_memory().unwrap();
        let source=json!({"assetId":"asset","annotations":[{"id":"mark","x":0.1,"y":0.1,"text":"synthetic"}]}).to_string();
        let snapshot=json!({"kind":"bug_annotation","normalized":true,"sourceContent":source}).to_string();
        db.with_transaction(|c|{
            c.execute_batch("
              INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES
                ('root','Root','development','active','t','t'),('foreign-root','Foreign','development','active','t','t');
              INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at) VALUES
                ('plan','Plan','root',1,0,'t','t'),('other-plan','Other','root',0,0,'t','t');
              UPDATE workspace_projects SET active_plan_id='plan' WHERE id='root';
              INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,description,created_at,updated_at)
                VALUES ('issue','plan','root','bug','Synthetic issue','synthetic','t','t');
              INSERT INTO collab_visual_docs(id,project_id,workspace_project_id,title,kind,source_format,renderer,created_at,updated_at)
                VALUES ('doc','plan','root','Shot','bug_annotation','json','annotation','t','t');
            ")?;
            c.execute("UPDATE collab_visual_docs SET source_content=?1 WHERE id='doc'",[&source])?;
            c.execute("INSERT INTO collab_visual_assets(id,project_id,workspace_project_id,path,sha256,size_bytes,mime,ext,created_at)
                VALUES('asset','plan','root',?1,?2,?3,'image/png','png','t')",
                params![path.to_str().unwrap(),sha256_bytes(&bytes),bytes.len() as i64])?;
            c.execute("INSERT INTO collab_visual_versions(id,document_id,version,snapshot_json,created_at) VALUES('v1','doc',1,?1,'t')",[&snapshot])?;
            Ok(())
        }).unwrap();
        let link=db.with_transaction(|c|add_link_checked(c,&Actor::ui(),"root","doc",1,"issue","issue",Some("evidence_for"))).unwrap();
        let r=read_receipt(&db,&Actor::ui(),&ScreenshotReceiptRequest{workspace_project_id:"root".into(),document_id:"doc".into(),link_id:link.id,include_image:true}).unwrap();
        assert_eq!(r.status,ReceiptStatus::VerifiedImage);
        let proof=r.receipt.unwrap();
        let counts=||db.with_read(|c|Ok((
            c.query_row("SELECT COUNT(*) FROM tasks",[],|r|r.get::<_,i64>(0))?,
            c.query_row("SELECT COUNT(*) FROM collab_issue_task_links",[],|r|r.get::<_,i64>(0))?,
            c.query_row("SELECT COUNT(*) FROM development_lifecycle_operations",[],|r|r.get::<_,i64>(0))?,
        ))).unwrap();
        let initial=counts();
        let mut bad=request(&proof,"bad-proof",1);
        if let Operation::ScreenshotFix{asset_sha256,..}=&mut bad.operation{*asset_sha256="f".repeat(64)}
        assert!(execute(&db,"root",bad).is_err());
        assert!(execute(&db,"foreign-root",request(&proof,"wrong-root",1)).is_err());
        assert!(execute(&db,"root",request(&proof,"stale-rev",2)).is_err());
        db.with_transaction(|c|{c.execute("UPDATE workspace_projects SET active_plan_id='other-plan' WHERE id='root'",[])?;Ok(())}).unwrap();
        assert!(execute(&db,"root",request(&proof,"stale-plan",1)).is_err());
        db.with_transaction(|c|{c.execute("UPDATE workspace_projects SET active_plan_id='plan' WHERE id='root'",[])?;Ok(())}).unwrap();
        assert_eq!(counts(),initial);
        db.with_transaction(|c|{c.execute_batch("CREATE TRIGGER fail_r50fix BEFORE INSERT ON development_lifecycle_operations BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;")?;Ok(())}).unwrap();
        assert!(execute(&db,"root",request(&proof,"rollback",1)).is_err());
        assert_eq!(counts(),initial);
        db.with_transaction(|c|{c.execute_batch("DROP TRIGGER fail_r50fix")?;Ok(())}).unwrap();
        let created=execute(&db,"root",request(&proof,"created",1)).unwrap();
        assert_eq!(created["taskReused"],false);
        assert_eq!(created["imageVerified"],true);
        let reused=execute(&db,"root",request(&proof,"reuse",1)).unwrap();
        assert_eq!(reused["taskId"],created["taskId"]);
        assert_eq!(reused["linkId"],created["linkId"]);
        assert_eq!(reused["taskReused"],true);
        let after=counts();
        assert_eq!((after.0,after.1),(initial.0+1,initial.1+1));
        std::fs::remove_file(&path).unwrap();
        let replay=execute(&db,"root",request(&proof,"created",1)).unwrap();
        assert_eq!(replay["taskId"],created["taskId"]);
        assert_eq!(replay["replayed"],true);
        assert_eq!(replay["imageVerified"],false);
        assert!(execute(&db,"root",request(&proof,"new-missing",1)).is_err());
        assert_eq!(counts(),after);
        std::fs::write(&path,&bytes).unwrap();
        let ordinary=Request{operation_id:"ordinary".into(),issue_id:"issue".into(),plan_id:"plan".into(),expected_revision:1,operation:Operation::Fix};
        let second=execute(&db,"root",ordinary).unwrap();
        assert_ne!(second["taskId"],created["taskId"]);
        let multiple=counts();
        assert!(execute(&db,"root",request(&proof,"ambiguous",1)).is_err());
        assert_eq!(counts(),multiple);
        assert!(execute(&db,"root",request(&proof,"created",2)).is_err());
    }
}
