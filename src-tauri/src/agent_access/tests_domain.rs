//! Phase 1 领域架构验收：Manifest 授权、MCP 写事务、revision、分页与数据最小化。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::agent_access::store::NoGuard;
use crate::commands::project_workspace::{
    workspace_item_list_impl, workspace_item_save_checked_impl,
};
use crate::db::Db;
use crate::mcp::auth as mcp_auth;
use crate::mcp::permissions as mcp_perm;
use crate::mcp::tools::{run_tool_call, ToolCtx};

use super::domains::{comic, development, manifest, novel, registry};
use super::{domain_cli, domain_rest, Principal, Source};
use super::{
    error_code, http_status, operations, rest, sync, tests_v82_rest, Identity, ImportGrant, Page,
};

mod common;
pub(crate) use common::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
mod part_06;
mod novel_faction_membership;

mod game_quality;
