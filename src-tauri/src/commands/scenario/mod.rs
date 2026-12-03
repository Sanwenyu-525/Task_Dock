//! 场景工作区（v0.11，迁移 v38）：用户命名的「一键进入」预设工作环境。
//!
//! 数据边界（与相邻功能严格分离）：
//! - `workspace_snapshots`：某一次真实现场的捕获，恢复即重放当时窗口状态；
//! - `workflows`：有序步骤的执行序列，有运行态与全局单实例约束；
//! - 本模块：静态清单 + 可空现场/工作流软引用，以及 `shelf_items.scene_id` 文件关联。
//!   删除现场或工作流只置空引用，绝不级联删除场景（外键 ON DELETE SET NULL）。
//!
//! 启动一律复用导航层：`targetId` 命中已登记目标时直接 `router::navigate`；只有 exe
//! 路径时经 `target_resolver::save_target` 落一个常规导航目标（按 app_key 去重，与工作
//! 现场恢复的 `ensure_target` 同一口径）。本模块不自己拼 `Command::spawn`，因此校验、
//! 降级与导航日志和其他入口完全一致。
//!
//! 进入顺序固定为：现场 → 应用 → 网址 → 目录 → 工作流。工作流放最后，因为它的步骤
//! 常依赖前面已经打开的应用。现场恢复与工作流各自受全局单实例约束，冲突时如实返回
//! failed 并保留已完成项——本功能绝不假装「全部成功」。
//!
//! 进入互斥（ScenarioEnterGate）：直接进入与工作流步骤共用一个进程内操作槽，
//! 第二个进入立即返回可重试冲突（不排队、不取消、不驱逐在途进入）；用户可经
//! `scenario_enter_cancel` 取消，取消与整体预算（120s）都只在项间生效——已启动的
//! 应用/网页/目录/工作流/现场恢复不回滚、不关闭。

use std::path::Path;

use std::sync::atomic::{AtomicBool, Ordering};

use std::sync::{Arc, OnceLock};

use std::time::{Duration, Instant};

use rusqlite::{params, OptionalExtension};

use serde::{Deserialize, Serialize};

use tauri::{AppHandle, State};

use crate::agents::now_iso;

use crate::db::Db;

use crate::error::{AppError, AppResult};

use crate::navigation::router::NavigateOptions;

use crate::navigation::{self, router, target_resolver};

use crate::workflows::{self, engine};

use crate::workspace;

/// 场景数量上限：面板一屏卡片，超过后管理成本高于收益。
pub const MAX_SCENARIOS: usize = 32;

pub const MAX_APPS: usize = 16;

pub const MAX_URLS: usize = 16;

pub const MAX_FOLDERS: usize = 8;

const NAME_MAX_CHARS: usize = 40;

const PATH_MAX_CHARS: usize = 500;

/// 进入的整体预算：超预算后停止处理剩余项（与现场恢复等待上限一致，已启动项不回滚）。
const ENTER_TOTAL_BUDGET: Duration = Duration::from_secs(120);

/// 删除在途场景时等待其退出的上限；超时返回冲突且不删除。
const DELETE_ENTER_WAIT: Duration = Duration::from_secs(2);

// ── 进入互斥槽 ───────────────────────────────────────────────────────

static ENTER_GATE: OnceLock<ScenarioEnterGate> = OnceLock::new();

// ── 模型（字段全部 camelCase，与 src/lib/bridge.ts 的 Scenario* 一一对应）──

const LIST_SQL: &str = "SELECT id, name, icon, apps_json, urls_json, folders_json, \
     linked_workflow_id, last_entered_at, created_at, updated_at FROM scenarios";

// ── 校验 ─────────────────────────────────────────────────────────────

// ── CRUD ─────────────────────────────────────────────────────────────

// ── 进入场景 ─────────────────────────────────────────────────────────

// ── Tauri 命令 ───────────────────────────────────────────────────────

#[tauri::command]
pub fn scenario_list(db: State<'_, Arc<Db>>) -> AppResult<Vec<ScenarioSummary>> {
    list(&db)
}

#[tauri::command]
pub fn scenario_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<ScenarioDetail> {
    get(&db, &id)
}

#[tauri::command]
pub fn scenario_save(
    db: State<'_, Arc<Db>>,
    input: ScenarioSaveInput,
) -> AppResult<serde_json::Value> {
    Ok(serde_json::json!({ "id": save(&db, &input)? }))
}

#[tauri::command]
pub fn scenario_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    delete(&db, &id)
}

#[tauri::command]
pub fn scenario_duplicate(db: State<'_, Arc<Db>>, id: String) -> AppResult<serde_json::Value> {
    Ok(serde_json::json!({ "id": duplicate(&db, &id)? }))
}

/// 进入场景可能启动多个程序并等待窗口校验（导航层单次最长 5s），必须走阻塞线程。
/// 持有全局进入槽：并发进入返回可重试冲突；取消位与整体预算见 `enter`。
#[tauri::command]
pub async fn scenario_enter(
    db: State<'_, Arc<Db>>,
    app: AppHandle,
    id: String,
) -> AppResult<ScenarioEnterResult> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || enter(&db, &app, &id))
        .await
        .map_err(|e| AppError::Validation(format!("进入场景失败: {e}")))?
}

/// 请求取消在途进入：幂等，未在途或不匹配返回 false（不算错误）。
/// 取消只在项间生效；已启动的应用/网页/目录/工作流/现场恢复不回滚。
#[tauri::command]
pub fn scenario_enter_cancel(id: String) -> AppResult<bool> {
    Ok(global_enter_gate().request_cancel(&id))
}

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
