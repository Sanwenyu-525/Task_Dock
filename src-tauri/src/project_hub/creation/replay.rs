//! 幂等重放与创建入口。

use super::*;

/// 幂等查询结果。
pub(crate) enum Replay {
    Fresh,
    Hit(ProjectCreateResult),
}

pub(crate) fn check_replay(conn: &Connection, prepared: &Prepared) -> AppResult<Replay> {
    if prepared.clean.client_request_id.is_empty() {
        return Ok(Replay::Fresh);
    }
    // 1) 归属优先（v92 `project_create_requests`）：同一主体 + 同一请求 ID 才可能命中。
    //    不同 Agent 使用相同请求 ID 各自独立，绝不能读到别人的创建结果。
    if let Some(scope) = prepared.scope.as_ref() {
        let scoped: Option<(String, String)> = conn
            .query_row(
                "SELECT project_id, request_digest FROM project_create_requests
                 WHERE principal_kind = ?1 AND principal_id = ?2 AND client_request_id = ?3",
                params![
                    scope.principal_kind.as_str(),
                    scope.principal_id,
                    scope.client_request_id
                ],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((project_id, digest)) = scoped {
            if digest != prepared.digest_v2 {
                return Err(AppError::Conflict(
                    "同一请求 ID 已用于参数不同的项目创建；请使用新的请求 ID 重试".into(),
                ));
            }
            return Ok(Replay::Hit(load_result(conn, &project_id, false)?));
        }
    }
    // 2) 历史兼容（v92 之前只有 project_events，无归属记录）：只对**本机人类**生效
    //    （旧事件基本来自 UI）。Agent 请求一律走新表，不进入该兜底：
    //    宁可重放视为新请求，也不给「跨主体命中旧事件」留通道。
    //    按 principal 判定而非 scope：Agent 缺行 ID（scope=None）时同样不进人类兜底，
    //    且缺行 ID 的请求已在 prepare() fail-closed 拒绝。
    if prepared.principal.kind != PrincipalKind::LocalHuman {
        return Ok(Replay::Fresh);
    }
    let legacy: Option<(String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT project_id,
                    json_extract(payload_json, '$.requestDigestV2'),
                    json_extract(payload_json, '$.requestDigest')
             FROM project_events
             WHERE kind = 'project_created'
               AND actor = 'user'
               AND json_extract(payload_json, '$.clientRequestId') = ?1
             ORDER BY created_at DESC, id DESC LIMIT 1",
            params![prepared.clean.client_request_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((project_id, stored_v2, stored_v1)) = legacy else {
        return Ok(Replay::Fresh);
    };
    let same = match (stored_v2.as_deref(), stored_v1.as_deref()) {
        // 新事件：只比较 V2（V2 覆盖 V1 全部字段）。
        (Some(v2), _) => v2 == prepared.digest_v2,
        // 旧事件没有 V2：按旧摘要判定；连旧摘要都没有时按「同一请求」兼容。
        (None, Some(v1)) => v1 == prepared.digest_v1,
        (None, None) => true,
    };
    if !same {
        return Err(AppError::Conflict(
            "同一请求 ID 已用于参数不同的项目创建；请使用新的请求 ID 重试".into(),
        ));
    }
    Ok(Replay::Hit(load_result(conn, &project_id, false)?))
}

pub(crate) fn load_result(
    conn: &Connection,
    project_id: &str,
    created: bool,
) -> AppResult<ProjectCreateResult> {
    let project = load_summary(conn, project_id)?;
    let plan_id = project
        .active_plan_id
        .clone()
        .ok_or_else(|| AppError::Validation("项目缺少 active 计划".into()))?;
    let active_plan = load_plan_summary(conn, &plan_id)?;
    let root_path = conn
        .query_row(
            "SELECT root_path, dev_project_id FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("项目不存在".into()))?;
    let provisioned: Option<String> = conn
        .query_row(
            "SELECT json_extract(payload_json, '$.provisioningStatus')
             FROM project_events WHERE kind = 'project_created' AND project_id = ?1
             ORDER BY created_at DESC LIMIT 1",
            params![project_id],
            |r| r.get(0),
        )
        .optional()?;
    let root_exists = !root_path.0.trim().is_empty() && Path::new(&root_path.0).is_dir();
    let provisioning_status = provisioned.unwrap_or_else(|| {
        if root_path.0.trim().is_empty() {
            "metadata_only".into()
        } else {
            "attached".into()
        }
    });
    Ok(ProjectCreateResult {
        created,
        project,
        active_plan,
        workspace: ProjectWorkspaceView {
            project_id: project_id.to_string(),
            root_path: root_path.0,
            root_exists,
            dev_project_id: root_path.1,
            provisioning_status: provisioning_status.clone(),
        },
        provisioning_status,
    })
}

/// 事务内创建（调用方已处于事务中）。
///
/// MCP / CLI 等在既有写事务里调用本函数；目录只允许 `metadata_only` / `attach_existing`
/// （这两种不产生文件系统写入），`create_new` 必须走上层的 [`create`]。
pub fn create_in_conn(
    conn: &Connection,
    prepared: &Prepared,
    directory: &DirectoryPlan,
) -> AppResult<ProjectCreateResult> {
    if let Replay::Hit(result) = check_replay(conn, prepared)? {
        return Ok(result);
    }
    let now = now_iso();
    let (project_id, plan_id) = insert_project_root_tx(
        conn,
        &CreateProjectRootInput {
            name: prepared.clean.name.clone(),
            kind: prepared.clean.kind.clone(),
            description: prepared.clean.description.clone(),
            goal: prepared.clean.goal.clone(),
            target_date: prepared.clean.target_date.clone(),
            root_path: Some(directory.path.clone()),
            dev_project_id: prepared.dev_project_id.clone(),
            note: Some(
                prepared
                    .note
                    .clone()
                    .unwrap_or_else(|| prepared.clean.description.clone()),
            ),
            template_id: Some(prepared.clean.template_id.clone()),
            plan_name: prepared.plan_name.clone(),
            plan_description: prepared.plan_description.clone(),
            plan_status: Some(prepared.plan_status.clone()),
            plan_sort_order: None,
        },
    )?;
    insert_initial_plan_tx(
        conn,
        &project_id,
        &plan_id,
        &prepared.clean.kind,
        &prepared.clean.template_id,
        &prepared.clean,
        &now,
    )?;
    // 幂等归属与业务写入同事务：UNIQUE(principal_kind, principal_id, client_request_id)
    // 保证同一主体的同一请求 ID 只可能对应一个项目（并发由单写连接串行化兜底）。
    if let Some(scope) = prepared.scope.as_ref() {
        conn.execute(
            "INSERT INTO project_create_requests
               (id, principal_kind, principal_id, client_request_id, request_digest,
                project_id, plan_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                uuid::Uuid::new_v4().to_string(),
                scope.principal_kind.as_str(),
                scope.principal_id,
                scope.client_request_id,
                prepared.digest_v2,
                project_id,
                plan_id,
                now
            ],
        )?;
    }
    // actor 列保留既有枚举（UI 兼容），真实主体 ID 记入 payload：
    // 不能只记 actor=agent，授权审计必须能定位到具体 Agent。
    // actor 与 principal 一律来自 prepared.principal（prepare 已 fail-closed：
    // RegisteredAgent 必有行 ID），绝不因 scope=None 退化为伪造的 local_human。
    let actor = match prepared.principal.kind {
        PrincipalKind::RegisteredAgent => "agent",
        PrincipalKind::LocalHuman => "user",
    };
    let principal_json = match prepared.principal.kind {
        PrincipalKind::RegisteredAgent => serde_json::json!({
            "principalKind": prepared.principal.kind.as_str(),
            "principalId": prepared.principal.id,
        }),
        PrincipalKind::LocalHuman => serde_json::json!({
            "principalKind": PrincipalKind::LocalHuman.as_str(),
            "principalId": IdempotencyScope::LOCAL_PRINCIPAL_ID,
        }),
    };
    conn.execute(
        "INSERT INTO project_events
         (id, project_id, kind, actor, summary, payload_json, created_at)
         VALUES (?1, ?2, 'project_created', ?3, ?4, ?5, ?6)",
        params![
            uuid::Uuid::new_v4().to_string(),
            project_id,
            actor,
            format!("创建项目「{}」", prepared.clean.name),
            serde_json::json!({
                "clientRequestId": prepared.clean.client_request_id,
                "requestDigest": prepared.digest_v1,
                "requestDigestV2": prepared.digest_v2,
                "templateId": prepared.clean.template_id,
                "kind": prepared.clean.kind,
                "planId": plan_id,
                "directoryMode": prepared.mode.as_str(),
                "provisioningStatus": directory.status,
                "agentAccessPolicy": prepared.policy.as_str(),
                "principal": principal_json,
            })
            .to_string(),
            now
        ],
    )?;
    load_result(conn, &project_id, true)
}

// ── 对外入口 ────────────────────────────────────────────────────────

/// 统一创建入口：幂等判定在最前，目录准备在外，数据写入在单事务内，失败补偿目录。
///
/// 顺序不可调整：
/// - 幂等必须先于目录初始化（`create_new` 的第二次相同请求不能因为「目录已存在」变成 Conflict）；
/// - 恢复扫描放在**创建收尾**而不是创建之前：创建前扫描会把用户刚选来关联的空目录当成
///   「上次崩溃的孤儿」删掉（项目随即变成 `attached_offline`）。收尾时本次目录已被项目引用，
///   在途操作由 `ACTIVE_OPS` 保护，扫描只可能命中真正无人认领的旧目录。
pub fn create(db: &Db, request: CreateProjectRequest) -> AppResult<ProjectCreateResult> {
    let prepared = db.with_read(|conn| prepare(conn, request))?;
    // 1. 幂等优先：命中即返回既有结果，不建目录、不跑恢复（重放不能有副作用）。
    if let Replay::Hit(result) = db.with_read(|conn| check_replay(conn, &prepared))? {
        return Ok(result);
    }
    // 2. 目录准备：只有 create_new 会写文件系统。
    let directory = match prepare_directory(
        db,
        prepared.mode,
        &prepared.clean.root_path,
        &prepared.clean.client_request_id,
    ) {
        Ok(plan) => plan,
        // 目标已存在 + 是同一个请求：可能是并发/超时重试的另一个请求刚完成。
        Err(error @ AppError::Conflict(_)) if prepared.mode == DirectoryMode::CreateNew => {
            if let Replay::Hit(result) = db.with_read(|conn| check_replay(conn, &prepared))? {
                return Ok(result);
            }
            sweep_pending(db);
            return Err(error);
        }
        Err(error) => {
            sweep_pending(db);
            return Err(error);
        }
    };
    // 3. 单事务写入；事务内还会再做一次幂等判定（并发下以数据库为准）。
    let outcome = db.with_transaction(|conn| create_in_conn(conn, &prepared, &directory));
    match outcome {
        Ok(result) => {
            finish_directory(db, &directory);
            sweep_pending(db);
            Ok(result)
        }
        Err(error) => {
            rollback_directory(db, &directory);
            sweep_pending(db);
            Err(error)
        }
    }
}

/// 恢复上次崩溃遗留的孤儿目录（best effort：失败只记录，绝不影响本次创建结果）。
pub(crate) fn sweep_pending(db: &Db) {
    match recover_pending(db) {
        Ok(0) => {}
        Ok(removed) => tracing::info!("清理 {removed} 个遗留的空目录"),
        Err(error) => tracing::warn!("目录恢复失败（不影响本次创建）: {error}"),
    }
}

/// 供「已在事务里」的调用方使用：`create_new` 会被拒绝（文件系统不能进事务）。
pub fn create_with_conn(
    conn: &Connection,
    request: CreateProjectRequest,
) -> AppResult<ProjectCreateResult> {
    let prepared = prepare(conn, request)?;
    // 重放不校验目录现状：目录已被移动/删除/改成文件时，重试仍应拿回原结果而不是新错误。
    if let Replay::Hit(result) = check_replay(conn, &prepared)? {
        return Ok(result);
    }
    if prepared.mode == DirectoryMode::CreateNew {
        return Err(AppError::Validation(
            "create_new 需要走统一创建入口（文件系统初始化不能与数据库事务混用）".into(),
        ));
    }
    // 目录只做只读校验；attach_existing / metadata_only 不产生文件系统写入。
    let (path, status) = match prepared.mode {
        DirectoryMode::MetadataOnly => (String::new(), "metadata_only"),
        _ => {
            let path = clean_root_path(Some(prepared.clean.root_path.clone()))?;
            let status = inspect_attached_dir(&path)?;
            (path, status)
        }
    };
    let plan = DirectoryPlan {
        path,
        created: false,
        status,
        op_id: String::new(),
        _active: None,
    };
    create_in_conn(conn, &prepared, &plan)
}

/// 暴露给入口层的策略读取（结果里也带，便于日志/审计）。
pub fn policy_of(request: &CreateProjectRequest) -> AgentAccessPolicy {
    request.agent_access_policy
}
