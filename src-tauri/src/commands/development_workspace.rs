//! 开发工作空间专业后端（D1，2026-11-16）：开发项目关联 / Agent 任务接续 /
//! 构建与验收追溯 / Git 与 Worktree 风险探测。
//!
//! ## 归属
//! 本文件由**开发线**独占编写；`commands/mod.rs`、`db/mod.rs`、`lib.rs`、`backup.rs`
//! 由集成负责人维护，本文件不得修改它们。**不得新建第二套开发工作台或构建队列**：
//! 一律复用 `dev_workbench.rs`（dev_projects / dev_handoff_packs /
//! dev_acceptance_records / Agent 关联链）与既有构建调度器 / 集成台账。
//!
//! ## 约定
//! - 新命令命名前缀 `dws_`（避免与既有 `dev_*` 命令冲突），形参见 `project_workspace.rs`：
//!   `*_impl(db, ...)` 纯业务实现 + 薄 `#[tauri::command(async)]` 包装。
//! - 写入门禁：`kind = development` 且 `status = active`；读取允许归档（只读）。
//! - Git / Worktree 探测**只读**：只允许 `rev-parse` / `status --porcelain` /
//!   `worktree list` / `log` 之类读取调用，或复用既有 `devwork::git::probe`；
//!   **禁止** reset / stash / clean / checkout / merge / 强制推送。
//! - 风险提示只做「事实 + 明确提示 + 建议人工处理」，不得自动消除冲突。
//! - 验收结论只能来自 `dev_acceptance_records` 的真实记录；Agent 轮次 `completed`
//!   只是「Agent 自述完成」，绝不自动判定为验收通过。
//! - `tmp/integration/` 台账只读解析；显式关联（任务 ↔ buildId / 验收记录）落
//!   `dws_task_links`，是用户手工关联的真实数据。

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::commands::dev_workbench as dev;
use crate::db::Db;
use crate::devwork::git::{self, DevGitInfo, DevGitStatus};
use crate::error::{AppError, AppResult};

/// v63：开发任务关联 / 探测快照（开发 D1）。
///
/// - `dws_task_links`：开发项目（workspace_projects）↔ dev_projects / 任务 /
///   交接包 / 构建 buildId / 验收记录的显式关联；只对 workspace_projects 与
///   dev_projects 建外键，task_id / build_id 等为弱引用（目标删除后保留原 ID）。
/// - `dws_workspace_probes`：本机瞬时探测快照（分支 / dirty / 改动文件 / 风险），
///   仅作最近一次事实留痕，不参与跨机同步。
pub const MIGRATION_63: (i64, &'static str) = (
    63,
    r#"
-- v63（开发 D1）：开发任务关联表 + 本机探测快照表。
CREATE TABLE dws_task_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  dev_project_id TEXT
    REFERENCES dev_projects(id) ON DELETE SET NULL,
  task_id TEXT NOT NULL DEFAULT '',
  handoff_pack_id TEXT NOT NULL DEFAULT '',
  build_id TEXT NOT NULL DEFAULT '',
  acceptance_record_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_dws_task_links_project ON dws_task_links(project_id);
CREATE INDEX idx_dws_task_links_task ON dws_task_links(project_id, task_id);

CREATE TABLE dws_workspace_probes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  probed_at TEXT NOT NULL,
  git_status TEXT NOT NULL DEFAULT '',
  branch TEXT,
  detached INTEGER NOT NULL DEFAULT 0,
  head_sha TEXT,
  dirty_count INTEGER,
  is_worktree INTEGER NOT NULL DEFAULT 0,
  main_repo_path TEXT,
  changed_files_json TEXT NOT NULL DEFAULT '[]',
  risks_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_dws_workspace_probes_project
  ON dws_workspace_probes(project_id, probed_at DESC);
"#,
);

mod build_commit;
pub mod build_run;
mod gate;
mod ledger;
mod links;
mod risk;
mod types;

pub use build_commit::*;
pub use gate::*;
pub use ledger::*;
pub use links::*;
pub use risk::*;
pub use types::*;
// ── Tauri 命令薄包装（参数名由前端 invoke 以 camelCase 传入）────────────

#[tauri::command(async)]
pub fn dws_development_summary(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<DwsSummaryOut> {
    Ok(DwsSummaryOut {
        summary: dws_development_summary_impl(&db, &project_id)?,
    })
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn dws_task_link_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    task_id: Option<String>,
    dev_project_id: Option<String>,
    handoff_pack_id: Option<String>,
    build_id: Option<String>,
    acceptance_record_id: Option<String>,
    note: Option<String>,
) -> AppResult<DwsLinkSaved> {
    Ok(DwsLinkSaved {
        link: dws_task_link_save_impl(
            &db,
            &project_id,
            task_id,
            dev_project_id,
            handoff_pack_id,
            build_id,
            acceptance_record_id,
            note,
        )?,
    })
}

#[tauri::command(async)]
pub fn dws_task_link_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    task_id: Option<String>,
) -> AppResult<DwsLinkList> {
    Ok(DwsLinkList {
        links: dws_task_link_list_impl(&db, &project_id, task_id)?,
    })
}

#[tauri::command(async)]
pub fn dws_task_link_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    link_id: String,
) -> AppResult<DwsOk> {
    dws_task_link_delete_impl(&db, &project_id, &link_id)?;
    Ok(DwsOk { ok: true })
}

#[tauri::command(async)]
pub fn dws_task_handoff(
    db: State<'_, Arc<Db>>,
    project_id: String,
    task_id: String,
) -> AppResult<DwsHandoffOut> {
    Ok(DwsHandoffOut {
        handoff: dws_task_handoff_impl(&db, &project_id, &task_id)?,
    })
}

#[tauri::command(async)]
pub fn dws_build_trace(
    db: State<'_, Arc<Db>>,
    project_id: String,
    ledger_dir: Option<String>,
) -> AppResult<DwsTraceOut> {
    Ok(DwsTraceOut {
        trace: dws_build_trace_impl(&db, &project_id, ledger_dir)?,
    })
}

#[tauri::command(async)]
pub async fn dws_build_commit<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    project_id: String,
    dev_project_id: String,
    build_id: String,
    ledger_digest: String,
) -> AppResult<DwsBuildCommit> {
    if !matches!(window.label(), "main" | "workspace") {
        return Err(AppError::Forbidden("请从开发工作空间核对构建提交".into()));
    }
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        dws_build_commit_impl(&db, &project_id, &dev_project_id, &build_id, &ledger_digest)
    })
    .await
    .map_err(|_| AppError::Unavailable("构建提交核对任务未完成".into()))?
}

#[tauri::command(async)]
pub fn dws_git_risk_probe(
    db: State<'_, Arc<Db>>,
    project_id: String,
    ledger_dir: Option<String>,
) -> AppResult<DwsRiskOut> {
    Ok(DwsRiskOut {
        risk: dws_git_risk_probe_impl(&db, &project_id, ledger_dir)?,
    })
}

#[cfg(test)]
#[cfg(test)]
mod tests;
