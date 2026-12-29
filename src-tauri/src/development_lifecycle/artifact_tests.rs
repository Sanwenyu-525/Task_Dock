//! 操作者确认已有 Vitest 报告与构建文件的关系。这里不执行清单中的命令。
pub mod failure_bugs;
pub mod runner;
pub mod review;
pub(super) mod safe_file;
mod source;
mod storage;
mod types;
pub use types::*;

use super::{
    intake::credential,
    links::{operation_replay, record_operation, request_digest},
};
use crate::{
    collab::actor::{assert_workspace_scope, Actor},
    commands::development_workspace::{selected_build, valid_linked_build_id, verify_build_commit},
    db::Db,
    error::{AppError, AppResult},
};
use chrono::{Duration, Utc};
use std::{path::PathBuf, sync::Arc};
use tauri::State;

const ACTION: &str = "artifact_test_import";

fn stale() -> AppError {
    AppError::Conflict("制品、构建或报告发生变化，或预览已过期，请重新读取并预览".into())
}

fn scope(db: &Db, t: &Target) -> AppResult<storage::Scope> {
    if !valid_linked_build_id(&t.build_id) || !safe_file::safe_name(&t.artifact_name) {
        return Err(AppError::Validation("请指定有效构建编号和文件名".into()));
    }
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let scope = storage::scope(&tx, t)?;
        tx.commit()?;
        Ok(scope)
    })
}

fn inspect(scope: &storage::Scope, t: &Target) -> AppResult<(PathBuf, Current)> {
    let (ledger, build) = selected_build(
        &scope.repo,
        &t.dev_project_id,
        &t.build_id,
        &t.ledger_digest,
    )?;
    if build["status"] != "succeeded" || build["exitCode"].as_i64() != Some(0) {
        return Err(AppError::Validation(
            "只可关联状态成功且退出码为 0 的构建制品".into(),
        ));
    }
    let verified = verify_build_commit(&scope.repo, &ledger, &build, true);
    if verified.state != "verified" {
        return Err(AppError::Validation(verified.reason.into()));
    }
    let dir = ledger.join("builds").join(&t.build_id);
    let artifact = source::artifact(&dir, &build, &t.artifact_name)?;
    let commit = build["commit"]
        .as_str()
        .ok_or_else(stale)?
        .to_ascii_lowercase();
    Ok((dir, Current { commit, artifact }))
}

pub fn read(db: &Db, t: &Target) -> AppResult<Page> {
    let initial = scope(db, t)?;
    // 文件缺失或被替换不应抹去曾经确认的报告，也不能将其当作当前版本。
    let mut page = Page {
        latest_local_id: None,
        target: t.clone(),
        read_only: initial.read_only,
        current: None,
        unavailable_reason: None,
        sources: vec![],
        sources_truncated: false,
        sources_error: None,
        history: vec![],
        history_truncated: false,
        failure_bug_counts: vec![],
    };
    match inspect(&initial, t) {
        Ok((dir, current)) => {
            page.current = Some(current);
            if !initial.read_only {
                match source::sources(&dir) {
                    Ok((names, truncated)) => {
                        page.sources = names;
                        page.sources_truncated = truncated;
                    }
                    Err(err) => page.sources_error = Some(err.to_string()),
                }
            }
        }
        Err(err) => page.unavailable_reason = Some(err.to_string()),
    }
    page.history = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        if storage::scope(&tx, t)? != initial {
            return Err(stale());
        }
        let mut rows = storage::history(&tx, t)?;
        page.latest_local_id = runner::latest(&tx, t)?.map(|r| r.operation_id);
        page.history_truncated = rows.len() > 20;
        rows.truncate(20);
        page.failure_bug_counts = failure_bugs::counts(&tx, &t.workspace_project_id, &rows)?;
        tx.commit()?;
        Ok(rows)
    })?;
    Ok(page)
}

fn observe(db: &Db, choice: &Selection) -> AppResult<(storage::Scope, Snapshot)> {
    observe_report(db, choice, true, &mut VerifiedFiles::new())
}

type VerifiedFiles = std::collections::HashMap<String, (PathBuf, Current)>;

fn observe_report(
    db: &Db,
    choice: &Selection,
    require_write: bool,
    files: &mut VerifiedFiles,
) -> AppResult<(storage::Scope, Snapshot)> {
    let t = &choice.target;
    let initial = scope(db, t)?;
    if require_write && initial.read_only {
        return Err(AppError::Forbidden("项目已归档，只能查看测试记录".into()));
    }
    let key = request_digest(&(&initial.repo, t))?;
    let (dir, current) = if let Some(file) = files.get(&key) {
        file.clone()
    } else {
        let file = inspect(&initial, t)?;
        files.insert(key, file.clone());
        file
    };
    let report = source::report(
        &dir,
        &choice.source_name,
        &t.build_id,
        &current.commit,
        &current.artifact,
    )?;
    if scope(db, t)? != initial {
        return Err(stale());
    }
    Ok((
        initial,
        Snapshot {
            target: t.clone(),
            current,
            report,
        },
    ))
}

pub fn preview(db: &Db, choice: &Selection) -> AppResult<Preview> {
    let (scope, snapshot) = observe(db, choice)?;
    let now = Utc::now();
    let expires = now + Duration::seconds(credential::TTL_SECONDS);
    let preview_token = credential::sign(&credential::Claims {
        origin: ACTION.into(),
        input_digest: request_digest(choice)?,
        candidate_digest: request_digest(&snapshot)?,
        scope_digest: request_digest(&scope.repo)?,
        issued_at: now.timestamp(),
        expires_at: expires.timestamp(),
    })?;
    Ok(Preview {
        snapshot,
        preview_token,
        expires_at: expires.to_rfc3339(),
    })
}

pub fn confirm(db: &Db, request: &Confirm) -> AppResult<Run> {
    if !request.acknowledge_operator_binding {
        return Err(AppError::Forbidden(
            "请明确确认被测文件和测试报告的关联".into(),
        ));
    }
    let choice = &request.selection;
    let t = &choice.target;
    let digest = request_digest(request)?;
    let replay = |conn: &rusqlite::Connection| -> AppResult<Option<Run>> {
        storage::scope(conn, t)?;
        operation_replay(
            conn,
            &Actor::ui(),
            &t.workspace_project_id,
            &request.operation_id,
            ACTION,
            &digest,
        )
    };
    if let Some(run) = db.with_read(replay)? {
        return Ok(run);
    }
    let claims = credential::verify(&request.preview_token, Utc::now()).map_err(|_| stale())?;
    if claims.origin != ACTION || claims.input_digest != request_digest(choice)? {
        return Err(stale());
    }
    // 先重新读取源文件并核对摘要，避免在 SQLite 写锁内计算制品哈希或运行 Git。
    let (initial, snapshot) = observe(db, choice).map_err(|err| match err {
        AppError::Forbidden(_) => err,
        _ => stale(),
    })?;
    if claims.scope_digest != request_digest(&initial.repo)?
        || claims.candidate_digest != request_digest(&snapshot)?
    {
        return Err(stale());
    }
    db.with_transaction(|conn| {
        if let Some(run) = replay(conn)? {
            return Ok(run);
        }
        let now = Utc::now();
        if now.timestamp() >= claims.expires_at || storage::scope(conn, t)? != initial {
            return Err(stale());
        }
        let run = Run {
            operation_id: request.operation_id.clone(),
            received_at: now.to_rfc3339(),
            snapshot,
            target_binding: "operator_declared".into(),
            provenance: "operator_imported_report".into(),
            retest_of: None,
        };
        storage::record(conn, &run, &digest)?;
        Ok(run)
    })
}

// 只取窗口 label，必须用 `Window`：内置浏览器会用 `window.add_child` 给工作台窗口挂子 webview，
// 窗口里一旦有第二个 webview，`WebviewWindow` 参数提取直接失败（Tauri: current webview is not a WebviewWindow），
// 届时整组验收命令都会以同一条错误不可用。同类命令（transfer / project_hub / 胶囊入口）同此约定。
pub(crate) async fn desktop<R: tauri::Runtime, T: Send + 'static>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    action: impl FnOnce(&Db) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    if !matches!(window.label(), "main" | "workspace") {
        return Err(AppError::Forbidden("只能在本机工作空间核对制品测试".into()));
    }
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || action(&db))
        .await
        .map_err(|_| AppError::Unavailable("制品测试读取任务未完成".into()))?
}

#[tauri::command]
pub async fn development_artifact_tests<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    target: Target,
) -> AppResult<Page> {
    desktop(window, db, move |db| read(db, &target)).await
}

#[tauri::command]
pub async fn development_artifact_test_preview<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    selection: Selection,
) -> AppResult<Preview> {
    desktop(window, db, move |db| preview(db, &selection)).await
}

#[tauri::command]
pub async fn development_artifact_test_confirm<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    request: Confirm,
) -> AppResult<Run> {
    desktop(window, db, move |db| confirm(db, &request)).await
}
