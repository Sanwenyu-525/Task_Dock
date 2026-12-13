//! 只对真实开发项目中绑定任务的交接收紧写入规则。调用方持有写事务。
use super::{
    is_local_coordinator, perms, store, validation, AppError, AppResult, Capability, Principal,
};
use crate::development_lifecycle::task_execution::check_writable_task;
use rusqlite::Connection;

pub(crate) fn require_task_agent(conn: &Connection, root: &str, row_id: &str) -> AppResult<()> {
    for capability in [Capability::HandoffsRead, Capability::HandoffsWrite] {
        perms::require_agent_in_conn(conn, row_id, capability, root).map_err(
            |error| match error {
                AppError::Agent(message) => AppError::Forbidden(message),
                other => other,
            },
        )?;
    }
    Ok(())
}

fn development_task<'a>(
    conn: &Connection,
    project: &str,
    task: Option<&'a str>,
    expected_root: Option<&str>,
) -> AppResult<Option<(String, &'a str)>> {
    let Some(task) = task.filter(|id| !id.is_empty() && !project.is_empty()) else {
        return Ok(None);
    };
    let root = perms::resolve_project_root(conn, project)?
        .ok_or_else(|| AppError::NotFound("交接项目已不存在".into()))?;
    if expected_root.is_some_and(|expected| expected != root) {
        return Err(AppError::Conflict("交接项目已变化".into()));
    }
    let development: bool = conn.query_row(
        "SELECT kind='development' FROM workspace_projects WHERE id=?1",
        [&root],
        |row| row.get(0),
    )?;
    if !development {
        return Ok(None);
    }
    if task.trim() != task {
        return Err(validation("交接任务标识不能包含首尾空白"));
    }
    Ok(Some((root, task)))
}

fn registered(conn: &Connection, row: &str, name: &str) -> AppResult<()> {
    let valid: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM mcp_agents WHERE id=?1 AND agent_id=?2 AND revoked_at IS NULL)",
        [row, name], |r| r.get(0),
    )?;
    if !valid {
        return Err(AppError::Forbidden("Agent 注册身份已失效".into()));
    }
    Ok(())
}

fn check_writer(conn: &Connection, principal: &Principal, root: &str) -> AppResult<()> {
    perms::require_in_conn(conn, principal, Capability::HandoffsWrite, root)?;
    if let Some(grant) = &principal.import {
        perms::check_import_project_scope(grant, root)?;
        if grant.agent_row_id != principal.agent_row_id
            || !grant.capabilities.contains(&Capability::HandoffsWrite)
        {
            return Err(AppError::Forbidden(
                "交接导入授权与当前身份或能力不一致".into(),
            ));
        }
    }
    if principal.is_agent() {
        let row = principal
            .agent_row_id
            .as_deref()
            .ok_or_else(|| AppError::Forbidden("缺少 Agent 身份".into()))?;
        registered(conn, row, principal.agent_id.trim())?;
        if principal.import.is_some() {
            perms::require_agent_in_conn(conn, row, Capability::HandoffsWrite, root)?;
        }
    }
    Ok(())
}

pub(super) fn check_create(
    conn: &Connection,
    principal: &Principal,
    input: &store::HandoffInput,
    project_id: &str,
    target: &(Option<String>, String),
) -> AppResult<()> {
    let Some((root, task)) = development_task(
        conn,
        input.project_id.as_deref().unwrap_or_default().trim(),
        input.task_id.as_deref(),
        Some(project_id),
    )?
    else {
        return Ok(());
    };
    check_writer(conn, principal, &root)?;
    check_writable_task(conn, &root, task, true)?;
    let row = target
        .0
        .as_deref()
        .ok_or_else(|| AppError::Forbidden("缺少目标 Agent 注册身份".into()))?;
    registered(conn, row, &target.1)?;
    require_task_agent(conn, &root, row)
}

fn check_actor(
    conn: &Connection,
    principal: &Principal,
    handoff: &store::Handoff,
    root: &str,
    cancel: bool,
) -> AppResult<()> {
    check_writer(conn, principal, root)?;
    let (creator, target): (Option<String>, Option<String>) = conn.query_row(
        "SELECT from_agent_row_id, to_agent_row_id FROM agent_handoffs WHERE id=?1",
        [&handoff.id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let expected = if cancel { &creator } else { &target };
    if !is_local_coordinator(principal)
        && (!principal.is_agent() || expected.is_none() || expected != &principal.agent_row_id)
    {
        return Err(AppError::Forbidden(
            "当前身份与交接登记的 Agent 不一致".into(),
        ));
    }
    // 目标撤权后，创建方与本机协调者仍能取消。
    if !cancel {
        let row = target
            .as_deref()
            .ok_or_else(|| AppError::Forbidden("原目标 Agent 已不存在".into()))?;
        registered(conn, row, &handoff.to_agent_id)?;
        require_task_agent(conn, root, row)?;
    }
    Ok(())
}

pub(super) fn check_transition(
    conn: &Connection,
    principal: &Principal,
    handoff: &store::Handoff,
    next: &str,
) -> AppResult<()> {
    let Some((root, task)) =
        development_task(conn, &handoff.project_id, handoff.task_id.as_deref(), None)?
    else {
        return Ok(());
    };
    check_actor(conn, principal, handoff, &root, next == "cancelled")?;
    match check_writable_task(conn, &root, task, next == "accepted") {
        // 任务为弱引用。删除任务或解除最后一个来源后，仍须允许原发起人或
        // 本机协调者收回交接，不能让失联记录永久阻止项目结项。
        Err(AppError::NotFound(_)) if next == "cancelled" => {
            crate::commands::development_workspace::ensure_development_project(conn, &root, true)?;
        }
        result => result?,
    }
    if next == "accepted" {
        // 兼容历史计划 ID，项目根与计划同名时优先按项目根识别。
        let taken: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_handoffs h
             WHERE h.status='accepted' AND h.task_id=?1 AND
             (h.project_id=?2 OR (h.project_id IN
               (SELECT id FROM planning_projects WHERE workspace_project_id=?2)
               AND NOT EXISTS(SELECT 1 FROM workspace_projects WHERE id=h.project_id))))",
            [task, &root],
            |r| r.get(0),
        )?;
        if taken {
            return Err(AppError::Conflict("该任务已被领取".into()));
        }
    }
    Ok(())
}

pub(super) fn report_task(
    conn: &Connection,
    principal: &Principal,
    id: &str,
    project_id: &str,
    declared: Option<&str>,
) -> AppResult<Option<String>> {
    let handoff = store::handoff_select(conn, id)?;
    let Some((root, task)) = development_task(
        conn,
        &handoff.project_id,
        handoff.task_id.as_deref(),
        Some(project_id),
    )?
    else {
        return Ok(declared.map(str::to_owned));
    };
    check_actor(conn, principal, &handoff, &root, false)?;
    check_writable_task(conn, &root, task, false)?;
    if handoff.status != "accepted" {
        return Err(AppError::Conflict(
            "只有已领取的开发任务交接可以提交报告".into(),
        ));
    }
    if declared.is_some_and(|value| !value.is_empty() && value != task) {
        return Err(validation("报告任务与交接任务不一致"));
    }
    Ok(Some(task.to_owned()))
}
