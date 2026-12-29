//! 开发工作台命令层（v48）：开发项目登记、git 只读探测、交接文档版本、
//! 敏感内容扫描与验收记录。
//!
//! 语义约定：
//! - dev_projects 与 tasks/planning 是弱关联：本层不校验任务/规划是否存在，
//!   失效展示由前端读侧负责；
//! - dev_handoff_packs 按版本追加，旧版本永不覆盖：task_id 有值时以 task_id
//!   为版本键，task_id 为空时以 title 为版本键；
//! - dev_acceptance_records 只追加不修改；subject_kind/verdict 由命令层先校验，
//!   数据库 CHECK 兜底拦截；
//! - 交接文档入库前由前端调用 dev_handoff_secret_scan 预检，扫描结果只含
//!   位置与类型，不含命中原文。

use rusqlite::{params, OptionalExtension};

use serde::Serialize;

use std::path::Path;

use std::sync::Arc;

use tauri::State;

use crate::agents::now_iso;

use crate::db::Db;

use crate::devwork::git::{self, DevGitInfo};

use crate::devwork::secrets::{self, SecretFinding};

use crate::error::{AppError, AppResult};

/// 合法的验收对象类型（与迁移 v48 的 CHECK 约束保持一致）。
pub const SUBJECT_KINDS: &[&str] = &["task", "planning_feature"];

/// 合法的验收结论（与迁移 v48 的 CHECK 约束保持一致）。
pub const VERDICTS: &[&str] = &["pass", "fail", "blocked", "not_verified"];

// ── 返回模型 ─────────────────────────────────────────────────────────

// ── 命令响应包装 ─────────────────────────────────────────────────────

// ── 行映射与公共校验 ─────────────────────────────────────────────────

/// 交接包读取的公共 SELECT：LEFT JOIN 会话表派生标题与有效性，
/// 会话/来源被删除时标题为 NULL、available=0（历史版本仍原样保留）。
const HANDOFF_SELECT: &str = "SELECT p.id, p.task_id, p.title, p.version, p.content_md,
        p.source_summary, p.secret_scan, p.created_at,
        p.agent_source_id, p.agent_session_external_id,
        s.title AS agent_session_title,
        (s.id IS NOT NULL) AS agent_session_available
 FROM dev_handoff_packs p
 LEFT JOIN agent_sessions s
   ON s.source_id = p.agent_source_id
  AND s.external_id = p.agent_session_external_id";

// ── 开发项目 ─────────────────────────────────────────────────────────

// ── git 只读探测 ─────────────────────────────────────────────────────

// ── 交接文档 ─────────────────────────────────────────────────────────

// ── 敏感内容扫描 ─────────────────────────────────────────────────────

// ── 验收记录 ─────────────────────────────────────────────────────────

// ── Agent 已完成轮次（待人工验收候选）────────────────────────────────

// ── Tauri 命令（参数名由前端 invoke 以 camelCase 传入）────────────────

#[tauri::command(async)]
pub fn dev_project_list(db: State<'_, Arc<Db>>) -> AppResult<DevProjectList> {
    Ok(DevProjectList {
        projects: dev_project_list_impl(&db)?,
    })
}

#[tauri::command(async)]
pub fn dev_project_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    name: String,
    root_path: String,
    note: Option<String>,
) -> AppResult<DevProjectSaved> {
    Ok(DevProjectSaved {
        project: dev_project_save_impl(&db, id, name, root_path, note)?,
    })
}

#[tauri::command(async)]
pub fn dev_project_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<DevOk> {
    dev_project_delete_impl(&db, &id)?;
    Ok(DevOk { ok: true })
}

#[tauri::command(async)]
pub fn dev_project_probe(root_path: String) -> DevGitInfo {
    dev_project_probe_impl(root_path)
}

#[tauri::command(async)]
pub fn dev_handoff_save(
    db: State<'_, Arc<Db>>,
    task_id: Option<String>,
    title: String,
    content_md: String,
    source_summary: Option<String>,
    secret_scan: Option<String>,
    agent_source_id: Option<String>,
    agent_session_external_id: Option<String>,
) -> AppResult<DevHandoffSaved> {
    Ok(DevHandoffSaved {
        pack: dev_handoff_save_impl(
            &db,
            task_id,
            title,
            content_md,
            source_summary,
            secret_scan,
            agent_source_id,
            agent_session_external_id,
        )?,
    })
}

#[tauri::command(async)]
pub fn dev_handoff_list(
    db: State<'_, Arc<Db>>,
    task_id: Option<String>,
    limit: Option<i64>,
) -> AppResult<DevHandoffList> {
    Ok(DevHandoffList {
        packs: dev_handoff_list_impl(&db, task_id, limit)?,
    })
}

#[tauri::command(async)]
pub fn dev_handoff_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<DevHandoffGot> {
    Ok(DevHandoffGot {
        pack: dev_handoff_get_impl(&db, &id)?,
    })
}

#[tauri::command(async)]
pub fn dev_handoff_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<DevOk> {
    dev_handoff_delete_impl(&db, &id)?;
    Ok(DevOk { ok: true })
}

#[tauri::command(async)]
pub fn dev_handoff_secret_scan(texts: Vec<String>) -> DevSecretScan {
    dev_handoff_secret_scan_impl(texts)
}

#[tauri::command(async)]
pub fn dev_acceptance_record_create(
    db: State<'_, Arc<Db>>,
    subject_kind: String,
    subject_id: String,
    verdict: String,
    summary: String,
    evidence: Option<Vec<String>>,
    agent_source_id: Option<String>,
    agent_session_external_id: Option<String>,
    agent_run_external_id: Option<String>,
) -> AppResult<DevAcceptanceSaved> {
    Ok(DevAcceptanceSaved {
        record: dev_acceptance_record_create_impl(
            &db,
            subject_kind,
            subject_id,
            verdict,
            summary,
            evidence,
            agent_source_id,
            agent_session_external_id,
            agent_run_external_id,
        )?,
    })
}

#[tauri::command(async)]
pub fn dev_acceptance_agent_runs(
    db: State<'_, Arc<Db>>,
    task_id: String,
    limit: Option<i64>,
) -> AppResult<DevAgentRunCandidates> {
    dev_acceptance_agent_runs_impl(&db, task_id, limit)
}

#[tauri::command(async)]
pub fn dev_acceptance_record_list(
    db: State<'_, Arc<Db>>,
    subject_kind: Option<String>,
    subject_id: Option<String>,
    limit: Option<i64>,
) -> AppResult<DevAcceptanceList> {
    Ok(DevAcceptanceList {
        records: dev_acceptance_record_list_impl(&db, subject_kind, subject_id, limit)?,
    })
}

#[cfg(test)]
mod tests;

mod part_01;

pub use part_01::*;
