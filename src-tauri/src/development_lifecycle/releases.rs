pub(super) mod artifacts;
pub mod local;
pub mod monitor;
use super::{
    links,
    release_manifest::{self, ItemRef, ManifestItem, Trace},
};
use crate::{
    collab::{
        actor::{conceal_object_existence, Actor},
        model::IssueInput,
        service::Core,
        util::{new_id, now_iso, validate_text},
    },
    commands::development_workspace::ensure_development_project,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    pub version: String,
    pub target_date: Option<String>,
    pub notes: String,
    pub known_issues: String,
    pub items: Vec<ItemRef>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub release_id: String,
    pub expected_revision: i64,
    pub target: String,
    pub method: String,
    pub evidence: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<artifacts::Approval>,
}
#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ReleaseAction {
    Create {
        operation_id: String,
        #[serde(flatten)]
        draft: Draft,
    },
    Edit {
        operation_id: String,
        release_id: String,
        expected_revision: i64,
        #[serde(flatten)]
        draft: Draft,
    },
    Publish {
        operation_id: String,
        #[serde(flatten)]
        event: Transition,
    },
    Withdraw {
        operation_id: String,
        #[serde(flatten)]
        event: Transition,
    },
    Feedback {
        operation_id: String,
        release_id: String,
        expected_revision: i64,
        planning_project_id: String,
        problem: String,
        cause: String,
        action: String,
        issue_kind: String,
    },
}
#[derive(Serialize)]
pub struct Event {
    pub kind: String,
    pub target: String,
    pub method: String,
    pub evidence: String,
    pub actor: String,
    pub at: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Retro {
    pub problem: String,
    pub cause: String,
    pub action: String,
    pub issue_id: Option<String>,
    pub planning_project_id: Option<String>,
    pub at: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub locally_managed: bool,
    pub id: String,
    pub version: String,
    pub target_date: Option<String>,
    pub notes: String,
    pub known_issues: String,
    pub revision: i64,
    pub status: String,
    pub items: Vec<ManifestItem>,
    pub events: Vec<Event>,
    pub retros: Vec<Retro>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Releases {
    pub releases: Vec<Release>,
    pub deliverables: Vec<Trace>,
    pub builds: Vec<Trace>,
    pub truncated: bool,
    pub next_before_id: Option<String>,
    pub read_only: bool,
}

pub fn read(db: &Db, root: &str) -> AppResult<Releases> {
    read_page(db, root, None, None)
}

pub fn read_page(
    db: &Db,
    root: &str,
    release_id: Option<&str>,
    before_id: Option<&str>,
) -> AppResult<Releases> {
    db.with_read(|conn| read_transaction(conn, root, release_id, before_id))
}

fn read_transaction(
    conn: &rusqlite::Connection,
    root: &str,
    release_id: Option<&str>,
    before_id: Option<&str>,
) -> AppResult<Releases> {
    let tx = conn.unchecked_transaction()?;

    let (_, status) = ensure_development_project(&tx, root, false)?;
    let (deliverables, td) = release_manifest::candidates(&tx, root, "deliverable")?;
    let (builds, tb) = release_manifest::candidates(&tx, root, "build")?;
    let mut stmt = tx.prepare(
        "SELECT id,version,target_date,notes,known_issues,revision,status,items_json
        FROM development_releases WHERE workspace_project_id=?1 AND (?2 IS NULL OR id=?2)
        AND (?3 IS NULL OR (created_at,rowid)<(SELECT created_at,rowid FROM development_releases
             WHERE workspace_project_id=?1 AND id=?3))
        ORDER BY created_at DESC,rowid DESC LIMIT 21",
    )?;
    let mut event_stmt=tx.prepare("SELECT kind,target,method,evidence,actor,created_at FROM development_release_events WHERE release_id=?1 ORDER BY created_at DESC,rowid DESC LIMIT 101")?;
    let mut retro_stmt=tx.prepare("SELECT problem,cause,action,issue_id,planning_project_id,created_at FROM development_release_retros WHERE release_id=?1 ORDER BY created_at DESC,rowid DESC LIMIT 101")?;
    let mut releases = Vec::new();
    let mut truncated = td || tb;
    let mut next_before_id = None;
    let mut rows = stmt.query(params![root, release_id, before_id])?;
    while let Some(r) = rows.next()? {
        if releases.len() == 20 {
            truncated = true;
            next_before_id = releases.last().map(|r: &Release| r.id.clone());
            break;
        }
        let id: String = r.get(0)?;
        let mut events = event_stmt
            .query_map([&id], |r| {
                Ok(Event {
                    kind: r.get(0)?,
                    target: r.get(1)?,
                    method: r.get(2)?,
                    evidence: r.get(3)?,
                    actor: r.get(4)?,
                    at: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut retros = retro_stmt
            .query_map([&id], |r| {
                Ok(Retro {
                    problem: r.get(0)?,
                    cause: r.get(1)?,
                    action: r.get(2)?,
                    issue_id: r.get(3)?,
                    planning_project_id: r.get(4)?,
                    at: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        truncated |= events.len() > 100 || retros.len() > 100;
        events.truncate(100);
        retros.truncate(100);
        releases.push(Release {
            locally_managed: local::managed(&tx, root, &id)?,
            id,
            version: r.get(1)?,
            target_date: r.get(2)?,
            notes: r.get(3)?,
            known_issues: r.get(4)?,
            revision: r.get(5)?,
            status: r.get(6)?,
            items: serde_json::from_str(&r.get::<_, String>(7)?)?,
            events,
            retros,
        });
    }
    drop(rows);
    drop(stmt);
    drop(event_stmt);
    drop(retro_stmt);
    tx.commit()?;
    Ok(Releases {
        releases,
        deliverables,
        builds,
        truncated,
        next_before_id,
        read_only: status != "active",
    })
}

/// Bounded Agent view excludes draft prose, evidence paths and internal manifests.
pub(super) fn agent_summary(conn: &Connection, root: &str) -> AppResult<serde_json::Value> {
    let mut stmt = conn.prepare(
        "SELECT id,version,status,revision,target_date FROM development_releases
         WHERE workspace_project_id=?1 ORDER BY created_at DESC,rowid DESC LIMIT 21",
    )?;
    let mut rows = stmt.query([root])?;
    let mut releases = Vec::new();
    let mut truncated = false;
    while let Some(row) = rows.next()? {
        if releases.len() == 20 { truncated = true; break; }
        let id: String = row.get(0)?;
        let (events, events_truncated) = super::agent_projection::release_events(conn, root, &id)?;
        releases.push(serde_json::json!({
            "id":id, "version":row.get::<_,String>(1)?, "status":row.get::<_,String>(2)?,
            "revision":row.get::<_,i64>(3)?, "targetDate":row.get::<_,Option<String>>(4)?,
            "events":events, "eventsTruncated":events_truncated
        }));
    }
    Ok(serde_json::json!({"releases":releases, "truncated":truncated}))
}

fn check(conn: &Connection, root: &str, id: &str, expected: i64) -> AppResult<String> {
    let row:Option<(String,i64)>=conn.query_row("SELECT status,revision FROM development_releases WHERE workspace_project_id=?1 AND id=?2",params![root,id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let (status, revision) = row.ok_or_else(|| AppError::NotFound("未找到本项目的版本".into()))?;
    if revision != expected {
        return Err(AppError::Conflict("版本记录已更新，请刷新".into()));
    }
    Ok(status)
}

fn save_draft(
    conn: &Connection,
    root: &str,
    draft: &Draft,
    id: &str,
    edit: bool,
    prepared: &artifacts::Prepared,
) -> AppResult<()> {
    let version = validate_text(&draft.version, "版本号", 100, true)?;
    let notes = validate_text(&draft.notes, "变更说明", 16000, true)?;
    let known = validate_text(&draft.known_issues, "已知问题", 16000, false)?;
    if let Some(date) = &draft.target_date {
        chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| AppError::Validation("目标日期无效".into()))?;
    }
    let clash:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM development_releases WHERE workspace_project_id=?1 AND version=?2 AND id<>?3)",params![root,version,id],|r|r.get(0))?;
    if clash {
        return Err(AppError::Conflict("此项目已登记相同版本号".into()));
    }
    let manifest = release_manifest::snapshot(conn, root, &draft.items)?;
    prepared.confirm(&manifest)?;
    let items = serde_json::to_string(&manifest)?;
    if items.len() > 2_000_000 {
        return Err(AppError::Validation("版本清单超过可保存的大小".into()));
    }
    if edit {
        conn.execute("UPDATE development_releases SET version=?3,target_date=?4,notes=?5,known_issues=?6,items_json=?7,revision=revision+1 WHERE id=?1 AND workspace_project_id=?2",
          params![id,root,version,draft.target_date,notes,known,items])?;
    } else {
        conn.execute("INSERT INTO development_releases(id,workspace_project_id,version,target_date,notes,known_issues,items_json,actor,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
          params![id,root,version,draft.target_date,notes,known,items,Actor::ui().id,now_iso()])?;
    }
    Ok(())
}

pub fn write(db: &Db, root: &str, action: &ReleaseAction) -> AppResult<String> {
    let actor = Actor::ui();
    let digest = links::request_digest(action)?;
    let op = match action {
        ReleaseAction::Create { operation_id, .. }
        | ReleaseAction::Edit { operation_id, .. }
        | ReleaseAction::Publish { operation_id, .. }
        | ReleaseAction::Withdraw { operation_id, .. }
        | ReleaseAction::Feedback { operation_id, .. } => {
            validate_text(operation_id, "操作标识", 180, true)?
        }
    };
    let prepared = artifacts::preflight(db, root, action, &op, &digest)?;
    if let Some(id) = prepared.replay {
        return Ok(id);
    }
    db.with_transaction(|conn| {
        write_transaction(conn, root, action, &actor, &op, &digest, &prepared, false)
    })
}

fn write_transaction(
    conn: &Connection,
    root: &str,
    action: &ReleaseAction,
    actor: &Actor,
    op: &str,
    digest: &str,
    prepared: &artifacts::Prepared,
    local_delivery: bool,
) -> AppResult<String> {
    ensure_development_project(conn, root, true)?;
    if let Some(id) = links::operation_replay(conn, &actor, root, &op, "release", &digest)? {
        return Ok(id);
    }
    let id = match action {
        ReleaseAction::Create { draft, .. } => {
            let id = new_id("release");
            save_draft(conn, root, draft, &id, false, prepared)?;
            id
        }
        ReleaseAction::Edit {
            release_id,
            expected_revision,
            draft,
            ..
        } => {
            if check(conn, root, release_id, *expected_revision)? != "draft" {
                return Err(AppError::Conflict("仅草稿清单可以编辑".into()));
            }
            save_draft(conn, root, draft, release_id, true, prepared)?;
            release_id.clone()
        }
        ReleaseAction::Publish { event, .. } | ReleaseAction::Withdraw { event, .. } => {
            let publish = matches!(action, ReleaseAction::Publish { .. });
            let (from, to, kind) = if publish {
                ("draft", "published", "publish")
            } else {
                ("published", "withdrawn", "withdraw")
            };
            if check(conn, root, &event.release_id, event.expected_revision)? != from {
                return Err(AppError::Conflict("当前版本状态不能执行该操作".into()));
            }
            if publish {
                let saved: String = conn.query_row(
                    "SELECT items_json FROM development_releases WHERE id=?1",
                    [&event.release_id],
                    |r| r.get(0),
                )?;
                let manifest: Vec<ManifestItem> = serde_json::from_str(&saved)?;
                prepared.confirm(&manifest)?;
                for item in manifest.iter().filter(|item| item.kind == "feature") {
                    super::completion::check_release(conn, root, &item.id, prepared.completed_check(&item.id))?;
                }
                let refs = manifest
                    .into_iter()
                    .map(|item| ItemRef {
                        kind: item.kind,
                        id: item.id,
                        review_id: item.review.map(|r| r.review_id),
                    })
                    .collect::<Vec<_>>();
                if serde_json::to_string(&release_manifest::snapshot(conn, root, &refs)?)? != saved
                {
                    return Err(AppError::Conflict(
                        "清单对象或验收依据已更新，请核对并保存草稿后登记发布".into(),
                    ));
                }
            } else if !local_delivery && local::managed(conn, root, &event.release_id)? {
                return Err(AppError::Conflict("该版本已发布到本机，请从本机交付区回滚当前版本".into()));
            } else if event.approval.is_some() {
                return Err(AppError::Validation("撤回登记不接受发布授权".into()));
            }
            let target = validate_text(&event.target, "实际目标", 500, true)?;
            let method = validate_text(&event.method, "发布或撤回方式", 500, true)?;
            let evidence = validate_text(&event.evidence, "此版本的操作证据", 6000, true)?;
            let event_id = new_id("release_event");
            conn.execute("INSERT INTO development_release_events(id,release_id,kind,target,method,evidence,actor,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                    params![event_id,event.release_id,kind,target,method,evidence,actor.id,now_iso()])?;
            if let Some(approval) = &event.approval {
                crate::project_hub::service::append_project_event(
                    conn,
                    root,
                    "development_release_artifacts_confirmed",
                    "已核对交付文件并登记发布",
                    serde_json::json!({"releaseId":event.release_id,"revision":event.expected_revision,
                        "files":approval.files,"operationId":op,"eventId":event_id}),
                )?;
            }
            conn.execute(
                "UPDATE development_releases SET status=?1,revision=revision+1 WHERE id=?2",
                params![to, event.release_id],
            )?;
            event.release_id.clone()
        }
        ReleaseAction::Feedback {
            release_id,
            expected_revision,
            planning_project_id,
            problem,
            cause,
            action,
            issue_kind,
            ..
        } => {
            if check(conn, root, release_id, *expected_revision)? == "draft" {
                return Err(AppError::Conflict("请先登记该版本的发布事实".into()));
            }
            let writable:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM planning_projects WHERE id=?1 AND workspace_project_id=?2 AND archived=0)",params![planning_project_id,root],|r|r.get(0))?;
            if !writable {
                return Err(AppError::Forbidden("请选择本项目内可写的反馈计划".into()));
            }
            let problem = validate_text(problem, "问题", 240, true)?;
            let cause = validate_text(cause, "原因", 3000, true)?;
            let action = validate_text(action, "改进行动", 3000, true)?;
            if !matches!(issue_kind.as_str(), "bug" | "improvement") {
                return Err(AppError::Validation("不支持的回流类型".into()));
            }
            let issue = Core::new(conn)
                .create_issue(
                    &actor,
                    planning_project_id,
                    &IssueInput {
                        kind: issue_kind.clone(),
                        title: problem.clone(),
                        description: format!("{cause}\n\n{action}"),
                        ..Default::default()
                    },
                )?
                .issue;
            conn.execute("INSERT INTO development_release_retros(id,release_id,problem,cause,action,issue_id,planning_project_id,actor,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![new_id("retro"),release_id,problem,cause,action,issue.id,planning_project_id,actor.id,now_iso()])?;
            conn.execute(
                "UPDATE development_releases SET revision=revision+1 WHERE id=?1",
                [release_id],
            )?;
            issue.id
        }
    };
    links::record_operation(conn, &actor, root, &op, "release", &digest, &id)?;
    Ok(id)
}

/// The exact original *feedback* request, not a general operation query.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseFeedbackOriginal {
    kind: FeedbackReceiptKind,
    operation_id: String,
    release_id: String,
    expected_revision: i64,
    planning_project_id: String,
    problem: String,
    cause: String,
    action: String,
    issue_kind: String,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum FeedbackReceiptKind {
    Feedback,
}
impl ReleaseFeedbackOriginal {
    fn action(&self) -> ReleaseAction {
        // Reconstruct the original writing enum unchanged, so its existing
        // serialized request digest remains compatible with historical rows.
        match self.kind {
            FeedbackReceiptKind::Feedback => ReleaseAction::Feedback {
                operation_id: self.operation_id.clone(),
                release_id: self.release_id.clone(),
                expected_revision: self.expected_revision,
                planning_project_id: self.planning_project_id.clone(),
                problem: self.problem.clone(),
                cause: self.cause.clone(),
                action: self.action.clone(),
                issue_kind: self.issue_kind.clone(),
            },
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalReleaseFeedbackReceipt {
    pub issue_id: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ReleaseFeedbackReceipt {
    NotObserved,
    Committed {
        historical_receipt: HistoricalReleaseFeedbackReceipt,
    },
}

/// Read only the receipt of the original request. A missing row is an
/// observation, never a promise that the original write cannot still commit.
/// Archived projects remain readable, and a historical issue ID is not a
/// guarantee that the live issue still exists.
pub fn read_feedback_receipt(
    db: &Db,
    actor: &Actor,
    root: &str,
    original: &ReleaseFeedbackOriginal,
) -> AppResult<ReleaseFeedbackReceipt> {
    conceal_object_existence(actor, db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        links::guard::root(&tx, actor, root, false)?;
        let action = original.action();
        let digest = links::request_digest(&action)?;
        let op = validate_text(&original.operation_id, "操作标识", 180, true)?;
        let observed = links::operation_replay::<String>(&tx, actor, root, &op, "release", &digest)?;
        let receipt = match observed {
            None => ReleaseFeedbackReceipt::NotObserved,
            Some(issue_id) if !issue_id.trim().is_empty() => ReleaseFeedbackReceipt::Committed {
                historical_receipt: HistoricalReleaseFeedbackReceipt { issue_id },
            },
            Some(_) => return Err(AppError::Conflict("复盘反馈历史回执缺少有效标识，请停止并核对".into())),
        };
        tx.commit()?;
        Ok(receipt)
    }))
}

#[tauri::command]
pub fn development_lifecycle_release_feedback_receipt<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    original: ReleaseFeedbackOriginal,
) -> AppResult<ReleaseFeedbackReceipt> {
    links::require_receipt_webview(&webview, "复盘反馈")?;
    read_feedback_receipt(&db, &Actor::ui(), &workspace_project_id, &original)
}

#[tauri::command]
pub fn development_lifecycle_releases(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    release_id: Option<String>,
    before_id: Option<String>,
) -> AppResult<Releases> {
    read_page(
        &db,
        &workspace_project_id,
        release_id.as_deref(),
        before_id.as_deref(),
    )
}
#[tauri::command]
pub async fn development_lifecycle_write_release<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    action: ReleaseAction,
) -> AppResult<String> {
    super::artifact_tests::desktop(window, db, move |db| {
        write(db, &workspace_project_id, &action)
    })
    .await
}
