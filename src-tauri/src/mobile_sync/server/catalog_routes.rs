//! 手机接入服务：远程动作只读目录（S4.2 前置）。
//!
//! 只有一个端点：`GET /v1/catalog`。给手机端「远程动作」面板列出可选的工作流与场景
//! （只含展示字段：id、名称、描述、开关与计数），不下发步骤参数、路径、网址或任何
//! 业务正文；写操作仍然只能走 `/v1/actions` 的白名单动作。设计见
//! `docs/mobile/21-remote-actions.md` §2.1。

use super::*;

/// `GET /v1/catalog`：Bearer 设备令牌 → 工作流与场景的只读目录。
///
/// 与 `/v1/actions` 同一套鉴权与开关校验；响应是明文 JSON（TLS 通道内），
/// 不参与同步信封，因为目录不含业务正文。
pub(crate) async fn handle_catalog(
    req: Request<Incoming>,
    ctx: Arc<ServerCtx>,
    peer: SocketAddr,
) -> Response<Full<Bytes>> {
    let _device = match authenticate_request(&req, &ctx, peer).await {
        Ok((device, _token_hash)) => device,
        Err(response) => return response,
    };
    let settings = crate::db::Settings::load(&ctx.db).unwrap_or_default();
    if !settings.mobile_sync_enabled {
        return api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "mobile_sync_disabled",
            "手机接入未开启，无法读取远程动作目录",
        );
    }
    let db = ctx.db.clone();
    let result = tokio::task::spawn_blocking(move || build_catalog(&db)).await;
    match result {
        Ok(Ok(catalog)) => json_response(StatusCode::OK, catalog),
        Ok(Err(error)) => {
            tracing::warn!("读取远程动作目录失败: {error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "服务器处理失败，请重试",
            )
        }
        Err(join_error) => {
            tracing::warn!("远程动作目录任务异常: {join_error}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "服务器处理失败，请重试",
            )
        }
    }
}

/// 组装目录：逐项映射展示字段，不复用完整的桌面端行结构，
/// 避免以后给 `WorkflowRow` / `ScenarioSummary` 加字段时把路径、网址或步骤参数
/// 悄悄带到手机上。排序沿用两个领域函数自己的顺序（工作流 sort_order、场景更新时间）。
pub(crate) fn build_catalog(db: &Db) -> Result<Value, AppError> {
    let workflows = crate::workflows::store::list_workflows(db)?;
    let scenarios = crate::commands::scenario::list(db)?;

    let workflows: Vec<Value> = workflows
        .into_iter()
        .map(|workflow| {
            json!({
                "id": workflow.id,
                "name": workflow.name,
                "description": workflow.description,
                "enabled": workflow.enabled,
                "step_count": workflow.step_count,
            })
        })
        .collect();
    let scenarios: Vec<Value> = scenarios
        .into_iter()
        .map(|scenario| {
            json!({
                "id": scenario.id,
                "name": scenario.name,
                "icon": scenario.icon,
                "app_count": scenario.app_count,
                "url_count": scenario.url_count,
                "folder_count": scenario.folder_count,
            })
        })
        .collect();

    Ok(json!({ "workflows": workflows, "scenarios": scenarios }))
}