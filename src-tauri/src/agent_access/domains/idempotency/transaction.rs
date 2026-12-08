//! 同一事务叠加缓存/入口/操作守卫，可选持久化完整成功响应。
use super::*;

/// 缓存、入口与操作守卫共用业务事务；严格执行权校验在前，操作收尾在后。
pub(super) struct StackedGuard<'a> {
    pub(super) cache: &'a RequestCacheGuard,
    pub(super) outer: &'a dyn WriteGuard,
    pub(super) operation: &'a operations::OperationGuard,
}

impl WriteGuard for StackedGuard<'_> {
    fn request_id(&self) -> Option<&str> {
        self.cache.request_id().or_else(|| self.outer.request_id())
    }

    fn check(&self, conn: &Connection) -> AppResult<()> {
        self.cache.check(conn)?;
        self.outer.check(conn)?;
        self.operation.check(conn)
    }

    fn record_operation(&self, conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
        self.cache.record_operation(conn, kind, id)?;
        self.outer.record_operation(conn, kind, id)?;
        self.operation.record_operation(conn, kind, id)
    }

    fn record_operation_at_revision(
        &self,
        conn: &Connection,
        kind: &str,
        id: &str,
        revision: i64,
    ) -> AppResult<()> {
        self.cache.record_operation(conn, kind, id)?;
        self.outer
            .record_operation_at_revision(conn, kind, id, revision)?;
        self.operation
            .record_operation_at_revision(conn, kind, id, revision)
    }

    fn record_response(&self, conn: &Connection, response_json: &str) -> AppResult<()> {
        self.cache.record_response(conn, response_json)?;
        self.outer.record_response(conn, response_json)?;
        self.operation.record_response(conn, response_json)
    }

    fn complete(&self, conn: &Connection) -> AppResult<()> {
        self.cache.complete(conn)?;
        self.outer.complete(conn)?;
        self.operation.complete(conn)
    }
}

/// 删除等无法依赖业务行重建结果的写入，响应必须与业务同事务提交。
pub fn execute_atomic<T>(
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
    super::execute(
        db,
        principal,
        operation_id,
        project_id,
        request_id,
        payload,
        guard,
        recover,
        |conn, stacked| {
            let value = body(conn, stacked)?;
            let response = serde_json::to_string(&value)
                .map_err(|err| AppError::Validation(format!("响应序列化失败：{err}")))?;
            stacked.record_response(conn, &response)?;
            Ok(value)
        },
    )
}
