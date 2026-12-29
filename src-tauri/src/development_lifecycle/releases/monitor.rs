//! 版本健康检查。网络请求在事务外执行，回写时重新核对版本、故障和 Bug 修订。
use super::*;
use crate::collab::model::EvidenceInput;
use reqwest::{blocking::Client, Url};
use std::{collections::HashMap, io::Read, path::Path, time::Duration};
use tauri::Manager;

const LOG: &str = "release_monitor";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Incident {
    pub failure: String,
    pub endpoint: String,
    pub issue_id: Option<String>,
    pub plan_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub release_id: String,
    pub sequence: i64,
    pub at: String,
    pub action: String,
    pub detail: String,
    pub healthy: Option<bool>,
    pub incident: Option<Incident>,
    pub evidence_id: Option<String>,
    pub tested_revision: Option<i64>,
    pub tested_release: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub history: Vec<Entry>,
    pub endpoint: Option<String>,
    pub config: String,
    pub revision: i64,
    pub issue_revision: Option<i64>,
    pub issue_status: Option<String>,
    pub fixes: Vec<(String, String)>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub operation_id: String,
    pub release_id: String,
    pub revision: i64,
    pub sequence: i64,
    pub issue_revision: Option<i64>,
    pub endpoint: String,
    pub action: String,
    pub plan_id: Option<String>,
    pub note: Option<String>,
    pub target_id: Option<String>,
}

fn stale() -> AppError {
    AppError::Conflict("版本、监控配置或故障状态已变化，请重新读取".into())
}

fn endpoint(file: &Path, root: &str) -> Option<Url> {
    let map: HashMap<String, String> = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let url = Url::parse(map.get(root)?).ok()?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
    if !(url.scheme() == "https" || (url.scheme() == "http" && local))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.query().is_some()
    {
        return None;
    }
    Some(url)
}

fn probe(url: Url, version: &str) -> (bool, String) {
    let response = Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .and_then(|c| c.get(url).header("Cache-Control", "no-cache").send());
    let response = match response {
        Ok(r) => r,
        Err(e) if e.is_timeout() => return (false, "健康检查超时".into()),
        Err(_) => return (false, "健康检查连接失败".into()),
    };
    if response.status() != reqwest::StatusCode::OK {
        return (false, format!("HTTP {}", response.status().as_u16()));
    }
    let mut bytes = vec![];
    if response.take(65537).read_to_end(&mut bytes).is_err() || bytes.len() > 65536 {
        return (false, "响应不完整或超过 64 KiB".into());
    }
    let Ok(body) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return (false, "响应不是有效 JSON".into());
    };
    if body["version"].as_str() != Some(version) {
        return (false, format!("服务版本与预期 {version} 不符"));
    }
    if body["status"] != "ok" {
        return (false, "服务未报告正常状态".into());
    }
    (true, format!("HTTP 200 · 版本 {version} · 服务正常"))
}

fn history(c: &Connection, root: &str, id: &str) -> AppResult<Vec<Entry>> {
    let mut stmt = c.prepare(
        "SELECT result_json FROM development_lifecycle_operations
        WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.releaseId')=?3
        ORDER BY json_extract(result_json,'$.sequence') DESC LIMIT 20",
    )?;
    let mut rows = stmt.query(params![root, LOG, id])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(serde_json::from_str(&row.get::<_, String>(0)?)?)
    }
    Ok(out)
}

fn bug(
    c: &Connection,
    root: &str,
    incident: Option<&Incident>,
    write: bool,
) -> AppResult<Option<(String, i64)>> {
    let Some(i) = incident.filter(|i| i.issue_id.is_some()) else {
        return Ok(None);
    };
    let row=c.query_row("SELECT i.status,i.revision FROM collab_issues i JOIN planning_projects p ON i.project_id=p.id
        WHERE i.id=?1 AND i.kind='bug' AND p.id=?2 AND p.workspace_project_id=?3
        AND (i.workspace_project_id='' OR i.workspace_project_id=?3) AND (?4=0 OR p.archived=0)",
        params![i.issue_id,i.plan_id,root,write],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if write && row.is_none() {
        return Err(stale());
    }
    Ok(row)
}

pub fn read(db: &Db, root: &str, id: &str, file: &Path) -> AppResult<View> {
    let url = endpoint(file, root).map(String::from);
    db.with_read(|c|{
        let tx=c.unchecked_transaction()?;
        ensure_development_project(&tx,root,false)?;
        let revision=tx.query_row("SELECT revision FROM development_releases WHERE workspace_project_id=?1 AND id=?2 AND status<>'draft'",params![root,id],|r|r.get(0)).optional()?.ok_or_else(stale)?;
        let history=history(&tx,root,id)?;
        let issue=bug(&tx,root,history.first().and_then(|e|e.incident.as_ref()),false)?;
        let mut stmt=tx.prepare("SELECT id,version FROM development_releases WHERE workspace_project_id=?1 AND status='published' ORDER BY (id=?2) DESC,rowid DESC LIMIT 100")?;
        let fixes=stmt.query_map(params![root,id],|r|Ok((r.get(0)?,r.get(1)?)))?.collect::<Result<Vec<_>,_>>()?;
        Ok(View{history,endpoint:url,config:file.display().to_string(),revision,issue_revision:issue.as_ref().map(|v|v.1),issue_status:issue.map(|v|v.0),fixes})
    })
}

fn published(c: &Connection, root: &str, id: &str) -> AppResult<String> {
    c.query_row("SELECT version FROM development_releases WHERE workspace_project_id=?1 AND id=?2 AND status='published'",params![root,id],|r|r.get(0)).optional()?.ok_or_else(stale)
}

fn validate(c: &Connection, root: &str, r: &Request) -> AppResult<(Option<Entry>, Option<String>)> {
    if check(c, root, &r.release_id, r.revision)? == "draft" {
        return Err(stale());
    }
    let last = history(c, root, &r.release_id)?.into_iter().next();
    let incident = last.as_ref().and_then(|e| e.incident.as_ref());
    let issue = bug(c, root, incident, true)?;
    if last.as_ref().map_or(0, |e| e.sequence) != r.sequence
        || issue.as_ref().map(|v| v.1) != r.issue_revision
        || incident.is_some_and(|i| i.endpoint != r.endpoint)
    {
        return Err(stale());
    }
    Ok((last, issue.map(|v| v.0)))
}

pub fn execute(db: &Db, root: &str, file: &Path, r: Request) -> AppResult<Entry> {
    let actor = Actor::ui();
    let digest = links::request_digest(&r)?;
    let replay = |c: &Connection| {
        ensure_development_project(c, root, true)?;
        links::operation_replay::<Entry>(c, &actor, root, &r.operation_id, LOG, &digest)
    };
    if let Some(saved) = db.with_read(replay)? {
        return Ok(saved);
    }
    let url = endpoint(file, root)
        .filter(|u| u.as_str() == r.endpoint)
        .ok_or_else(stale)?;
    let retest = r.action == "retest";
    let target = if retest {
        r.target_id.as_deref().ok_or_else(stale)?
    } else {
        &r.release_id
    };
    let outcome = if retest || r.action == "check" {
        let version = db.with_read(|c| {
            let (_, status) = validate(c, root, &r)?;
            if retest && !matches!(status.as_deref(), Some("resolved" | "verified" | "closed")) {
                return Err(stale());
            }
            published(c, root, target)
        })?;
        Some(probe(url, &version))
    } else {
        None
    };
    if endpoint(file, root).as_ref().map(Url::as_str) != Some(r.endpoint.as_str()) {
        return Err(stale());
    }
    db.with_transaction(|c| {
        if let Some(saved) = replay(c)? {
            return Ok(saved);
        }
        let (last, status) = validate(c, root, &r)?;
        let mut entry = Entry {
            release_id: r.release_id.clone(),
            sequence: r.sequence + 1,
            at: now_iso(),
            action: r.action.clone(),
            detail: String::new(),
            healthy: None,
            incident: last.as_ref().and_then(|e| e.incident.clone()),
            evidence_id: None,
            tested_revision: None,
            tested_release: None,
        };
        let core = Core::new(c);
        if let Some((healthy, detail)) = outcome {
            let version = published(c, root, target)?;
            entry.detail = format!("版本 {version} · {detail}");
            entry.healthy = Some(healthy);
            if !healthy && entry.incident.is_none() {
                entry.incident = Some(Incident {
                    failure: format!("{} · {}", entry.at, entry.detail),
                    endpoint: r.endpoint.clone(),
                    issue_id: None,
                    plan_id: None,
                });
            }
            if retest {
                let incident = entry.incident.as_ref().ok_or_else(stale)?;
                let id = incident.issue_id.as_deref().ok_or_else(stale)?;
                let rev = r.issue_revision.ok_or_else(stale)?;
                let evidence = core.attach_evidence_text(
                    &actor,
                    incident.plan_id.as_deref().ok_or_else(stale)?,
                    &EvidenceInput {
                        subject_kind: "issue".into(),
                        subject_id: id.into(),
                        kind: "log".into(),
                        title: "上线故障复测".into(),
                        text: Some(format!(
                            "{} · {} · {} · {}",
                            entry.at, r.endpoint, target, entry.detail
                        )),
                        path: None,
                        mime: None,
                        meta: None,
                    },
                )?;
                entry.evidence_id = Some(evidence.id);
                entry.tested_release = Some(target.into());
                entry.tested_revision = Some(rev);
                if !healthy {
                    core.reopen_issue(&actor, id, rev, &entry.detail)?;
                }
            }
        } else {
            let incident = entry.incident.as_mut().ok_or_else(stale)?;
            let note = || validate_text(r.note.as_deref().unwrap_or(""), "处理说明", 2000, true);
            match r.action.as_str() {
                "file" if incident.issue_id.is_none() => {
                    let plan = r.plan_id.clone().ok_or_else(stale)?;
                    let op = new_id("monitor_bug");
                    let feedback = ReleaseAction::Feedback {
                        operation_id: op.clone(),
                        release_id: r.release_id.clone(),
                        expected_revision: r.revision,
                        planning_project_id: plan.clone(),
                        problem: "上线健康检查异常".into(),
                        cause: format!("{}\n{}", incident.failure, r.endpoint),
                        action: "排查故障，记录修复说明并重新检查线上版本".into(),
                        issue_kind: "bug".into(),
                    };
                    let id = write_transaction(
                        c,
                        root,
                        &feedback,
                        &actor,
                        &op,
                        &links::request_digest(&feedback)?,
                        &Default::default(),
                        false,
                    )?;
                    entry.detail = format!("已创建 Bug · {id}");
                    incident.issue_id = Some(id);
                    incident.plan_id = Some(plan);
                }
                "resolve"
                    if matches!(status.as_deref(), Some("open" | "triaged" | "in_progress")) =>
                {
                    entry.detail = note()?;
                    core.resolve_bug(
                        &actor,
                        incident.issue_id.as_deref().ok_or_else(stale)?,
                        r.issue_revision.ok_or_else(stale)?,
                        &entry.detail,
                    )?;
                }
                "close" => {
                    let previous = last.as_ref().ok_or_else(stale)?;
                    if previous.action != "retest"
                        || previous.healthy != Some(true)
                        || previous.tested_revision != r.issue_revision
                    {
                        return Err(stale());
                    }
                    published(
                        c,
                        root,
                        previous.tested_release.as_deref().ok_or_else(stale)?,
                    )?;
                    let id = incident.issue_id.as_deref().ok_or_else(stale)?;
                    let rev = r.issue_revision.ok_or_else(stale)?;
                    entry.detail = note()?;
                    if status.as_deref() != Some("closed") {
                        let verified = core.verify_bug(
                            &actor,
                            id,
                            rev,
                            previous.evidence_id.as_deref().ok_or_else(stale)?,
                        )?;
                        core.close_issue(&actor, id, verified.revision, &entry.detail)?;
                    }
                    entry.incident = None;
                }
                _ => return Err(stale()),
            }
        }
        links::record_operation(c, &actor, root, &r.operation_id, LOG, &digest, &entry)?;
        Ok(entry)
    })
}

#[tauri::command]
pub async fn development_release_monitor<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    release_id: String,
) -> AppResult<View> {
    let file = window
        .path()
        .app_local_data_dir()
        .map_err(|_| stale())?
        .join("development-health.json");
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        read(db, &workspace_project_id, &release_id, &file)
    })
    .await
}
#[tauri::command]
pub async fn development_monitor_action<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    request: Request,
) -> AppResult<Entry> {
    let file = window
        .path()
        .app_local_data_dir()
        .map_err(|_| stale())?
        .join("development-health.json");
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        execute(db, &workspace_project_id, &file, request)
    })
    .await
}
