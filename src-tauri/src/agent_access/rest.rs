//! 本地 REST API（默认关闭，仅监听 127.0.0.1）。
//!
//! 安全约束：
//! - 远程访问本轮不实现：只绑定环回地址，设置项里只有「未开放」；
//! - 必须携带 `Authorization: Bearer tdm_...`（Agent Token，库内只存 SHA-256）；
//! - 拒绝带 `Origin` 的请求，不返回 CORS 头（浏览器页面无法直接调用）；
//! - 普通 body ≤ 1MiB；知识创建/更新容纳 2MiB 正文的 JSON 最坏转义及 1MiB 封套，
//!   Content-Length 与流式累计双重校验（缺 Content-Length 也受限）；
//!   请求预算 20s（body 读取与 dispatch 共享同一 deadline，超时 408）、
//!   限流 120 次/分（固定窗口）、POST 支持 `Idempotency-Key` 24h（指纹 + 进行中占位）。
//!
//! 生命周期：连接任务与「迟到完成」后台任务统一登记进任务表，`stop()` 依次
//! 停止接受新连接 → 有界 drain 活跃请求 → 取消剩余任务 → 清理状态。
//!
//! 超时语义：超时**不等于**业务事务已回滚（事务可能已 commit，只是响应还没
//! 写回）。因此超时后保留幂等占位，业务执行在后台宽限期内继续跑完并写缓存；
//! 客户端重试只会拿到重放结果或 409，绝不重复写业务数据。
//!
//! 路由与 `ROUTES` 常量共用，`/api/v1/openapi.json` 由同一份数据生成，避免文档漂移。

pub(crate) use std::collections::HashMap;
pub(crate) use std::convert::Infallible;
pub(crate) use std::sync::atomic::{AtomicU64, Ordering};
pub(crate) use std::sync::{Arc, Mutex, OnceLock};
pub(crate) use std::time::{Duration, Instant};

pub(crate) use bytes::Bytes;
pub(crate) use http_body_util::{BodyExt, Full};
pub(crate) use hyper::body::Incoming;
pub(crate) use hyper::header::{AUTHORIZATION, CONTENT_TYPE};
pub(crate) use hyper::service::service_fn;
pub(crate) use hyper::{Request, Response, StatusCode};
pub(crate) use hyper_util::rt::TokioIo;
pub(crate) use rusqlite::OptionalExtension;
pub(crate) use serde::Deserialize;
pub(crate) use serde_json::{json, Value};
pub(crate) use tokio::net::TcpListener;
pub(crate) use tokio::sync::Notify;

pub(crate) use crate::db::{Db, Settings};
pub(crate) use crate::error::{AppError, AppResult};
pub(crate) use crate::mcp::auth::{self, McpAgentRow};
pub(crate) use crate::mcp::permissions::Capability;

pub(crate) use super::SCHEMA_VERSION;
pub(crate) use super::{
    context, domain_rest, domains,
    domains::{comic, development, game, general, novel},
    error_code, handoff, http_status, operations, permissions as perms, service, store,
    sync as file_sync, workspace, Envelope, Identity, Meta, Page, Principal, Source,
};

pub const MAX_BODY: usize = 1024 * 1024;
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
pub const RATE_LIMIT_PER_MIN: u32 = 120;
pub const BASE_PATH: &str = "/api/v1";

/// 实际生效的请求预算。测试构建缩短到 2s（并行测试套件负载较高时仍能稳定
/// 区分「慢请求」与「正常请求」），生产路径没有任何环境变量后门，
/// 恒等于 `REQUEST_TIMEOUT`。
#[cfg(test)]
pub(crate) const REQUEST_TIMEOUT_EFFECTIVE: Duration = Duration::from_secs(2);
#[cfg(not(test))]
pub(crate) const REQUEST_TIMEOUT_EFFECTIVE: Duration = REQUEST_TIMEOUT;

/// 幂等占位的进行中租约（秒）：执行者崩溃后最多占用 Key 5 分钟。
const IDEMPOTENCY_LEASE_SECS: i64 = 300;
/// 幂等结果缓存寿命（小时）。
const IDEMPOTENCY_TTL_HOURS: i64 = 24;
/// 相同 Key 正在处理时的有界等待上限与轮询间隔。
const IN_PROGRESS_WAIT: Duration = Duration::from_secs(2);
const IN_PROGRESS_POLL: Duration = Duration::from_millis(25);
/// 停止监听的有界等待（以监听任务结束计数为准，不看端口能否再绑）。
const STOP_TIMEOUT: Duration = Duration::from_secs(2);
/// 停止时等待「活跃请求任务」结束的有界 drain 预算。
const DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
/// 取消剩余任务后等待取消真正生效的短预算。
const CANCEL_SETTLE: Duration = Duration::from_millis(500);
/// 请求超时后的「迟到完成」宽限期。
///
/// 超时**不等于**业务事务已回滚：业务写入在 `with_transaction` 内，事务可能
/// 已经 commit，只是响应还没写回客户端。此时若释放幂等占位，客户端用同一个
/// `Idempotency-Key` 重试就会把业务写入**执行两次**。
/// 因此超时后业务执行在后台继续跑（登记进统一任务表），给出这段时间把结论
/// 写进幂等缓存；有界，不允许无限执行。
const LATE_GRACE: Duration = Duration::from_secs(10);

/// 路由表：`(method, path, summary)`。openapi 与 dispatch 都以此为真源。
pub const ROUTES: &[(&str, &str, &str)] = &[
    ("GET", "/api/v1/status", "系统与工作空间状态"),
    ("GET", "/api/v1/manifest", "Agent 工作空间 manifest"),
    ("GET", "/api/v1/openapi.json", "本 API 的 OpenAPI 描述"),
    (
        "GET",
        "/api/v1/projects",
        "项目列表（每个项目根一行，含 activePlanId）",
    ),
    ("POST", "/api/v1/projects", "创建项目（需 projects.create）"),
    (
        "GET",
        "/api/v1/projects/{id}",
        "项目详情（项目根 + activePlanId）",
    ),
    (
        "PATCH",
        "/api/v1/projects/{id}",
        "更新项目根（需 projects.write 与 expectedRevision）",
    ),
    ("GET", "/api/v1/projects/{id}/status", "项目状态与下一步"),
    (
        "GET",
        "/api/v1/tasks",
        "任务列表（支持 project/status/search/limit/offset）",
    ),
    ("GET", "/api/v1/tasks/{id}", "任务详情"),
    ("POST", "/api/v1/tasks", "创建任务，可指定 project_id"),
    ("POST", "/api/v1/tasks/{id}/link", "关联任务与 project_id"),
    (
        "POST",
        "/api/v1/tasks/{id}/unlink",
        "解除任务与 project_id 的关联",
    ),
    (
        "PATCH",
        "/api/v1/tasks/{id}",
        "更新任务（需 base_revision）",
    ),
    ("POST", "/api/v1/tasks/{id}/complete", "完成任务"),
    ("GET", "/api/v1/plans", "规划列表"),
    ("GET", "/api/v1/plans/current", "当前规划"),
    ("GET", "/api/v1/plans/{planId}", "规划详情（严格计划 ID）"),
    (
        "PATCH",
        "/api/v1/plans/{planId}",
        "更新计划执行状态/排序（严格计划 ID，需 expectedRevision）",
    ),
    ("GET", "/api/v1/knowledge/search", "知识检索"),
    ("GET", "/api/v1/knowledge/{id}", "知识文档"),
    ("POST", "/api/v1/knowledge", "写入知识"),
    (
        "PATCH",
        "/api/v1/knowledge/{id}",
        "更新知识（需 base_revision）",
    ),
    ("GET", "/api/v1/decisions", "决策列表（需 decisions.read）"),
    (
        "GET",
        "/api/v1/decisions/{id}",
        "决策详情（需 decisions.read）",
    ),
    (
        "POST",
        "/api/v1/decisions",
        "记录决策（需 decisions.write）",
    ),
    ("GET", "/api/v1/context", "上下文（Markdown 或 JSON）"),
    ("GET", "/api/v1/context/search", "上下文关键词过滤"),
    ("GET", "/api/v1/agents/handoffs", "交接列表"),
    ("POST", "/api/v1/agents/handoffs", "创建交接"),
    ("GET", "/api/v1/agents/handoffs/{id}", "交接详情"),
    ("POST", "/api/v1/agents/handoffs/{id}/accept", "接收交接"),
    ("POST", "/api/v1/agents/handoffs/{id}/reject", "拒绝交接"),
    ("POST", "/api/v1/agents/handoffs/{id}/complete", "完成交接"),
    ("GET", "/api/v1/agents/reports", "工作报告列表"),
    ("POST", "/api/v1/agents/reports", "提交工作报告"),
    (
        "GET",
        "/api/v1/agents/activity",
        "Agent 活动记录（按授权过滤）",
    ),
    ("GET", "/api/v1/sync/status", "同步状态（需 projects.read）"),
    (
        "GET",
        "/api/v1/sync/conflicts",
        "冲突列表（需 projects.read）",
    ),
    ("POST", "/api/v1/sync/conflicts/{id}/resolve", "解决冲突"),
    ("POST", "/api/v1/sync/scan", "立即扫描导入目录"),
    (
        "GET",
        "/api/v1/projects/{id}/domain-manifest",
        "项目领域能力 Manifest",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/novel/chapters",
        "小说章节摘要列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/novel/chapters/{chapterId}",
        "单章元信息",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/novel/chapters/{chapterId}/content",
        "单章正文",
    ),
    (
        "PUT",
        "/api/v1/projects/{id}/novel/chapters/{chapterId}/content",
        "更新单章正文",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/novel/characters",
        "小说人物列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/novel/worldview",
        "小说世界观列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/novel/refs",
        "小说章节实体引用列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/episodes",
        "漫剧剧集列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/episodes/{episodeId}",
        "漫剧剧集详情",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/episodes/{episodeId}/script",
        "分页读取漫剧剧本正文",
    ),
    (
        "PUT",
        "/api/v1/projects/{id}/comic/episodes/{episodeId}/script",
        "全文替换漫剧剧本正文",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/prompts",
        "漫剧提示词模板列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/prompts/{promptVersionId}",
        "漫剧提示词版本正文",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/skill-snapshots",
        "漫剧 Skill 快照列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/skill-snapshots/{snapshotId}",
        "漫剧 Skill 快照正文",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/generation-runs",
        "漫剧外部生成记录列表",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/comic/generation-runs",
        "登记漫剧外部生成记录",
    ),
    ("GET", "/api/v1/projects/{id}/comic/shots", "漫剧镜头列表"),
    (
        "PUT",
        "/api/v1/projects/{id}/comic/shots/{shotId}",
        "受控更新漫剧分镜",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/media-versions",
        "漫剧素材版本列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/characters",
        "漫剧角色列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/comic/characters/{characterId}",
        "漫剧角色详情",
    ),
    ("GET", "/api/v1/projects/{id}/comic/scenes", "漫剧场景列表"),
    (
        "GET",
        "/api/v1/projects/{id}/comic/scenes/{sceneId}",
        "漫剧场景详情",
    ),
    (
        "PUT",
        "/api/v1/projects/{id}/comic/media-versions/{mediaId}",
        "更新素材版本元信息",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/comic/media-versions/{mediaId}/adopt",
        "采用素材版本",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/facts",
        "游戏已登记引擎事实",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/game/facts",
        "确认游戏项目引擎",
    ),
    ("GET", "/api/v1/projects/{id}/game/assets", "游戏资源列表"),
    (
        "GET",
        "/api/v1/projects/{id}/game/builds",
        "游戏构建记录列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/tests",
        "游戏测试记录列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/general/milestones",
        "通用工作台里程碑列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/general/materials",
        "通用资料登记列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/general/materials/{materialId}",
        "通用资料摘要与版本",
    ),
    ("GET", "/api/v1/projects/{id}/general/stats", "通用项目统计"),
    (
        "GET",
        "/api/v1/projects/{id}/development/summary",
        "开发项目摘要",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/development/git-snapshot",
        "最新已保存 Git 快照",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/development/task-evidence",
        "任务的开发交接与人工验收证据",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/development/build-trace",
        "任务已关联构建的台账摘要",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/development/items",
        "开发事项分页列表",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/development/items/{itemId}",
        "开发事项详情",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/development/items",
        "创建开发事项",
    ),
    (
        "PUT",
        "/api/v1/projects/{id}/development/items/{itemId}",
        "更新开发事项（需 expected_revision）",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/game/assets",
        "登记或更新游戏资源引用",
    ),
    ("POST", "/api/v1/projects/{id}/game/builds", "登记构建结果"),
    ("POST", "/api/v1/projects/{id}/game/tests", "登记测试结果"),
    (
        "POST",
        "/api/v1/projects/{id}/general/milestones",
        "创建或更新通用里程碑",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/general/materials",
        "登记链接或更新通用资料元信息",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/development/task-links",
        "关联开发任务与已有证据",
    ),
];

/// 真实运行状态。与「配置期望运行」分开：`enabled=true` 不代表正在监听。
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RestRuntimeStatus {
    Stopped,
    Starting,
    Listening,
    Failed,
    Stopping,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RestStatus {
    pub enabled: bool,
    pub running: bool,
    pub state: RestRuntimeStatus,
    /// 实际生效端口；未监听时回退为配置端口。
    pub port: u16,
    pub configured_port: u16,
    pub bound_port: Option<u16>,
    pub base_url: String,
    pub openapi_url: String,
    pub last_error: Option<String>,
    pub started_at: Option<String>,
    pub request_count: u64,
    pub rejected_count: u64,
    pub remote_allowed: bool,
}

mod body;
mod dispatch;
mod handle;
mod http;
mod idempotency;
#[cfg(test)]
mod knowledge_transport_tests;
mod lifecycle;
mod openapi;
mod state;

pub(crate) use body::*;
pub(crate) use dispatch::*;
pub(crate) use handle::*;
pub(crate) use http::*;
pub(crate) use idempotency::*;
pub(crate) use lifecycle::*;
pub(crate) use openapi::*;
pub(crate) use state::*;
