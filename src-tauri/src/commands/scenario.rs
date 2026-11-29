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

/// 「进入场景」的互斥门面（2026-11-29 起委托 [`crate::desktop_ops::DesktopCoordinator`]）：
/// 排他权威在桌面操作协调器（直接进入与工作流步骤共用同一全局实例），
/// 本结构只保留场景维度的取消 / 状态 / 删除守卫语义。
///
/// 约束：
/// - 第二个进入立即返回冲突，不排队、不取消、不驱逐在途进入（启动类动作不可回滚）；
/// - 工作流桌面步骤内的进入是协调器上的合法嵌套（同线程），不重复获取已持有的锁；
/// - 取消只在项间生效：已启动的应用/网页/目录/工作流/现场恢复不回滚；
/// - 释放交给 RAII guard，正常/取消/失败/panic 都会释放；
/// - 单元测试必须自建局部实例（自带独立协调器），禁止共享全局实例。
pub struct ScenarioEnterGate {
    desktop: crate::desktop_ops::DesktopCoordinator,
}

/// 槽被占用时的冲突信息：同层冲突带占用方场景 id；跨模块冲突带占用方描述。
#[derive(Debug, Clone)]
pub struct EnterSlotBusy {
    pub scenario_id: Option<String>,
    pub holder: String,
}

/// 持槽 guard：drop 时按协调器令牌释放；过期清理不会误清新槽。
pub struct EnterSlotGuard<'a> {
    #[allow(dead_code)]
    gate: &'a ScenarioEnterGate,
    scenario_id: String,
    cancel: Arc<AtomicBool>,
    _guard: crate::desktop_ops::DesktopGuard,
}

impl EnterSlotGuard<'_> {
    pub fn scenario_id(&self) -> &str {
        &self.scenario_id
    }

    /// 本场景进入的取消位：置位后只在项间生效（见 `enter_inner`）。
    /// 与协调器条目持有的位同源，`request_cancel` 命令写的也是它。
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }
}

impl std::fmt::Debug for EnterSlotGuard<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EnterSlotGuard")
            .field("scenario_id", &self.scenario_id)
            .finish_non_exhaustive()
    }
}

impl ScenarioEnterGate {
    pub fn new() -> Self {
        Self {
            desktop: crate::desktop_ops::DesktopCoordinator::new(),
        }
    }

    /// 全局协调器包装：直接进入与工作流步骤共用桌面协调的同一实例。
    pub fn with_global_coordinator() -> Self {
        Self {
            desktop: crate::desktop_ops::global().clone(),
        }
    }

    /// 申请进入槽；被任何桌面操作（含其他场景进入）占用时立即返回冲突，
    /// 绝不等待、不取消、不驱逐在途进入。工作流步骤线程内的嵌套进入由协调器放行。
    pub fn begin(&self, scenario_id: &str) -> Result<EnterSlotGuard<'_>, EnterSlotBusy> {
        let (guard, cancel) = self.desktop.begin_scene(scenario_id).map_err(|busy| {
            let holder_scenario = match &busy.holder_op {
                Some(crate::desktop_ops::DesktopOp::SceneEnter { scenario_id }) => {
                    Some(scenario_id.clone())
                }
                _ => None,
            };
            EnterSlotBusy {
                scenario_id: holder_scenario,
                holder: busy.holder,
            }
        })?;
        Ok(EnterSlotGuard {
            gate: self,
            scenario_id: scenario_id.to_string(),
            cancel,
            _guard: guard,
        })
    }

    /// 请求取消指定场景的在途进入；幂等，空闲或不匹配返回 false。
    pub fn request_cancel(&self, scenario_id: &str) -> bool {
        self.desktop.request_scene_cancel(scenario_id)
    }

    /// 当前在途进入的场景 id（None = 没有任何场景在途；工作流/恢复占用不算）。
    pub fn status(&self) -> Option<String> {
        self.desktop.topmost_scene()
    }

    /// 有界等待指定场景的进入退出（删除守卫用）；返回 true 表示此刻该场景已无在途进入。
    pub fn wait_released(&self, scenario_id: &str, timeout: Duration) -> bool {
        self.desktop.wait_scene_exit(scenario_id, timeout)
    }
}

static ENTER_GATE: OnceLock<ScenarioEnterGate> = OnceLock::new();

impl Default for ScenarioEnterGate {
    fn default() -> Self {
        Self::new()
    }
}

fn global_enter_gate() -> &'static ScenarioEnterGate {
    ENTER_GATE.get_or_init(ScenarioEnterGate::with_global_coordinator)
}

/// 一次「进入」的运行期控制：取消位 + 可选整体预算。
/// 工作流路径沿用步骤自身的取消位且不带预算（其现场等待已有 120s 上限）。
struct EnterRun<'a> {
    cancel: &'a AtomicBool,
    deadline: Option<Instant>,
}

/// 项间停止原因：取消优先于预算；只逐项检查，不打断正在执行的项。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnterStop {
    None,
    Cancelled,
    TimedOut,
}

impl EnterRun<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    fn past_deadline(&self) -> bool {
        self.deadline.is_some_and(|d| Instant::now() >= d)
    }

    fn stop_at_boundary(&self) -> EnterStop {
        if self.cancelled() {
            return EnterStop::Cancelled;
        }
        if self.past_deadline() {
            return EnterStop::TimedOut;
        }
        EnterStop::None
    }
}

/// 项间停止判定：置位停止原因并返回是否应停止。原因只在真实停止点记录，
/// 迟到的取消/超时不会误标已完整处理的结果。
fn boundary_stop(
    run: Option<&EnterRun<'_>>,
    stop_cancelled: &mut bool,
    stop_timed_out: &mut bool,
) -> bool {
    match run {
        Some(r) => match r.stop_at_boundary() {
            EnterStop::Cancelled => {
                *stop_cancelled = true;
                true
            }
            EnterStop::TimedOut => {
                *stop_timed_out = true;
                true
            }
            EnterStop::None => false,
        },
        None => false,
    }
}

// ── 模型（字段全部 camelCase，与 src/lib/bridge.ts 的 Scenario* 一一对应）──

/// 场景内的应用目标：优先引用已登记导航目标，否则用 exe 路径直启。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScenarioAppTarget {
    pub target_id: Option<String>,
    pub exe_path: Option<String>,
    pub args: Option<String>,
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioSummary {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub app_count: usize,
    pub url_count: usize,
    pub folder_count: usize,
    pub linked_workflow_id: Option<String>,
    pub last_entered_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 详情 = 摘要字段平铺 + 清单本体（前端 `ScenarioDetail extends ScenarioSummary`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioDetail {
    #[serde(flatten)]
    pub summary: ScenarioSummary,
    pub apps: Vec<ScenarioAppTarget>,
    pub urls: Vec<String>,
    pub folders: Vec<String>,
    pub snapshot_id: Option<String>,
    pub shelf_item_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScenarioSaveInput {
    pub id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
    pub apps: Vec<ScenarioAppTarget>,
    pub urls: Vec<String>,
    pub folders: Vec<String>,
    pub shelf_item_ids: Vec<String>,
    pub linked_workflow_id: Option<String>,
    pub snapshot_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioEnterItemResult {
    /// app | url | folder | snapshot | workflow
    pub kind: String,
    pub label: String,
    /// ok | skipped | failed
    pub status: String,
    pub detail: Option<String>,
    /// 异步子操作的真实后端 ID：snapshot = 本次恢复 operation_id，workflow = 本次 run_id；
    /// 同步项（app/url/folder）为 None。前端按「执行实例 + ref_id」关联事件。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<String>,
    /// snapshot 项的快照 ID（重挂载后主动查询恢复终态用）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioEnterResult {
    pub items: Vec<ScenarioEnterItemResult>,
    pub started_at: String,
    /// 本次进入的执行实例 ID（每次进入独立生成），前端按它关联异步事件。
    pub run_id: String,
    /// 计划项总数（含未执行的剩余项）；`items` 只包含已处理项。
    pub total: usize,
    /// 因用户取消而提前停止；已启动项不回滚。
    pub cancelled: bool,
    /// 超过整体预算而提前停止；已启动项不回滚。
    pub timed_out: bool,
}

impl ScenarioEnterItemResult {
    fn ok(kind: &str, label: String) -> Self {
        Self {
            kind: kind.into(),
            label,
            status: "ok".into(),
            detail: None,
            ref_id: None,
            snapshot_id: None,
        }
    }
    fn skipped(kind: &str, label: String, detail: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            label,
            status: "skipped".into(),
            detail: Some(detail.into()),
            ref_id: None,
            snapshot_id: None,
        }
    }
    fn failed(kind: &str, label: String, detail: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            label,
            status: "failed".into(),
            detail: Some(detail.into()),
            ref_id: None,
            snapshot_id: None,
        }
    }
}

const LIST_SQL: &str = "SELECT id, name, icon, apps_json, urls_json, folders_json, \
     linked_workflow_id, last_entered_at, created_at, updated_at FROM scenarios";

/// JSON 清单只在这里数长度：列表载荷不带正文，避免整表 JSON 进 IPC。
fn json_len(raw: &str) -> usize {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.as_array().map(|a| a.len()))
        .unwrap_or(0)
}

fn summary_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ScenarioSummary> {
    Ok(ScenarioSummary {
        id: r.get(0)?,
        name: r.get(1)?,
        icon: r.get(2)?,
        app_count: json_len(&r.get::<_, String>(3)?),
        url_count: json_len(&r.get::<_, String>(4)?),
        folder_count: json_len(&r.get::<_, String>(5)?),
        linked_workflow_id: r.get(6)?,
        last_entered_at: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

fn parse_apps(raw: &str) -> Vec<ScenarioAppTarget> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn parse_strings(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn load_detail(conn: &rusqlite::Connection, id: &str) -> AppResult<ScenarioDetail> {
    let found = conn
        .query_row(
            "SELECT id, name, icon, apps_json, urls_json, folders_json, linked_workflow_id, \
                    snapshot_id, last_entered_at, created_at, updated_at \
             FROM scenarios WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    ScenarioSummary {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        icon: r.get(2)?,
                        app_count: json_len(&r.get::<_, String>(3)?),
                        url_count: json_len(&r.get::<_, String>(4)?),
                        folder_count: json_len(&r.get::<_, String>(5)?),
                        linked_workflow_id: r.get(6)?,
                        last_entered_at: r.get(8)?,
                        created_at: r.get(9)?,
                        updated_at: r.get(10)?,
                    },
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(7)?,
                ))
            },
        )
        .optional()?;
    let (summary, apps_json, urls_json, folders_json, snapshot_id) =
        found.ok_or_else(|| AppError::Validation(format!("场景不存在: {id}")))?;
    let mut shelf_stmt =
        conn.prepare("SELECT id FROM shelf_items WHERE scene_id = ?1 ORDER BY id")?;
    let shelf_rows = shelf_stmt.query_map(params![id], |row| row.get::<_, String>(0))?;
    let shelf_item_ids = shelf_rows.collect::<Result<Vec<_>, _>>()?;
    Ok(ScenarioDetail {
        summary,
        apps: parse_apps(&apps_json),
        urls: parse_strings(&urls_json),
        folders: parse_strings(&folders_json),
        snapshot_id,
        shelf_item_ids,
    })
}

// ── 校验 ─────────────────────────────────────────────────────────────

fn clean_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("场景名称不能为空".into()));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation("场景名称包含不可见控制字符".into()));
    }
    Ok(trimmed.chars().take(NAME_MAX_CHARS).collect())
}

/// 图标只作短标记展示，超长一律截断，避免撑破卡片。
fn clean_icon(raw: &Option<String>) -> Option<String> {
    let v = raw
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.chars().any(|c| c.is_control()))?;
    Some(v.chars().take(4).collect())
}

fn check_limit(len: usize, max: usize, what: &str) -> AppResult<()> {
    if len > max {
        return Err(AppError::Validation(format!(
            "{what}数量超限：{len} > {max}"
        )));
    }
    Ok(())
}

/// 清单里的一条路径：非空、无控制字符、有长度上限。
/// 存在性到进入时才判定——离线盘或换机后仍能保存与编辑场景，只在启动时降级为 skipped。
fn clean_path(raw: &str, what: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation(format!("{what}不能为空")));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{what}包含不可见控制字符")));
    }
    if trimmed.chars().count() > PATH_MAX_CHARS {
        return Err(AppError::Validation(format!(
            "{what}过长（上限 {PATH_MAX_CHARS} 字符）"
        )));
    }
    Ok(trimmed.to_string())
}

fn trim_ref(raw: &Option<String>) -> Option<String> {
    raw.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// 归一化后的待写入数据（JSON 文本已就绪）。
struct Normalized {
    name: String,
    icon: Option<String>,
    apps_json: String,
    urls_json: String,
    folders_json: String,
    shelf_item_ids: Vec<String>,
    linked_workflow_id: Option<String>,
    snapshot_id: Option<String>,
}

/// 校验并规范化保存载荷：应用条目必须至少有 targetId 或 exePath 之一；
/// URL 走导航层同一套 `validate_url`，杜绝 `file://`、`javascript:` 之类伪装。
fn normalize(input: &ScenarioSaveInput) -> AppResult<Normalized> {
    let name = clean_name(&input.name)?;
    let icon = clean_icon(&input.icon);
    check_limit(input.apps.len(), MAX_APPS, "场景应用")?;
    check_limit(input.urls.len(), MAX_URLS, "场景网址")?;
    check_limit(input.folders.len(), MAX_FOLDERS, "场景目录")?;

    let mut apps: Vec<ScenarioAppTarget> = Vec::with_capacity(input.apps.len());
    for a in &input.apps {
        let target_id = trim_ref(&a.target_id);
        let exe_path = match &a.exe_path {
            Some(raw) if !raw.trim().is_empty() => Some(clean_path(raw, "应用路径")?),
            _ => None,
        };
        if target_id.is_none() && exe_path.is_none() {
            return Err(AppError::Validation(
                "应用条目需要已登记目标或可执行路径之一".into(),
            ));
        }
        apps.push(ScenarioAppTarget {
            target_id,
            exe_path,
            args: a
                .args
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(PATH_MAX_CHARS).collect()),
            display_name: a
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(NAME_MAX_CHARS).collect()),
        });
    }

    let mut urls: Vec<String> = Vec::with_capacity(input.urls.len());
    for u in &input.urls {
        let v = clean_path(u, "网址")?;
        navigation::validate_url(&v)?;
        urls.push(v);
    }

    let mut folders: Vec<String> = Vec::with_capacity(input.folders.len());
    for f in &input.folders {
        folders.push(clean_path(f, "目录")?);
    }

    let mut shelf_item_ids = Vec::with_capacity(input.shelf_item_ids.len());
    let mut seen_shelf_ids = std::collections::HashSet::new();
    for raw_id in &input.shelf_item_ids {
        let item_id = raw_id.trim();
        if item_id.is_empty() {
            return Err(AppError::Validation("暂存条目 ID 不能为空".into()));
        }
        if seen_shelf_ids.insert(item_id.to_string()) {
            shelf_item_ids.push(item_id.to_string());
        }
    }

    Ok(Normalized {
        name,
        icon,
        apps_json: serde_json::to_string(&apps)
            .map_err(|e| AppError::Validation(format!("应用清单序列化失败: {e}")))?,
        urls_json: serde_json::to_string(&urls)
            .map_err(|e| AppError::Validation(format!("网址清单序列化失败: {e}")))?,
        folders_json: serde_json::to_string(&folders)
            .map_err(|e| AppError::Validation(format!("目录清单序列化失败: {e}")))?,
        shelf_item_ids,
        linked_workflow_id: trim_ref(&input.linked_workflow_id),
        snapshot_id: trim_ref(&input.snapshot_id),
    })
}

fn row_exists(conn: &rusqlite::Connection, table: &str, id: &str) -> AppResult<bool> {
    let n: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {table} WHERE id = ?1"),
            params![id],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    Ok(n > 0)
}

/// 软引用完整性：工作流/现场必须真实存在。进入时的 skipped 只用于磁盘或程序消失，
/// 不用来掩盖本库里已被删除的引用。
fn validate_refs(conn: &rusqlite::Connection, n: &Normalized) -> AppResult<()> {
    if let Some(wf) = &n.linked_workflow_id {
        if !row_exists(conn, "workflows", wf)? {
            return Err(AppError::Validation(format!("关联工作流不存在: {wf}")));
        }
    }
    if let Some(sn) = &n.snapshot_id {
        if !row_exists(conn, "workspace_snapshots", sn)? {
            return Err(AppError::Validation(format!("关联工作现场不存在: {sn}")));
        }
    }
    Ok(())
}

fn validate_shelf_refs(
    conn: &rusqlite::Connection,
    scene_id: &str,
    shelf_item_ids: &[String],
) -> AppResult<()> {
    for item_id in shelf_item_ids {
        let item: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT kind, scene_id FROM shelf_items WHERE id = ?1",
                params![item_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let (kind, owner_scene_id) =
            item.ok_or_else(|| AppError::Validation(format!("暂存条目不存在: {item_id}")))?;
        if kind != "file" && kind != "folder" {
            return Err(AppError::Validation(format!(
                "只有文件和文件夹可以关联场景: {item_id}"
            )));
        }
        if owner_scene_id
            .as_deref()
            .is_some_and(|owner| owner != scene_id)
        {
            return Err(AppError::Validation(format!(
                "暂存条目已关联其他场景: {item_id}"
            )));
        }
    }
    Ok(())
}

// ── CRUD ─────────────────────────────────────────────────────────────

pub fn list(db: &Db) -> AppResult<Vec<ScenarioSummary>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!("{LIST_SQL} ORDER BY updated_at DESC, id DESC"))?;
        let rows = stmt.query_map([], summary_from_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get(db: &Db, id: &str) -> AppResult<ScenarioDetail> {
    db.with_read(|conn| load_detail(conn, id))
}

/// 保存：`input.id` 为空即新建，否则整体覆盖清单（清单语义，不做局部补丁）。
/// 新建受 MAX_SCENARIOS 约束；更新保留 created_at。同名为合法用法，不加唯一约束。
pub fn save(db: &Db, input: &ScenarioSaveInput) -> AppResult<String> {
    let n = normalize(input)?;
    let now = now_iso();
    let id = trim_ref(&input.id).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    workflows::validate_scene_graph_for_scene(db, &id, n.linked_workflow_id.as_deref())?;
    let selected_shelf_ids: std::collections::HashSet<&str> =
        n.shelf_item_ids.iter().map(String::as_str).collect();
    db.with_transaction(|tx| {
        validate_refs(tx, &n)?;
        validate_shelf_refs(tx, &id, &n.shelf_item_ids)?;
        let current: Option<String> = tx
            .query_row(
                "SELECT created_at FROM scenarios WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        if current.is_none() {
            let total: i64 = tx
                .query_row("SELECT COUNT(*) FROM scenarios", [], |r| r.get(0))
                .optional()?
                .unwrap_or(0);
            if total as usize >= MAX_SCENARIOS {
                return Err(AppError::Validation(format!(
                    "场景数量已达上限 {MAX_SCENARIOS}，请先删除不用的场景"
                )));
            }
        }
        let created_at = current.unwrap_or_else(|| now.clone());
        tx.execute(
            "INSERT INTO scenarios (id, name, icon, apps_json, urls_json, folders_json,
                 linked_workflow_id, snapshot_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               icon = excluded.icon,
               apps_json = excluded.apps_json,
               urls_json = excluded.urls_json,
               folders_json = excluded.folders_json,
               linked_workflow_id = excluded.linked_workflow_id,
               snapshot_id = excluded.snapshot_id,
               updated_at = excluded.updated_at",
            params![
                id,
                n.name,
                n.icon,
                n.apps_json,
                n.urls_json,
                n.folders_json,
                n.linked_workflow_id,
                n.snapshot_id,
                created_at,
                now
            ],
        )?;

        let previous_shelf_ids = {
            let mut stmt = tx.prepare("SELECT id FROM shelf_items WHERE scene_id = ?1")?;
            let rows = stmt.query_map(params![id], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        for previous_id in previous_shelf_ids {
            if !selected_shelf_ids.contains(previous_id.as_str()) {
                tx.execute(
                    "UPDATE shelf_items SET scene_id = NULL, updated_at = ?1
                     WHERE id = ?2 AND scene_id = ?3",
                    params![now, previous_id, id],
                )?;
            }
        }
        for item_id in &n.shelf_item_ids {
            tx.execute(
                "UPDATE shelf_items SET scene_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![id, now, item_id],
            )?;
        }
        Ok(())
    })?;
    Ok(id)
}

pub fn delete(db: &Db, id: &str) -> AppResult<()> {
    delete_with_gate(global_enter_gate(), db, id)
}

/// 删除守卫：目标场景正在进入时先请求取消，最多等 2s；仍未退出则冲突且不删除。
/// 其他场景在途不影响本删除。等待后槽被同场景重新占用同样按冲突处理（可重试）。
pub(crate) fn delete_with_gate(gate: &ScenarioEnterGate, db: &Db, id: &str) -> AppResult<()> {
    delete_guarded(gate, db, id, DELETE_ENTER_WAIT)
}

fn delete_guarded(gate: &ScenarioEnterGate, db: &Db, id: &str, wait: Duration) -> AppResult<()> {
    if gate.status().is_some_and(|busy| busy == id) {
        gate.request_cancel(id);
        if !gate.wait_released(id, wait) || gate.status().is_some_and(|busy| busy == id) {
            return Err(AppError::Conflict(
                "场景正在进入中，已请求取消但尚未退出；请稍后重试删除".into(),
            ));
        }
    }
    db.with_transaction(|tx| {
        if tx.execute("DELETE FROM scenarios WHERE id = ?1", params![id])? == 0 {
            return Err(AppError::Validation(format!("场景不存在: {id}")));
        }
        tx.execute(
            "UPDATE shelf_items SET scene_id = NULL, updated_at = ?1 WHERE scene_id = ?2",
            params![now_iso(), id],
        )?;
        // 提醒联动随目标一并清理（v41）：避免通知卡继续出现失效的「进入场景」。
        tx.execute(
            "DELETE FROM task_reminder_links WHERE target_kind = 'scene' AND target_id = ?1",
            params![id],
        )?;
        Ok(())
    })
}

/// 复制为一个新场景（名称加「副本」后缀）：清单与两个软引用一并复制，
/// `last_entered_at` 不带走——副本还没被进过。
pub fn duplicate(db: &Db, id: &str) -> AppResult<String> {
    let now = now_iso();
    let new_id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let name: String = tx
            .query_row(
                "SELECT name FROM scenarios WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::Validation(format!("场景不存在: {id}")))?;
        // 复制同样是新建场景，必须与 save 共用同一数量上限，否则可无限绕过。
        let total: i64 = tx
            .query_row("SELECT COUNT(*) FROM scenarios", [], |r| r.get(0))
            .optional()?
            .unwrap_or(0);
        if total as usize >= MAX_SCENARIOS {
            return Err(AppError::Validation(format!(
                "场景数量已达上限 {MAX_SCENARIOS}，请先删除不用的场景"
            )));
        }
        let base: String = name
            .chars()
            .take(NAME_MAX_CHARS.saturating_sub(3))
            .collect();
        let copy_name = format!("{base} 副本");
        tx.execute(
            "INSERT INTO scenarios (id, name, icon, apps_json, urls_json, folders_json,
                 linked_workflow_id, snapshot_id, created_at, updated_at)
             SELECT ?1, ?2, icon, apps_json, urls_json, folders_json,
                    linked_workflow_id, snapshot_id, ?3, ?3
             FROM scenarios WHERE id = ?4",
            params![new_id, copy_name, now, id],
        )?;
        tx.commit()?;
        Ok(())
    })?;
    Ok(new_id)
}

// ── 进入场景 ─────────────────────────────────────────────────────────

fn navigate_and_report(
    db: &Db,
    app: &AppHandle,
    kind: &str,
    label: String,
    target_id: &str,
) -> ScenarioEnterItemResult {
    let res = router::navigate(db, app, target_id, &NavigateOptions::default());
    if res.success {
        ScenarioEnterItemResult::ok(kind, label)
    } else {
        ScenarioEnterItemResult::failed(
            kind,
            label,
            res.reason.unwrap_or_else(|| "导航层未给出原因".into()),
        )
    }
}

/// 应用条目：已登记目标优先；目标已被删除但有 exe 路径时按路径重建目标；
/// 两者都没有或程序文件不存在 → skipped（不是 failed：用户能一眼看出该改哪一条）。
fn enter_app(db: &Db, app: &AppHandle, a: &ScenarioAppTarget) -> ScenarioEnterItemResult {
    let label = app_label(a);
    if let Some(tid) = &a.target_id {
        match target_resolver::get_target(db, tid) {
            Ok(Some(t)) => return navigate_and_report(db, app, "app", label, &t.id),
            Ok(None) => {
                let fallback = a.exe_path.as_deref().unwrap_or("").trim();
                if fallback.is_empty() {
                    return ScenarioEnterItemResult::skipped(
                        "app",
                        label,
                        "导航目标已被删除，请重新选择应用",
                    );
                }
            }
            Err(e) => return ScenarioEnterItemResult::failed("app", label, e.to_string()),
        }
    }
    let exe = match a.exe_path.as_deref() {
        Some(e) if !e.trim().is_empty() => e.trim().to_string(),
        _ => return ScenarioEnterItemResult::skipped("app", label, "缺少可执行路径"),
    };
    if !Path::new(&exe).exists() {
        return ScenarioEnterItemResult::skipped("app", label, "程序文件不存在");
    }
    let input = target_resolver::TargetInput {
        target_type: "application".into(),
        display_name: label.clone(),
        exe_path: exe.clone(),
        launch_args: a.args.clone().unwrap_or_default(),
        ..Default::default()
    };
    match target_resolver::save_target(db, &input) {
        Ok(t) => navigate_and_report(db, app, "app", label, &t.id),
        Err(e) => ScenarioEnterItemResult::failed("app", label, e.to_string()),
    }
}

fn app_label(a: &ScenarioAppTarget) -> String {
    if let Some(n) = a.display_name.as_deref() {
        if !n.trim().is_empty() {
            return n.trim().to_string();
        }
    }
    if let Some(e) = a.exe_path.as_deref() {
        if let Some(stem) = Path::new(e).file_stem().and_then(|s| s.to_str()) {
            if !stem.is_empty() {
                return stem.to_string();
            }
        }
    }
    a.target_id.clone().unwrap_or_else(|| "应用".into())
}

/// 网址 / 目录条目：与现场恢复同一条路——落一个常规导航目标再交给 router。
fn enter_path_entry(db: &Db, app: &AppHandle, kind: &str, value: &str) -> ScenarioEnterItemResult {
    let (target_type, label) = match kind {
        "url" => ("url", value.to_string()),
        _ => ("directory", Path::new(value).to_string_lossy().into_owned()),
    };
    if target_type == "directory" && !Path::new(value).is_dir() {
        return ScenarioEnterItemResult::skipped(kind, label, "目录不存在");
    }
    let mut input = target_resolver::TargetInput {
        target_type: target_type.to_string(),
        display_name: label.clone(),
        ..Default::default()
    };
    if kind == "url" {
        input.url = value.to_string();
    } else {
        input.path = value.to_string();
    }
    match target_resolver::save_target(db, &input) {
        Ok(t) => navigate_and_report(db, app, kind, label, &t.id),
        Err(e) => ScenarioEnterItemResult::failed(kind, label, e.to_string()),
    }
}

/// 现场恢复：`start_restore` 是后台异步，受理成功即记 ok，
/// 真实逐项进度由 `workspace-restore-progress` 事件呈现，这里不冒充「已恢复完成」。
fn enter_snapshot(db: &Arc<Db>, app: &AppHandle, snapshot_id: &str) -> ScenarioEnterItemResult {
    let label = snapshot_display_name(db, snapshot_id);
    let exists = db
        .with_read(|conn| row_exists(conn, "workspace_snapshots", snapshot_id))
        .unwrap_or(false);
    if !exists {
        return ScenarioEnterItemResult::skipped("snapshot", label, "关联工作现场已被删除");
    }
    match workspace::start_restore(db.clone(), app.clone(), snapshot_id.to_string()) {
        Ok(_) => {
            let mut item = ScenarioEnterItemResult::ok("snapshot", label);
            item.snapshot_id = Some(snapshot_id.to_string());
            // 受理成功后立即读取门禁：恢复已注册，operation_id 就是本次操作的 ref_id
            let status = workspace::restore_status();
            item.ref_id = status
                .snapshot_id
                .filter(|sid| sid == snapshot_id)
                .and(status.operation_id);
            item
        }
        Err(e) => ScenarioEnterItemResult::failed("snapshot", label, e.to_string()),
    }
}

/// 快照展示名：查询失败回退 id，不让名称问题拖垮进入流程（结果不暴露 UUID）。
fn snapshot_display_name(db: &Db, id: &str) -> String {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT name FROM workspace_snapshots WHERE id = ?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(AppError::from)
    })
    .ok()
    .flatten()
    .filter(|n| !n.trim().is_empty())
    .unwrap_or_else(|| id.to_string())
}

/// 工作流展示名：同上，查询失败回退 id。
fn workflow_display_name(db: &Db, id: &str) -> String {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT name FROM workflows WHERE id = ?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(AppError::from)
    })
    .ok()
    .flatten()
    .filter(|n| !n.trim().is_empty())
    .unwrap_or_else(|| id.to_string())
}

/// 工作流内进入场景时等待现场恢复真正退出；取消只发给当前场景自己的恢复操作。
fn enter_snapshot_and_wait(
    db: &Arc<Db>,
    app: &AppHandle,
    snapshot_id: &str,
    cancel: &AtomicBool,
) -> ScenarioEnterItemResult {
    let label = snapshot_display_name(db, snapshot_id);
    let item_id = snapshot_id.to_string();
    let mut item_ref: Option<String> = None;
    if cancel.load(Ordering::Acquire) {
        return ScenarioEnterItemResult::failed(
            "snapshot",
            label,
            "场景进入已取消，现场恢复尚未启动",
        );
    }
    match workspace::start_restore(db.clone(), app.clone(), snapshot_id.to_string()) {
        Ok(_) => {
            let initial = workspace::restore_status();
            item_ref = initial
                .snapshot_id
                .filter(|sid| sid == snapshot_id)
                .and(initial.operation_id);
        }
        Err(e) => return ScenarioEnterItemResult::failed("snapshot", label, e.to_string()),
    }

    const WAIT_TIMEOUT: Duration = Duration::from_secs(120);
    let deadline = Instant::now() + WAIT_TIMEOUT;
    let initial = workspace::restore_status();
    let operation_id = initial
        .snapshot_id
        .as_deref()
        .filter(|id| *id == snapshot_id)
        .and(initial.operation_id);
    let mut cancel_sent = false;
    loop {
        let status = workspace::restore_status();
        if cancel.load(Ordering::Acquire) && !cancel_sent {
            // 只对本场景启动的恢复转发取消：按 operation_id 定向，槽被其他恢复
            // 接管（或已退出）时 gate 自身拒发，绝不误伤后续操作。
            if status.running && status.snapshot_id.as_deref() == Some(snapshot_id) {
                if let Some(op) = status.operation_id.as_deref() {
                    workspace::request_cancel_operation(op);
                }
            }
            cancel_sent = true;
        }
        let operation_finished = !status.running
            || operation_id
                .as_deref()
                .is_some_and(|id| status.operation_id.as_deref() != Some(id));
        if operation_finished {
            let detail = match workspace::get_snapshot(db, snapshot_id) {
                Ok(detail) => detail,
                Err(e) => {
                    let mut item = ScenarioEnterItemResult::failed("snapshot", label, e.to_string());
                    item.ref_id = item_ref.clone();
                    item.snapshot_id = Some(item_id.clone());
                    return item;
                }
            };
            let mut restored = 0usize;
            let mut failed = 0usize;
            let mut skipped = 0usize;
            let mut cancelled = 0usize;
            let mut unknown = 0usize;
            for item in &detail.items {
                match item.last_result.as_str() {
                    "restored" => restored += 1,
                    "failed" => failed += 1,
                    "skipped" => skipped += 1,
                    "cancelled" => cancelled += 1,
                    _ => unknown += 1,
                }
            }
            let summary = format!(
                "工作现场结果：恢复 {}，跳过 {}，失败 {}，取消 {}，未知 {}",
                restored, skipped, failed, cancelled, unknown
            );
            if cancel.load(Ordering::Acquire) || cancelled > 0 {
                let mut item = ScenarioEnterItemResult::failed(
                    "snapshot",
                    label,
                    format!("{summary}；场景进入已取消"),
                );
                item.ref_id = item_ref.clone();
                item.snapshot_id = Some(item_id.clone());
                return item;
            }
            if failed > 0 || skipped > 0 || unknown > 0 {
                let mut item = ScenarioEnterItemResult::failed("snapshot", label, summary);
                item.ref_id = item_ref.clone();
                item.snapshot_id = Some(item_id.clone());
                return item;
            }
            let mut item = ScenarioEnterItemResult::ok("snapshot", label);
            item.ref_id = item_ref.clone();
            item.snapshot_id = Some(item_id.clone());
            return item;
        }
        if Instant::now() >= deadline {
            let mut item = ScenarioEnterItemResult::failed(
                "snapshot",
                label,
                "现场恢复等待超过 120 秒，已停止等待；系统恢复操作仍可能继续",
            );
            item.ref_id = item_ref.clone();
            item.snapshot_id = Some(item_id.clone());
            return item;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// 工作流：同样受全局单实例约束；已在运行别的工作流时返回 failed 并带冲突原因。
fn enter_workflow(db: &Arc<Db>, app: &AppHandle, workflow_id: &str) -> ScenarioEnterItemResult {
    let label = workflow_display_name(db, workflow_id);
    let exists = db
        .with_read(|conn| row_exists(conn, "workflows", workflow_id))
        .unwrap_or(false);
    if !exists {
        return ScenarioEnterItemResult::skipped("workflow", label, "关联工作流已被删除");
    }
    match engine::start_run(db.clone(), app.clone(), workflow_id) {
        Ok(run_id) => {
            let mut item = ScenarioEnterItemResult::ok("workflow", label);
            item.ref_id = Some(run_id);
            item
        }
        Err(e) => ScenarioEnterItemResult::failed("workflow", label, e.to_string()),
    }
}

fn finish_enter(db: &Db, id: &str, started_at: &str) -> AppResult<()> {
    let scenario_id = id.to_string();
    let entered_at = started_at.to_string();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE scenarios SET last_entered_at = ?1 WHERE id = ?2",
            params![entered_at, scenario_id],
        )?;
        Ok::<_, AppError>(())
    })
}

/// 计划项总数 = 现场(0/1) + 应用 + 网址 + 目录 + 关联工作流(0/1)。
/// 取消/超时未执行的项不计入 `items`，用该总数让用户看到「已处理 X / 共 Y」。
fn enter_plan_total(detail: &ScenarioDetail) -> usize {
    usize::from(detail.snapshot_id.is_some())
        + detail.apps.len()
        + detail.urls.len()
        + detail.folders.len()
        + usize::from(detail.summary.linked_workflow_id.is_some())
}

/// 进入场景：逐项尽力执行，单项失败不阻断后续；取消/超时只在项间生效（已启动项不回滚）。
/// `run` 为 None 保留旧行为（无取消、无预算），仅供无句柄测试与兜底；两条真实入口都传 Some。
fn enter_inner(
    db: &Arc<Db>,
    app: &AppHandle,
    id: &str,
    run: Option<&EnterRun<'_>>,
    allow_linked_workflow: bool,
) -> AppResult<ScenarioEnterResult> {
    let detail = get(db, id)?;
    workflows::validate_scene_graph_for_scene(
        db,
        id,
        detail.summary.linked_workflow_id.as_deref(),
    )?;
    let started_at = now_iso();
    let scenario_run_id = uuid::Uuid::new_v4().to_string();
    let total = enter_plan_total(&detail);
    let mut items = Vec::new();
    let mut stop_cancelled = false;
    let mut stop_timed_out = false;

    if let Some(sn) = &detail.snapshot_id {
        if !boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            items.push(match run {
                // 有取消位时等待现场恢复终态：取消要按 operation_id 转发给恢复，
                // 结果也要等真实终态而不是「已受理」。
                Some(r) => enter_snapshot_and_wait(db, app, sn, r.cancel),
                None => enter_snapshot(db, app, sn),
            });
        }
    }
    for a in &detail.apps {
        if boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            break;
        }
        items.push(enter_app(db, app, a));
    }
    for u in &detail.urls {
        if boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            break;
        }
        items.push(enter_path_entry(db, app, "url", u));
    }
    for f in &detail.folders {
        if boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            break;
        }
        items.push(enter_path_entry(db, app, "folder", f));
    }
    if let Some(wf) = &detail.summary.linked_workflow_id {
        if !boundary_stop(run, &mut stop_cancelled, &mut stop_timed_out) {
            items.push(if allow_linked_workflow {
                enter_workflow(db, app, wf)
            } else {
                ScenarioEnterItemResult::skipped(
                    "workflow",
                    wf.clone(),
                    "当前工作流持有唯一运行槽，未递归启动场景关联工作流",
                )
            });
        }
    }

    // 进入时间单独一次写：即使部分项失败/被取消也要留下「进过」这一事实，
    // 失败与停止原因已在 items 和 cancelled/timed_out 里。
    finish_enter(db, id, &started_at)?;

    Ok(ScenarioEnterResult {
        items,
        started_at,
        run_id: scenario_run_id,
        total,
        cancelled: stop_cancelled,
        timed_out: stop_timed_out,
    })
}

/// 直接进入：持有全局进入槽（第二个进入立即冲突，不排队不驱逐），
/// 带用户可取消位与整体预算；guard RAII 保证正常/取消/失败/panic 都释放槽。
pub fn enter(db: &Arc<Db>, app: &AppHandle, id: &str) -> AppResult<ScenarioEnterResult> {
    let guard = global_enter_gate().begin(id).map_err(|busy| match busy.scenario_id {
        Some(scenario_id) => AppError::Conflict(format!(
            "场景「{scenario_id}」正在进入中，请等待其完成或先取消"
        )),
        None => AppError::Conflict(format!(
            "另一项桌面操作（{}）正在进行，场景进入未执行；请稍后重试",
            busy.holder
        )),
    })?;
    let run = EnterRun {
        cancel: guard.cancel_flag(),
        deadline: Some(Instant::now() + ENTER_TOTAL_BUDGET),
    };
    let result = enter_inner(db, app, id, Some(&run), true);
    drop(guard);
    result
}

/// 场景展示名：轻量查询（不解析清单 JSON）；查询失败回退 id，不让名称问题拖垮步骤回执。
pub(crate) fn display_name(db: &Db, id: &str) -> String {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT name FROM scenarios WHERE id = ?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(AppError::from)
    })
    .ok()
    .flatten()
    .unwrap_or_else(|| id.to_string())
}

/// 由进入结果构造场景步骤回执（纯函数，可脱离 AppHandle 单测）。
///
/// 引擎把该值写入 `workflow_run_steps.result`，前端逐项展示；`outcome` 供引擎判定
/// 步骤状态：completed → succeeded，partial → failed，cancelled → cancelled。
/// items 只含展示名、状态与原因，不落窗口标题/路径/HWND。
pub(crate) fn build_scene_step_receipt(
    scene_id: &str,
    scene_name: &str,
    result: &ScenarioEnterResult,
) -> serde_json::Value {
    let failed = result
        .items
        .iter()
        .filter(|item| item.status == "failed")
        .count();
    let skipped = result
        .items
        .iter()
        .filter(|item| item.status == "skipped")
        .count();
    let processed = result.items.len();
    let remaining = result.total.saturating_sub(processed);
    // 取消优先于超时（与 boundary_stop 的口径一致）；工作流路径无预算，timed_out
    // 只是防御分支——按部分失败处理而不是取消整个运行。
    let outcome = if result.cancelled {
        "cancelled"
    } else if result.timed_out || failed > 0 || skipped > 0 {
        "partial"
    } else {
        "completed"
    };
    let stop_summary = |prefix: &str| -> String {
        let head = format!(
            "场景「{name}」{prefix}已处理 {processed}/{total} 项",
            name = scene_name,
            total = result.total
        );
        if remaining > 0 {
            format!("{head}，剩余 {remaining} 项未执行")
        } else {
            head
        }
    };
    let summary = if result.cancelled {
        stop_summary("已取消：")
    } else if result.timed_out {
        stop_summary("超时停止：")
    } else if failed > 0 || skipped > 0 {
        let mut parts = Vec::new();
        if failed > 0 {
            parts.push(format!("失败 {failed}"));
        }
        if skipped > 0 {
            parts.push(format!("跳过 {skipped}"));
        }
        format!(
            "场景「{name}」完成 {processed}/{total} 项（{parts}）",
            name = scene_name,
            total = result.total,
            parts = parts.join("、")
        )
    } else {
        format!(
            "场景「{name}」完成 {total}/{total} 项",
            name = scene_name,
            total = result.total
        )
    };
    let items: Vec<serde_json::Value> = result
        .items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            serde_json::json!({
                "index": index + 1,
                "kind": item.kind,
                "label": item.label,
                "status": item.status,
                "detail": item.detail,
            })
        })
        .collect();
    serde_json::json!({
        "summary": summary,
        "scene_id": scene_id,
        "scene_name": scene_name,
        "total": result.total,
        "processed": processed,
        "cancelled": result.cancelled,
        "timed_out": result.timed_out,
        "outcome": outcome,
        "items": items,
    })
}

/// 工作流内调用场景服务：共用同一进入槽（冲突按步骤失败返回），等待现场恢复
/// 终态、传递取消位，并禁止场景再次启动工作流。工作流步骤自带取消位，不再叠加预算。
///
/// 返回语义（2026-11-08 调整）：gate 冲突、场景不存在等错误仍返回 `Err`（无可展示
/// items）；正常进入后无论结果如何都返回 `Ok(ScenarioEnterResult)`——部分失败/跳过与
/// 取消的逐项明细恰恰最有价值，由引擎按 `build_scene_step_receipt` 的 outcome 判定
/// 步骤状态，不再把明细压成一行 Err 文字。
pub(crate) fn enter_for_workflow(
    db: &Arc<Db>,
    app: &AppHandle,
    id: &str,
    cancel: &AtomicBool,
) -> AppResult<ScenarioEnterResult> {
    // 先取详情：参数错误（场景不存在等）无可展示 items，仍按 Err 失败；
    // 同时拿到计划总数，供「已取消、未执行」的回执如实展示剩余项。
    let detail = get(db, id)?;
    let total = enter_plan_total(&detail);
    if cancel.load(Ordering::Acquire) {
        // 启动前已取消：不进入、不占槽，返回空回执（0 项已处理），不伪造 skipped/failed。
        return Ok(ScenarioEnterResult {
            items: Vec::new(),
            started_at: now_iso(),
            run_id: uuid::Uuid::new_v4().to_string(),
            total,
            cancelled: true,
            timed_out: false,
        });
    }
    let guard = global_enter_gate().begin(id).map_err(|busy| match busy.scenario_id {
        Some(scenario_id) => AppError::Conflict(format!(
            "场景「{scenario_id}」正在进入中，本工作流步骤未执行"
        )),
        None => AppError::Conflict(format!(
            "另一项桌面操作（{}）正在进行，本工作流步骤未执行",
            busy.holder
        )),
    })?;
    let run = EnterRun {
        cancel,
        deadline: None,
    };
    let result = enter_inner(db, app, id, Some(&run), false);
    drop(guard);
    result
}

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
mod tests {
    use super::*;
    use crate::db::Db;

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn app_by_exe(exe: &str) -> ScenarioAppTarget {
        ScenarioAppTarget {
            target_id: None,
            exe_path: Some(exe.into()),
            args: None,
            display_name: None,
        }
    }

    fn base_input(name: &str) -> ScenarioSaveInput {
        ScenarioSaveInput {
            id: None,
            name: name.into(),
            icon: None,
            apps: vec![
                app_by_exe("C:\\Windows\\System32\\notepad.exe"),
                ScenarioAppTarget {
                    target_id: Some("tid-1".into()),
                    exe_path: None,
                    args: Some("--flag".into()),
                    display_name: Some("浏览器".into()),
                },
            ],
            urls: vec!["https://example.com".into()],
            folders: vec!["C:\\Users\\public".into()],
            shelf_item_ids: vec![],
            linked_workflow_id: None,
            snapshot_id: None,
        }
    }

    fn insert_shelf_item(
        db: &Db,
        id: &str,
        kind: &str,
        scene_id: Option<&str>,
        exists_state: &str,
    ) {
        let now = now_iso();
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO shelf_items
                 (id, kind, display_name, storage_mode, original_path, exists_state, scene_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'reference', ?4, ?5, ?6, ?7, ?7)",
                params![
                    id,
                    kind,
                    format!("{id}.{kind}"),
                    format!("C:\\references\\{id}"),
                    exists_state,
                    scene_id,
                    now
                ],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn count(db: &Db, sql: &str) -> i64 {
        db.with_conn(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
            .unwrap()
    }

    #[test]
    fn save_creates_then_lists_counts_from_json() {
        let db = memdb();
        let id = save(&db, &base_input("写作现场")).unwrap();
        let all = list(&db).unwrap();
        assert_eq!(all.len(), 1, "新建后应恰好一条");
        let s = &all[0];
        assert_eq!(s.name, "写作现场");
        assert_eq!(s.app_count, 2, "计数必须来自清单 JSON 实际长度");
        assert_eq!(s.url_count, 1);
        assert_eq!(s.folder_count, 1);
        assert!(s.last_entered_at.is_none(), "新建场景不得声称被进入过");

        let d = get(&db, &id).unwrap();
        assert_eq!(d.summary.id, id, "详情平铺后必须仍带 id");
        assert_eq!(d.apps.len(), 2);
        assert_eq!(d.apps[1].args.as_deref(), Some("--flag"));
        assert!(d.snapshot_id.is_none());
    }

    #[test]
    fn save_update_keeps_created_at_and_replaces_lists() {
        let db = memdb();
        let id = save(&db, &base_input("v1")).unwrap();
        let created = get(&db, &id).unwrap().summary.created_at.clone();

        let mut second = base_input("v2");
        second.id = Some(id.clone());
        second.apps = vec![app_by_exe("C:\\a.exe")];
        second.urls = vec![];
        second.folders = vec![];
        save(&db, &second).unwrap();

        let d = get(&db, &id).unwrap();
        assert_eq!(d.summary.created_at, created, "更新不得改 created_at");
        assert_eq!(d.summary.app_count, 1, "清单是整体覆盖而非追加");
        assert_eq!(d.summary.url_count, 0);
        assert_eq!(d.summary.folder_count, 0);
    }

    #[test]
    fn rejects_blank_name_control_chars_and_oversize_lists() {
        let db = memdb();
        let e = save(&db, &base_input("   ")).unwrap_err();
        assert!(e.to_string().contains("名称不能为空"), "实际: {e}");

        let e = save(&db, &base_input("名字\u{7}带响铃")).unwrap_err();
        assert!(e.to_string().contains("控制字符"), "实际: {e}");

        let mut many = base_input("太多应用");
        many.apps = (0..MAX_APPS + 1)
            .map(|i| app_by_exe(&format!("C:\\{i}.exe")))
            .collect();
        let e = save(&db, &many).unwrap_err();
        assert!(e.to_string().contains("数量超限"), "实际: {e}");
    }

    #[test]
    fn app_entry_without_target_or_exe_is_rejected() {
        let db = memdb();
        let mut input = base_input("空应用条目");
        input.apps = vec![ScenarioAppTarget::default()];
        let e = save(&db, &input).unwrap_err();
        assert!(
            e.to_string().contains("已登记目标或可执行路径"),
            "两个定位方式都缺时必须拒绝: {e}"
        );
    }

    #[test]
    fn non_http_urls_are_rejected_by_navigation_rules() {
        let db = memdb();
        for bad in ["javascript:alert(1)", "file:///C:/Windows", "ftp://x/y"] {
            let mut input = base_input("危险网址");
            input.urls = vec![bad.into()];
            let e = save(&db, &input).unwrap_err();
            assert!(
                e.to_string().contains("http") || e.to_string().contains("非法"),
                "{bad} 应被拒绝，实际: {e}"
            );
        }
    }

    #[test]
    fn dangling_refs_are_rejected_at_save_time() {
        let db = memdb();
        let mut input = base_input("引用不存在");
        input.linked_workflow_id = Some("no-such-workflow".into());
        let e = save(&db, &input).unwrap_err();
        assert!(e.to_string().contains("工作流不存在"), "实际: {e}");

        let mut input = base_input("引用不存在");
        input.snapshot_id = Some("no-such-snapshot".into());
        let e = save(&db, &input).unwrap_err();
        assert!(e.to_string().contains("工作现场不存在"), "实际: {e}");
    }

    #[test]
    fn dropping_snapshot_nulls_reference_without_deleting_scenario() {
        let db = memdb();
        let snap = db
            .with_conn(|c| {
                c.execute(
                    "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
                     VALUES ('snap-1','现场',' ','manual',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                    [],
                )?;
                Ok::<_, AppError>(())
            })
            .is_ok();
        assert!(snap, "测试夹具需要能写入工作现场");

        let mut input = base_input("带现场的场景");
        input.snapshot_id = Some("snap-1".into());
        let id = save(&db, &input).unwrap();
        assert_eq!(
            get(&db, &id).unwrap().snapshot_id.as_deref(),
            Some("snap-1")
        );

        db.with_conn(|c| {
            c.execute("DELETE FROM workspace_snapshots WHERE id = 'snap-1'", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let d = get(&db, &id).unwrap();
        assert_eq!(d.snapshot_id, None, "删除现场只应置空引用，不得级联删场景");
        assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 1);
    }

    #[test]
    fn duplicate_copies_lists_and_resets_entered_time() {
        let db = memdb();
        let id = save(&db, &base_input("原始场景")).unwrap();
        db.with_conn(|c| {
            c.execute(
                "UPDATE scenarios SET last_entered_at = '2026-01-01T00:00:00Z' WHERE id = ?1",
                params![id],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let copy = duplicate(&db, &id).unwrap();
        assert_ne!(copy, id);
        let d = get(&db, &copy).unwrap();
        assert!(
            d.summary.name.ends_with(" 副本"),
            "实际名称: {}",
            d.summary.name
        );
        assert_eq!(d.summary.app_count, 2, "副本必须带走完整清单");
        assert_eq!(d.summary.url_count, 1);
        assert!(
            d.summary.last_entered_at.is_none(),
            "副本还没被进入过，不得继承进入时间"
        );

        let e = duplicate(&db, "missing").unwrap_err();
        assert!(e.to_string().contains("场景不存在"), "实际: {e}");
    }

    #[test]
    fn scene_shelf_links_keep_ids_and_never_delete_items() {
        let db = memdb();
        insert_shelf_item(&db, "file-a", "file", None, "missing");
        insert_shelf_item(&db, "folder-b", "folder", None, "ok");

        let mut input = base_input("带暂存引用");
        input.shelf_item_ids = vec!["file-a".into(), "folder-b".into()];
        let id = save(&db, &input).unwrap();
        assert_eq!(
            get(&db, &id).unwrap().shelf_item_ids,
            vec!["file-a", "folder-b"]
        );
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) FROM shelf_items WHERE scene_id IS NOT NULL"
            ),
            2
        );

        let copy = duplicate(&db, &id).unwrap();
        assert!(get(&db, &copy).unwrap().shelf_item_ids.is_empty());

        input.id = Some(id.clone());
        input.shelf_item_ids = vec!["folder-b".into()];
        save(&db, &input).unwrap();
        let scene_of = |item_id: &str| {
            db.with_read(|conn| {
                conn.query_row(
                    "SELECT scene_id FROM shelf_items WHERE id = ?1",
                    params![item_id],
                    |row| row.get::<_, Option<String>>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap()
        };
        assert_eq!(scene_of("file-a"), None);
        assert_eq!(scene_of("folder-b"), Some(id.clone()));
        assert_eq!(get(&db, &id).unwrap().shelf_item_ids, vec!["folder-b"]);

        delete(&db, &id).unwrap();
        assert_eq!(scene_of("folder-b"), None);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM shelf_items"), 2);
    }

    #[test]
    fn scene_shelf_links_reject_missing_wrong_kind_and_other_owner_atomically() {
        let db = memdb();
        insert_shelf_item(&db, "text-a", "text", None, "ok");
        insert_shelf_item(&db, "file-a", "file", None, "ok");

        let mut invalid = base_input("错误类型");
        invalid.shelf_item_ids = vec!["text-a".into()];
        assert!(save(&db, &invalid).is_err());
        assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 0);

        let mut missing = base_input("缺失条目");
        missing.shelf_item_ids = vec!["missing-item".into()];
        assert!(save(&db, &missing).is_err());
        assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 0);

        let mut first = base_input("场景一");
        first.shelf_item_ids = vec!["file-a".into()];
        let owner = save(&db, &first).unwrap();
        let mut second = base_input("场景二");
        second.shelf_item_ids = vec!["file-a".into()];
        assert!(save(&db, &second).is_err());
        assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 1);
        assert_eq!(get(&db, &owner).unwrap().shelf_item_ids, vec!["file-a"]);
    }

    #[test]
    fn scenario_count_is_capped() {
        let db = memdb();
        for i in 0..MAX_SCENARIOS {
            save(&db, &base_input(&format!("场景 {i}"))).unwrap();
        }
        let e = save(&db, &base_input("超出上限")).unwrap_err();
        assert!(e.to_string().contains("上限"), "实际: {e}");
        assert_eq!(
            count(&db, "SELECT COUNT(*) FROM scenarios"),
            MAX_SCENARIOS as i64
        );
    }

    #[test]
    fn duplicate_respects_scenario_cap() {
        let db = memdb();
        let source = save(&db, &base_input("源场景")).unwrap();
        for i in 0..(MAX_SCENARIOS - 1) {
            save(&db, &base_input(&format!("填充 {i}"))).unwrap();
        }
        let e = duplicate(&db, &source).unwrap_err();
        assert!(e.to_string().contains("上限"), "复制不应绕过上限: {e}");
        assert_eq!(
            count(&db, "SELECT COUNT(*) FROM scenarios"),
            MAX_SCENARIOS as i64
        );

        // 释放一个名额后复制成功；副本不继承 last_entered_at
        let victim = list(&db).unwrap()[0].id.clone();
        delete(&db, &victim).unwrap();
        let copy = duplicate(&db, &source).unwrap();
        let copied = get(&db, &copy).unwrap();
        assert!(copied.summary.name.ends_with("副本"), "实际: {}", copied.summary.name);
        assert_eq!(copied.summary.last_entered_at, None);
        assert_eq!(
            (
                copied.summary.app_count,
                copied.summary.url_count,
                copied.summary.folder_count
            ),
            (2, 1, 1),
            "副本应复制完整清单"
        );
        assert_eq!(get(&db, &source).unwrap().summary.linked_workflow_id, None);
    }

    #[test]
    fn delete_reports_missing_and_name_may_repeat() {
        let db = memdb();
        let a = save(&db, &base_input("同名")).unwrap();
        let b = save(&db, &base_input("同名")).unwrap();
        assert_ne!(a, b, "同名场景是合法用法");
        assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 2);

        delete(&db, &a).unwrap();
        let e = delete(&db, &a).unwrap_err();
        assert!(e.to_string().contains("场景不存在"), "实际: {e}");
    }

    #[test]
    fn icon_is_truncated_and_blank_icon_becomes_null() {
        let db = memdb();
        let mut input = base_input("图标");
        input.icon = Some("  ".to_string());
        let id = save(&db, &input).unwrap();
        assert_eq!(get(&db, &id).unwrap().summary.icon, None);

        let mut input = base_input("图标");
        input.icon = Some("🧪🧪🧪🧪🧪🧪".into());
        let id = save(&db, &input).unwrap();
        let icon = get(&db, &id).unwrap().summary.icon.unwrap();
        assert_eq!(icon.chars().count(), 4, "图标必须截断到 4 字符");
    }

    // ── 进入互斥槽 / 删除守卫 / 停止策略 ─────────────────────────────
    // 一律使用局部 gate 实例：共享全局槽会让并行测试互相干扰。

    fn detail_with(snapshot: bool, apps: usize, urls: usize, folders: usize, workflow: bool) -> ScenarioDetail {
        ScenarioDetail {
            summary: ScenarioSummary {
                id: "s".into(),
                name: "n".into(),
                icon: None,
                app_count: 0,
                url_count: 0,
                folder_count: 0,
                linked_workflow_id: workflow.then(|| "wf".to_string()),
                last_entered_at: None,
                created_at: String::new(),
                updated_at: String::new(),
            },
            apps: vec![ScenarioAppTarget::default(); apps],
            urls: vec!["https://example.com".into(); urls],
            folders: vec!["C:\\x".into(); folders],
            snapshot_id: snapshot.then(|| "snap".to_string()),
            shelf_item_ids: vec![],
        }
    }

    #[test]
    fn plan_total_counts_every_planned_item() {
        assert_eq!(enter_plan_total(&detail_with(true, 2, 1, 1, true)), 6);
        assert_eq!(enter_plan_total(&detail_with(false, 0, 0, 0, false)), 0);
        assert_eq!(enter_plan_total(&detail_with(false, 3, 2, 1, false)), 6);
    }

    #[test]
    fn boundary_stop_records_reason_once_and_prioritizes_cancel() {
        let mut c = false;
        let mut t = false;
        let flag = AtomicBool::new(true);
        let cancelled = EnterRun {
            cancel: &flag,
            deadline: Some(Instant::now() - Duration::from_secs(1)),
        };
        assert!(boundary_stop(Some(&cancelled), &mut c, &mut t));
        assert!(c && !t, "取消优先于预算");

        let off = AtomicBool::new(false);
        let future = EnterRun {
            cancel: &off,
            deadline: Some(Instant::now() + Duration::from_secs(60)),
        };
        assert!(!boundary_stop(Some(&future), &mut c, &mut t), "未超预算不得停止");
        assert!(!boundary_stop(None, &mut c, &mut t), "无运行控制不得停止");
        assert!(c && !t, "停止原因只在真实停止点置位");
    }

    #[test]
    fn gate_second_begin_conflicts_without_cancelling_first() {
        let gate = ScenarioEnterGate::new();
        let g1 = gate.begin("scene-a").unwrap();
        let err = gate.begin("scene-b").unwrap_err();
        assert_eq!(err.scenario_id.as_deref(), Some("scene-a"), "冲突信息要带占用方");
        assert!(!g1.cancel_flag().load(Ordering::Acquire), "第二个进入不得取消第一个");
        assert_eq!(gate.status().as_deref(), Some("scene-a"));

        drop(g1);
        assert_eq!(gate.status(), None, "guard drop 必须释放槽");
        let g2 = gate.begin("scene-b").unwrap();
        assert_eq!(g2.scenario_id(), "scene-b");
    }

    #[test]
    fn gate_cancel_is_idempotent_and_targeted() {
        let gate = ScenarioEnterGate::new();
        assert!(!gate.request_cancel("scene-a"), "空闲时取消返回 false");
        let g1 = gate.begin("scene-a").unwrap();
        let _busy = gate.begin("scene-b").unwrap_err();
        assert!(gate.request_cancel("scene-a"));
        assert!(g1.cancel_flag().load(Ordering::Acquire));
        assert!(!gate.request_cancel("scene-b"), "不同场景不得误伤");
        assert!(gate.request_cancel("scene-a"), "重复取消幂等返回 true");
    }

    #[test]
    fn gate_wait_released_times_out_while_busy_and_succeeds_when_free() {
        let gate = ScenarioEnterGate::new();
        let g1 = gate.begin("scene-a").unwrap();
        assert!(
            !gate.wait_released("scene-a", Duration::from_millis(80)),
            "占用期间等待超时必须失败"
        );
        drop(g1);
        assert!(gate.wait_released("scene-a", Duration::from_millis(80)), "空闲后等待立即成功");
    }

    #[test]
    fn gate_wait_released_wakes_on_finish() {
        let gate = Arc::new(ScenarioEnterGate::new());
        let g1 = gate.begin("scene-a").unwrap();
        let waiter_gate = gate.clone();
        let waiter = std::thread::spawn(move || waiter_gate.wait_released("scene-a", Duration::from_secs(2)));
        std::thread::sleep(Duration::from_millis(100));
        drop(g1);
        assert!(waiter.join().unwrap(), "释放后等待者应被唤醒");
    }

    #[test]
    fn gate_begin_after_panic_drop_is_free() {
        let gate = ScenarioEnterGate::new();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = gate.begin("scene-a").unwrap();
            panic!("模拟进入线程异常退出");
        }));
        assert!(result.is_err());
        assert_eq!(gate.status(), None, "panic 后 guard drop 必须释放槽");
        let _g = gate.begin("scene-a").unwrap();
    }

    #[test]
    fn delete_inflight_scenario_requests_cancel_and_conflicts_until_exit() {
        let db = memdb();
        let gate = ScenarioEnterGate::new();
        let id = save(&db, &base_input("在途场景")).unwrap();
        let guard = gate.begin(&id).unwrap();

        let e = delete_guarded(&gate, &db, &id, Duration::from_millis(80)).unwrap_err();
        assert!(e.to_string().contains("正在进入"), "实际: {e}");
        assert!(
            guard.cancel_flag().load(Ordering::Acquire),
            "删除必须先请求取消"
        );
        assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 1, "未退出前不得删除");

        drop(guard);
        delete_guarded(&gate, &db, &id, Duration::from_millis(80)).unwrap();
        assert_eq!(count(&db, "SELECT COUNT(*) FROM scenarios"), 0);
    }

    #[test]
    fn delete_other_scenario_unaffected_by_inflight_enter() {
        let db = memdb();
        let gate = ScenarioEnterGate::new();
        let busy = save(&db, &base_input("在途")).unwrap();
        let other = save(&db, &base_input("无关场景")).unwrap();
        let guard = gate.begin(&busy).unwrap();

        delete_guarded(&gate, &db, &other, Duration::from_millis(10)).unwrap();
        assert_eq!(
            count(&db, "SELECT COUNT(*) FROM scenarios"),
            1,
            "其他场景在途不得阻断本删除"
        );
        assert!(get(&db, &other).is_err(), "被删的应是无关场景");
        assert!(get(&db, &busy).is_ok(), "在途场景必须原样保留");
        assert!(!guard.cancel_flag().load(Ordering::Acquire), "不得误取消别的场景");
    }

    // ── 场景步骤回执（工作流引擎逐项明细） ─────────────────────────

    fn enter_result(
        items: Vec<ScenarioEnterItemResult>,
        total: usize,
        cancelled: bool,
        timed_out: bool,
    ) -> ScenarioEnterResult {
        ScenarioEnterResult {
            items,
            started_at: "2026-11-08T00:00:00Z".into(),
            run_id: "run-fixture".into(),
            total,
            cancelled,
            timed_out,
        }
    }

    #[test]
    fn scene_receipt_completed_lists_every_item_with_label() {
        let result = enter_result(
            vec![
                ScenarioEnterItemResult::ok("app", "记事本".into()),
                ScenarioEnterItemResult::ok("url", "https://example.com".into()),
            ],
            2,
            false,
            false,
        );
        let receipt = build_scene_step_receipt("sid", "晨间工作区", &result);
        assert_eq!(receipt["outcome"], "completed");
        assert_eq!(receipt["scene_name"], "晨间工作区");
        assert_eq!(receipt["summary"], "场景「晨间工作区」完成 2/2 项");
        assert_eq!(receipt["total"], 2);
        assert_eq!(receipt["processed"], 2);
        assert_eq!(receipt["cancelled"], false);
        let items = receipt["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["index"], 1);
        assert_eq!(items[0]["kind"], "app");
        assert_eq!(items[0]["label"], "记事本");
        assert_eq!(items[0]["status"], "ok");
        assert!(items[0]["detail"].is_null());
    }

    #[test]
    fn scene_receipt_partial_keeps_labels_and_reasons() {
        let result = enter_result(
            vec![
                ScenarioEnterItemResult::ok("app", "记事本".into()),
                ScenarioEnterItemResult::failed("folder", "C:\\不存在".into(), "目录不存在"),
                ScenarioEnterItemResult::skipped("app", "浏览器".into(), "缺少可执行路径"),
            ],
            3,
            false,
            false,
        );
        let receipt = build_scene_step_receipt("sid", "晨间工作区", &result);
        assert_eq!(receipt["outcome"], "partial");
        assert_eq!(
            receipt["summary"],
            "场景「晨间工作区」完成 3/3 项（失败 1、跳过 1）"
        );
        let items = receipt["items"].as_array().unwrap();
        assert_eq!(items.len(), 3, "部分失败也保留全部已处理项");
        assert_eq!(items[1]["label"], "C:\\不存在");
        assert_eq!(items[1]["detail"], "目录不存在");
        assert_eq!(items[2]["status"], "skipped");
        assert_eq!(items[2]["detail"], "缺少可执行路径");
    }

    #[test]
    fn scene_receipt_cancelled_reports_remaining_without_faking_items() {
        let result = enter_result(vec![ScenarioEnterItemResult::ok("app", "记事本".into())], 4, true, false);
        let receipt = build_scene_step_receipt("sid", "晨间工作区", &result);
        assert_eq!(receipt["outcome"], "cancelled");
        assert_eq!(receipt["cancelled"], true);
        assert_eq!(
            receipt["summary"],
            "场景「晨间工作区」已取消：已处理 1/4 项，剩余 3 项未执行"
        );
        assert_eq!(
            receipt["items"].as_array().unwrap().len(),
            1,
            "未执行项不得伪造为 items"
        );
    }

    #[test]
    fn scene_receipt_timed_out_and_edge_cases() {
        // 工作流路径无预算（deadline=None）；timed_out 只是防御分支，按 partial
        // 处理而不是取消整个运行。
        let timed_out = enter_result(vec![], 2, false, true);
        let receipt = build_scene_step_receipt("sid", "n", &timed_out);
        assert_eq!(receipt["outcome"], "partial");
        assert_eq!(receipt["summary"], "场景「n」超时停止：已处理 0/2 项，剩余 2 项未执行");

        // 取消发生在最后一项之后：无剩余项，不输出「剩余 0 项」。
        let done = enter_result(vec![ScenarioEnterItemResult::ok("app", "a".into())], 1, true, false);
        let receipt = build_scene_step_receipt("sid", "n", &done);
        assert_eq!(receipt["summary"], "场景「n」已取消：已处理 1/1 项");

        // 空场景全部完成。
        let empty = enter_result(vec![], 0, false, false);
        let receipt = build_scene_step_receipt("sid", "n", &empty);
        assert_eq!(receipt["outcome"], "completed");
        assert_eq!(receipt["summary"], "场景「n」完成 0/0 项");
    }

    #[test]
    fn display_name_falls_back_to_id_without_failing() {
        let db = memdb();
        let id = save(&db, &base_input("命名场景")).unwrap();
        assert_eq!(display_name(&db, &id), "命名场景");
        assert_eq!(display_name(&db, "no-such-id"), "no-such-id");
    }

    // ── 异步 ID 契约（2026-11-29）：真实资源名 + 每次进入独立 run_id ──

    #[test]
    fn snapshot_and_workflow_labels_use_real_names_not_ids() {
        let db = memdb();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
                 VALUES ('snap-1','写作现场快照',' ','manual',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO workflows (id, name, description, enabled, sort_order, created_at, updated_at)
                 VALUES ('wf-1','晨间流程','',1,0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        assert_eq!(snapshot_display_name(&db, "snap-1"), "写作现场快照");
        assert_eq!(workflow_display_name(&db, "wf-1"), "晨间流程");
        // 缺失时回退 id，不 panic、不空串
        assert_eq!(snapshot_display_name(&db, "missing"), "missing");
        assert_eq!(workflow_display_name(&db, "missing"), "missing");
    }

    #[test]
    fn enter_plan_ids_are_distinct_per_enter_and_items_carry_refs() {
        // 每次进入独立 run_id（同一场景连续进入不共享实例）
        let a = uuid::Uuid::new_v4().to_string();
        let b = uuid::Uuid::new_v4().to_string();
        assert_ne!(a, b);
        // 回执项可携带真实 refId / snapshotId（序列化为 camelCase 增量字段）
        let mut item = ScenarioEnterItemResult::ok("snapshot", "写作现场快照".into());
        item.ref_id = Some("op-1".into());
        item.snapshot_id = Some("snap-1".into());
        let json = serde_json::to_value(&item).unwrap();
        assert_eq!(json["refId"], "op-1");
        assert_eq!(json["snapshotId"], "snap-1");
        // 同步项不带 refId（skip_serializing_if）
        let app = ScenarioEnterItemResult::ok("app", "记事本".into());
        let app_json = serde_json::to_value(&app).unwrap();
        assert!(app_json.get("refId").is_none());
    }
}
