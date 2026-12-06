//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计与 bridge 降级。

//! MCP 模块测试：授权、项目隔离、并发冲突、幂等、审计、bridge 传输降级。
//!
//! 端到端（真实子进程 spawn `--mcp-server`）见 src-tauri/tests/mcp_e2e.rs。

pub(crate) use std::sync::{Arc, Mutex};

pub(crate) use serde_json::{json, Value};

pub(crate) use crate::commands::planning::{
    create_feature_impl, create_project_impl, create_project_outcome_impl, ProjectInput,
};
pub(crate) use crate::db::Db;
pub(crate) use crate::error::AppResult;
pub(crate) use crate::mcp::auth::{self, McpAgentRow, McpScope};
pub(crate) use crate::mcp::bridge::{ToolRpcError, TransportFailure};
pub(crate) use crate::mcp::tools::{run_tool_call, ToolCtx};
pub(crate) use crate::mcp::{write_transport_config, PlanningChanged};

mod common;
pub(crate) use common::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
mod task_context_selection;
