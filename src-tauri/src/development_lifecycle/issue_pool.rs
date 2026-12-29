//! 活跃需求与 Bug 共用原工作项，扩展信息随修订写入项目操作回执。
use super::{links, scope, sql, LifecycleRequest};
use crate::{
    collab::{actor::Actor, issue::load_issue, model::IssuePatch, service::Core},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;
pub mod followup;

const ACTION: &str = "issue_pool_update";

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Tracking {
    pub tags: Vec<String>,
    pub deadline: Option<String>,
    pub severity: Option<String>,
    pub frequency: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    pub operation_id: String,
    pub plan_id: String,
    pub issue_id: String,
    pub expected_revision: i64,
    pub assignee: String,
    pub priority: String,
    pub tracking: Tracking,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub issue_id: String,
    pub revision: i64,
    pub tracking: Tracking,
}

fn invalid() -> AppError {
    AppError::Validation("请核对分类、严重程度、复现频率和截止日期".into())
}

pub fn save(db: &Db, root: &str, mut change: Change) -> AppResult<Receipt> {
    let actor = Actor::ui();
    let digest = links::request_digest(&change)?;
    db.with_transaction(|c|{
        super::intake::require_writable_plan(c,root,&change.plan_id)?;
        let issue=load_issue(c,&change.issue_id)?;
        let owned:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM collab_issues WHERE id=?1 AND project_id=?2 AND (workspace_project_id='' OR workspace_project_id=?3))",params![issue.id,change.plan_id,root],|r|r.get(0))?;
        if !owned || issue.status=="archived"{return Err(AppError::Forbidden("工作项不属于可写范围".into()))}
        if let Some(saved)=links::operation_replay(c,&actor,root,&change.operation_id,ACTION,&digest)?{return Ok(saved)}
        if issue.status=="closed" || sql::has_effective_duplicate(c,root,&issue.project_id,&issue.id)?{return Err(AppError::Conflict("工作项已关闭或标记重复，请刷新".into()))}
        let t=&mut change.tracking;
        if t.tags.len()>10 || t.deadline.as_ref().is_some_and(|s|chrono::NaiveDate::parse_from_str(s,"%Y-%m-%d").map_or(true,|d|d.to_string()!=*s || s.len()!=10))
            || !matches!(t.severity.as_deref(),None|Some("blocker"|"major"|"minor"|"cosmetic"))
            || !matches!(t.frequency.as_deref(),None|Some("always"|"often"|"sometimes"|"once"))
            || (issue.kind!="bug" && (t.severity.is_some()||t.frequency.is_some())) {return Err(invalid())}
        let mut tags=Vec::new();
        for raw in &t.tags{
            let tag=raw.trim();
            if tag.is_empty()||tag.chars().count()>30||tag.contains([',','，','\n','\r']){return Err(AppError::Validation("标签须为 1 至 30 个字符，不含逗号或换行".into()))}
            if !tags.iter().any(|s:&String|s==tag){tags.push(tag.to_owned())}
        }
        t.tags=tags;
        let updated=Core::new(c).update_issue(&actor,&issue.id,change.expected_revision,&IssuePatch{
            priority:Some(change.priority),assignee:Some(change.assignee),..Default::default()
        })?;
        let result=Receipt{issue_id:issue.id,revision:updated.revision,tracking:change.tracking};
        links::record_operation(c,&actor,root,&change.operation_id,ACTION,&digest,&result)?;
        Ok(result)
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filter {
    pub owner: Option<String>,
    pub plan_scope: Option<String>,
    pub planning_project_id: Option<String>,
    pub kind: String,
    pub queue: String,
    pub query: String,
    pub severity: String,
    pub sort: String,
    pub page: u32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub plan_id: String,
    pub plan_title: String,
    pub status: String,
    pub priority: String,
    pub assignee: String,
    pub revision: i64,
    pub updated_at: String,
    pub tracking: Tracking,
    pub overdue: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub rows: Vec<Row>,
    pub total: i64,
    pub overdue_count: i64,
    pub read_only: bool,
}

pub fn read(db: &Db, root: &str, f: Filter) -> AppResult<Page> {
    if !matches!(f.kind.as_str(), "all" | "requirement" | "bug")
        || !matches!(
            f.severity.as_str(),
            "" | "blocker" | "major" | "minor" | "cosmetic"
        )
        || f.query.chars().count() > 200
    {
        return Err(invalid());
    }
    let queue = match f.queue.as_str() {
        "all" => "1",
        "backlog" => "status IN ('open','triaged')",
        "unassigned" => "trim(assignee)=''",
        "overdue" => "overdue",
        "verify" => "kind='bug' AND status='resolved'",
        "fix" => "kind='bug' AND status IN ('open','triaged','in_progress')",
        "todo" => "kind<>'bug' AND status IN ('open','triaged','in_progress')",
        "stale" => "julianday(updated_at)<=julianday('now','-14 days')",
        _ => return Err(invalid()),
    };
    let sort=match f.sort.as_str(){
        "priority"=>"priority,updated_at ASC","oldest"=>"updated_at ASC",
        "deadline"=>"due IS NULL,due,priority",
        "severity"=>"CASE severity WHEN 'blocker' THEN 1 WHEN 'major' THEN 2 WHEN 'minor' THEN 3 WHEN 'cosmetic' THEN 4 ELSE 5 END,priority",
        _=>return Err(invalid()),
    };
    db.with_read(|c|{
        let tx=c.unchecked_transaction()?;
        let scope=scope::resolve(&tx,&LifecycleRequest{workspace_project_id:root.into(),plan_scope:f.plan_scope,planning_project_id:f.planning_project_id,..Default::default()})?;
        let duplicate=sql::effective_duplicate_predicate("i.id","i.project_id");
        let base=format!("WITH snapshots AS (
          SELECT json_extract(result_json,'$.issueId') issue_id,json_extract(result_json,'$.tracking') tracking,
            row_number() OVER(PARTITION BY json_extract(result_json,'$.issueId') ORDER BY json_extract(result_json,'$.revision') DESC) n
          FROM development_lifecycle_operations WHERE workspace_project_id=?1 AND action=?3
        ), pool AS (
          SELECT i.id,i.title,i.kind,i.project_id,p.name,i.status,i.priority,i.assignee,i.revision,i.updated_at,s.tracking,
            json_extract(s.tracking,'$.deadline') due,json_extract(s.tracking,'$.severity') severity,
            coalesce(json_extract(s.tracking,'$.deadline')<?4,0) overdue
          FROM collab_issues i JOIN planning_projects p ON i.project_id=p.id
          LEFT JOIN snapshots s ON s.issue_id=i.id AND s.n=1
          WHERE p.workspace_project_id=?1 AND p.archived=0 AND p.id IN (SELECT value FROM json_each(?2))
            AND i.status NOT IN ('closed','archived') AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
            AND NOT ({duplicate}) AND (?5='all' OR (i.kind='bug')=(?5='bug'))
            AND (?6='' OR instr(lower(i.title),lower(?6))>0 OR instr(lower(i.id),lower(?6))>0
             OR instr(lower(i.assignee),lower(?6))>0 OR instr(lower(i.description),lower(?6))>0
             OR EXISTS(SELECT 1 FROM json_each(s.tracking,'$.tags') WHERE instr(lower(value),lower(?6))>0))
        ) SELECT * FROM pool WHERE ({queue}) AND (?7='' OR severity=?7) AND (?8 IS NULL OR assignee=?8)");
        let selected=serde_json::to_string(&scope.selected)?;
        let today=chrono::Local::now().date_naive().to_string();
        let values=params![scope.root,selected,ACTION,today,f.kind,f.query.trim(),f.severity,f.owner];
        let (total,overdue_count)=tx.query_row(&format!("SELECT count(*),coalesce(sum(overdue),0) FROM ({base})"),values,|r|Ok((r.get(0)?,r.get(1)?)))?;
        let mut stmt=tx.prepare(&format!("{base} ORDER BY {sort},id LIMIT 40 OFFSET {}",u64::from(f.page)*40))?;
        let mut cursor=stmt.query(values)?;
        let mut rows=Vec::new();
        while let Some(r)=cursor.next()?{
            rows.push(Row{id:r.get(0)?,title:r.get(1)?,kind:r.get(2)?,plan_id:r.get(3)?,plan_title:r.get(4)?,status:r.get(5)?,priority:r.get(6)?,assignee:r.get(7)?,revision:r.get(8)?,updated_at:r.get(9)?,
                tracking:r.get::<_,Option<String>>(10)?.map(|s|serde_json::from_str(&s)).transpose()?.unwrap_or_default(),overdue:r.get(13)?});
        }
        Ok(Page{rows,total,overdue_count,read_only:scope.read_only})
    })
}

#[tauri::command(async)]
pub fn development_issue_pool(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    filter: Filter,
) -> AppResult<Page> {
    read(&db, &workspace_project_id, filter)
}
#[tauri::command(async)]
pub fn development_issue_pool_save(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    change: Change,
) -> AppResult<Receipt> {
    save(&db, &workspace_project_id, change)
}
