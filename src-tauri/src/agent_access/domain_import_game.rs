//! 游戏质量文件入口只接受用例修订和测试请求；不导入自动化执行结果。

use super::*;
use serde_json::json;

pub(super) fn normalize(envelope: &ImportEnvelope) -> AppResult<Value> {
    let mut input = envelope.payload.clone();
    let fields = input
        .as_object_mut()
        .ok_or_else(|| validation("payload 必须是对象"))?;
    if fields.contains_key("expectedRevision") {
        return Err(validation("文件版本只使用信封 base_revision"));
    }
    match envelope.kind.as_str() {
        "game.content.object.save" | "game.test_case.save" => {
            let id_key = if envelope.kind == "game.content.object.save" {
                "id"
            } else {
                "caseId"
            };
            let id = fields
                .get(id_key)
                .and_then(Value::as_str)
                .filter(|id| !id.trim().is_empty());
            match (id, envelope.base_revision) {
                (None, None) => {}
                (Some(_), Some(revision)) if revision >= 1 => {
                    fields.insert("expectedRevision".into(), json!(revision));
                }
                _ => {
                    return Err(validation(
                        "创建时省略资源 ID/base_revision；修订必须同时提供两者",
                    ))
                }
            }
        }
        "game.test_execution.request" => {
            if envelope.base_revision.is_some() {
                return Err(validation(
                    "创建测试请求禁止提供 base_revision；用 expectedCaseRevision 绑定用例",
                ));
            }
        }
        _ => return Err(validation("未支持的游戏导入类型")),
    }
    Ok(input)
}

pub(super) fn apply(
    db: &Db,
    principal: &Principal,
    doc: &ParsedDocument,
    project: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(String, &'static str, String, Option<i64>)> {
    let input = normalize(&doc.envelope)?;
    let kind = doc.envelope.kind.as_str();
    // 仅给业务请求一个稳定标识；执行权仍由外层文件导入租约持有。
    let request = format!(
        "file-game-{}",
        crate::agent_access::sync::sha256(&serde_json::to_string(&doc.envelope)?)
    );
    let value = db.with_transaction(|conn| {
        guard.check(conn)?;
        let value =
            game::access::write_in_conn(conn, principal, project, kind, input, &request, guard)?;
        guard.complete(conn)?;
        Ok(value)
    })?;
    let id = game::access::required(&value, "id")?.to_string();
    Ok((
        format!("游戏质量记录 {id} 已保存"),
        if kind == "game.content.object.save" {
            "game.content.object"
        } else if kind == "game.test_case.save" {
            "game.test_case"
        } else {
            "game.test_execution"
        },
        id,
        value["revision"].as_i64(),
    ))
}
