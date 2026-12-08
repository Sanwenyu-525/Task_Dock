//! 游戏质量 REST 路由；沿用 HTTP 外层认证、幂等占位和操作守卫。

use super::*;
#[path = "domain_rest_game_registration.rs"]
mod registration;

pub(crate) fn routes() -> impl Iterator<Item = &'static (&'static str, &'static str, &'static str)>
{
    crate::agent_access::rest::ROUTES
        .iter()
        .chain(ROUTES.iter())
}

pub(crate) const ROUTES: &[(&str, &str, &str)] = &[
    (
        "POST",
        "/api/v1/projects/{id}/game/content",
        "保存游戏对象草案",
    ),
    ("GET", "/api/v1/projects/{id}/game/content", "读取游戏对象"),
    (
        "GET",
        "/api/v1/projects/{id}/game/content/{objectId}",
        "读取游戏对象详情",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/design-versions",
        "读取设计版本",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/requirements",
        "读取玩家需求",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/requirements/{requirementId}",
        "读取需求覆盖",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/requirement-targets",
        "读取需求覆盖目标",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/lifecycle",
        "读取生命周期",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/lifecycle/history",
        "读取生命周期历史",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/test-cases",
        "读取对象用例",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/game/test-cases",
        "创建或修订对象用例",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/test-runs",
        "读取对象测试与证据",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/test-facts",
        "读取统一测试事实",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/test-executions",
        "读取测试请求",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/game/test-executions",
        "创建测试请求，不执行",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/acceptance",
        "读取对象验收",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/release-scopes",
        "读取发布范围",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/release-scopes/{scopeId}",
        "读取发布范围快照",
    ),
    (
        "GET",
        "/api/v1/projects/{id}/game/handoffs/{handoffId}",
        "读取对象交接包",
    ),
    (
        "POST",
        "/api/v1/projects/{id}/game/deliveries",
        "提交 reported 成果回执",
    ),
];

pub(crate) fn describe_write(method: &str, tail: &[&str]) -> Option<(&'static str, &'static str)> {
    match (method, tail) {
        ("POST", ["projects", _, "game", "content"]) => {
            Some(("game.content.object.save", "game.content.object"))
        }
        ("POST", ["projects", _, "game", "test-cases"]) => {
            Some(("game.test_case.save", "game.test_case"))
        }
        ("POST", ["projects", _, "game", "test-executions"]) => {
            Some(("game.test_execution.request", "game.test_execution"))
        }
        ("POST", ["projects", _, "game", "deliveries"]) => {
            Some(("game.delivery.create", "game.delivery"))
        }
        _ => None,
    }
}

pub(super) fn handle(
    db: &Db,
    principal: &Principal,
    method: &str,
    rest: &[&str],
    query: &HashMap<String, String>,
    body: &[u8],
    guard: &dyn WriteGuard,
) -> Option<AppResult<(Value, Option<Page>)>> {
    if let Some(result) = registration::handle(db, principal, method, rest, query, body, guard) {
        return Some(result);
    }
    let ["projects", project, "game", tail @ ..] = rest else {
        return None;
    };
    if let Some((operation, _)) = describe_write(method, rest) {
        return Some((|| {
            let input: Value = parse_sized(operation, body)?;
            let request = guard.request_id().ok_or_else(|| {
                AppError::Validation("领域写入必须提供有效的 Idempotency-Key".into())
            })?;
            let value = db.with_transaction(|conn| {
                guard.check(conn)?;
                let value = if operation == "game.delivery.create" {
                    game::submit_delivery_in_conn(
                        conn,
                        principal,
                        project,
                        serde_json::from_value(input)?,
                        request,
                        guard,
                    )?
                } else {
                    game::access::write_in_conn(
                        conn, principal, project, operation, input, request, guard,
                    )?
                };
                guard.complete(conn)?;
                Ok(value)
            })?;
            Ok((value, None))
        })());
    }
    if method != "GET" {
        return None;
    }
    let mut input = json!({});
    let op = match tail {
        ["content"] => "game.content.object.list",
        ["content", id] => {
            input["objectId"] = json!(id);
            "game.content.object.get"
        }
        ["design-versions"] => "game.design.version.list",
        ["requirements"] => "game.requirement.list",
        ["requirements", id] => {
            input["requirementId"] = json!(id);
            "game.requirement.get"
        }
        ["requirement-targets"] => "game.requirement.targets",
        ["lifecycle"] => "game.lifecycle.get",
        ["lifecycle", "history"] => "game.lifecycle.history",
        ["test-cases"] => "game.test_case.list",
        ["test-runs"] => "game.test_run.list",
        ["test-facts"] => "game.test_fact.list",
        ["test-executions"] => "game.test_execution.list",
        ["acceptance"] => "game.acceptance.list",
        ["release-scopes"] => "game.release_scope.list",
        ["release-scopes", id] => {
            input["scopeId"] = json!(id);
            "game.release_scope.get"
        }
        ["handoffs", id] => {
            return Some(game::get_handoff(db, principal, project, id).map(|value| (value, None)))
        }
        _ => return None,
    };
    Some((|| {
        for key in [
            "objectId",
            "objectType",
            "keyword",
            "kind",
            "designVersionId",
            "buildId",
        ] {
            if let Some(value) = q(query, key) {
                input[key] = json!(value);
            }
        }
        for key in ["revision", "beforeRevision"] {
            if let Some(value) = q(query, key) {
                input[key] = json!(value
                    .parse::<i64>()
                    .map_err(|_| AppError::Validation(format!("{key} 必须是整数")))?);
            }
        }
        game::access::read(
            db,
            principal,
            project,
            op,
            &input,
            q_i64(query, "limit"),
            q_i64(query, "offset"),
        )
    })())
}
