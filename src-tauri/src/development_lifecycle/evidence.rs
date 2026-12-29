use crate::collab::util::{assert_file_in_root, collab_evidence_root};
use crate::commands::development_workspace::read_linked_build_record;
use crate::error::{AppError, AppResult};
use crate::db::Db;
use crate::collab::actor::Actor;
use super::{artifact_tests::review, links};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub subject_id: String,
    pub subject_kind: String,
    pub at: String,
    pub detail: String,
    pub available: bool,
    #[serde(skip)]
    location: Option<String>,
    #[serde(skip)]
    source_identity: Option<String>,
}

// Only scoped direct links contribute evidence. The link ID disambiguates identically named builds in different repositories.
const TASKS: &str = "WITH linked_tasks AS (
  SELECT DISTINCT l.task_id,t.title FROM planning_feature_task_links l JOIN tasks t ON t.id=l.task_id
  WHERE l.workspace_project_id=?1 AND l.feature_id=?2
) ";
const SOURCES: &[(&str, &str)] = &[
    ("人工验收", "SELECT 'acceptance',a.id,a.summary,a.subject_id,a.created_at,
        CASE a.subject_kind WHEN 'task' THEN '任务「'||(SELECT title FROM linked_tasks WHERE task_id=a.subject_id)||'」'
        ELSE '功能「'||(SELECT title FROM planning_features WHERE id=?2)||'」' END||' · 人工验收 '||
        CASE a.verdict WHEN 'pass' THEN '通过' WHEN 'fail' THEN '失败' WHEN 'blocked' THEN '阻塞' ELSE a.verdict END,NULL,a.subject_kind
        FROM dev_acceptance_records a WHERE (a.subject_kind='planning_feature' AND a.subject_id=?2)
          OR (a.subject_kind='task' AND a.subject_id IN(SELECT task_id FROM linked_tasks))"),
    ("任务交接", "SELECT 'handoff',h.id,h.title,h.task_id,h.created_at,
        '任务「'||(SELECT title FROM linked_tasks WHERE task_id=h.task_id)||'」 · 交接包 v'||h.version,NULL,'task'
        FROM dev_handoff_packs h WHERE h.task_id IN(SELECT task_id FROM linked_tasks)"),
    ("协作证据", "SELECT 'collab',e.id,e.title,e.subject_id,e.created_at,
        CASE e.subject_kind WHEN 'task' THEN '任务「'||(SELECT title FROM linked_tasks WHERE task_id=e.subject_id)||'」'
        ELSE '工作项「'||(SELECT title FROM collab_issues WHERE id=e.subject_id AND project_id=e.project_id)||'」' END,e.path,e.subject_kind FROM collab_evidence e
        JOIN planning_projects p ON p.id=e.project_id AND p.workspace_project_id=?1
        WHERE (e.workspace_project_id='' OR e.workspace_project_id=?1)
        AND ((e.subject_kind='task' AND e.subject_id IN(SELECT task_id FROM linked_tasks))
          OR (e.subject_kind IN ('bug','issue') AND EXISTS(
            SELECT 1 FROM collab_issue_feature_links l JOIN collab_issues i ON i.id=l.issue_id AND i.project_id=e.project_id
            WHERE l.workspace_project_id=?1 AND l.feature_id=?2 AND l.issue_id=e.subject_id
              AND (i.workspace_project_id='' OR i.workspace_project_id=?1))))"),
    ("构建台账", "SELECT 'build',l.id,l.build_id,l.task_id,l.updated_at,'任务「'||t.title||'」'||
        CASE WHEN l.dev_project_id IS NOT NULL AND d.id IS NOT NULL THEN ' · 已绑定仓库「'||d.name||'」'
             WHEN l.dev_project_id IS NOT NULL THEN ' · 已绑定仓库登记不可用'
             WHEN d.id IS NOT NULL THEN ' · 未绑定来源（按当前默认仓库「'||d.name||'」尝试）'
             ELSE ' · 来源未知（未绑定仓库）' END,d.root_path,'task' FROM dws_task_links l
        JOIN linked_tasks t ON t.task_id=l.task_id JOIN workspace_projects w ON w.id=l.project_id
        LEFT JOIN dev_projects d ON d.id=COALESCE(l.dev_project_id,w.dev_project_id)
        WHERE l.project_id=?1 AND l.build_id<>''"),
];

pub struct EvidencePage {
    pub items: Vec<Evidence>,
    pub truncated: bool,
    pub unavailable_sources: Vec<String>,
}

fn source_rows(
    conn: &Connection,
    root: &str,
    feature: &str,
    select: &str,
) -> rusqlite::Result<Vec<Evidence>> {
    let sql = format!("{TASKS}{select} ORDER BY 5 DESC,2 LIMIT 201");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![root, feature], |r| {
            Ok(Evidence {
                kind: r.get(0)?,
                id: r.get(1)?,
                title: r.get(2)?,
                subject_id: r.get(3)?,
                subject_kind: r.get(7)?,
                at: r.get(4)?,
                detail: r.get(5)?,
                location: r.get(6)?,
                source_identity: None,
                available: true,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn records(conn: &Connection, root: &str, feature: &str) -> EvidencePage {
    let mut items = Vec::new();
    let mut unavailable_sources = Vec::new();
    for (name, select) in SOURCES {
        match source_rows(conn, root, feature, select) {
            Ok(mut records) => items.append(&mut records),
            Err(error) => {
                tracing::warn!(source=*name,%error,"读取开发项目证据失败");
                unavailable_sources.push((*name).to_owned());
            }
        }
    }
    items.sort_by(|a, b| {
        b.at.cmp(&a.at)
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.id.cmp(&b.id))
    });
    let truncated = items.len() > 200;
    items.truncate(200);
    EvidencePage {
        items,
        truncated,
        unavailable_sources,
    }
}

// Filesystem evidence is sampled outside SQLite write transactions.
pub fn inspect(rows: &mut [Evidence]) -> AppResult<()> {
    let mut budget = 2 * 1024 * 1024;
    for row in rows {
        match row.kind.as_str() {
            "collab" => {
                row.available = row.location.as_ref().is_some_and(|path| {
                    assert_file_in_root(Path::new(path), &collab_evidence_root(), "证据")
                        .is_ok_and(|p| p.is_file())
                });
            }
            "build" => {
                let record = row
                    .location
                    .as_deref()
                    .and_then(|repo| read_linked_build_record(repo, &row.title, &mut budget));
                row.available = record.is_some();
                if let Some(build) = record {
                    let value = serde_json::to_value(build)?;
                    let exit_code = value["exitCode"].as_i64();
                    let status = build_status_label(value["status"].as_str(), exit_code);
                    let mut info = vec![row.detail.clone(), status.into()];
                    if let Some(code) = exit_code {
                        info.push(format!("退出码 {code}"));
                    }
                    if let Some(commit) = value["commit"].as_str() {
                        info.push(commit.into());
                    }
                    row.detail = info.join(" · ");
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn build_status_label(status: Option<&str>, exit_code: Option<i64>) -> &'static str {
    match (status, exit_code) {
        (Some("succeeded"), Some(0)) => "构建成功",
        (Some("succeeded"), None) => "台账标记成功，但未记录退出码，证据不足",
        (Some("succeeded"), Some(_)) | (Some("failed"), Some(0)) => {
            "构建状态与退出码不一致"
        }
        (Some("failed"), _) => "构建失败",
        (Some("running"), _) => "构建中",
        (Some("interrupted"), _) => "构建已中断",
        _ => "构建状态未知",
    }
}

// Read only the exact task's primary records. In particular, a numeric/string
// ID reused by a feature or issue is not proof of task ownership.
const DIRECT_TASK_SOURCES: &[(&str, &str)] = &[
    ("人工验收", "SELECT 'acceptance',a.id,a.summary,a.subject_id,a.created_at,
      '全局任务原始人工验收记录',NULL,'task',NULL FROM dev_acceptance_records a
      WHERE a.subject_kind='task' AND a.subject_id=?2 AND ?1<>''"),
    ("任务交接包", "SELECT 'handoff',h.id,h.title,h.task_id,h.created_at,
      '全局任务交接包 v'||h.version,NULL,'task',NULL FROM dev_handoff_packs h
      WHERE h.task_id=?2 AND ?1<>''"),
    ("协作证据", "SELECT 'collab',e.id,e.title,e.subject_id,e.created_at,
      '项目内任务直接附件 · 打开原记录核验文件',e.path,'task',json_array(e.project_id,e.sha256,e.path,e.size_bytes) FROM collab_evidence e
      JOIN planning_projects p ON p.id=e.project_id AND p.workspace_project_id=?1
      WHERE (e.workspace_project_id='' OR e.workspace_project_id=?1) AND e.subject_kind='task' AND e.subject_id=?2"),
    ("构建台账", "SELECT 'build',l.id,l.build_id,l.task_id,l.updated_at,
      CASE WHEN d.id IS NOT NULL THEN '任务直接绑定仓库「'||d.name||'」'
        ELSE '未绑定明确仓库或原登记不可用（不推测默认仓库）' END,d.root_path,'task',json_array(l.dev_project_id,l.build_id,d.root_path)
      FROM dws_task_links l LEFT JOIN dev_projects d ON d.id=l.dev_project_id
      WHERE l.project_id=?1 AND l.task_id=?2 AND l.build_id<>''"),
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskEvidenceRequest {
    pub workspace_project_id: String,
    pub task_id: String,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEvidencePage {
    pub workspace_project_id: String,
    pub task_id: String,
    pub rows: Vec<Evidence>,
    pub next_offset: Option<usize>,
    pub truncated: bool,
    pub unavailable_sources: Vec<String>,
    pub artifact_runs: Vec<review::Candidate>,
    pub runs_truncated: bool,
}

fn require_task(conn: &Connection, root: &str, task: &str) -> AppResult<()> {
    links::guard::root(conn, &Actor::ui(), root, false)?;
    links::guard::target(conn, root, "task", task, None, false)?;
    Ok(())
}

fn direct_rows(conn: &Connection, root: &str, task: &str, select: &str) -> rusqlite::Result<Vec<Evidence>> {
    // Same Evidence mapping, but no feature-scoped CTE or defaults.
    let mut stmt = conn.prepare(&format!("{select} ORDER BY 5 DESC,2 LIMIT 201"))?;
    let rows = stmt.query_map(params![root, task], |r| Ok(Evidence {
        kind: r.get(0)?, id: r.get(1)?, title: r.get(2)?, subject_id: r.get(3)?,
        at: r.get(4)?, detail: r.get(5)?, location: r.get(6)?, subject_kind: r.get(7)?,
        source_identity:r.get(8)?, available: true,
    }))?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn owns_record(conn: &Connection, root: &str, task: &str, row: &Evidence) -> AppResult<bool> {
    let sql = match row.kind.as_str() {
        "acceptance" => "SELECT EXISTS(SELECT 1 FROM dev_acceptance_records WHERE id=?3 AND subject_kind='task' AND subject_id=?2 AND ?1<>'')",
        "handoff" => "SELECT EXISTS(SELECT 1 FROM dev_handoff_packs WHERE id=?3 AND task_id=?2 AND ?1<>'')",
        "collab" => "SELECT EXISTS(SELECT 1 FROM collab_evidence e JOIN planning_projects p ON p.id=e.project_id AND p.workspace_project_id=?1
            WHERE e.id=?3 AND e.subject_kind='task' AND e.subject_id=?2 AND (e.workspace_project_id='' OR e.workspace_project_id=?1)
            AND json_array(e.project_id,e.sha256,e.path,e.size_bytes)=?4)",
        "build" => "SELECT EXISTS(SELECT 1 FROM dws_task_links l LEFT JOIN dev_projects d ON d.id=l.dev_project_id
            WHERE l.id=?3 AND l.project_id=?1 AND l.task_id=?2 AND l.build_id<>'' AND json_array(l.dev_project_id,l.build_id,d.root_path)=?4)",
        _ => return Ok(false),
    };
    if matches!(row.kind.as_str(),"collab"|"build") {
        Ok(conn.query_row(sql, params![root, task, row.id, row.source_identity], |r| r.get(0))?)
    } else {
        Ok(conn.query_row(sql, params![root, task, row.id], |r| r.get(0))?)
    }
}

pub fn read_task_evidence(db: &Db, request: &TaskEvidenceRequest) -> AppResult<TaskEvidencePage> {
    let root = &request.workspace_project_id;
    let task = &request.task_id;
    let limit = request.limit.unwrap_or(20);
    if root.trim().is_empty() || task.trim().is_empty() || root.len()>200 || task.len()>200
        || limit==0 || limit>50 || request.offset>=200 {
        return Err(AppError::Validation("任务证据查询范围无效".into()));
    }
    let mut page = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        require_task(&tx, root, task)?;
        let mut rows = Vec::new();
        let mut unavailable_sources = Vec::new();
        for (name, select) in DIRECT_TASK_SOURCES {
            match direct_rows(&tx, root, task, select) {
                Ok(mut part) => rows.append(&mut part),
                Err(error) => {
                    tracing::warn!(source=*name,%error,"直接任务证据读取失败");
                    unavailable_sources.push((*name).to_owned());
                }
            }
        }
        rows.sort_by(|a,b| b.at.cmp(&a.at).then_with(||a.kind.cmp(&b.kind)).then_with(||a.id.cmp(&b.id)));
        let truncated = rows.len()>200;
        rows.truncate(200);
        let next = request.offset.saturating_add(limit);
        let next_offset = (next<rows.len()).then_some(next);
        let rows = rows.into_iter().skip(request.offset).take(limit).collect();
        let mut artifact_runs = if request.offset==0 {
            match review::candidates_for_task(&tx,root,task) {
                Ok(runs)=>runs,
                Err(error)=>{
                    tracing::warn!(%error,"直接任务测试记录读取失败");
                    unavailable_sources.push("测试执行记录".into());
                    Vec::new()
                }
            }
        } else { Vec::new() };
        let runs_truncated=artifact_runs.len()>20;
        artifact_runs.truncate(20);
        tx.commit()?;
        Ok(TaskEvidencePage{workspace_project_id:root.clone(),task_id:task.clone(),rows,next_offset,
            truncated,unavailable_sources,artifact_runs,runs_truncated})
    })?;
    // File inspection outside the database transaction; availability is metadata
    // presence, not an assertion of PASS. The existing detail read checks bytes.
    inspect(&mut page.rows)?;
    let mut inspection=review::Inspection::default();
    for run in &mut page.artifact_runs {
        match inspection.check(db,run) {
            review::Status::Verified=>{},
            review::Status::Pending=>run.verification_pending=true,
            review::Status::Unavailable(reason)=>run.unavailable_reason=Some(reason),
        }
    }
    // Scope can change while reading files. Fail closed on lost ownership; never
    // present a newly unrelated build/source as the task's verified result.
    db.with_read(|conn| {
        let tx=conn.unchecked_transaction()?;
        require_task(&tx,root,task)?;
        for row in &page.rows {
            if !owns_record(&tx,root,task,row)? {
                return Err(AppError::Conflict("任务证据归属已变化，请刷新".into()));
            }
        }
        for run in &page.artifact_runs {
            let current: bool=tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM dws_task_links d JOIN dev_projects r ON r.id=d.dev_project_id
                WHERE d.id=?1 AND d.project_id=?2 AND d.task_id=?3 AND d.dev_project_id=?4 AND d.build_id=?5)",
                params![run.artifact.choice.build_link_id,root,task,run.artifact.dev_project_id,run.artifact.build_id],|r|r.get(0))?;
            if !current { return Err(AppError::Conflict("任务构建归属已变化，请刷新".into())); }
        }
        tx.commit()?;
        Ok(())
    })?;
    Ok(page)
}

#[tauri::command]
pub async fn development_lifecycle_task_evidence<R:tauri::Runtime>(
    webview:tauri::Webview<R>,db:tauri::State<'_,std::sync::Arc<Db>>,request:TaskEvidenceRequest,
)->AppResult<TaskEvidencePage>{
    links::require_receipt_webview(&webview,"任务执行证据")?;
    let db=db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || read_task_evidence(&db,&request)).await
        .map_err(|error|AppError::Unavailable(format!("任务证据读取失败：{error}")))?
}

#[cfg(test)]
mod tests {
    use super::{build_status_label, source_rows, SOURCES};

    #[test]
    fn evidence_subject_kind_distinguishes_same_id_task_from_feature_and_issue() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("
            CREATE TABLE planning_feature_task_links(workspace_project_id TEXT, feature_id TEXT, task_id TEXT);
            CREATE TABLE tasks(id TEXT, title TEXT);
            CREATE TABLE planning_features(id TEXT, title TEXT);
            CREATE TABLE dev_acceptance_records(id TEXT, summary TEXT, subject_id TEXT, subject_kind TEXT, created_at TEXT, verdict TEXT);
            CREATE TABLE planning_projects(id TEXT, workspace_project_id TEXT);
            CREATE TABLE collab_issues(id TEXT, project_id TEXT, workspace_project_id TEXT, title TEXT);
            CREATE TABLE collab_issue_feature_links(workspace_project_id TEXT, feature_id TEXT, issue_id TEXT);
            CREATE TABLE collab_evidence(id TEXT, title TEXT, subject_id TEXT, subject_kind TEXT, created_at TEXT,
                path TEXT, project_id TEXT, workspace_project_id TEXT);
            INSERT INTO tasks VALUES ('same','Task');
            INSERT INTO planning_features VALUES ('same','Feature');
            INSERT INTO planning_feature_task_links VALUES ('root','same','same');
            INSERT INTO dev_acceptance_records VALUES ('a-task','Task acceptance','same','task','2026-12-01','pass');
            INSERT INTO dev_acceptance_records VALUES ('a-feature','Feature acceptance','same','planning_feature','2026-12-01','fail');
            INSERT INTO planning_projects VALUES ('plan','root');
            INSERT INTO collab_issues VALUES ('same','plan','root','Issue');
            INSERT INTO collab_issue_feature_links VALUES ('root','same','same');
            INSERT INTO collab_evidence VALUES ('e-task','Task evidence','same','task','2026-12-01','task.png','plan','root');
            INSERT INTO collab_evidence VALUES ('e-issue','Issue evidence','same','bug','2026-12-01','issue.png','plan','root');
        ").unwrap();
        let acceptance = source_rows(&conn, "root", "same", SOURCES[0].1).unwrap();
        assert_eq!(acceptance.len(), 2);
        assert!(acceptance.iter().any(|e| e.id == "a-task" && e.subject_kind == "task"));
        assert!(acceptance.iter().any(|e| e.id == "a-feature" && e.subject_kind == "planning_feature"));
        let collab = source_rows(&conn, "root", "same", SOURCES[2].1).unwrap();
        assert_eq!(collab.len(), 2);
        assert!(collab.iter().any(|e| e.id == "e-task" && e.subject_kind == "task"));
        assert!(collab.iter().any(|e| e.id == "e-issue" && e.subject_kind == "bug"));
    }

    #[test]
    fn direct_task_records_require_formal_root_and_exact_subject_without_feature() {
        use super::{read_task_evidence, TaskEvidenceRequest};
        let db=crate::db::Db::open_in_memory().unwrap();
        db.with_transaction(|c|{
            c.execute_batch("
              INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES
                ('r49-root','Root','development','active','t','t'),('r49-other','Other','development','active','t','t');
              INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at) VALUES
                ('r49-plan','Plan','r49-root',1,0,'t','t'),('r49-foreign','Foreign','r49-other',1,0,'t','t');
              INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES
                ('r49-task','Repair','pending','t','t'),('r49-unowned','Unowned','pending','t','t');
              INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES('r49-root','r49-task','t');
              INSERT INTO dev_acceptance_records(id,subject_kind,subject_id,verdict,summary,created_at) VALUES
                ('a','task','r49-task','fail','Actual failed','2026-12-04'),('wrong-kind','planning_feature','r49-task','pass','Feature','2026-12-05');
              INSERT INTO dev_handoff_packs(id,task_id,title,version,content_md,created_at)
                VALUES('h','r49-task','Pack',1,'original','2026-12-03'),('other-h','r49-unowned','Wrong',1,'private','2026-12-05');
              INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,created_at) VALUES
                ('e','r49-plan','r49-root','task','r49-task','log','Task evidence','fixture-no-file','sha',1,'text/plain','2026-12-02'),
                ('wrong-e','r49-plan','r49-root','bug','r49-task','log','Wrong subject','fixture-no-file','sha',1,'text/plain','2026-12-05'),
                ('foreign-e','r49-foreign','r49-other','task','r49-task','log','Foreign','fixture-no-file','sha',1,'text/plain','2026-12-05');
              INSERT INTO dws_task_links(id,project_id,task_id,build_id,created_at,updated_at) VALUES
                ('b','r49-root','r49-task','same-build','t','2026-12-01'),('wrong-b','r49-other','r49-task','same-build','t','2026-12-05');
            ")?;
            Ok(())
        }).unwrap();
        let request=|offset,limit|TaskEvidenceRequest{workspace_project_id:"r49-root".into(),task_id:"r49-task".into(),offset,limit:Some(limit)};
        let first=read_task_evidence(&db,&request(0,2)).unwrap();
        assert_eq!(first.rows.iter().map(|r|r.id.as_str()).collect::<Vec<_>>(),vec!["a","h"]);
        assert_eq!(first.next_offset,Some(2));
        assert!(!first.truncated && first.unavailable_sources.is_empty());
        assert!(first.artifact_runs.is_empty());
        let second=read_task_evidence(&db,&request(2,2)).unwrap();
        assert_eq!(second.rows.iter().map(|r|r.id.as_str()).collect::<Vec<_>>(),vec!["e","b"]);
        assert!(second.rows.iter().all(|r|r.subject_kind=="task" && r.subject_id=="r49-task"&&!r.available));
        assert!(second.rows[1].detail.contains("不推测默认仓库"));
        assert_eq!(second.next_offset,None);
        let mut outside=request(0,20);outside.workspace_project_id="r49-other".into();
        assert!(read_task_evidence(&db,&outside).is_err());
        let mut weak=request(0,20);weak.task_id="r49-unowned".into();
        assert!(read_task_evidence(&db,&weak).is_err());
        assert!(read_task_evidence(&db,&request(200,20)).is_err());
        assert!(read_task_evidence(&db,&request(0,51)).is_err());
    }

    #[test]
    fn direct_task_artifact_runs_bind_exact_link_and_recheck_unavailable_bytes() {
        use super::{read_task_evidence, TaskEvidenceRequest};
        let db=crate::db::Db::open_in_memory().unwrap();
        let actor=crate::collab::actor::Actor::ui();
        db.with_transaction(|c|{
            c.execute_batch("
              INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES
                ('r49-root','Root','development','active','t','t');
              INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES
                ('task','Repair','pending','t','t'),('another','Other','pending','t','t');
              INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES
                ('r49-root','task','t'),('r49-root','another','t');
              INSERT INTO dev_projects(id,name,root_path,created_at,updated_at) VALUES
                ('repo-a','A','fixture-r49-not-a-repository','t','t'),('repo-b','B','fixture-r49-not-a-repository-b','t','t');
              INSERT INTO dws_task_links(id,project_id,task_id,dev_project_id,build_id,created_at,updated_at) VALUES
                ('direct-a','r49-root','task','repo-a','same-build','t','t'),
                ('foreign-b','r49-root','another','repo-b','same-build','t','t'),
                ('unbound','r49-root','task',NULL,'same-build','t','t');
            ")?;
            for (id,repo) in [("run-a","repo-a"),("run-b","repo-b")] {
                let run=serde_json::json!({
                    "operationId":id,"receivedAt":"t","targetBinding":"operator_declared","provenance":"operator_imported_report",
                    "snapshot":{"target":{"workspaceProjectId":"r49-root","devProjectId":repo,"buildId":"same-build","ledgerDigest":"fixture","artifactName":"test.exe"},
                        "current":{"commit":"fixture","artifact":{"name":"test.exe","bytes":1,"sha256":"fixture"}},
                        "report":{"sourceName":"vitest","reportFile":"result.json","command":"vitest run","exitCode":0,"channel":"local",
                          "observedAt":"t","manifestSha256":"fixture","reportSha256":"fixture","passed":1,"failed":0,"skipped":0,
                          "total":1,"verdict":"pass","assertions":[{"name":"fixture","status":"passed"}]}}
                });
                crate::development_lifecycle::links::record_operation(c,&actor,"r49-root",id,"artifact_test_import","fixture",&run)?;
            }
            Ok(())
        }).unwrap();
        let page=read_task_evidence(&db,&TaskEvidenceRequest{workspace_project_id:"r49-root".into(),task_id:"task".into(),offset:0,limit:Some(20)}).unwrap();
        assert_eq!(page.artifact_runs.len(),1);
        let run=&page.artifact_runs[0];
        assert_eq!(run.artifact.choice.build_link_id,"direct-a");
        assert_eq!(run.artifact.choice.run_id,"run-a");
        assert_eq!(run.artifact.dev_project_id,"repo-a");
        // Saved verdict is historical, but no file verification succeeds in this fixture.
        assert!(run.unavailable_reason.is_some() || run.verification_pending);
        assert!(page.rows.iter().all(|r|!r.available));
        assert!(page.unavailable_sources.is_empty());
    }

    #[test]
    fn build_evidence_checks_exit_code_without_promoting_unknown_states() {
        let cases = [
            (Some("succeeded"), Some(0), "构建成功"),
            (Some("succeeded"), Some(1), "构建状态与退出码不一致"),
            (
                Some("succeeded"),
                None,
                "台账标记成功，但未记录退出码，证据不足",
            ),
            (Some("failed"), Some(0), "构建状态与退出码不一致"),
            (Some("failed"), Some(1), "构建失败"),
            (Some("failed"), None, "构建失败"),
            (Some("running"), Some(0), "构建中"),
            (Some("interrupted"), Some(0), "构建已中断"),
            (None, Some(0), "构建状态未知"),
        ];
        for (status, exit_code, expected) in cases {
            assert_eq!(build_status_label(status, exit_code), expected);
        }
    }
}
