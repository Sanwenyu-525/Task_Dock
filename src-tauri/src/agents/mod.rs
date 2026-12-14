//! AI Agent 状态接入层：统一事件模型、校验、状态机与事件总线。
//!
//! 架构（v0.2）：
//! - `AgentEvent` 是所有 Adapter 输出的统一事件（只含状态元数据，不含 Prompt/代码内容）；
//! - 分层模型：`Agent 来源 → 实例 → 会话 → 执行轮次 → 事件`；
//! - `ingest_core` 是纯数据库状态机（可在事务内调用，不依赖 Tauri，可用内存库做集成测试）；
//! - `AgentHub::ingest` 是唯一入口：事务内完成 校验→实例→会话→轮次状态机→事件→通知记录，
//!   提交后再做 OS 通知与 UI 广播；任何写库失败整体回滚，不出现半更新；
//! - 状态机保证：事件级幂等（dedupe_key 唯一）、乱序保护（迟到事件不回退终态）、
//!   终态保护（旧的 running 不会复活已结束的轮次）、多轮会话（终态后新一轮事件开新轮次）；
//! - Adapter（mock / file_drop / http_ingest / hooks / 插件桥接）只负责产生事件；
//! - 任何来源未注册或被禁用的事件一律拒绝，禁止伪造状态。

pub mod claude;
pub mod codex;
pub mod cursor;
pub mod discovery;
pub mod discovery_only;
pub mod dsh;
pub mod file_drop;
pub mod gemini;
pub mod history;
pub mod hook_cli;
pub mod hooks_install;
pub mod http_ingest;
pub mod inbox;
pub mod managed;
pub mod mock;
pub mod notify;
pub mod opencode;
pub mod pipeline;
pub mod qoder;
pub mod retention;
pub mod shutdown_signal;
pub mod spool;
pub mod trae;
pub mod workbuddy;
pub mod zcode;

#[cfg(test)]
mod snapshot_tests;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Duration, Utc};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::db::{AgentInstance, AgentRun, AgentSource, Db};
use crate::error::{AppError, AppResult};

use self::notify::{NotificationPolicy, NotifyGate, NotifyItem, Popup};

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

/// 服务端受理序号：跨 HTTP/文件/插件/合并缓冲的因果顺序基准。
///
/// 客户端载荷不能设置该字段（`serde(skip)`），一律由服务端在受理时分配。
/// 进程内严格递增；跨重启以 Unix 微秒抬高起点，避免重启后序号回退。
/// 若系统时钟被回拨，`bump_ingest_seq` 会在启动时把起点抬到库内最大值。
static INGEST_SEQ: AtomicU64 = AtomicU64::new(0);

/// OS 通知诊断计数（每次调用与结果；不记录标题/正文）。
static NOTIFY_ATTEMPTED: AtomicU64 = AtomicU64::new(0);
static NOTIFY_SUCCEEDED: AtomicU64 = AtomicU64::new(0);
static NOTIFY_FAILED: AtomicU64 = AtomicU64::new(0);

pub fn notification_stats() -> serde_json::Value {
    serde_json::json!({
        "attempted": NOTIFY_ATTEMPTED.load(Ordering::Relaxed),
        "succeeded": NOTIFY_SUCCEEDED.load(Ordering::Relaxed),
        "failed": NOTIFY_FAILED.load(Ordering::Relaxed),
    })
}

pub fn next_ingest_seq() -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(1);
    let mut cur = INGEST_SEQ.load(Ordering::Relaxed);
    loop {
        let next = now.max(cur.saturating_add(1));
        match INGEST_SEQ.compare_exchange_weak(cur, next, Ordering::AcqRel, Ordering::Relaxed) {
            Ok(_) => return next,
            Err(actual) => cur = actual,
        }
    }
}

/// 启动/恢复备份后抬高序号起点（不会降低）。
pub fn bump_ingest_seq(min: u64) {
    if min > 0 {
        INGEST_SEQ.fetch_max(min, Ordering::AcqRel);
    }
}

/// 传输通道（由服务端按接入入口确定，客户端载荷声明的 transport 一律不作为可信依据）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transport {
    Http,
    File,
    Hook,
    Plugin,
    /// 内置模拟器：永不参与任何验证置位
    Mock,
    /// 人工/调试上报：不作为接入证据
    Manual,
}

impl Transport {
    pub fn as_str(&self) -> &'static str {
        match self {
            Transport::Http => "http",
            Transport::File => "file",
            Transport::Hook => "hook",
            Transport::Plugin => "plugin",
            Transport::Mock => "mock",
            Transport::Manual => "manual",
        }
    }
    /// 是否真实 Agent 事件通道（有资格参与验证置位）。
    pub fn is_real(&self) -> bool {
        matches!(
            self,
            Transport::Http | Transport::File | Transport::Hook | Transport::Plugin
        )
    }

    /// 磁盘暂存重放时还原服务端判定的通道。
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "http" => Some(Transport::Http),
            "file" => Some(Transport::File),
            "hook" => Some(Transport::Hook),
            "plugin" => Some(Transport::Plugin),
            "mock" => Some(Transport::Mock),
            "manual" => Some(Transport::Manual),
            _ => None,
        }
    }
}

/// 自测会话前缀：verify_hook_pipeline 生成的事件使用该前缀，
/// ingest 识别后隔离为 selftest 证据（不置 verified、不计入真实会话）。
const SELFTEST_PREFIX: &str = "taskdock-selftest-";

fn is_selftest_session(session_id: &str) -> bool {
    session_id.starts_with(SELFTEST_PREFIX)
}

/// 联调仓（`--agentctl post`）使用的会话 ID：强制落在自测前缀下。
///
/// 旧实现给每次联调上报造一个 `agentctl-<uuid4>` 并当真实会话入库——验收脚本跑一遍，
/// 全局搜索里就多一条「一串 uuid + 通用机器人图标」的假会话（真实库里已留下两条）。
/// 统一走 `taskdock-selftest-` 前缀后，ingest 按 [`is_selftest_session`] 判为自测证据：
/// 不置 verified、不进真实会话列表、不进全局搜索；需要重复联调同一会话时传显式 ID。
pub fn manual_bridge_session_id(raw: Option<&str>) -> String {
    let raw = raw.map(str::trim).unwrap_or("");
    if raw.is_empty() {
        return format!("{SELFTEST_PREFIX}agentctl-{}", uuid::Uuid::new_v4());
    }
    if raw.starts_with(SELFTEST_PREFIX) {
        raw.to_string()
    } else {
        format!("{SELFTEST_PREFIX}{raw}")
    }
}

/// 历史补录（离线积压重放）判定窗口。
///
/// Hook CLI 在 Task Dock 未运行时会把事件原子写入 `agent-inbox/`，崩溃退出也会把
/// 未落库事件写入 spool；两类文件在下一次启动时按时间顺序重放。若重放的事件时间
/// 比受理时间早超过本窗口，说明它属于**历史补录**而不是当前状态迁移：
/// - 仍写入事件流水与轮次历史（面板可查，不丢数据）；
/// - 不产生桌面通知/语音，也不进入通知收件箱（否则一次积压会连弹十几分钟）；
/// - 活跃状态（running/waiting）按失联语义落为 `disconnected`，不进入实时集合，
///   因此随后的 stale 清理也不会再为它们补一条「连接中断」通知。
///
/// 窗口内的事件（正常批处理延迟、短暂断线重连）保持原有实时语义。
const BACKFILL_MAX_AGE_MINUTES: i64 = 5;

/// 是否为历史补录事件：仅在两端都能解析为 RFC3339 时判定；
/// 时间不可解析时保持实时语义（合法时间已在校验阶段被拒绝）。
fn is_backfill_event(occurred: &str, now: &str) -> bool {
    match (
        DateTime::parse_from_rfc3339(now),
        DateTime::parse_from_rfc3339(occurred),
    ) {
        (Ok(now), Ok(occurred)) => {
            now.signed_duration_since(occurred) > Duration::minutes(BACKFILL_MAX_AGE_MINUTES)
        }
        _ => false,
    }
}

/// 事件来源可信分类（完全由服务端判定，客户端载荷无法设置或提升）。
///
/// 判定依据：来源注册表的 `category`（服务端维护）、接入入口判定的 `Transport`
/// 以及验证器签发的保留会话前缀。客户端最多只能把自己的事件降级为测试数据，
/// 无法把压测/自测/模拟事件伪装成真实 Agent 事件。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventOrigin {
    /// 真实 Agent 通过真实通道产生的事件：唯一能改变真实状态、验证来源、
    /// 进入行动中心与系统通知的分类。
    Real,
    /// 接入向导自测：只证明通道可用，不产生真实状态/通知。
    Selftest,
    /// 性能基准：隐藏来源，不进入真实状态/行动中心/通知，可整体审计清理。
    Benchmark,
    /// 内置模拟器或 mock 来源：永不参与验证。
    Mock,
    /// 人工/调试上报：不作为接入证据。
    Manual,
}

impl EventOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            EventOrigin::Real => "real",
            EventOrigin::Selftest => "selftest",
            EventOrigin::Benchmark => "benchmark",
            EventOrigin::Mock => "mock",
            EventOrigin::Manual => "manual",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "real" => Some(EventOrigin::Real),
            "selftest" => Some(EventOrigin::Selftest),
            "benchmark" => Some(EventOrigin::Benchmark),
            "mock" => Some(EventOrigin::Mock),
            "manual" => Some(EventOrigin::Manual),
            _ => None,
        }
    }

    /// 只有真实事件可以驱动真实 Agent 状态、行动中心与系统通知。
    pub fn is_real(&self) -> bool {
        matches!(self, EventOrigin::Real)
    }
}

/// Agent 统一状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentState {
    Idle,
    Running,
    Waiting,
    Completed,
    Failed,
    Disconnected,
}

impl AgentState {
    pub fn as_str(&self) -> &'static str {
        match self {
            AgentState::Idle => "idle",
            AgentState::Running => "running",
            AgentState::Waiting => "waiting",
            AgentState::Completed => "completed",
            AgentState::Failed => "failed",
            AgentState::Disconnected => "disconnected",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "idle" => Some(AgentState::Idle),
            "running" | "working" | "active" => Some(AgentState::Running),
            "waiting" | "wait" | "paused" => Some(AgentState::Waiting),
            "completed" | "done" | "complete" => Some(AgentState::Completed),
            "failed" | "error" => Some(AgentState::Failed),
            "disconnected" | "offline" | "stale" => Some(AgentState::Disconnected),
            _ => None,
        }
    }
    /// 是否执行终态（受终态保护，不容旧事件回退）。
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            AgentState::Completed | AgentState::Failed | AgentState::Disconnected
        )
    }
    /// 托盘图标聚合优先级（越大越优先）。
    pub fn priority(&self) -> u8 {
        match self {
            AgentState::Failed => 5,
            AgentState::Waiting => 4,
            AgentState::Running => 3,
            AgentState::Completed => 2,
            AgentState::Disconnected => 1,
            AgentState::Idle => 0,
        }
    }
    pub fn label_cn(&self) -> &'static str {
        match self {
            AgentState::Idle => "空闲",
            AgentState::Running => "运行中",
            AgentState::Waiting => "等待处理",
            AgentState::Completed => "本轮完成",
            AgentState::Failed => "执行失败",
            AgentState::Disconnected => "已断开",
        }
    }
    pub fn is_active(&self) -> bool {
        matches!(self, AgentState::Running | AgentState::Waiting)
    }
}

/// Adapter 上报的统一事件（v0.2 扩展字段全部可选，兼容 v0.1 载荷）。
#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct AgentEvent {
    /// 事件 schema 版本（当前 1）
    #[serde(default)]
    pub schema_version: Option<u32>,
    /// Adapter 侧事件唯一 ID（提供则按其幂等去重）
    #[serde(default)]
    pub event_id: Option<String>,
    /// 已注册的来源 ID（codex / trae / qoder / workbuddy / opencode / ...）
    pub source_id: String,
    /// Agent 实例标识（同一 Agent 的多个进程/安装实例分开统计；可选）
    #[serde(default)]
    pub instance_id: Option<String>,
    /// Agent 侧会话 ID
    pub session_id: String,
    /// Agent 侧执行轮次 ID（可选；缺失时按会话内轮次状态机处理）
    #[serde(default)]
    pub run_id: Option<String>,
    /// 子 Agent 场景下的父轮次 ID（可选）
    #[serde(default)]
    pub parent_run_id: Option<String>,
    /// 任务/轮次标题（元数据，非 Prompt 内容）
    #[serde(default)]
    pub task_title: Option<String>,
    /// idle | running | waiting | completed | failed | disconnected
    pub state: String,
    /// 简短状态说明（可选，≤500 字符；禁止携带 Prompt/代码/密钥）
    #[serde(default)]
    pub message: Option<String>,
    /// 执行结束时列出的待处理事项（可选，≤20 条）
    #[serde(default)]
    pub pending_items: Option<Vec<String>>,
    /// 事件发生时间（ISO8601，可选；缺省用服务端接收时间）
    #[serde(default)]
    pub occurred_at: Option<String>,
    /// 服务端受理序号：仅内部使用，客户端 JSON 不可设置。
    /// 同一轮次内以此为因果顺序，数据库按轮次水位拒绝旧事件覆盖新状态。
    #[serde(skip)]
    pub ingest_seq: Option<u64>,
    /// 传输通道声明（兼容字段）：服务端不信任此值，落库与验证一律按接入入口
    /// 的服务端判定（见 `Transport`）。
    #[serde(default)]
    pub transport: Option<String>,
    /// 证据类型：observed（Agent 事件直报）| process（进程推断）| manual
    #[serde(default)]
    pub evidence_type: Option<String>,
    /// 状态置信度 0.0~1.0（默认 1.0）
    #[serde(default)]
    pub confidence: Option<f64>,
}

const MAX_ID_LEN: usize = 128;
const MAX_TITLE_LEN: usize = 200;
const MAX_MSG_LEN: usize = 500;
/// 单批最多逐条弹出的 OS 通知数；其余合并为一条摘要（数据库仍逐条记录）。
const MAX_PENDING: usize = 20;

fn check_id(v: &str, field: &str) -> AppResult<()> {
    if v.is_empty() || v.len() > MAX_ID_LEN {
        return Err(AppError::Validation(format!("{} 长度不合法", field)));
    }
    if !v
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '@' | '/'))
    {
        return Err(AppError::Validation(format!("{} 含有非法字符", field)));
    }
    Ok(())
}

fn check_text(v: &str, field: &str, max: usize) -> AppResult<()> {
    if v.chars().count() > max {
        return Err(AppError::Validation(format!("{} 超过 {} 字符", field, max)));
    }
    Ok(())
}

/// 事件校验：返回规范化后的状态与发生时间。
pub fn validate_event(ev: &AgentEvent) -> AppResult<AgentState> {
    let state = AgentState::parse(&ev.state)
        .ok_or_else(|| AppError::Validation(format!("未知状态: {}", ev.state)))?;
    check_id(&ev.source_id, "source_id")?;
    check_id(&ev.session_id, "session_id")?;
    if let Some(r) = &ev.run_id {
        if !r.trim().is_empty() {
            check_id(r, "run_id")?;
        }
    }
    if let Some(i) = &ev.instance_id {
        if !i.trim().is_empty() {
            check_id(i, "instance_id")?;
        }
    }
    if let Some(p) = &ev.parent_run_id {
        if !p.trim().is_empty() {
            check_id(p, "parent_run_id")?;
        }
    }
    if let Some(e) = &ev.event_id {
        check_text(e, "event_id", 128)?;
    }
    if let Some(t) = &ev.task_title {
        check_text(t, "task_title", MAX_TITLE_LEN)?;
    }
    if let Some(m) = &ev.message {
        check_text(m, "message", MAX_MSG_LEN)?;
    }
    if let Some(items) = &ev.pending_items {
        if items.len() > MAX_PENDING {
            return Err(AppError::Validation("pending_items 超过 20 条".into()));
        }
        for it in items {
            check_text(it, "pending_item", MAX_TITLE_LEN)?;
        }
    }
    if let Some(ts) = &ev.occurred_at {
        DateTime::parse_from_rfc3339(ts)
            .map_err(|_| AppError::Validation("occurred_at 不是合法 ISO8601".into()))?;
    }
    Ok(state)
}

/// 单次接入的结果（供测试断言与调用方判断）。
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct IngestOutcome {
    pub run_row_id: String,
    pub session_row_id: String,
    pub state: AgentState,
    pub prev_state: Option<AgentState>,
    /// 服务端判定的来源可信分类（真实/自测/压测/模拟/人工）。
    pub origin: EventOrigin,
    /// 重复事件：命中幂等去重，未产生任何状态变化
    pub deduplicated: bool,
    /// 迟到事件：occurred_at 早于轮次结束时间，仅记录、不改终态
    pub late: bool,
    /// 历史补录：事件时间明显早于受理时间（离线积压重放）。
    /// 只补流水/历史，不弹通知、不播语音，活跃状态不进入实时集合。
    pub backfill: bool,
    /// 本事务内实际写入的通知；提交后由 AgentHub 送自定义通知窗口展示
    /// （窗口不可用时兜底 OS toast）。kind/title/body 之外携带跳转元数据。
    pub notification: Option<NotificationOut>,
}

/// 一条已落库通知的结构化载荷（与 notification_history 行一一对应）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotificationOut {
    pub kind: String,
    pub title: String,
    pub body: String,
    /// notification_history.id（点击查看后按现有机制标记已读）。
    pub nh_id: String,
    /// agent_runs.id（ref_type = 'agent_run'）。
    pub run_id: Option<String>,
    /// 来源 Agent 与会话（「立即处理/查看详情」跳转用）。
    pub source_id: Option<String>,
    pub session_id: Option<String>,
    /// 来源显示名（卡片展开详情用）。
    pub source_name: String,
    /// 事件原因/错误摘要（失败卡的错误原因、等待卡的等待原因；不写历史正文）。
    pub detail: Option<String>,
    /// 任务标题（仅用于语音播报；默认不持久化、不写通知历史正文之外的日志）。
    pub task_title: Option<String>,
}

/// 事件幂等键：Adapter 提供事件 ID 时按 ID；否则按内容签名。
fn dedupe_key(ev: &AgentEvent, state: AgentState, occurred: &str) -> String {
    if let Some(eid) = ev
        .event_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return format!("eid:{}:{}", ev.source_id, eid);
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    use std::hash::{Hash, Hasher};
    let run = ev.run_id.as_deref().map(str::trim).unwrap_or("");
    let inst = ev.instance_id.as_deref().map(str::trim).unwrap_or("");
    (
        &ev.source_id,
        inst,
        &ev.session_id,
        run,
        state.as_str(),
        occurred,
        ev.message.as_deref().unwrap_or(""),
        ev.task_title.as_deref().unwrap_or(""),
        ev.pending_items.as_ref().map(|p| p.len()).unwrap_or(0),
    )
        .hash(&mut hasher);
    format!("sig:{}:{:016x}", ev.source_id, hasher.finish())
}

fn normalize_ts(raw: &str) -> String {
    // 统一为 UTC RFC3339（可比字符串排序）
    DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.with_timezone(&Utc).to_rfc3339())
        .unwrap_or_else(|_| raw.to_string())
}

mod cleanup;
mod hub;
mod ingest;

pub use cleanup::*;
pub use hub::*;
pub use ingest::*;

#[cfg(test)]
mod tests;
