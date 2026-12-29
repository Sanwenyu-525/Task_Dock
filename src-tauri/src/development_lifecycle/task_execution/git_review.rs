//! An operator can attest to the scope of a task or a specific report. This
//! receipt does not attribute authorship to a run or change acceptance state.
pub mod decision;
mod source;
mod storage;
mod types;

use super::{AppError, AppResult, Connection, Db};
use crate::collab::actor::Actor;
use crate::development_lifecycle::{
    intake::credential,
    links::{operation_replay, record_operation, request_digest},
};
use chrono::{Duration, Utc};
use std::sync::Arc;
use tauri::State;

pub(super) use storage::counts;
pub use types::*;

const ACTION: &str = "task_git_review";

fn stale() -> AppError {
    AppError::Conflict("任务、报告或提交范围已变化，或预览已过期。请重新核验。".into())
}

pub fn read(db: &Db, request: &GitReviewQuery) -> AppResult<GitReviewPage> {
    read_before(db, request, None)
}

pub fn read_before(
    db: &Db,
    request: &GitReviewQuery,
    before_id: Option<&str>,
) -> AppResult<GitReviewPage> {
    let target = &request.target;
    let (read_only, repositories, mut history) = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let context = storage::context(&tx, target)?;
        let repos = storage::repositories(&tx, target)?;
        let history = storage::history(&tx, target, before_id)?;
        tx.commit()?;
        Ok((context.task.read_only, repos, history))
    })?;
    let history_truncated = history.len() > 20;
    history.truncate(20);
    let selected = match &request.dev_project_id {
        Some(id) => Some(
            repositories
                .iter()
                .find(|r| r.dev_project_id == *id)
                .ok_or_else(|| AppError::Forbidden("仓库不属于当前项目".into()))?,
        ),
        None if repositories.len() == 1 => repositories.first(),
        None => None,
    };
    let mut page = GitReviewPage {
        target: target.clone(),
        read_only,
        selected_dev_project_id: selected.map(|r| r.dev_project_id.clone()),
        repositories: vec![],
        candidates: vec![],
        candidates_truncated: false,
        candidates_skipped: 0,
        candidates_unavailable: None,
        history,
        history_truncated,
    };
    if let Some(repo) = selected.filter(|_| !read_only && before_id.is_none()) {
        match source::candidates(repo) {
            Ok((rows, truncated, skipped)) => {
                page.candidates = rows;
                page.candidates_truncated = truncated;
                page.candidates_skipped = skipped;
            }
            Err(err) => page.candidates_unavailable = Some(err.to_string()),
        }
    }
    page.repositories = repositories;
    Ok(page)
}

fn writable(
    conn: &Connection,
    s: &GitReviewSelection,
) -> AppResult<(storage::Context, Repository)> {
    let ctx = storage::context(conn, &s.target)?;
    if ctx.task.read_only {
        return Err(AppError::Forbidden(
            "项目或任务来源已归档，仅可查看核对记录".into(),
        ));
    }
    Ok((ctx, storage::repository(conn, s)?))
}

fn inspect(db: &Db, selection: &GitReviewSelection) -> AppResult<(GitReviewSnapshot, String)> {
    let (ctx, repository) = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let pair = writable(&tx, selection)?;
        tx.commit()?;
        Ok(pair)
    })?;
    // File access and Git commands never hold a SQLite transaction.
    let (candidate, files, files_truncated) =
        source::verify(&repository, &selection.integration_task_id)?;
    Ok((
        GitReviewSnapshot {
            target: selection.target.clone(),
            task_title: ctx.task.title,
            task_revision: ctx.task.revision,
            report_summary: ctx.report_summary,
            repository,
            candidate,
            files,
            files_truncated,
        },
        ctx.scope_digest,
    ))
}

pub fn preview(db: &Db, selection: &GitReviewSelection) -> AppResult<GitReviewPreview> {
    let (snapshot, scope_digest) = inspect(db, selection)?;
    let now = Utc::now();
    let expires = now + Duration::seconds(credential::TTL_SECONDS);
    let preview_token = credential::sign(&credential::Claims {
        origin: ACTION.into(),
        input_digest: request_digest(selection)?,
        candidate_digest: request_digest(&snapshot)?,
        scope_digest,
        issued_at: now.timestamp(),
        expires_at: expires.timestamp(),
    })?;
    Ok(GitReviewPreview {
        snapshot,
        preview_token,
        expires_at: expires.to_rfc3339(),
    })
}

pub fn confirm(db: &Db, request: &ConfirmGitReview) -> AppResult<GitReviewReceipt> {
    if !request.confirmed {
        return Err(AppError::Forbidden("保存代码变更需要明确确认".into()));
    }
    let s = &request.selection;
    let root = &s.target.workspace_project_id;
    let digest = request_digest(request)?;
    let replay = |conn: &Connection| -> AppResult<Option<GitReviewReceipt>> {
        let prior = operation_replay(
            conn,
            &Actor::ui(),
            root,
            &request.operation_id,
            ACTION,
            &digest,
        )?;
        if prior.is_some() {
            storage::context(conn, &s.target)?;
        }
        Ok(prior)
    };
    if let Some(receipt) = db.with_read(replay)? {
        return Ok(receipt);
    }
    let token = credential::verify(&request.preview_token, Utc::now()).map_err(|_| stale())?;
    if token.origin != ACTION || token.input_digest != request_digest(s)? {
        return Err(stale());
    }
    // This happens before any write. A missing repository or ledger invalidates
    // the preview, unlike a lost response after a possible commit.
    let (snapshot, scope_digest) = inspect(db, s).map_err(|error| match error {
        AppError::Unavailable(message) => AppError::Conflict(message),
        other => other,
    })?;
    if scope_digest != token.scope_digest || token.candidate_digest != request_digest(&snapshot)? {
        return Err(stale());
    }
    if snapshot.files.is_empty() {
        return Err(AppError::Validation(
            "该范围没有净文件变化，不能登记代码变更".into(),
        ));
    }
    db.with_transaction(|conn| {
        if let Some(receipt) = replay(conn)? {
            return Ok(receipt);
        }
        let (current, repo) = writable(conn, s)?;
        let now = Utc::now();
        if now.timestamp() >= token.expires_at
            || current.scope_digest != scope_digest
            || repo != snapshot.repository
        {
            return Err(stale());
        }
        let receipt = GitReviewReceipt {
            operation_id: request.operation_id.clone(),
            confirmed_at: now.to_rfc3339(),
            snapshot,
        };
        storage::record(conn, &receipt, &digest)?;
        Ok(receipt)
    })
}

async fn desktop<R: tauri::Runtime, T: Send + 'static>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    action: impl FnOnce(&Db) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    // An embedded browser shares the workspace OS window but is not the
    // trusted workbench WebView. Check before any repository or database read.
    crate::development_lifecycle::links::require_receipt_webview(&webview, "代码核对")?;
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || action(&db))
        .await
        .map_err(|_| AppError::Unavailable("代码核对暂时不可用".into()))?
}

#[tauri::command]
pub async fn development_lifecycle_git_reviews<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    request: GitReviewQuery,
    before_id: Option<String>,
) -> AppResult<GitReviewPage> {
    desktop(webview, db, move |db| {
        read_before(db, &request, before_id.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn development_lifecycle_preview_git_review<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    selection: GitReviewSelection,
) -> AppResult<GitReviewPreview> {
    desktop(webview, db, move |db| preview(db, &selection)).await
}

#[tauri::command]
pub async fn development_lifecycle_confirm_git_review<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    request: ConfirmGitReview,
) -> AppResult<GitReviewReceipt> {
    desktop(webview, db, move |db| confirm(db, &request)).await
}
