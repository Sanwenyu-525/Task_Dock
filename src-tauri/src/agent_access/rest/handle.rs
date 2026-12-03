//! 请求入口与路由分发。

use super::*;

pub(crate) async fn handle(req: Request<Incoming>, state: Arc<RestState>) -> Response<Full<Bytes>> {
    let request_id = format!("rest-{}", uuid::Uuid::new_v4().simple());
    // 预算从进入 handler 立刻起算：body 读取与 dispatch 共享同一份 deadline，
    // 避免「慢速发 body」把连接无限占住。
    let deadline = Instant::now() + REQUEST_TIMEOUT_EFFECTIVE;
    counters().0.fetch_add(1, Ordering::Relaxed);
    if req.headers().contains_key("origin") {
        counters().1.fetch_add(1, Ordering::Relaxed);
        return fail_with_code(
            StatusCode::FORBIDDEN,
            "FORBIDDEN",
            "浏览器跨域请求被拒绝（本地 API 仅允许命令行 Agent）",
            &Principal::local(Source::Rest),
            &request_id,
        );
    }
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query = parse_query(req.uri().query().unwrap_or(""));
    let principal = match authenticate(&state, &req, &request_id) {
        Ok(p) => p,
        Err(resp) => {
            counters().1.fetch_add(1, Ordering::Relaxed);
            return resp;
        }
    };
    if !rate_check(&state) {
        counters().1.fetch_add(1, Ordering::Relaxed);
        return fail_with_code(
            StatusCode::TOO_MANY_REQUESTS,
            "RATE_LIMITED",
            "超过每分钟 120 次限制",
            &principal,
            &request_id,
        );
    }

    // 幂等：POST/PUT + Idempotency-Key + 已注册 Agent（本地人/系统身份没有 agent_row_id）。
    // Key 先取出成独立字符串：`read_body_limited` 会拿走整个 `req`。
    let raw_idem_key: Option<String> = req
        .headers()
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.to_string());
    let body = match read_body_limited(req, &principal, deadline, &request_id).await {
        Ok(body) => body,
        Err(resp) => return resp,
    };
    let idem =
        idempotency_scope(&principal, &method, raw_idem_key.as_deref()).map(|(key, row_id)| {
            (
                key,
                row_id,
                fingerprint(&method, &path, &query, &sha256_hex(&body)),
            )
        });

    let mut claim: Option<IdemClaim> = None;
    let domain_write = operations::describe_rest_write(method.as_str(), &path)
        .and_then(|(id, _)| super::domains::find_operation(id));
    if let Some(operation) = domain_write {
        let added = matches!(
            operation.domain,
            super::domains::DomainKind::Game
                | super::domains::DomainKind::General
                | super::domains::DomainKind::Development
        );
        if added && idem.is_none() {
            return fail_response(
                StatusCode::BAD_REQUEST,
                &AppError::Validation("领域写入必须提供有效的 Idempotency-Key".into()),
                &principal,
                &request_id,
            );
        }
    }
    if let Some((key, row_id, fp)) = &idem {
        if let Err(err) = authorize_project_task_request(&state.db, &principal, &path, &body)
            .and_then(|()| {
                if let Some(operation) = domain_write {
                    let project = operations::rest_project_ref(&path)
                        .ok_or_else(|| AppError::Validation("缺少项目 ID".into()))?;
                    let input: Value = if operation.id == "development.task_link.create"
                        || operation.id == "development.item.save"
                    {
                        super::domain_rest::parse_sized(operation.id, &body)?
                    } else {
                        Value::Null
                    };
                    state.db.with_read(|conn| {
                        super::domains::policy::authorize_write_replay(
                            conn, &principal, &project, operation, &input,
                        )
                    })?;
                }
                Ok(())
            })
        {
            let status = StatusCode::from_u16(http_status(error_code(&err)))
                .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            return fail_response(status, &err, &principal, &request_id);
        }
        match store::cache_claim(
            &state.db,
            row_id,
            "rest",
            key,
            fp,
            method.as_str(),
            &path,
            IDEMPOTENCY_LEASE_SECS,
            IDEMPOTENCY_TTL_HOURS,
        ) {
            Ok(store::CacheClaim::Acquired { attempt }) => {
                claim = Some(IdemClaim {
                    key: key.clone(),
                    row_id: row_id.clone(),
                    fingerprint: fp.clone(),
                    attempt,
                });
            }
            Ok(store::CacheClaim::Done {
                fingerprint: cached_fp,
                response_json,
                status_code,
            }) => {
                if cached_fp == *fp {
                    return replay_response(&response_json, status_code, &principal, &request_id);
                }
                return conflict_response(
                    "IDEMPOTENCY_CONFLICT: 该 Idempotency-Key 已绑定其它请求（方法/路径/查询/请求体不一致），请换用新的 Key",
                    &principal,
                    &request_id,
                );
            }
            Ok(store::CacheClaim::Committed {
                fingerprint: cached_fp,
                attempt: committed_attempt,
                operation_kind,
                operation_id,
                committed_at,
            }) => {
                if cached_fp != *fp {
                    return conflict_response(
                        "IDEMPOTENCY_CONFLICT: 该 Idempotency-Key 已绑定其它请求（方法/路径/查询/请求体不一致），请换用新的 Key",
                        &principal,
                        &request_id,
                    );
                }
                // 业务事务已提交、响应未落缓存（进程在两者之间退出）。
                // **只重建响应，绝不重新执行**：重建走已有授权读取，不产生任何业务写入。
                match rebuild_committed_response(
                    &state.db,
                    &principal,
                    &operation_kind,
                    &operation_id,
                ) {
                    Ok(data) => {
                        let mut meta = meta_of(&principal, &request_id, None);
                        meta.replayed = true;
                        let value =
                            serde_json::to_value(Envelope::ok(data, meta)).unwrap_or(Value::Null);
                        let status = if method == hyper::Method::PUT {
                            StatusCode::OK
                        } else {
                            StatusCode::CREATED
                        };
                        let text = serde_json::to_string(&value).unwrap_or_default();
                        // committed → done：补写响应供后续重试直接重放（不触发业务写入）。
                        match store::cache_complete(
                            &state.db,
                            row_id,
                            "rest",
                            key,
                            fp,
                            committed_attempt,
                            &text,
                            status.as_u16(),
                        ) {
                            Ok(true) => {}
                            Ok(false) => tracing::warn!(
                                %request_id,
                                "幂等结果恢复时占位已变化，本次响应未缓存"
                            ),
                            Err(err) => {
                                tracing::warn!(%request_id, "幂等结果恢复写入失败: {err}")
                            }
                        }
                        return plain(status, value, &request_id);
                    }
                    Err(err) => {
                        return conflict_response(
                            format!(
                                "IDEMPOTENCY_RECOVERY_REQUIRED: 该请求已提交（operation_kind={operation_kind} operation_id={operation_id} committed_at={committed_at}），但响应无法重建：{}；请读取资源状态，不要重试写入",
                                err.user_message()
                            ),
                            &principal,
                            &request_id,
                        );
                    }
                }
            }
            Ok(store::CacheClaim::InProgress { .. }) => {
                match wait_for_cached(&state.db, row_id, key, deadline).await {
                    Some((cached_fp, text, code)) if cached_fp == *fp => {
                        return replay_response(&text, code, &principal, &request_id);
                    }
                    Some(_) => {
                        return conflict_response(
                            "IDEMPOTENCY_CONFLICT: 该 Idempotency-Key 已绑定其它请求（方法/路径/查询/请求体不一致），请换用新的 Key",
                            &principal,
                            &request_id,
                        );
                    }
                    None => {
                        // 有界等待（≤2s）后仍在处理中 → 409，绝不重复执行业务写入。
                        return conflict_response(
                            "IDEMPOTENCY_IN_PROGRESS: 相同 Idempotency-Key 的请求正在处理中，请稍后重试",
                            &principal,
                            &request_id,
                        );
                    }
                }
            }
            Err(err) => {
                // 占位不可用时失败关闭：降级执行会造成重复写入。
                return fail_response(
                    StatusCode::SERVICE_UNAVAILABLE,
                    &err,
                    &principal,
                    &request_id,
                );
            }
        }
    }

    let completed = match &claim {
        Some(claim) => {
            // ── 迟到完成模型 ──
            // 超时**不等于**业务事务已回滚：事务可能已 commit，只是响应还没写回。
            // 因此业务执行交给被登记的后台任务，超时后继续在宽限期内跑完；
            // 幂等占位在后台给出结论前**保留**（不释放、不删除），
            // 客户端重试只能拿到「重放」或「进行中」，绝不会把业务写入执行两次。
            let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
            let grace_deadline = deadline + LATE_GRACE;
            let bg_state = state.clone();
            let bg_principal = principal.clone();
            let bg_method = method.clone();
            let bg_path = path.clone();
            let bg_query = query.clone();
            let bg_body = body.clone();
            let bg_claim = claim.clone();
            let bg_request_id = request_id.clone();
            let spawned = spawn_tracked(async move {
                run_claim_execution(
                    bg_state,
                    bg_principal,
                    bg_method,
                    bg_path,
                    bg_query,
                    bg_body,
                    bg_claim,
                    grace_deadline,
                    bg_request_id,
                    Some(reply_tx),
                )
                .await;
            });
            if spawned.is_none() {
                // 正在停止：无法兜底 → 失败关闭，绝不放行「无幂等」的执行。
                return fail_response(
                    StatusCode::SERVICE_UNAVAILABLE,
                    &AppError::Unavailable("REST 正在停止，无法处理请求".into()),
                    &principal,
                    &request_id,
                );
            }
            match tokio::time::timeout_at(deadline.into(), reply_rx).await {
                Ok(Ok(result)) => result,
                Ok(Err(_)) => Err(AppError::Unavailable("REST 后台执行通道异常关闭".into())),
                Err(_) => {
                    // 超时：占位保留（后台继续在宽限期内跑完），返回 408。
                    return timeout_response(&principal, &request_id);
                }
            }
        }
        None => {
            // 无幂等占位：超时即取消（事务未提交则随 future drop 回滚）。
            let operation =
                begin_rest_operation(&state.db, &principal, &method, &path, &request_id);
            // 无幂等占位的写路径：用空业务守卫 + 操作守卫，同样把状态收尾放进业务事务。
            let operation_guard = operations::OperationGuard::new(
                operation
                    .as_ref()
                    .map(|op| op.id.clone())
                    .unwrap_or_default(),
            );
            let guarded = operations::CompositeGuard::new(&store::NoGuard, &operation_guard);
            match tokio::time::timeout_at(
                deadline.into(),
                dispatch(&state, &principal, &method, &path, &query, &body, &guarded),
            )
            .await
            {
                Ok(Ok((data, page))) => {
                    let data = match query.get("fields").filter(|_| method == hyper::Method::GET) {
                        Some(fields) => match project_read_fields(data, fields) {
                            Ok(data) => data,
                            Err(err) => {
                                return fail_response(
                                    StatusCode::BAD_REQUEST,
                                    &err,
                                    &principal,
                                    &request_id,
                                );
                            }
                        },
                        None => data,
                    };
                    if let Some(op) = &operation {
                        let result =
                            operations::OperationResult::from_value(&op.resource_kind, &data);
                        match operations::complete(&state.db, &op.id, &result) {
                            Ok(Some(_)) => {}
                            _ => operations::notify_current(&state.db, &op.id),
                        }
                    }
                    let meta = meta_of(&principal, &request_id, page);
                    let envelope = Envelope::ok(data, meta);
                    let value = serde_json::to_value(&envelope).unwrap_or(Value::Null);
                    let status = if method == hyper::Method::POST {
                        StatusCode::CREATED
                    } else {
                        StatusCode::OK
                    };
                    Ok(Completed { value, status })
                }
                Ok(Err(err)) => {
                    if let Some(op) = &operation {
                        let _ = operations::fail(&state.db, &op.id, &err);
                    }
                    Err(err)
                }
                Err(_) => {
                    // 无幂等占位的超时：future 已被取消，事务未提交（回滚），
                    // 操作收敛为 interrupted 并记录明确原因，避免悬挂 90s。
                    if let Some(op) = &operation {
                        let _ = operations::fail_with(
                            &state.db,
                            &op.id,
                            operations::OperationStatus::Interrupted,
                            "REQUEST_TIMEOUT",
                            "请求超时，业务执行已取消",
                        );
                    }
                    return timeout_response(&principal, &request_id);
                }
            }
        }
    };
    match completed {
        Ok(done) => plain(done.status, done.value, &request_id),
        Err(err) => {
            let code = error_code(&err);
            let status = StatusCode::from_u16(http_status(code))
                .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            let meta = meta_of(&principal, &request_id, None);
            let envelope = Envelope::fail(&err, meta);
            let value = serde_json::to_value(&envelope).unwrap_or(Value::Null);
            store::log_activity(
                &state.db,
                &store::ActivityEntry {
                    principal: &principal,
                    action: "rest.failed",
                    resource_kind: "",
                    resource_id: "",
                    project_id: "",
                    request_id: &request_id,
                    success: false,
                    error_code: code,
                    detail: &err.user_message(),
                    revision: None,
                    duration_ms: 0,
                },
            );
            plain(status, value, &request_id)
        }
    }
}

/// 只投影已完成鉴权的 GET 数据，信封和分页元数据不参与筛选。
pub(crate) fn project_read_fields(mut data: Value, raw: &str) -> AppResult<Value> {
    let fields: Vec<_> = raw.split(',').map(str::trim).collect();
    if fields.len() > 50 || fields.iter().any(|field| field.is_empty()) {
        return Err(AppError::Validation("fields 需要 1–50 个非空字段".into()));
    }
    let rows = match &mut data {
        Value::Object(row) => vec![row],
        Value::Array(rows) => rows
            .iter_mut()
            .map(|row| {
                row.as_object_mut()
                    .ok_or_else(|| AppError::Validation("该响应不支持字段筛选".into()))
            })
            .collect::<AppResult<Vec<_>>>()?,
        _ => return Err(AppError::Validation("该响应不支持字段筛选".into())),
    };
    if !rows.is_empty() {
        for field in &fields {
            if !rows.iter().any(|row| row.contains_key(*field)) {
                return Err(AppError::Validation(format!("未知响应字段: {field}")));
            }
        }
    }
    for row in rows {
        row.retain(|key, _| fields.contains(&key.as_str()));
    }
    Ok(data)
}

/// 读取请求体：Content-Length 与流式累计字节双重限长，且每一帧都受同一 deadline 约束。
pub(crate) async fn read_body_limited(
    req: Request<Incoming>,
    principal: &Principal,
    deadline: Instant,
    request_id: &str,
) -> Result<Vec<u8>, Response<Full<Bytes>>> {
    if let Some(len) = req
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
    {
        if len > MAX_BODY as u64 {
            return Err(fail_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                &AppError::Validation(format!("body 超过 {MAX_BODY} 字节上限")),
                principal,
                request_id,
            ));
        }
    }
    let mut body = req.into_body();
    let mut out: Vec<u8> = Vec::new();
    loop {
        let frame = match tokio::time::timeout_at(deadline.into(), body.frame()).await {
            Ok(Some(Ok(frame))) => frame,
            Ok(Some(Err(_))) => {
                return Err(fail_response(
                    StatusCode::BAD_REQUEST,
                    &AppError::Validation("请求体不可读".into()),
                    principal,
                    request_id,
                ));
            }
            Ok(None) => break,
            Err(_) => return Err(timeout_response(principal, request_id)),
        };
        if let Some(data) = frame.data_ref() {
            // 缺 Content-Length（chunked）时同样受限。
            if out.len() + data.len() > MAX_BODY {
                return Err(fail_response(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    &AppError::Validation(format!("body 超过 {MAX_BODY} 字节上限")),
                    principal,
                    request_id,
                ));
            }
            out.extend_from_slice(data);
        }
    }
    Ok(out)
}

pub(crate) fn parse_query(raw: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = url_decode(k);
        let value = url_decode(v);
        out.insert(key, value);
    }
    out
}

pub(crate) fn url_decode(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        match c {
            '%' => {
                let a = chars.next();
                let b = chars.next();
                if let (Some(a), Some(b)) = (a, b) {
                    if let Ok(byte) = u8::from_str_radix(&format!("{a}{b}"), 16) {
                        out.push(byte as char);
                        continue;
                    }
                }
            }
            '+' => out.push(' '),
            other => out.push(other),
        }
    }
    out
}

pub(crate) fn q_num(query: &HashMap<String, String>, key: &str, default: u32) -> u32 {
    query
        .get(key)
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(default)
        .clamp(1, 200)
}

pub(crate) fn q_off(query: &HashMap<String, String>) -> u32 {
    query
        .get("offset")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0)
}

pub(crate) fn parse_body<T: serde::de::DeserializeOwned>(body: &[u8]) -> AppResult<T> {
    serde_json::from_slice(body).map_err(|e| AppError::Validation(format!("请求体 JSON 非法: {e}")))
}

#[derive(Deserialize)]
pub(crate) struct CreateTaskBody {
    #[serde(flatten)]
    pub(crate) task: service::TaskCreateInput,
    pub(crate) project_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct TaskProjectBody {
    pub(crate) project_id: String,
}

/// 缓存重放也必须在当前授权范围内，项目授权被撤销后不能读出旧响应。
pub(crate) fn authorize_project_task_request(
    db: &Db,
    principal: &Principal,
    path: &str,
    body: &[u8],
) -> AppResult<()> {
    let segments: Vec<_> = path.trim_matches('/').split('/').collect();
    let (project, task) = match segments.as_slice() {
        ["api", "v1", "tasks"] => {
            let request: CreateTaskBody = parse_body(body)?;
            let Some(project) = request.project_id else {
                return Ok(());
            };
            (project, "")
        }
        ["api", "v1", "tasks", task, "link" | "unlink"] => {
            let request: TaskProjectBody = parse_body(body)?;
            (request.project_id, *task)
        }
        _ => return Ok(()),
    };
    db.with_read(|conn| perms::authorize_project_task_write(conn, principal, &project, task))?;
    Ok(())
}

/// 统一分发。`guard` 为事务内写守卫：有幂等占位时是 `RequestCacheGuard`，
/// 否则是 `NoGuard`。泛型而非 `&dyn`，是为了让「引用可跨线程」在编译期成立
/// （spawn 的后台执行 future 必须 `Send`）。
/// `POST /api/v1/projects` 请求体。
///
/// 与 IPC/MCP/CLI 共用同一创建服务；这里只做字段搬运与默认值，不含业务规则。
#[derive(serde::Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestCreateProject {
    #[serde(default, alias = "requestId")]
    pub(crate) client_request_id: Option<String>,
    pub(crate) name: String,
    pub(crate) kind: Option<String>,
    pub(crate) description: Option<String>,
    pub(crate) goal: Option<String>,
    pub(crate) target_date: Option<String>,
    pub(crate) template_id: Option<String>,
    pub(crate) root_path: Option<String>,
    pub(crate) directory_mode: Option<String>,
    pub(crate) dev_project_id: Option<String>,
    pub(crate) note: Option<String>,
    pub(crate) plan_name: Option<String>,
    #[serde(default)]
    pub(crate) initial_plan: Option<RestInitialPlan>,
}

#[derive(serde::Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestInitialPlan {
    #[serde(default)]
    pub(crate) goals: Vec<crate::project_hub::service::CreateGoalInput>,
    #[serde(default)]
    pub(crate) phases: Vec<crate::project_hub::service::CreatePhaseInput>,
    #[serde(default)]
    pub(crate) features: Vec<crate::project_hub::service::CreateFeatureInput>,
    #[serde(default)]
    pub(crate) tasks: Vec<crate::project_hub::service::CreateTaskInput>,
    #[serde(default)]
    pub(crate) capabilities: Vec<crate::project_hub::service::CreateCapabilityInput>,
}

/// `PATCH /api/v1/projects/{id}` 请求体（项目根聚合）。
///
/// 事实源是项目根（`workspace_projects`）：name/kind/description/goal/
/// lifecycleStatus 可选，targetDate 三态（缺省 = 保持原值；null = 清除；值 = 设置）。
/// `status` 是旧客户端兼容字段：值 ∈ {active, archived} 时按生命周期处理；
/// 值 ∈ 计划执行状态（planning/in_progress/paused/completed）时明确拒绝并指向
/// `PATCH /api/v1/plans/{planId}`。
/// expectedRevision 是**项目根 revision**（`workspace_projects.revision`）；外部写入口
/// 必填，缺失返回 Validation；不匹配返回 Conflict（→ 409）。
#[derive(serde::Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestPatchProject {
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) kind: Option<String>,
    #[serde(default)]
    pub(crate) description: Option<String>,
    #[serde(default)]
    pub(crate) goal: Option<String>,
    /// 项目根生命周期状态（active|archived）。
    #[serde(default)]
    pub(crate) lifecycle_status: Option<String>,
    /// 旧客户端兼容字段：语义见结构体注释，与 lifecycleStatus 合并后校验一致性。
    #[serde(default)]
    pub(crate) status: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::commands::tasks::deserialize_optional_field"
    )]
    pub(crate) target_date: Option<Option<String>>,
    #[serde(default)]
    pub(crate) expected_revision: Option<i64>,
}

/// `PATCH /api/v1/plans/{planId}` 请求体（**计划聚合**）。
///
/// 只接受计划自身字段：执行状态与排序。名称/描述/目标日期属于项目根，
/// 请使用 `PATCH /api/v1/projects/{projectId}`；`expectedRevision` 是**计划
/// revision**，必填（缺失返回 Validation），与项目根 revision 完全独立。
#[derive(serde::Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestPatchPlan {
    /// 计划执行状态（planning|in_progress|paused|completed）。
    #[serde(default)]
    pub(crate) status: Option<String>,
    #[serde(default)]
    pub(crate) sort_order: Option<i64>,
    #[serde(default)]
    pub(crate) expected_revision: Option<i64>,
}
