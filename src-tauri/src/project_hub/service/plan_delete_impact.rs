//! Plan deletion impact and compare boundary.
//! Only actual collaboration cascades, incoming links, or SET NULL effects
//! require checked confirmation. Ordinary feature/step/history deletion keeps
//! the existing warning and business behavior.
use rusqlite::{Connection, OptionalExtension, params, types::ValueRef};
use serde::{Serialize, Deserialize};
use sha2::{Digest, Sha256};
use crate::error::{AppError, AppResult};

const CTE: &str = "WITH
 nodes AS (SELECT id FROM planning_milestones WHERE project_id=?1),
 phases AS (SELECT id FROM planning_milestones WHERE project_id=?1 AND kind='phase'),
 milestones AS (SELECT id FROM planning_milestones WHERE project_id=?1 AND kind='milestone'),
 features AS (SELECT id FROM planning_features WHERE project_id=?1),
 issues AS (SELECT id FROM collab_issues WHERE project_id=?1),
 cplans AS (SELECT id FROM collab_plans WHERE project_id=?1),
 docs AS (SELECT id FROM collab_visual_docs WHERE project_id=?1),
 owned AS (SELECT id FROM planning_projects WHERE workspace_project_id=?2 OR
   (id=?2 AND (workspace_project_id IS NULL OR workspace_project_id=''))),
 task_links AS (SELECT task_id FROM task_plan_links WHERE project_id=?2 AND
   (phase_id IN phases OR milestone_id IN milestones))";
const OWNER: &str = "t.project_id IN owned AND (t.workspace_project_id='' OR t.workspace_project_id=?2)";
const ISSUE_OWNER: &str = "t.workspace_project_id=?2 AND EXISTS(SELECT 1 FROM collab_issues i WHERE i.id=t.issue_id AND i.project_id IN owned AND (i.workspace_project_id='' OR i.workspace_project_id=?2))";
const VISUAL_OWNER: &str = "t.workspace_project_id=?2 AND EXISTS(SELECT 1 FROM collab_visual_docs d WHERE d.id=t.document_id AND d.project_id IN owned AND (d.workspace_project_id='' OR d.workspace_project_id=?2))";
const PROJECT: &str = "t.project_id=?2";
const DIRECT: &str = "t.project_id=?1";
const ID: &str = "t.id";
// Each row is read once per effect. A hidden effect requires explicit checked confirmation.
// Exact row values are hashed in memory only, no content is returned or logged.
struct Effect {
    key: &'static str,
    table: &'static str,
    predicate: &'static str,
    scope: &'static str,
    order: &'static str,
    hidden: bool,
}
const fn effect(key: &'static str,table: &'static str,predicate: &'static str,scope: &'static str,hidden:bool)->Effect {
    Effect{key,table,predicate,scope,order:ID,hidden}
}
const EFFECTS: &[Effect] = &[
    effect("milestonesDeleted","planning_milestones",DIRECT,DIRECT,false),
    effect("featuresDeleted","planning_features",DIRECT,DIRECT,false),
    effect("stepsDeleted","planning_feature_steps","t.feature_id IN features","1",false),
    effect("activityDeleted","planning_activity","t.project_id=?1 OR t.feature_id IN features","t.project_id IN owned",false),
    effect("issuesDeleted","collab_issues",DIRECT,OWNER,true),
    effect("evidenceDeleted","collab_evidence",DIRECT,OWNER,true),
    effect("collabPlansDeleted","collab_plans",DIRECT,OWNER,true),
    effect("visualDocsDeleted","collab_visual_docs",DIRECT,OWNER,true),
    effect("visualAssetsDeleted","collab_visual_assets",DIRECT,OWNER,true),
    effect("aiJobsDeleted","collab_ai_jobs",DIRECT,OWNER,true),
    effect("issueLinksDeleted","collab_issue_links","t.issue_id IN issues","1",true),
    effect("collabPlanLinksDeleted","collab_plan_links","t.plan_id IN cplans","1",true),
    effect("visualVersionsDeleted","collab_visual_versions","t.document_id IN docs","1",true),
    effect("visualLinksDeleted","collab_visual_links","t.document_id IN docs OR (t.target_kind='issue' AND t.target_id IN issues) OR (t.target_kind='collab_plan' AND t.target_id IN cplans) OR (t.target_kind='planning_feature' AND t.target_id IN features)",VISUAL_OWNER,true),
    effect("issueFeatureLinksDeleted","collab_issue_feature_links","t.issue_id IN issues OR t.feature_id IN features","t.workspace_project_id=?2 AND EXISTS(SELECT 1 FROM collab_issues i WHERE i.id=t.issue_id AND i.project_id IN owned AND (i.workspace_project_id='' OR i.workspace_project_id=?2)) AND EXISTS(SELECT 1 FROM planning_features f WHERE f.id=t.feature_id AND f.project_id IN owned)",true),
    effect("issueTaskLinksDeleted","collab_issue_task_links","t.issue_id IN issues",ISSUE_OWNER,true),
    effect("issueItemLinksDeleted","collab_issue_item_links","t.issue_id IN issues","t.workspace_project_id=?2 AND EXISTS(SELECT 1 FROM workspace_items x WHERE x.id=t.item_id AND x.project_id=?2) AND EXISTS(SELECT 1 FROM collab_issues i WHERE i.id=t.issue_id AND i.project_id IN owned AND (i.workspace_project_id='' OR i.workspace_project_id=?2))",true),
    effect("issueCapabilityLinksDeleted","collab_issue_capability_links","t.issue_id IN issues","t.workspace_project_id=?2 AND EXISTS(SELECT 1 FROM project_capability_requirements x WHERE x.id=t.capability_requirement_id AND x.project_id=?2) AND EXISTS(SELECT 1 FROM collab_issues i WHERE i.id=t.issue_id AND i.project_id IN owned AND (i.workspace_project_id='' OR i.workspace_project_id=?2))",true),
    effect("importRecordsDeleted","development_lifecycle_import_items","t.issue_id IN issues",ISSUE_OWNER,true),
    effect("collabPlansDetached","collab_plans","t.project_id<>?1 AND t.issue_id IN issues",OWNER,true),
    effect("visualDocsDetached","collab_visual_docs","t.project_id<>?1 AND t.plan_id IN cplans",OWNER,true),
    effect("visualAssetsDetached","collab_visual_assets","t.project_id<>?1 AND t.document_id IN docs",OWNER,true),
    effect("aiJobsDetached","collab_ai_jobs","t.project_id<>?1 AND (t.plan_id IN cplans OR t.document_id IN docs)",OWNER,true),
    effect("releaseRetrosDetached","development_release_retros","t.planning_project_id=?1 OR t.issue_id IN issues","EXISTS(SELECT 1 FROM development_releases r WHERE r.id=t.release_id AND r.workspace_project_id=?2)",true),
    effect("taskScheduleLinksDeleted","task_plan_links","t.project_id=?2 AND (t.phase_id IN phases OR t.milestone_id IN milestones)",PROJECT,false),
    effect("planDependenciesDeleted","plan_dependencies","t.project_id=?2 AND (t.phase_id IN phases OR t.depends_on_phase_id IN phases)",PROJECT,false),
    effect("capabilityRequirementsDetached","project_capability_requirements","t.project_id=?2 AND t.phase_id IS NOT NULL AND (t.phase_id IN phases OR t.phase_id NOT IN (SELECT id FROM planning_milestones WHERE project_id IN (SELECT id FROM planning_projects WHERE workspace_project_id=?2)))",PROJECT,false),
    effect("deliverablesDetached","project_deliverables","t.project_id=?2 AND t.phase_id IS NOT NULL AND (t.phase_id IN phases OR t.phase_id NOT IN (SELECT id FROM planning_milestones WHERE project_id IN (SELECT id FROM planning_projects WHERE workspace_project_id=?2)))",PROJECT,false),
    effect("planVersionsPreserved","plan_versions","t.project_id=?2 AND t.plan_id=?1",PROJECT,false),
];
#[derive(Serialize,Deserialize,Debug)]
#[serde(rename_all="camelCase")]
pub struct PlanDeleteImpactCount { pub key:String, pub count:u64, pub requires_checked:bool }
#[derive(Serialize,Deserialize,Debug)]
#[serde(rename_all="camelCase")]
pub struct PlanDeletePreview {
    pub project_id:String, pub plan_id:String, pub plan_revision:i64, pub root_revision:i64,
    pub title:String, pub archived:bool, pub is_active:bool,
    pub successor_id:Option<String>, pub blocked:Option<String>,
    pub impact:Vec<PlanDeleteImpactCount>, pub requires_checked:bool, pub preview_hash:String,
}
#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct PlanDeleteConfirmation {
    pub project_id:String,pub plan_id:String,pub expected_plan_revision:i64,
    pub expected_root_revision:i64,pub preview_hash:String,pub confirm:bool,
}
fn field(d:&mut Sha256,tag:u8,bytes:&[u8]) {
    d.update([tag]); d.update((bytes.len() as u64).to_le_bytes()); d.update(bytes);
}
fn value(d:&mut Sha256,v:ValueRef<'_>) {
    match v {
        ValueRef::Null=>field(d,0,&[]),
        ValueRef::Integer(v)=>field(d,1,&v.to_le_bytes()),
        ValueRef::Real(v)=>field(d,2,&v.to_bits().to_le_bytes()),
        ValueRef::Text(v)=>field(d,3,v),
        ValueRef::Blob(v)=>field(d,4,v),
    }
}
fn collect(conn:&Connection,plan:&str,root:&str,digest:&mut Sha256)
    ->AppResult<Vec<PlanDeleteImpactCount>> {
    let mut result=Vec::new();
    for e in EFFECTS.iter() {
        let sql=format!("{CTE} SELECT t.*, CASE WHEN {} THEN 1 ELSE 0 END AS __scope_ok FROM {} t WHERE {} ORDER BY {}",e.scope,e.table,e.predicate,e.order);
        let mut stmt=conn.prepare(&sql)?;
        let columns=stmt.column_count();
        field(digest,10,e.key.as_bytes());
        for name in stmt.column_names().into_iter().take(columns-1) {field(digest,11,name.as_bytes());}
        let mut rows=stmt.query(params![plan,root])?;
        let mut count=0u64;
        while let Some(row)=rows.next()? {
            if row.get::<_,i64>(columns-1)?!=1 {
                return Err(AppError::Conflict("删除影响包含跨项目数据，请先修复归属".into()));
            }
            field(digest,12,&[]);
            for index in 0..columns-1 {value(digest,row.get_ref(index)?);}
            count+=1;
        }
        field(digest,13,&count.to_le_bytes());
        result.push(PlanDeleteImpactCount { key:e.key.into(),count,requires_checked:e.hidden });
    }
    Ok(result)
}
// Recovery/import may replace even byte-identical data. Reuse the existing
// recovery generation marker (no migration) and reject a pending/malformed marker.
fn deletion_restore_epoch(conn: &Connection) -> AppResult<Option<String>> {
    let pending: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM application_settings WHERE key=?1)",
        [crate::commands::backup::RESTORE_COMMIT_KEY], |row| row.get(0),
    )?;
    if pending {
        return Err(AppError::Conflict("备份恢复尚未完成，请在恢复结束后重新预览计划删除影响".into()));
    }
    let raw: Option<String> = conn.query_row(
        "SELECT value FROM application_settings WHERE key=?1",
        [crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY], |row| row.get(0),
    ).optional()?;
    match raw {
        None => Ok(None),
        Some(value) => {
            let epoch = serde_json::from_str::<String>(&value)
                .map_err(|_| AppError::Conflict("备份恢复代次不可核对，请先检查恢复状态".into()))?;
            if epoch.trim().is_empty() {
                return Err(AppError::Conflict("备份恢复代次不可核对，请先检查恢复状态".into()));
            }
            Ok(Some(epoch))
        }
    }
}

// No content hashing/readback for legacy callers: use the exact same hidden
// selectors as checked preview, short-circuit on the first affected row.
pub(super) fn require_legacy_no_hidden(conn:&Connection,plan:&str)->AppResult<()> {
    deletion_restore_epoch(conn)?;
    let owner:Option<String>=conn.query_row(
        "SELECT workspace_project_id FROM planning_projects WHERE id=?1",
        [plan],|r|r.get(0))?;
    let root=owner.as_deref().map(str::trim).filter(|v|!v.is_empty()).unwrap_or("");
    for effect in EFFECTS.iter().filter(|e| e.hidden) {
        let sql=format!("{CTE} SELECT EXISTS(SELECT 1 FROM {} t WHERE {})",effect.table,effect.predicate);
        let exists:bool=conn.query_row(&sql,params![plan,root],|r|r.get(0))?;
        if exists {
            return Err(AppError::Conflict("该计划涉及需求、证据或其他协作关联数据，请先查看完整删除影响并确认，或使用归档".into()));
        }
    }
    Ok(())
}
pub(super) fn preview_in_conn(conn:&Connection,root:&str,plan:&str)->AppResult<PlanDeletePreview> {
    if root.trim().is_empty() || plan.trim().is_empty() {
        return Err(AppError::Validation("删除计划须指定项目及计划".into()));
    }
    let epoch=deletion_restore_epoch(conn)?;
    let target=conn.query_row("SELECT name,revision,archived,is_active FROM planning_projects WHERE id=?1 AND workspace_project_id=?2",params![plan,root],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,bool>(2)?,r.get::<_,bool>(3)?))).optional()?
       .ok_or_else(||AppError::NotFound("计划不存在或归属不可确认".into()))?;
    let (root_status,root_revision,active): (String,i64,Option<String>)=conn.query_row("SELECT status,revision,active_plan_id FROM workspace_projects WHERE id=?1",[root],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let mut d=Sha256::new();
    field(&mut d,20,b"project.plan.delete/v2");
    field(&mut d,25,&serde_json::to_vec(&epoch)?);
    field(&mut d,21,&serde_json::to_vec(&(root,plan,&target,&root_status,root_revision,&active))?);
    let mut plans=conn.prepare("SELECT id,revision,archived,is_active,sort_order,updated_at FROM planning_projects WHERE workspace_project_id=?1 OR (id=?1 AND (workspace_project_id IS NULL OR workspace_project_id='')) ORDER BY sort_order,updated_at DESC,id ASC")?;
    let mut rows=plans.query([root])?;
    let mut total=0u64;
    let mut successor=None;
    while let Some(r)=rows.next()? {
        total+=1;
        let id:String=r.get(0)?;
        if id!=plan && !r.get::<_,bool>(2)? && successor.is_none(){successor=Some(id);}
        field(&mut d,22,&[]);
        for i in 0..6 {value(&mut d,r.get_ref(i)?);}
    }
    let blocked=if root_status=="archived" {Some("已归档项目只读".into())}
        else if total<=1 {Some("最后一个计划不可删除".into())}
        else if target.3 && successor.is_none() {Some("没有未归档继任计划".into())} else {None};
    if !target.3 {successor=None;}
    let mut impact=collect(conn,plan,root,&mut d)?;
    // Distinct task membership rows inserted by existing INSERT OR IGNORE paths.
    let mut membership=conn.prepare(&format!("{CTE} SELECT DISTINCT t.task_id, CASE WHEN w.task_id IS NULL THEN 1 ELSE 0 END FROM task_links t LEFT JOIN workspace_task_links w ON w.project_id=?2 AND w.task_id=t.task_id ORDER BY t.task_id"))?;
    let mut rows=membership.query(params![plan,root])?;
    let (mut preserved,mut inserted)=(0u64,0u64);
    while let Some(r)=rows.next()? {preserved+=1; inserted+=r.get::<_,u64>(1)?;field(&mut d,24,&[]);value(&mut d,r.get_ref(0)?);value(&mut d,r.get_ref(1)?);}
    impact.push(PlanDeleteImpactCount{key:"tasksPreserved".into(),count:preserved,requires_checked:false});
    impact.push(PlanDeleteImpactCount{key:"workspaceTaskMembershipsAdded".into(),count:inserted,requires_checked:false});
    let requires_checked=impact.iter().any(|e|e.requires_checked && e.count>0);
    Ok(PlanDeletePreview{project_id:root.into(),plan_id:plan.into(),plan_revision:target.1,root_revision,title:target.0,archived:target.2,is_active:target.3,successor_id:successor,blocked,impact,requires_checked,preview_hash:format!("{:x}",d.finalize())})
}
pub(super) fn verify_in_conn(conn:&Connection,request:&PlanDeleteConfirmation)->AppResult<PlanDeletePreview>{
    if !request.confirm || request.preview_hash.len()!=64 || !request.preview_hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) || request.expected_plan_revision<0 || request.expected_root_revision<0 {
        return Err(AppError::Validation("删除计划须明确确认有效影响预览".into()));
    }
    let preview=preview_in_conn(conn,&request.project_id,&request.plan_id)?;
    if preview.preview_hash!=request.preview_hash || preview.plan_revision!=request.expected_plan_revision || preview.root_revision!=request.expected_root_revision {
        return Err(AppError::Conflict("计划或删除影响已变化，请重新预览确认".into()));
    }
    if let Some(blocked)=&preview.blocked{return Err(AppError::Conflict(blocked.clone()));}
    Ok(preview)
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all="camelCase")]
pub struct PlanDeleteResult {
    pub project_id: String,
    pub plan_id: String,
    pub deleted: bool,
    pub impact: Vec<PlanDeleteImpactCount>,
    pub successor_id: Option<String>,
}

#[cfg(test)]
#[path = "plan_delete_impact_tests.rs"]
mod tests;
