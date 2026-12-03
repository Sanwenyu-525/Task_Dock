//! 创建前校验与摘要。

use super::*;

pub(crate) fn normalize_dev_project_id(
    conn: &Connection,
    raw: Option<&str>,
) -> AppResult<Option<String>> {
    let Some(value) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM dev_projects WHERE id = ?1",
            params![value],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::Validation("关联的开发项目不存在".into()));
    }
    Ok(Some(value.to_string()))
}

pub(crate) fn digest_v2(prepared: &Prepared, clean: &CleanCreate) -> String {
    let canonical = serde_json::json!({
        "v": 2,
        "name": clean.name,
        "kind": clean.kind,
        "description": clean.description,
        "goal": clean.goal,
        "targetDate": clean.target_date,
        "rootPath": clean.root_path,
        "directoryMode": prepared.mode.as_str(),
        "devProjectId": prepared.dev_project_id,
        "templateId": clean.template_id,
        "note": prepared.note,
        "planName": prepared.plan_name,
        "planDescription": prepared.plan_description,
        "planStatus": prepared.plan_status,
        "agentAccessPolicy": prepared.policy.as_str(),
        "goals": clean.goals,
        "phases": clean.phases.iter().map(|phase| serde_json::json!({
            "name": phase.name,
            "description": phase.description,
            "targetDate": phase.target_date,
            "startDate": phase.start_date,
            "milestones": phase.milestones,
        })).collect::<Vec<_>>(),
        "features": clean.features.iter().map(|feature| serde_json::json!({
            "title": feature.title,
            "acceptance": feature.acceptance,
            "priority": feature.priority,
            "phaseIndex": feature.phase_index,
        })).collect::<Vec<_>>(),
        "tasks": clean.tasks.iter().map(|task| serde_json::json!({
            "title": task.title,
            "description": task.description,
            "dueAt": task.due_at,
            "priority": task.priority,
            "phaseIndex": task.phase_index,
        })).collect::<Vec<_>>(),
        "capabilities": clean.capabilities.iter().map(|capability| serde_json::json!({
            "name": capability.name,
            "category": capability.category,
            "necessity": capability.necessity,
            "targetLevel": capability.target_level,
            "impact": capability.impact,
            "alternative": capability.alternative,
            "phaseIndex": capability.phase_index,
        })).collect::<Vec<_>>(),
    });
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string().as_bytes());
    format!("{:x}", hasher.finalize())
}

/// 纯函数：清洗 + 摘要。不碰数据库、不碰文件系统。
pub(crate) fn prepare(conn: &Connection, request: CreateProjectRequest) -> AppResult<Prepared> {
    // fail-closed：Agent 归属缺行 ID 时无法定位主体，拒绝请求而不是静默当作人类。
    // （旧行为：scope=None → 身份信息丢失，actor 记成 user——审计与幂等同时失真。）
    if request.principal.kind == PrincipalKind::RegisteredAgent
        && request.principal.id.trim().is_empty()
    {
        return Err(AppError::Validation(
            "Agent 创建缺少主体行 ID，拒绝无归属请求".into(),
        ));
    }
    let principal = request.principal;
    let hub_input = CreateProjectInput {
        name: request.name,
        kind: request.kind,
        description: request.description,
        goal: request.goal,
        target_date: request.target_date,
        root_path: request.root_path,
        template_id: request.template_id,
        client_request_id: Some(request.client_request_id),
        goals: request.draft.goals,
        phases: request.draft.phases,
        features: request.draft.features,
        tasks: request.draft.tasks,
        capabilities: request.draft.capabilities,
    };
    let clean = clean_create(&hub_input)?;
    let plan_name = match request.plan_name.as_deref().map(str::trim) {
        Some(value) if !value.is_empty() => Some(clean_text(value, "计划名称", MAX_NAME, false)?),
        _ => None,
    };
    let plan_description = match request.plan_description.as_deref() {
        Some(value) if !value.trim().is_empty() => {
            Some(clean_text(value, "计划描述", MAX_DESCRIPTION, true)?)
        }
        _ => None,
    };
    let plan_status = clean_enum(
        request.plan_status.as_deref().unwrap_or("planning"),
        "计划状态",
        PLAN_STATUSES,
    )?;
    let note = match request.note.as_deref() {
        Some(value) if !value.trim().is_empty() => {
            Some(clean_text(value, "项目备注", MAX_DESCRIPTION, true)?)
        }
        _ => None,
    };
    let dev_project_id = normalize_dev_project_id(conn, request.dev_project_id.as_deref())?;
    let mode = request.directory_mode;
    // 模式与路径必须自洽：metadata_only 不接受路径（避免静默丢弃），
    // attach/create 必须有路径。
    match mode {
        DirectoryMode::MetadataOnly if !clean.root_path.is_empty() => {
            return Err(AppError::Validation(
                "directoryMode=metadata_only 不接受工作目录；请改为 attach_existing 或 create_new"
                    .into(),
            ))
        }
        DirectoryMode::MetadataOnly => {}
        DirectoryMode::AttachExisting | DirectoryMode::CreateNew if clean.root_path.is_empty() => {
            return Err(AppError::Validation(format!(
                "directoryMode={} 需要提供工作目录",
                mode.as_str()
            )))
        }
        _ => {}
    }
    let mut prepared = Prepared {
        digest_v1: request_digest(&clean),
        clean,
        note,
        plan_name,
        plan_description,
        plan_status,
        mode,
        dev_project_id,
        policy: request.agent_access_policy,
        principal,
        scope: None,
        digest_v2: String::new(),
    };
    prepared.digest_v2 = digest_v2(&prepared, &prepared.clean.clone());
    // 幂等作用域在 clean 之后计算（client_request_id 已清洗；摘要不含身份，
    // 身份只决定「同一请求 ID 归谁」，不改变业务参数指纹）。
    prepared.scope =
        IdempotencyScope::from_principal(&prepared.principal, &prepared.clean.client_request_id);
    Ok(prepared)
}

// ── 目录初始化与恢复 ────────────────────────────────────────────────
//
// 文件系统没有事务，所以「建目录 → 数据库提交」之间必须可恢复：
//   1. 先落恢复日志（pending），再建目录，建好后把条目改成 created；
//   2. 条目携带**操作身份**（opId）与拥有者（pid + 租约），恢复只处理「确定已放弃」的操作；
//   3. 恢复只删「空目录 + 没有任何项目引用 + 目录确实由本次操作创建」的目标，绝不 remove_dir_all；
//   4. 恢复写回前重新读取日志，避免覆盖并发创建追加的新条目。

/// 恢复日志的存储键（`application_settings`，随备份往返）。
pub(crate) const JOURNAL_KEY: &str = "project_provisioning_journal";
/// 条目状态：已声明、目录尚未建立（此时崩溃无需清理目录）。
pub(crate) const JOURNAL_PENDING: &str = "pending";
/// 条目状态：目录已建立、数据库事务结果未知（此时崩溃需要核对并清理空目录）。
pub(crate) const JOURNAL_CREATED: &str = "created";
/// 目录操作租约（毫秒）：只对其他进程生效。本进程在途操作由 `ACTIVE_OPS` 精确判定，
/// 不依赖时间；租约只用于「另一个进程已崩溃、无法自证」的场景。
pub(crate) const JOURNAL_LEASE_MS: i64 = 5 * 60 * 1000;
