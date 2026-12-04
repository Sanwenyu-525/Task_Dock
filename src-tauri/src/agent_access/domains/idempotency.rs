//! 领域写操作的统一幂等封装（架构文档 §7.5 / §11.2）。
//!
//! 本模块只服务**没有外层幂等占位的独立执行入口**（目前是 CLI）：
//! 由它取得 `agent_request_cache` 占位，并与调用方传入的 `WriteGuard`
//! 叠加成同一个事务守卫；已注册 Agent 的 CLI Operation 只在占位成功后创建：
//!
//! ```text
//! cache_claim → Acquired 后启动 CLI Operation → 事务内 [缓存占位校验 + 入口守卫校验]
//!             → 业务写入（事务内领域核心）
//!             → guard.record_operation（缓存资源指针 + 外层操作终态）
//!             → guard.complete（缓存置 committed + 操作置 committed）
//!             → 提交 → cache_complete
//! ```
//!
//! 删除等不可从业务行恢复的用例使用 execute_atomic：事务内暂存完整成功响应，
//! guard.complete 将缓存置 done；响应写失败与业务一起回滚。旧 execute 保留原恢复协议。
//!
//! 关键约束：
//! - **重放不创建 Operation**：仅取得执行权的注册 CLI Agent 创建一次操作；本地身份复用外层操作；
//! - **不创建第二个幂等身份**：`request_id` 由入口传入，不在这里随机生成；
//! - `Committed` 状态必须利用 `operation_kind/operation_id` 重建响应（`recover`），
//!   禁止重新执行业务，也禁止只返回泛化错误。
//!
//! MCP 的幂等由 `run_tool_call` 的审计重放负责；REST 由 REST 外层
//! `RequestCacheGuard` 负责。二者都**不得**调用本模块，否则会重复占位。

use rusqlite::Connection;
use serde::de::DeserializeOwned;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::agent_access::store::{self, RequestCacheGuard, WriteGuard};
use crate::agent_access::{operations, Identity, Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::registry::find_operation;

/// 生成请求指纹。操作 ID 与全部业务输入都参与，避免同一 requestId 复用不同内容。
pub fn fingerprint(operation_id: &str, payload: &serde_json::Value) -> String {
    let raw = serde_json::json!({
        "operation": operation_id,
        "input": payload,
    })
    .to_string();
    let digest = Sha256::digest(raw.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

mod execution;
pub(crate) use execution::execute_authorized;
mod transaction;
pub use transaction::execute_atomic;
use transaction::StackedGuard;

/// 带幂等的领域写事务（独立执行入口专用）。
///
/// - `request_id`：入口提供的唯一请求 ID；
/// - `guard`：入口已有的事务守卫；注册 CLI Agent 的 Operation 在取得占位后创建；
/// - `recover`：`Committed` 恢复回调，入参是缓存里记录的 `(operation_kind, operation_id)`，
///   只能读已提交的业务数据重建响应；
/// - `body`：事务内领域核心，不得再调用 `db.with_conn` / `db.with_transaction`。
pub fn execute<T>(
    db: &Db,
    principal: &Principal,
    operation_id: &'static str,
    project_id: &str,
    request_id: &str,
    payload: &serde_json::Value,
    guard: &dyn WriteGuard,
    recover: impl FnOnce(&Connection, &str, &str) -> AppResult<T>,
    body: impl FnOnce(&Connection, &dyn WriteGuard) -> AppResult<T>,
) -> AppResult<T>
where
    T: Serialize + DeserializeOwned,
{
    let def = find_operation(operation_id)
        .ok_or_else(|| AppError::Validation(format!("未注册的领域操作：{operation_id}")))?;
    execute_authorized(
        db,
        principal,
        operation_id,
        def.resource_kind,
        project_id,
        request_id,
        payload,
        guard,
        |conn| {
            super::policy::authorize_write_replay(
                conn,
                principal,
                project_id,
                def,
                &payload["input"],
            )
        },
        recover,
        body,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn seed_agent(db: &Db) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO mcp_agents
                   (id,agent_id,token_hash,scope,created_at,updated_at)
                 VALUES ('ar1','agent-1','','project_rw','2026-01-01','2026-01-01')",
                [],
            )?;
            conn.execute(
                "INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at)
                 VALUES ('p1','小说测试','novel','active','2026-01-01','2026-01-01')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        crate::mcp::permissions::grant(db, "ar1", "projects.write", "").unwrap();
        crate::mcp::auth::grant_project(db, "ar1", "p1").unwrap();
    }

    fn operation_count(db: &Db) -> i64 {
        db.with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM agent_operations", [], |row| {
                    row.get(0)
                })?,
            )
        })
        .unwrap()
    }

    #[test]
    fn registered_agent_replays_same_request_without_second_write() {
        let db = Db::open_in_memory().unwrap();
        seed_agent(&db);
        let p = Principal::agent("ar1".into(), "agent-1".into(), Source::Cli);
        let calls = Arc::new(AtomicUsize::new(0));

        let run = |request_id: &str, payload_value: i64, result_value: i64| {
            let calls = calls.clone();
            let payload = serde_json::json!({"value": payload_value});
            execute::<(String, i64)>(
                &db,
                &p,
                "novel.chapter.content.update",
                "p1",
                request_id,
                &payload,
                &store::NoGuard,
                |_conn, _kind, _id| Err(AppError::Conflict("no committed pointer in test".into())),
                move |_conn, _guard| {
                    calls.fetch_add(1, Ordering::Relaxed);
                    Ok((format!("write-{result_value}"), result_value))
                },
            )
        };

        let first = run("idem-1", 1, 1).unwrap();
        let replay = run("idem-1", 1, 1).unwrap();
        assert_eq!(first, replay);
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert_eq!(operation_count(&db), 1, "完成重放不能创建第二条 Operation");
        assert!(run("idem-1", 2, 2).is_err());
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert_eq!(
            operation_count(&db),
            1,
            "requestId 内容冲突不能创建 Operation"
        );
    }

    #[test]
    fn inflight_claim_does_not_start_operation_or_execute_body() {
        let db = Db::open_in_memory().unwrap();
        seed_agent(&db);
        let p = Principal::agent("ar1".into(), "agent-1".into(), Source::Cli);
        let payload = serde_json::json!({"projectId": "p1", "chapterId": "ch-1"});
        let fp = fingerprint("novel.chapter.content.update", &payload);
        assert!(matches!(
            store::cache_claim(
                &db,
                "ar1",
                "cli",
                "idem-inflight",
                &fp,
                "",
                "novel.chapter.content.update",
                300,
                24,
            )
            .unwrap(),
            store::CacheClaim::Acquired { .. }
        ));

        let err = execute::<serde_json::Value>(
            &db,
            &p,
            "novel.chapter.content.update",
            "p1",
            "idem-inflight",
            &payload,
            &store::NoGuard,
            |_, _, _| panic!("占位冲突不能恢复响应"),
            |_, _| panic!("占位冲突不能执行业务"),
        )
        .unwrap_err();
        assert!(err.user_message().contains("IDEMPOTENCY_IN_PROGRESS"));
        assert_eq!(operation_count(&db), 0, "未取得执行权不能创建 Operation");
    }

    #[test]
    fn failed_acquired_write_closes_only_its_operation_and_releases_claim() {
        let db = Db::open_in_memory().unwrap();
        seed_agent(&db);
        let p = Principal::agent("ar1".into(), "agent-1".into(), Source::Cli);
        let payload = serde_json::json!({"projectId": "p1", "chapterId": "ch-1"});
        let err = execute::<serde_json::Value>(
            &db,
            &p,
            "novel.chapter.content.update",
            "p1",
            "idem-failed",
            &payload,
            &store::NoGuard,
            |_, _, _| panic!("首次请求不能恢复响应"),
            |conn, _| {
                conn.execute(
                    "UPDATE workspace_projects SET note='须回滚' WHERE id='p1'",
                    [],
                )?;
                Err(AppError::Conflict("业务版本冲突".into()))
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
        let result = db
            .with_read(|conn| {
                let operation: (String, String, String, String) = conn.query_row(
                    "SELECT status, resource_id, project_id, request_id FROM agent_operations",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )?;
                let claims: i64 =
                    conn.query_row("SELECT COUNT(*) FROM agent_request_cache", [], |row| {
                        row.get(0)
                    })?;
                let note: String = conn.query_row(
                    "SELECT note FROM workspace_projects WHERE id='p1'",
                    [],
                    |row| row.get(0),
                )?;
                Ok((operation, claims, note))
            })
            .unwrap();
        assert_eq!(operation_count(&db), 1);
        assert_eq!(
            result.0,
            (
                "conflict".into(),
                "ch-1".into(),
                "p1".into(),
                "idem-failed".into()
            )
        );
        assert_eq!(result.1, 0, "业务回滚后释放占位");
        assert_eq!(result.2, "", "业务失败不能提交部分写入");
    }

    #[test]
    fn committed_claim_recovers_from_operation_pointer_without_body() {
        let db = Db::open_in_memory().unwrap();
        seed_agent(&db);
        let p = Principal::agent("ar1".into(), "agent-1".into(), Source::Cli);
        let calls = Arc::new(AtomicUsize::new(0));
        let payload = serde_json::json!({"value": 7});
        let fp = fingerprint("novel.chapter.content.update", &payload);
        let first = execute::<(String, i64)>(
            &db,
            &p,
            "novel.chapter.content.update",
            "p1",
            "idem-recover",
            &payload,
            &store::NoGuard,
            |_conn, _kind, _id| Err(AppError::Conflict("unexpected".into())),
            {
                let calls = calls.clone();
                move |_conn, guard| {
                    calls.fetch_add(1, Ordering::Relaxed);
                    guard.record_operation(_conn, "novel.chapter", "ch-1")?;
                    Ok(("first".to_string(), 1))
                }
            },
        )
        .unwrap();
        assert_eq!(first, ("first".to_string(), 1));

        // 模拟「业务已提交、响应未落缓存」：保留 attempt/指纹，状态改 committed。
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE agent_request_cache
                 SET state='committed', response_json='', status_code=0, committed_at='2026-01-01T00:00:00Z'
                 WHERE agent_row_id='ar1' AND interface='cli' AND idempotency_key='idem-recover'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        assert_eq!(
            db.with_read(|conn| store::read_revision(conn, "novel.chapter", "ch-1"))
                .unwrap()
                .0,
            0,
            "测试守卫 NoGuard 不写版本，只看恢复路径"
        );

        let recovered = execute::<(String, i64)>(
            &db,
            &p,
            "novel.chapter.content.update",
            "p1",
            "idem-recover",
            &payload,
            &store::NoGuard,
            |_conn, kind, id| {
                assert_eq!(kind, "novel.chapter");
                assert_eq!(id, "ch-1");
                Ok(("recovered".to_string(), 9))
            },
            {
                let calls = calls.clone();
                move |_conn, _guard| {
                    calls.fetch_add(1, Ordering::Relaxed);
                    Ok(("second".to_string(), 2))
                }
            },
        )
        .unwrap();
        assert_eq!(recovered, ("recovered".to_string(), 9));
        assert_eq!(calls.load(Ordering::Relaxed), 1, "恢复不得重新执行业务");
        assert_eq!(
            operation_count(&db),
            1,
            "Committed 恢复不能创建新的 Operation"
        );
        let _ = fp;
    }
}
