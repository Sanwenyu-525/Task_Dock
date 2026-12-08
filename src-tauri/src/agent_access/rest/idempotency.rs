//! 幂等占位、执行与重放。

use super::*;

/// 一次幂等占位：执行权 + 指纹 + fencing token。
#[derive(Clone, Debug)]
pub(crate) struct IdemClaim {
    pub(crate) key: String,
    pub(crate) row_id: String,
    pub(crate) fingerprint: String,
    /// fencing token：只有 attempt 匹配时才能完成/释放本占位。
    pub(crate) attempt: u32,
}

/// 一次成功执行的响应（信封已序列化）。
pub(crate) struct Completed {
    pub(crate) value: Value,
    pub(crate) status: StatusCode,
}

/// 幂等占位释放守卫：任务被取消（stop / 应用退出）时释放占位。
///
/// `cache_fail` 只删 `state='inflight'` 且 attempt 匹配的占位，因此
/// 「成功写缓存后再 drop」是空操作，不会误删已完成的缓存。
pub(crate) struct PlaceholderRelease {
    pub(crate) db: Arc<Db>,
    pub(crate) claim: IdemClaim,
}

impl Drop for PlaceholderRelease {
    fn drop(&mut self) {
        let _ = store::cache_fail(
            &self.db,
            &self.claim.row_id,
            "rest",
            &self.claim.key,
            &self.claim.fingerprint,
            self.claim.attempt,
        );
    }
}

/// 幂等占位持有者的一次业务执行：跑完业务 → 写缓存（成功）或释放占位（失败）。
///
/// 由「迟到完成」模型驱动：请求超时后本任务继续在后台跑（有界宽限期），
/// 因此占位在后台给出结论前必须保留 —— 否则客户端重试会把业务写入执行两次。
/// 认证通过后开始一次 REST 写操作。
///
/// 幂等重放（缓存命中 Done/Committed）在调用本函数之前就返回了，因此
/// **不会**为同一次业务写入创建第二条 Operation。
pub(crate) fn begin_rest_operation(
    db: &Db,
    principal: &Principal,
    method: &hyper::Method,
    path: &str,
    request_id: &str,
) -> Option<operations::AgentOperation> {
    let (action, kind) = operations::describe_rest_write(method.as_str(), path)?;
    let target_id = operations::rest_target_id(path);
    let project_id = operations::rest_project_ref(path)
        .and_then(|raw| {
            db.with_read(|conn| perms::resolve_project_root(conn, &raw))
                .ok()
                .flatten()
        })
        .unwrap_or_default();
    operations::try_start(
        db,
        principal,
        &operations::OperationInput {
            action,
            resource_kind: kind,
            resource_id: &target_id,
            project_id: &project_id,
            request_id,
            detail: "",
        },
    )
}

pub(crate) async fn run_claim_execution(
    state: Arc<RestState>,
    principal: Principal,
    method: hyper::Method,
    path: String,
    query: HashMap<String, String>,
    body: Vec<u8>,
    claim: IdemClaim,
    grace_deadline: Instant,
    request_id: String,
    reply: Option<tokio::sync::oneshot::Sender<AppResult<Completed>>>,
) {
    // 任务被取消时释放占位，避免 Key 被长期占死。
    let _release = PlaceholderRelease {
        db: state.db.clone(),
        claim: claim.clone(),
    };

    // 业务写入与幂等占位绑定在同一事务：提交即标记 committed 并记录 operation 指针，
    // 进程在「提交后、写响应前」退出时可据此重建响应，绝不重复写入。
    let claim_guard = store::RequestCacheGuard::new(
        &claim.row_id,
        "rest",
        &claim.key,
        &claim.fingerprint,
        claim.attempt,
    );
    // 幂等占位已取得 → 才可能出现真实业务写入；此时开始记录操作。
    let operation = begin_rest_operation(&state.db, &principal, &method, &path, &request_id);
    // v86.1：把「业务提交 + 幂等占位置 committed + 操作置 committed」放进同一个事务。
    // 业务回滚时三者一起回滚；提交时三者一起生效，不再存在
    // 「业务已提交、操作记录还是 running」的窗口。
    let operation_guard = operations::OperationGuard::new(
        operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default(),
    );
    let guarded = operations::CompositeGuard::new(&claim_guard, &operation_guard);
    let outcome = tokio::time::timeout_at(
        grace_deadline.into(),
        dispatch(&state, &principal, &method, &path, &query, &body, &guarded),
    )
    .await;
    match outcome {
        Ok(Ok((data, page))) => {
            if let Some(op) = &operation {
                // 事务内已完成时 `complete` 返回 None（事件未发），补发一次；
                // 未被守卫覆盖的端点在事务外收敛，`complete` 自己会广播。
                let result = operations::OperationResult::from_value(&op.resource_kind, &data);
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
            let text = serde_json::to_string(&value).unwrap_or_default();
            match store::cache_complete(
                &state.db,
                &claim.row_id,
                "rest",
                &claim.key,
                &claim.fingerprint,
                claim.attempt,
                &text,
                status.as_u16(),
            ) {
                Ok(true) => {}
                // fencing：占位已被他人抢占，本次结果不得覆盖对方响应。
                Ok(false) => {
                    tracing::warn!(%request_id, "幂等占位已被抢占，本次结果未缓存");
                }
                Err(err) => {
                    tracing::warn!(%request_id, "幂等结果写入失败: {err}");
                }
            }
            if let Some(tx) = reply {
                let _ = tx.send(Ok(Completed { value, status }));
            }
        }
        Ok(Err(err)) => {
            // 失败绝不缓存：释放占位，允许客户端重试。
            if let Some(op) = &operation {
                let _ = operations::fail(&state.db, &op.id, &err);
            }
            let _ = store::cache_fail(
                &state.db,
                &claim.row_id,
                "rest",
                &claim.key,
                &claim.fingerprint,
                claim.attempt,
            );
            if let Some(tx) = reply {
                let _ = tx.send(Err(err));
            }
        }
        Err(_) => {
            // 宽限期耗尽仍未完成 → 操作必须以明确终态收敛，不能长期停在 running。
            // 结论是「未核实」而不是「失败」：业务事务可能已提交，只是响应没写回，
            // 因此用 interrupted + 稳定错误码，让人/Agent 复核，绝不伪造 committed。
            if let Some(op) = &operation {
                let _ = operations::fail_with(
                    &state.db,
                    &op.id,
                    operations::OperationStatus::Interrupted,
                    "REST_GRACE_EXHAUSTED",
                    "请求超过宽限期仍未完成，业务结果未核实",
                );
            }
            // 释放占位（允许后续重试）并记录 last_error。
            let _ = store::cache_fail(
                &state.db,
                &claim.row_id,
                "rest",
                &claim.key,
                &claim.fingerprint,
                claim.attempt,
            );
            update_runtime(|rt| {
                rt.last_error = Some(format!(
                    "REST 幂等请求 {} 超过 {}s 宽限期未完成，已释放占位",
                    claim.key,
                    LATE_GRACE.as_secs()
                ));
            });
            // 不回传：客户端早已收到 408。
        }
    }
}

/// 统一信封的错误响应。`request_id` 同时用于 body.meta 与 `X-Request-Id` 头。
pub(crate) fn fail_response(
    status: StatusCode,
    err: &AppError,
    principal: &Principal,
    request_id: &str,
) -> Response<Full<Bytes>> {
    let meta = meta_of(principal, request_id, None);
    let value = serde_json::to_value(Envelope::fail(err, meta)).unwrap_or(Value::Null);
    plain(status, value, request_id)
}

pub(crate) fn timeout_response(principal: &Principal, request_id: &str) -> Response<Full<Bytes>> {
    let err = AppError::Unavailable(format!(
        "请求超过 {} 秒未完成（含请求体读取）",
        REQUEST_TIMEOUT_EFFECTIVE.as_secs_f32()
    ));
    fail_response(StatusCode::REQUEST_TIMEOUT, &err, principal, request_id)
}

pub(crate) fn conflict_response(
    message: impl Into<String>,
    principal: &Principal,
    request_id: &str,
) -> Response<Full<Bytes>> {
    fail_response(
        StatusCode::CONFLICT,
        &AppError::Conflict(message.into()),
        principal,
        request_id,
    )
}

/// `committed` 行的响应重建：只读取已提交的业务数据，**绝不重新执行写入**。
///
/// 读取全部走既有授权读函数，因此恢复响应不会绕过权限，也不会放大可见范围。
/// 无法定位资源（已删除 / 非创建类操作）或未知类型时返回错误，由调用方转 409
/// `IDEMPOTENCY_RECOVERY_REQUIRED`。
pub(crate) fn rebuild_committed_response(
    db: &Db,
    principal: &Principal,
    operation_kind: &str,
    operation_id: &str,
) -> AppResult<Value> {
    if operation_id.trim().is_empty() {
        return Err(AppError::Conflict(
            "未记录可恢复的资源指针（operation_id 为空），禁止重新执行".into(),
        ));
    }
    match operation_kind {
        "task" => Ok(serde_json::to_value(service::fetch_task(
            db,
            principal,
            operation_id,
        )?)?),
        "knowledge" => Ok(serde_json::to_value(service::get_knowledge(
            db,
            principal,
            operation_id,
        )?)?),
        "decision" => Ok(serde_json::to_value(service::get_decision_authorized(
            db,
            principal,
            operation_id,
        )?)?),
        "handoff" => Ok(serde_json::to_value(handoff::get_handoff(
            db,
            principal,
            operation_id,
        )?)?),
        "report" => Ok(serde_json::to_value(handoff::get_report(
            db,
            principal,
            operation_id,
        )?)?),
        "novel.chapter" => novel::rebuild_committed(db, principal, operation_id),
        "comic.media_version" => comic::rebuild_committed(db, principal, operation_id),
        "comic.shot" => comic::rebuild_committed_shot(db, principal, operation_id),
        "comic.episode" => comic::rebuild_committed_episode_script(db, principal, operation_id),
        "comic.generation_run" => comic::rebuild_committed_generation(db, principal, operation_id),
        "game.content.object" | "game.test_case" | "game.test_execution" | "game.delivery" => {
            game::access::recover(db, principal, operation_kind, operation_id)
        }
        "game.build" => game::rebuild_committed(db, principal, "game.build.create", operation_id),
        "game.asset" => game::rebuild_asset_committed(db, principal, operation_id),
        "game.facts" => game::rebuild_facts_committed(db, principal, operation_id),
        "game.test" => game::rebuild_committed(db, principal, "game.test.create", operation_id),
        "general.milestone" => general::rebuild_committed(db, principal, operation_id),
        "general.material" => general::rebuild_material_committed(db, principal, operation_id),
        "development.task_link" => development::rebuild_committed(db, principal, operation_id),
        "development.item" => development::rebuild_item_committed(db, principal, operation_id),
        other => Err(AppError::Conflict(format!(
            "operation_kind={other} 不是可恢复的创建类操作，禁止重新执行"
        ))),
    }
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(bytes);
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

/// 幂等指纹：`sha256("{method}\n{path}\n{sorted_query}\n{body_hash}")`。
/// query 先按 `(key, value)` 排序，避免参数顺序不同被判成不同请求。
pub(crate) fn fingerprint(
    method: &hyper::Method,
    path: &str,
    query: &HashMap<String, String>,
    body_hash: &str,
) -> String {
    let mut pairs: Vec<(&str, &str)> = query
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    pairs.sort_unstable();
    let sorted_query = pairs
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&");
    sha256_hex(format!("{method}\n{path}\n{sorted_query}\n{body_hash}").as_bytes())
}

/// 重放缓存响应：数据与首次响应一致，只把 `meta.replayed` 置真，
/// 并把 `meta.request_id` 换成当前请求（与 `X-Request-Id` 头保持一致）。
pub(crate) fn replay_response(
    response_json: &str,
    status_code: u16,
    principal: &Principal,
    request_id: &str,
) -> Response<Full<Bytes>> {
    let Ok(mut value) = serde_json::from_str::<Value>(response_json) else {
        return fail_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            &AppError::Unavailable("幂等缓存响应不可解析".into()),
            principal,
            request_id,
        );
    };
    if let Some(meta) = value.get_mut("meta").and_then(Value::as_object_mut) {
        meta.insert("request_id".into(), json!(request_id));
        meta.insert("replayed".into(), json!(true));
    }
    plain(
        StatusCode::from_u16(status_code).unwrap_or(StatusCode::OK),
        value,
        request_id,
    )
}

/// 只读轮询已完成结果（不重新抢租约，避免抢走 holder 的 inflight 占位）。
pub(crate) async fn wait_for_cached(
    db: &Db,
    agent_row_id: &str,
    key: &str,
    deadline: Instant,
) -> Option<(String, String, u16)> {
    let wait_until = deadline.min(Instant::now() + IN_PROGRESS_WAIT);
    loop {
        if let Ok(Some(row)) = read_cached_done(db, agent_row_id, key) {
            return Some(row);
        }
        if Instant::now() >= wait_until {
            return None;
        }
        tokio::time::sleep(IN_PROGRESS_POLL).await;
    }
}

pub(crate) fn read_cached_done(
    db: &Db,
    agent_row_id: &str,
    key: &str,
) -> AppResult<Option<(String, String, u16)>> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT request_hash, response_json, status_code FROM agent_request_cache
             WHERE agent_row_id = ?1 AND interface = 'rest' AND idempotency_key = ?2
               AND state = 'done'
               AND expires_at > strftime('%Y-%m-%dT%H:%M:%S','now')",
            rusqlite::params![agent_row_id, key],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)? as u16,
                ))
            },
        )
        .optional()
        .map_err(AppError::from)
    })
}
