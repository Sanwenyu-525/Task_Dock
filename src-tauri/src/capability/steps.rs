//! 能力步骤执行器（KnowledgeSearch / McpTool / SaveNote 的唯一实现）。
//!
//! 能力配方（Recipe）只负责模板、顺序调度与运行记录，步骤执行统一走本模块；
//! 工作流侧如需要同类步骤，也应调用这里，避免出现第二套执行逻辑。
//!
//! 授权边界：MCP 步骤不自行判定风险、不绕过 Server `enabled`、不直连 Server，
//! 一律复用 [`super::external_mcp::call_tool_with_policy`] 唯一策略入口；
//! 禁用 Server、Medium/Unknown 首次确认、High 每次确认都由该入口统一处理。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::db::Db;
use crate::error::AppResult;

use super::external_mcp::{self, McpSubject};
use super::{check_text, truncate_chars};

const MAX_STEP_OUTPUT_CHARS: usize = 8000;

#[derive(Clone, Copy)]
pub enum KnowledgeExecutionScope<'a> {
    Global,
    Project(&'a str),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum CapabilityStep {
    KnowledgeSearch {
        #[serde(default)]
        kb_ids: Vec<String>,
        query: String,
        #[serde(default = "default_limit")]
        limit: u32,
    },
    McpTool {
        server_id: String,
        tool_name: String,
        #[serde(default)]
        args: Value,
        #[serde(default)]
        high_risk: bool,
    },
    SaveNote {
        title: String,
    },
}

fn default_limit() -> u32 {
    5
}

impl CapabilityStep {
    pub fn kind(&self) -> &'static str {
        match self {
            CapabilityStep::KnowledgeSearch { .. } => "knowledge_search",
            CapabilityStep::McpTool { .. } => "mcp_tool",
            CapabilityStep::SaveNote { .. } => "save_note",
        }
    }
}

/// 单步执行结果。
///
/// `status`：
/// - `succeeded`：步骤成功；
/// - `failed`：确定性失败（只读步骤报错、参数非法、工具返回 isError 等）；
/// - `indeterminate`：可能已产生外部副作用但结果未知，**不自动重试**；
/// - `blocked`：被策略阻断（Server 禁用、令牌无效/过期/不匹配），未发起调用；
/// - `needs_approval`：需要用户确认，`approval` 为待消费的一次性令牌。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepExecution {
    pub status: String,
    pub output: Value,
    pub error: Option<String>,
    pub duration_ms: i64,
    pub risk_level: String,
    pub approval: Option<String>,
}

impl StepExecution {
    fn succeeded(output: Value, duration_ms: i64, risk_level: &str) -> Self {
        Self {
            status: "succeeded".into(),
            output,
            error: None,
            duration_ms,
            risk_level: risk_level.into(),
            approval: None,
        }
    }

    fn failed(message: String, duration_ms: i64, risk_level: &str) -> Self {
        Self {
            status: "failed".into(),
            output: Value::Null,
            error: Some(message),
            duration_ms,
            risk_level: risk_level.into(),
            approval: None,
        }
    }
}

/// 执行单个能力步骤。
///
/// `previous` 是本步骤之前已完成步骤的输出（SaveNote 汇总用）；
/// `approval` 是调用方持有的一次性授权令牌（由策略入口签发），`None` 表示无令牌。
pub fn execute_step(
    db: &Db,
    run_id: &str,
    step: &CapabilityStep,
    previous: &[(String, Value)],
    approval: Option<&str>,
) -> AppResult<StepExecution> {
    execute_step_scoped(
        db,
        run_id,
        step,
        previous,
        approval,
        KnowledgeExecutionScope::Global,
    )
}

pub fn execute_step_scoped(
    db: &Db,
    run_id: &str,
    step: &CapabilityStep,
    previous: &[(String, Value)],
    approval: Option<&str>,
    scope: KnowledgeExecutionScope<'_>,
) -> AppResult<StepExecution> {
    let started = std::time::Instant::now();
    let (project_id, search_scope) = match scope {
        KnowledgeExecutionScope::Global => (None, "global"),
        KnowledgeExecutionScope::Project(project) => (Some(project), "project"),
    };
    match step {
        CapabilityStep::KnowledgeSearch {
            kb_ids,
            query,
            limit,
        } => match super::knowledge::search_scoped_impl(
            db,
            query,
            kb_ids,
            None,
            project_id,
            search_scope,
            *limit,
            0,
        ) {
            Ok(page) => Ok(StepExecution::succeeded(
                json!({
                    "query": page.query,
                    "total": page.total,
                    "hits": page.hits.iter().map(|hit| json!({
                        "docId": hit.doc_id,
                        "kbId": hit.kb_id,
                        "title": hit.title,
                        "source": hit.source_path,
                        "snippet": hit.snippet,
                        "offset": hit.chunk_offset,
                    })).collect::<Vec<_>>()
                }),
                started.elapsed().as_millis() as i64,
                "low",
            )),
            Err(error) => Ok(StepExecution::failed(
                truncate_chars(&error.to_string(), 500),
                started.elapsed().as_millis() as i64,
                "low",
            )),
        },
        CapabilityStep::McpTool {
            server_id,
            tool_name,
            args,
            ..
        } => execute_mcp_step(
            db,
            run_id,
            server_id,
            tool_name,
            &args.to_string(),
            approval,
            started,
        ),
        CapabilityStep::SaveNote { title } => {
            let mut body = String::new();
            body.push_str("# 配方运行结果\n\n");
            for (kind, output) in previous {
                body.push_str(&format!(
                    "## 步骤 · {kind}\n\n```json\n{}\n```\n\n",
                    serde_json::to_string_pretty(output).unwrap_or_default()
                ));
            }
            let content = truncate_chars(&body, 190_000);
            match crate::notes::store::create(
                db,
                crate::notes::store::CreateNoteInput {
                    title: Some(check_text(title, "笔记标题", 200)?),
                    content: Some(content),
                    category_id: None,
                },
            ) {
                Ok(note) => Ok(StepExecution::succeeded(
                    json!({ "noteId": note.id, "title": note.title }),
                    started.elapsed().as_millis() as i64,
                    "low",
                )),
                Err(error) => Ok(StepExecution::failed(
                    truncate_chars(&error.to_string(), 500),
                    started.elapsed().as_millis() as i64,
                    "low",
                )),
            }
        }
    }
}

/// MCP 步骤：唯一授权入口统一判定风险、禁用与令牌校验；本函数不重复策略判断。
fn execute_mcp_step(
    db: &Db,
    run_id: &str,
    server_id: &str,
    tool_name: &str,
    args_json: &str,
    approval: Option<&str>,
    started: std::time::Instant,
) -> AppResult<StepExecution> {
    let outcome = external_mcp::call_tool_with_policy(
        db,
        server_id,
        tool_name,
        args_json,
        McpSubject::Recipe {
            run_id: run_id.to_string(),
        },
        approval,
    )?;
    let duration_ms = started.elapsed().as_millis() as i64;
    let risk_level = outcome.risk_level.clone();

    match outcome.status.as_str() {
        "ok" => {
            let Some(report) = outcome.report else {
                return Ok(StepExecution::failed(
                    "MCP 调用缺少调用报告".into(),
                    duration_ms,
                    &risk_level,
                ));
            };
            if !report.ok || report.is_error || report.error.is_some() || outcome.error.is_some() {
                return Ok(StepExecution::failed(
                    report.error.or(outcome.error).unwrap_or_else(|| "MCP 工具调用未成功".into()),
                    duration_ms,
                    &risk_level,
                ));
            }
            Ok(StepExecution::succeeded(
                json!({
                    "tool": tool_name,
                    "durationMs": report.duration_ms,
                    "content": report.content,
                }),
                duration_ms,
                &risk_level,
            ))
        }
        "confirmation_required" => Ok(StepExecution {
            status: "needs_approval".into(),
            output: Value::Null,
            error: Some(outcome.confirmation_reason),
            duration_ms,
            risk_level,
            approval: outcome.authorization_id,
        }),
        "denied" => Ok(StepExecution {
            status: "blocked".into(),
            output: Value::Null,
            error: outcome
                .error
                .or_else(|| Some("确认令牌无效、已过期或与本次调用不匹配".into())),
            duration_ms,
            risk_level,
            approval: None,
        }),
        "disabled" => Ok(StepExecution {
            status: "blocked".into(),
            output: Value::Null,
            error: outcome.error.or_else(|| Some("Server 已禁用".into())),
            duration_ms,
            risk_level,
            approval: None,
        }),
        // 结果是否未知由传输层的发送/响应证据判定，不能按工具风险等级猜测。
        _ => {
            let indeterminate = outcome.status == "indeterminate";
            Ok(StepExecution {
                status: if indeterminate {
                    "indeterminate".to_string()
                } else {
                    "failed".to_string()
                },
                output: Value::Null,
                error: outcome.error.or_else(|| Some("MCP 工具调用失败".into())),
                duration_ms,
                risk_level,
                approval: None,
            })
        }
    }
}

/// 输出超过上限时截断为可追溯的预览，避免运行记录被大结果撑爆。
pub fn cap_step_output(output: Value) -> Value {
    let serialized = output.to_string();
    if serialized.len() > 32 * 1024 {
        json!({
            "truncated": true,
            "preview": truncate_chars(&serialized, MAX_STEP_OUTPUT_CHARS)
        })
    } else {
        output
    }
}
