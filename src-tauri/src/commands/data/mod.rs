//! 数据导入导出与本地自动备份。
//!
//! 所有用户数据仅保存在本地；导出为纯 JSON，不包含任何 Agent Prompt/代码内容。
//!
//! v2 格式修复（相对 v0.3 发布版）：
//! - 导出补齐 agent_sources / agent_instances / agent_sessions / agent_events，
//!   修复「导出了 agent_runs 却没有 agent_sessions，导入必撞外键」的 P0 缺陷；
//! - 导入使用强类型行结构 + SQLite 原生类型绑定（bool→INTEGER、数字→INTEGER/REAL），
//!   不再经 serde_json::Value 绑定（旧实现把布尔绑成 TEXT 'true'/'false'，导入的
//!   fired/is_read 永远不等于 0/1，提醒引擎与已读状态全部失效）；
//! - 导入前完整校验：结构、必需字段、数据版本、表内唯一性、引用完整性；
//! - 单事务恢复（BEGIN IMMEDIATE … COMMIT），任一步失败整体回滚，原库不动；
//! - v1 旧文件中的孤儿 agent_runs 自动合成占位会话（不再外键报错）；
//! - 备份/导出为一致性只读快照 + 临时文件原子写入。
//!
//! v3 格式（Task Dock 0.4 统一导航）：
//! - 纳入 `navigation_targets`、`task_navigation_targets`，修复「备份/恢复后用户
//!   确认过的导航目标与任务关联全部丢失」的数据缺口（v2 只导出了任务与 Agent 数据）；
//! - `navigation_log` 的策略：它是**诊断流水**而非用户配置——导出保留最近
//!   `NAV_LOG_EXPORT_LIMIT` 条，恢复时整体替换；它不参与引用完整性校验
//!   （`target_id` 允许指向已删除的目标），因此旧文件缺该键、或日志里的目标
//!   早已不存在，都不会让整次恢复失败；
//! - 引用完整性新增：task_navigation_targets → tasks / navigation_targets、
//!   agent_session 目标 → agent_sources；并在 COMMIT 前执行
//!   `PRAGMA foreign_key_check` 作为最后一道闸门，任何外键残留整体回滚；
//! - 向后兼容：v1 / v2 文件缺导航表 → 视为空表，其余数据照常恢复
//!   （旧备份不会因为「没有导航数据」而被拒绝）。
//!
//! v3.1 校验策略（删除 Agent 来源后备份可恢复性）：
//! 「历史引用已失效」与「非法伪造引用」分开处理——
//! - **伪造/损坏（整体拒绝）**：结构非法、目标类型非法、身份字段为空、
//!   agent_session 目标的会话 ID 不过白名单、关联引用不存在的任务/导航目标
//!   （有真实外键的引用必须完整）；
//! - **历史失效（接受并保留）**：task_agent_links 与 agent_session 导航目标指向的
//!   来源/会话已不存在（典型场景：删除来源之后才做的备份）。这些列没有外键约束，
//!   引用按历史记录保留；恢复后 UI 如实显示 `unavailable`，用户可解除或重新关联。
//!   合法备份绝不因「来源已删除」而整体恢复失败。

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};

use crate::agents::now_iso;
use crate::commands::backup::BackupKind;
use crate::db::Db;
use crate::error::{AppError, AppResult};

// v4 增加任务级窗口配置；v5 增加 Agent 轮次因果水位（事件受理序号/事件时间）。
// 旧版本应拒绝导入，而不是静默丢失这些字段。
pub(crate) const EXPORT_VERSION: i64 = 5;
/// 导航日志是诊断流水：只导出最近这些条，恢复时整体替换。
const NAV_LOG_EXPORT_LIMIT: i64 = 500;
/// 事件流水同理：仅导出最近这些条，避免备份随工具进度无限膨胀、内存无界。
/// 用户可见状态/审计结论保存在 agent_runs（全量导出），事件流水缺失不影响状态恢复。
const EVENT_EXPORT_LIMIT: i64 = 20_000;

fn app_data(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    Ok(crate::app_data_dir(app))
}

fn backup_dir(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let dir = app_data(app)?.join("backups");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

mod collect;
mod parse;
mod restore;
mod snapshot;
#[cfg(test)]
mod tests;

use self::collect::*;
use self::parse::*;
use self::restore::*;
use self::snapshot::*;

// 对外公开面：拆分后仍需从 `commands::data` 直接可达的名字（保持原有可见性）。
pub(crate) use self::parse::{validate_bundle, validate_import};
pub(crate) use self::restore::{import_parsed_with, import_parsed_with_local_index};
pub use self::restore::{import_value, import_value_with};
pub use self::snapshot::auto_backup_if_needed_inner;

// ── 导出行结构（强类型：导出与导入共用，字段与列一一对应）────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskRow {
    pub id: String,
    pub title: String,
    pub description: String,
    pub priority: i64,
    pub status: String,
    pub category: String,
    pub tags: String,
    pub due_at: Option<String>,
    pub remind_at: Option<String>,
    pub advance_minutes: i64,
    pub recurrence_rule_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleRow {
    pub id: String,
    pub freq: String,
    pub interval: i64,
    pub by_weekday: String,
    pub by_monthday: Option<u32>,
    /// v20 新增：每月第 N 个星期X（1..=5）/ 最后一个（-1）。
    /// 旧备份文件没有该字段 → None（旧行为）；旧程序读新备份时忽略未知 JSON 键。
    #[serde(default)]
    pub by_setpos: Option<i32>,
    pub until: Option<String>,
    pub anchor: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReminderRow {
    pub id: String,
    pub task_id: String,
    pub remind_at: String,
    pub occurrence: String,
    pub kind: String,
    pub fired: bool,
    pub fired_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkRow {
    pub id: String,
    pub task_id: String,
    pub source_id: String,
    pub session_external_id: String,
    pub run_external_id: Option<String>,
    pub created_at: String,
    /// 关联所有权（v5）：user = 用户手工创建；auto = 导航关联自动补写的影子记录。
    /// 旧版本导出文件没有该字段 → 视为 user（保守：自动逻辑不删历史行）。
    #[serde(default = "default_link_origin")]
    pub origin: String,
}

fn default_link_origin() -> String {
    "user".into()
}

/// 旧备份没有来源可信分类字段：按真实数据恢复，导入后由 `backfill_origin_labels`
/// 依据可证明的测试前缀重新归类，绝不把旧测试数据直接当真实数据处理。
pub(crate) fn default_origin_real() -> String {
    "real".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryRow {
    pub id: String,
    pub name: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceRow {
    pub id: String,
    pub display_name: String,
    pub kind: String,
    pub enabled: bool,
    pub verified: bool,
    #[serde(default)]
    pub transport_verified: bool,
    pub homepage: String,
    pub note: String,
    pub config: String,
    #[serde(default)]
    pub adapter: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub last_event_at: Option<String>,
    /// v12：来源可信类别（real / mock / benchmark）
    #[serde(default = "default_origin_real")]
    pub category: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceRow {
    pub id: String,
    pub source_id: String,
    pub instance_key: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub exe_path: String,
    pub first_seen_at: String,
    pub last_seen_at: String,
    #[serde(default)]
    pub meta: String,
    /// v12：可信来源分类
    #[serde(default = "default_origin_real")]
    pub origin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionRow {
    pub id: String,
    pub source_id: String,
    pub external_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub status: String,
    pub first_seen_at: String,
    pub last_seen_at: String,
    #[serde(default)]
    pub last_run_id: Option<String>,
    #[serde(default)]
    pub instance_id: Option<String>,
    /// v12：可信来源分类
    #[serde(default = "default_origin_real")]
    pub origin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRow {
    pub id: String,
    pub session_id: String,
    pub source_id: String,
    pub external_run_id: Option<String>,
    #[serde(default)]
    pub task_title: String,
    #[serde(default)]
    pub status: String,
    pub started_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub ended_at: Option<String>,
    #[serde(default)]
    pub pending_items: String,
    #[serde(default)]
    pub meta: String,
    #[serde(default)]
    pub instance_id: Option<String>,
    #[serde(default)]
    pub parent_run_id: Option<String>,
    /// v5：因果顺序水位；旧备份缺省为 0（不建立屏障，保持既有行为）。
    #[serde(default)]
    pub last_ingest_seq: i64,
    #[serde(default)]
    pub last_event_at: String,
    /// v12：可信来源分类
    #[serde(default = "default_origin_real")]
    pub origin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventRow {
    pub id: String,
    pub source_id: String,
    pub session_external_id: String,
    #[serde(default)]
    pub run_external_id: Option<String>,
    #[serde(default)]
    pub event_type: String,
    pub state: String,
    #[serde(default)]
    pub message: Option<String>,
    pub received_at: String,
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub event_id: Option<String>,
    #[serde(default)]
    pub instance_id: Option<String>,
    #[serde(default)]
    pub parent_run_id: Option<String>,
    #[serde(default)]
    pub occurred_at: Option<String>,
    #[serde(default)]
    pub transport: String,
    #[serde(default)]
    pub evidence_type: String,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub dedupe_key: Option<String>,
    /// v5：事件受理序号；旧备份缺省为 0。
    #[serde(default)]
    pub ingest_seq: i64,
    /// v12：可信来源分类
    #[serde(default = "default_origin_real")]
    pub origin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationRowData {
    pub id: String,
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub ref_type: Option<String>,
    #[serde(default)]
    pub ref_id: Option<String>,
    #[serde(default)]
    pub occurrence: Option<String>,
    pub is_read: bool,
    pub created_at: String,
    /// v12：通知所属 Agent 数据的可信来源分类（reminder 等非 Agent 通知为 real）
    #[serde(default = "default_origin_real")]
    pub agent_origin: String,
}

/// 行数据来源：内存 JSON（旧式整文件导入）或按表落盘的 JSONL（分块备份恢复）。
#[derive(Clone, Copy)]
pub(crate) enum SectionSource<'a> {
    Value(&'a serde_json::Value),
    Dir(&'a Path),
}

impl SectionSource<'_> {
    fn has_table(&self, table: &str) -> bool {
        match self {
            SectionSource::Value(data) => data.get(table).is_some(),
            SectionSource::Dir(dir) => dir.join(format!("{}.jsonl", table)).exists(),
        }
    }
}

/// 事件表可能很大（10 万级）：落盘时保持 JSONL 形式，写库时单遍流式读取，
/// 不在内存里保留整张事件表。
#[derive(Debug)]
enum EventRows {
    Memory(Vec<EventRow>),
    Spilled { path: PathBuf },
}

impl Default for EventRows {
    fn default() -> Self {
        EventRows::Memory(Vec::new())
    }
}

impl EventRows {
    fn for_each_ref(&self, mut f: impl FnMut(usize, &EventRow) -> AppResult<()>) -> AppResult<()> {
        match self {
            EventRows::Memory(rows) => {
                for (i, row) in rows.iter().enumerate() {
                    f(i, row)?;
                }
                Ok(())
            }
            EventRows::Spilled { path } => {
                let dir = path.parent().unwrap_or_else(|| Path::new(""));
                let table = "agent_events";
                crate::commands::backup::for_each_spilled_row_typed(dir, table, |i, row| f(i, &row))
            }
        }
    }
}

/// 解析后的完整导出数据（已通过结构与引用完整性校验）。
#[derive(Debug, Default)]
pub(crate) struct ParsedImport {
    tasks: Vec<TaskRow>,
    rules: Vec<RuleRow>,
    reminders: Vec<ReminderRow>,
    links: Vec<LinkRow>,
    categories: Vec<CategoryRow>,
    sources: Vec<SourceRow>,
    instances: Vec<InstanceRow>,
    sessions: Vec<SessionRow>,
    runs: Vec<RunRow>,
    events: EventRows,
    notifications: Vec<NotificationRowData>,
    /// v3：用户确认过的导航目标（可信启动配置）
    nav_targets: Vec<NavTargetRowData>,
    /// v128：浏览器分区（非扩展表，先于 nav_targets 恢复）
    browser_groups: Vec<BrowserGroupRowData>,
    /// v3：任务 ↔ 导航目标关联（导入后必须原样恢复，否则用户工作区配置丢失）
    task_nav_targets: Vec<TaskNavTargetRowData>,
    /// v3：导航诊断流水（允许指向已删除目标，不参与引用完整性校验）
    nav_logs: Vec<NavLogRowData>,
    settings: serde_json::Map<String, serde_json::Value>,
    /// v6：剪贴板 / 工作现场 / 行动中心（旧备份没有该模块时必须保留现有数据）
    extended: ExtendedModules,
    /// 收集箱核心表（非扩展 registry）：恢复时须在 capture_shelf_deliveries 之前导入。
    quick_capture_tables: BTreeMap<&'static str, Vec<serde_json::Map<String, serde_json::Value>>>,
}

impl ParsedImport {
    /// Only the local restore journal may supply its existing device sidecar.
    /// Normal portable imports retain the detached device fields.
    pub(crate) fn rehydrate_novel_rollback_labels(
        &mut self,
        snapshot: Option<&rusqlite::Connection>,
    ) -> AppResult<()> {
        let table = self
            .extended
            .tables
            .get_mut("novel_chapter_source_provenance");
        let rows = match table {
            Some(rows) => rows.as_mut_slice(),
            None => &mut [],
        };
        crate::commands::backup::device_tables::rehydrate_novel_rollback_labels(snapshot, rows)
    }
}

#[derive(Debug, Default)]
struct ExtendedModules {
    /// 文件是否显式携带扩展模块。false = 旧备份，恢复时保留库内现有扩展数据。
    active: bool,
    /// 显式出现的数据表 → 行（仅出现过的表会被替换）。
    tables: BTreeMap<&'static str, Vec<serde_json::Map<String, serde_json::Value>>>,
}

/// 导入选项：扩展模块（含图片资产）只能由已校验的分块备份恢复流程启用。
#[derive(Debug, Clone, Default)]
pub struct ImportOptions {
    pub allow_extended: bool,
    /// 同事务写入的恢复提交标记（用于崩溃后判断数据库是否已提交）。
    pub commit_marker: Option<String>,
}

#[derive(Debug, Clone)]
struct ColumnSpec {
    name: String,
    not_null: bool,
    has_default: bool,
    pk_order: i64,
}

// ── v3 导航行结构 ──────────────────────────────────────────

fn default_launch_behavior() -> String {
    "default".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NavTargetRowData {
    pub id: String,
    pub display_name: String,
    pub target_type: String,
    pub app_key: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub launch_args: String,
    #[serde(default)]
    pub working_dir: String,
    #[serde(default)]
    pub app_user_model_id: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub agent_source_id: String,
    #[serde(default)]
    pub agent_session_id: String,
    #[serde(default)]
    pub window_title_hint: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub last_used_at: Option<String>,
    #[serde(default)]
    pub use_count: i64,
    /// v128 起：单个网址指定的浏览器（application 目标 id）。旧导出无此字段 → None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_target_id: Option<String>,
    /// v128 起：网址所属浏览器分区；None = 未分组。旧导出无此字段 → 未分组。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_group_id: Option<String>,
    /// v128 起：分区内手动排序位次；0 = 未手动排序。
    #[serde(default, skip_serializing_if = "is_zero_i64")]
    pub browser_sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

fn is_zero_i64(value: &i64) -> bool {
    *value == 0
}

/// 浏览器分区（v128）：导出 / 分块备份共用行结构。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserGroupRowData {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default = "default_group_icon")]
    pub icon_key: String,
    #[serde(default = "default_group_color")]
    pub color_token: String,
    pub created_at: String,
    pub updated_at: String,
}

fn default_group_icon() -> String {
    "globe".into()
}

fn default_group_color() -> String {
    "neutral".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskNavTargetRowData {
    pub id: String,
    pub task_id: String,
    pub target_id: String,
    #[serde(default)]
    pub display_order: i64,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default = "default_launch_behavior")]
    pub launch_behavior: String,
    pub created_at: String,
    #[serde(default)]
    pub window_identity: Option<String>,
    #[serde(default = "default_window_fallback")]
    pub window_fallback: String,
}

fn default_window_fallback() -> String {
    "reselect".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NavLogRowData {
    pub id: String,
    #[serde(default)]
    pub target_id: String,
    #[serde(default)]
    pub target_name: String,
    pub requested_action: String,
    #[serde(default)]
    pub actual_action: Option<String>,
    #[serde(default)]
    pub success: bool,
    #[serde(default)]
    pub fallback_used: bool,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub verification_level: String,
    pub created_at: String,
}

/// 收集全量数据（导出/备份共用）。
/// 导出到指定路径（由前端对话框选择）。
/// 走阻塞线程池：大库序列化不占主线程，UI 不卡顿。
#[tauri::command]
pub async fn export_data(db: State<'_, Arc<Db>>, path: String) -> AppResult<String> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = collect(&db)?;
        let pretty = serde_json::to_string_pretty(&data)?;
        write_json_atomic(Path::new(&path), &pretty)?;
        tracing::info!("数据已导出: {}", path);
        Ok::<_, AppError>(path)
    })
    .await
    .map_err(|e| AppError::Agent(format!("导出任务中断: {}", e)))?
}

/// 立即备份到应用数据目录。
/// `full=false`（默认）为快速备份：显式标记 partial，事件/通知按上限截断；
/// `full=true` 为完整备份：全部任务、全部受保护 Agent 事件、完整通知与事件归档。
/// `passphrase`：填写时对剪贴板段做口令加密（恢复需同一口令）；留空保持原明文分块格式。
#[tauri::command]
pub async fn backup_now(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    full: Option<bool>,
    passphrase: Option<String>,
) -> AppResult<String> {
    let db = db.inner().clone();
    let kind = BackupKind::from_full_flag(full);
    tauri::async_runtime::spawn_blocking(move || {
        backup_now_inner(&app, &db, kind, passphrase.as_deref())
    })
    .await
    .map_err(|e| AppError::Agent(format!("备份任务中断: {}", e)))?
}

/// 加密备份返回：`recoveryCode` 只在本次返回中出现一次，界面需提示用户自行保管。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedBackupResult {
    pub path: String,
    pub recovery_code: Option<String>,
}

/// 口令加密剪贴板段并备份；`with_recovery=true` 时同时生成一次性恢复密钥。
#[tauri::command]
pub async fn backup_now_encrypted(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    full: Option<bool>,
    passphrase: String,
    with_recovery: Option<bool>,
) -> AppResult<EncryptedBackupResult> {
    let db = db.inner().clone();
    let kind = BackupKind::from_full_flag(full);
    let with_recovery = with_recovery.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let data_dir = app_data(&app)?;
        let dir = backup_dir(&app)?;
        let (path, _result, recovery_code) =
            backup_to_dir(&data_dir, &dir, &db, kind, Some(&passphrase), with_recovery)?;
        prune_backups(&app, &db)?;
        Ok(EncryptedBackupResult {
            path,
            recovery_code,
        })
    })
    .await
    .map_err(|e| AppError::Agent(format!("备份任务中断: {}", e)))?
}

#[tauri::command]
pub fn list_backups(app: tauri::AppHandle) -> AppResult<Vec<serde_json::Value>> {
    let dir = backup_dir(&app)?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let meta = entry.metadata()?;
        let name = entry.file_name().to_string_lossy().to_string();
        // 隐藏写入中的临时文件（`.xxx.tmp-*`）与内部文件
        if !meta.is_file() || name.starts_with('.') {
            continue;
        }
        let bundle = crate::commands::backup::bundle_meta(&entry.path());
        out.push(serde_json::json!({
            "name": name,
            "size": meta.len(),
            "modified": chrono::DateTime::<chrono::Utc>::from(meta.modified()?).to_rfc3339(),
            "partial_reasons": bundle.as_ref().and_then(|m| m.get("partial_reasons")),
            "kind": bundle.as_ref().and_then(|m| m.get("kind")).cloned().unwrap_or(serde_json::Value::Null),
            "partial": bundle.as_ref().and_then(|m| m.get("partial")).cloned().unwrap_or(serde_json::Value::Null),
            "totals": bundle.as_ref().and_then(|m| m.get("counts")).cloned().unwrap_or(serde_json::Value::Null),
            "truncated_tables": bundle.as_ref().and_then(|m| m.get("truncated_tables")).cloned().unwrap_or(serde_json::Value::Null),
            "extended_modules": bundle.as_ref().and_then(|m| m.get("extended_modules")).cloned().unwrap_or(serde_json::Value::Bool(false)),
            // 可选用户配置（快捷键/语言/微件）：旧备份没有该字段时为 false。
            "config_included": bundle.as_ref().and_then(|m| m.get("config_included")).cloned().unwrap_or(serde_json::Value::Bool(false)),
        }));
    }
    out.sort_by(|a, b| {
        b.get("modified")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .cmp(a.get("modified").and_then(|v| v.as_str()).unwrap_or(""))
    });
    Ok(out)
}

#[tauri::command]
pub async fn auto_backup_if_needed(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
) -> AppResult<Option<String>> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || auto_backup_if_needed_inner(&app, &db))
        .await
        .map_err(|e| AppError::Agent(format!("自动备份任务中断: {}", e)))?
}

// ── 导入：解析 → 校验 → 单事务应用 ───────────────────────────

/// 从 JSON 文件导入（整体替换，导入前生成完整恢复点）。
/// 校验/备份/单事务导入全部在阻塞线程池执行，避免大文件卡住 UI 主线程。
/// `allow_partial`：分块备份若为快速（部分）备份，必须由用户显式确认后才允许恢复。
/// `passphrase`：备份含加密剪贴板段时必填，用于解出该段的备份口令。
/// `recovery_code`：口令不可用时改用创建备份时展示的一次性恢复密钥。
#[tauri::command]
pub async fn import_data(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    path: String,
    allow_partial: Option<bool>,
    passphrase: Option<String>,
    recovery_code: Option<String>,
) -> AppResult<serde_json::Value> {
    let db = db.inner().clone();
    let allow_partial = allow_partial.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let outcome = import_data_inner(
            &app,
            &db,
            &path,
            allow_partial,
            passphrase.as_deref(),
            recovery_code.as_deref(),
        )?;
        serde_json::to_value(outcome).map_err(AppError::from)
    })
    .await
    .map_err(|e| AppError::Agent(format!("导入任务中断: {}", e)))?
}

/// 导入前检查备份元信息：是否部分备份、截断了哪些表、是否包含扩展模块/资产。
/// 只读取头记录，不解析正文；旧版 JSON 仅检查应用标识与数据版本。
#[tauri::command]
pub fn inspect_backup(path: String) -> AppResult<serde_json::Value> {
    let source = Path::new(&path);
    if crate::commands::backup::is_bundle(source)? {
        return crate::commands::backup::bundle_meta(source).ok_or_else(|| {
            AppError::Validation("无法读取备份头信息（文件为空、已损坏或不是分块备份）".into())
        });
    }
    let raw = std::fs::read_to_string(source)?;
    let value: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| AppError::Validation(format!("导出文件不是合法 JSON: {}", e)))?;
    if value.get("app").and_then(|v| v.as_str()) != Some("task-dock") {
        return Err(AppError::Validation("不是 Task Dock 的导出文件".into()));
    }
    let count = |table: &str| {
        value
            .get(table)
            .and_then(|v| v.as_array())
            .map(|a| a.len() as i64)
            .unwrap_or(0)
    };
    Ok(serde_json::json!({
        "format": "legacy-json",
        "kind": "legacy",
        "partial": false,
        "export_version": value.get("version").cloned().unwrap_or(serde_json::Value::Null),
        "extended_modules": false,
        "preserved_modules": ["clipboard", "workspace", "actions"],
        "counts": {
            "tasks": count("tasks"),
            "agent_events": count("agent_events"),
            "notification_history": count("notification_history"),
            "navigation_targets": count("navigation_targets"),
        },
    }))
}
