//! 独立入口的幂等执行核心；领域与公共项目服务共用同一事务协议。
use super::*;

/// 公共项目服务与领域服务共用占位、fencing、Operation 和提交恢复；调用方提供当前授权策略。
pub(crate) fn execute_authorized<T>(
    db: &Db,
    principal: &Principal,
    operation_id: &'static str,
    resource_kind: &'static str,
    project_id: &str,
    request_id: &str,
    payload: &serde_json::Value,
    guard: &dyn WriteGuard,
    authorize_replay: impl Fn(&Connection) -> AppResult<()>,
    recover: impl FnOnce(&Connection, &str, &str) -> AppResult<T>,
    body: impl FnOnce(&Connection, &dyn WriteGuard) -> AppResult<T>,
) -> AppResult<T>
where
    T: Serialize + DeserializeOwned,
{
    if request_id.trim().is_empty() {
        return Err(AppError::Validation("requestId 不能为空".into()));
    }
    let fp = fingerprint(operation_id, payload);
    let Some(agent_row_id) = principal.agent_row_id.clone() else {
        // 本地人类身份没有 mcp_agents 行，`agent_request_cache.agent_row_id` 外键
        // 无法承载空串/伪造 ID。仍走同一事务模板与入口守卫，只是没有跨进程重放。
        return db.with_transaction(|conn| {
            guard.check(conn)?;
            let value = body(conn, guard)?;
            guard.complete(conn)?;
            Ok(value)
        });
    };
    let interface = principal.source.as_str();

    let claim = store::cache_claim(
        db,
        &agent_row_id,
        interface,
        request_id,
        &fp,
        "",
        operation_id,
        300,
        24,
    )?;

    let attempt = match claim {
        store::CacheClaim::Acquired { attempt } => attempt,
        store::CacheClaim::Done {
            fingerprint: cached_fp,
            response_json,
            status_code,
        } => {
            if cached_fp != fp {
                return Err(AppError::Conflict(
                    "IDEMPOTENCY_KEY_REUSED: 相同 requestId 不能提交不同内容".into(),
                ));
            }
            if status_code >= 400 {
                return Err(AppError::Conflict("缓存的幂等结果不是成功响应".into()));
            }
            super::super::policy::read_snapshot(db, |conn| authorize_replay(conn))?;
            return serde_json::from_str::<T>(&response_json).map_err(|_| {
                AppError::Conflict(
                    "IDEMPOTENCY_RECOVERY_REQUIRED: 缓存响应无法解析，请保留原 requestId 并核对操作记录和资源状态".into(),
                )
            });
        }
        store::CacheClaim::Committed {
            fingerprint: cached_fp,
            attempt: committed_attempt,
            operation_kind,
            operation_id: committed_operation_id,
            committed_at,
        } => {
            if cached_fp != fp {
                return Err(AppError::Conflict(
                    "IDEMPOTENCY_KEY_REUSED: 相同 requestId 不能提交不同内容".into(),
                ));
            }
            // 业务已提交、响应未写：只重建，绝不重新执行。
            // 授权检查与恢复读取同快照；recover 内部含业务行 + revision 多条读语句。
            let recovered = super::super::policy::read_snapshot(db, |conn| {
                authorize_replay(conn)?;
                recover(conn, &operation_kind, &committed_operation_id)
            });
            let value = recovered.map_err(|err| {
                AppError::Conflict(format!(
                    "IDEMPOTENCY_RECOVERY_REQUIRED: 该请求已提交（operation_kind={operation_kind} \
                     operation_id={committed_operation_id} committed_at={committed_at}），\
                     但响应无法重建：{}；请读取资源状态，不要重试写入",
                    err.user_message()
                ))
            })?;
            if let Ok(json) = serde_json::to_string(&value) {
                let _ = store::cache_complete(
                    db,
                    &agent_row_id,
                    interface,
                    request_id,
                    &fp,
                    committed_attempt,
                    &json,
                    200,
                );
            }
            return Ok(value);
        }
        store::CacheClaim::InProgress { .. } => {
            return Err(AppError::Conflict(
                "IDEMPOTENCY_IN_PROGRESS: 相同 requestId 的请求正在执行".into(),
            ));
        }
    };

    let operation =
        if principal.identity == Identity::RegisteredAgent && principal.source == Source::Cli {
            let project_root = db
                .with_read(|conn| {
                    crate::agent_access::permissions::resolve_project_root(conn, project_id)
                })
                .ok()
                .flatten();
            let target = if matches!(
                resource_kind,
                "novel.entity_refs"
                    | "novel.scene"
                    | "novel.timeline"
                    | "novel.outline"
                    | "novel.plotlines"
                    | "novel.story_brief"
                    | "novel.continuity"
                    | "novel.project_goal"
            ) {
                project_root.as_deref().or(Some(project_id))
            } else {
                match operation_id {
                    "novel.chapter.content.update" => payload["chapterId"].as_str(),
                    "comic.media.update" | "comic.media.adopt" => payload["mediaId"].as_str(),
                    "general.milestone.save"
                    | "general.material.save"
                    | "game.asset.save"
                    | "game.facts.confirm" => payload["input"]["id"].as_str(),
                    _ => payload["input"]["id"].as_str(),
                }
            };
            operations::try_start(
                db,
                principal,
                &operations::OperationInput {
                    action: operation_id,
                    resource_kind: resource_kind,
                    resource_id: target.unwrap_or(""),
                    project_id: project_root.as_deref().unwrap_or(""),
                    request_id,
                    detail: "",
                },
            )
        } else {
            None
        };
    let operation_guard = operations::OperationGuard::new(
        operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default(),
    );
    let claim_guard = RequestCacheGuard::new(&agent_row_id, interface, request_id, &fp, attempt);
    let stacked = StackedGuard {
        cache: &claim_guard,
        outer: guard,
        operation: &operation_guard,
    };
    let outcome = db.with_transaction(|conn| {
        stacked.check(conn)?;
        let value = body(conn, &stacked)?;
        stacked.complete(conn)?;
        Ok(value)
    });

    match outcome {
        Ok(value) => {
            if let Some(op) = &operation {
                // 终态已与业务提交；调用 complete 释放续租，补发已提交状态。
                match operations::complete(db, &op.id, &operations::OperationResult::new()) {
                    Ok(Some(_)) => {}
                    _ => operations::notify_current(db, &op.id),
                }
            }
            if let Ok(json) = serde_json::to_string(&value) {
                let _ = store::cache_complete(
                    db,
                    &agent_row_id,
                    interface,
                    request_id,
                    &fp,
                    attempt,
                    &json,
                    200,
                );
            }
            Ok(value)
        }
        Err(err) => {
            if let Some(op) = &operation {
                let _ = operations::fail(db, &op.id, &err);
            }
            let _ = store::cache_fail(db, &agent_row_id, interface, request_id, &fp, attempt);
            Err(err)
        }
    }
}
