use super::*;
use crate::collab::{issue::scoped_duplicate_snapshot, model::DuplicateCandidate};
use rusqlite::Connection;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    id: String,
    plan_id: String,
    revision: i64,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Batch {
    operation_id: String,
    targets: Vec<Target>,
    assignee: Option<String>,
    priority: Option<String>,
}

fn check(c: &Connection, root: &str, plan: &str, id: &str) -> AppResult<()> {
    let owned: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM collab_issues i JOIN planning_projects p ON p.id=i.project_id
        WHERE p.workspace_project_id=?1 AND p.id=?2 AND i.id=?3
        AND (i.workspace_project_id='' OR i.workspace_project_id=?1))",
        params![root, plan, id],
        |r| r.get(0),
    )?;
    if !owned {
        return Err(AppError::Forbidden("工作项不属于当前项目或计划".into()));
    }
    Ok(())
}

pub fn batch(db: &Db, root: &str, b: &Batch) -> AppResult<Vec<String>> {
    if b.targets.is_empty()
        || b.targets.len() > 40
        || (b.assignee.is_none() && b.priority.is_none())
    {
        return Err(AppError::Validation(
            "请选择 1 至 40 项并指定要调整的字段".into(),
        ));
    }
    let actor = Actor::ui();
    let digest = links::request_digest(b)?;
    db.with_transaction(|c| {
        let mut ids = Vec::new();
        for t in &b.targets {
            super::super::intake::require_writable_plan(c, root, &t.plan_id)?;
            check(c, root, &t.plan_id, &t.id)?;
            if ids.contains(&t.id) {
                return Err(AppError::Validation("批量操作包含重复工作项".into()));
            }
            ids.push(t.id.clone());
        }
        let action = "issue_pool_batch";
        if let Some(old) =
            links::operation_replay(c, &actor, root, &b.operation_id, action, &digest)?
        {
            return Ok(old);
        }
        for t in &b.targets {
            let issue = load_issue(c, &t.id)?;
            if matches!(issue.status.as_str(), "archived" | "closed")
                || issue.revision != t.revision
                || sql::has_effective_duplicate(c, root, &t.plan_id, &t.id)?
            {
                return Err(AppError::Conflict(format!(
                    "「{}」已变化，整批未保存，请刷新后重选",
                    issue.title
                )));
            }
            Core::new(c).update_issue(
                &actor,
                &t.id,
                t.revision,
                &IssuePatch {
                    priority: b.priority.clone(),
                    assignee: b.assignee.clone(),
                    change_reason: Some("需求池批量调整".into()),
                    ..Default::default()
                },
            )?;
        }
        links::record_operation(c, &actor, root, &b.operation_id, action, &digest, &ids)?;
        Ok(ids)
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub action: String,
    pub actor: String,
    pub at: String,
    pub revision: Option<i64>,
    pub fields: Vec<String>,
    pub reason: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub events: Vec<Event>,
    pub more: bool,
    pub similar: Vec<DuplicateCandidate>,
    pub truncated: bool,
}

pub fn history(db: &Db, root: &str, plan: &str, id: &str) -> AppResult<History> {
    db.with_read(|c|{
        let tx=c.unchecked_transaction()?;
        crate::commands::development_workspace::ensure_development_project(&tx,root,false)?;
        check(&tx,root,plan,id)?;
        let issue=load_issue(&tx,id)?;
        let mut stmt=tx.prepare(
            "SELECT action,actor,created_at,revision_after,detail_json FROM collab_audit
             WHERE project_id=?1 AND entity_kind='issue' AND entity_id=?2 ORDER BY rowid DESC LIMIT 101")?;
        let mut events=stmt.query_map(params![plan,id],|r|{
            let detail:serde_json::Value=serde_json::from_str(&r.get::<_,String>(4)?).unwrap_or_default();
            let text=|key:&str|detail[key].as_str().map(str::to_owned);
            Ok(Event{action:r.get(0)?,actor:r.get(1)?,at:r.get(2)?,revision:r.get(3)?,
                fields:serde_json::from_value(detail["fields"].clone()).unwrap_or_default(),
                reason:text("reason"),from:text("from"),to:text("to")})
        })?.collect::<Result<Vec<_>,_>>()?;
        let more=events.len()>100;
        events.truncate(100);
        let mut similar=Vec::new();
        let mut truncated=false;
        if issue.kind=="bug" && issue.status!="archived"{
            let (matches,partial)=scoped_duplicate_snapshot(&tx,Some(root),plan,"bug",&issue.title,&issue.description)?;
            for entry in matches {
                let other=entry.candidate;
                if other.id==id || sql::has_effective_duplicate(&tx,root,plan,&other.id)?{continue}
                if similar.len()==8{truncated=true;break}
                similar.push(other);
            }
            truncated|=partial;
        }
        Ok(History{events,more,similar,truncated})
    })
}

#[tauri::command(async)]
pub fn development_pool_batch(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    request: Batch,
) -> AppResult<Vec<String>> {
    batch(&db, &workspace_project_id, &request)
}
#[tauri::command(async)]
pub fn development_issue_history(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    plan_id: String,
    issue_id: String,
) -> AppResult<History> {
    history(&db, &workspace_project_id, &plan_id, &issue_id)
}
