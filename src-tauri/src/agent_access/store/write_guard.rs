//! 写事务守卫契约与无守卫入口。

use rusqlite::Connection;

use crate::error::AppResult;

// ── 写入守卫（fencing）────────────────────────────────────────────
//
// 背景：v82 初版把「租约仍归我」当作**写业务数据之前**的一次独立检查
// （`holds_import_lease`）。检查与写入之间存在时间窗：租约过期 → 别人抢占 →
// 旧执行者恢复后继续写入，造成重复业务数据。
//
// v82 定稿方案：把「所有权校验」与「业务写入」放进**同一个写事务**
// （`BEGIN IMMEDIATE`）。校验条件包含单调递增的 `attempt`（fencing token），
// 因此：
// - 旧执行者的 `attempt` 已被抢占者递增 → 校验失败 → 整个事务回滚，业务数据零写入；
// - 校验与写入之间不可能被别人插入：`BEGIN IMMEDIATE` 持有 SQLite 写锁，
//   抢占租约所需的 UPDATE 会被挡在事务之外；
// - 业务数据与「租约置 ok」在**同一事务**提交：进程中途退出时两者都不生效，
//   下一轮可安全重试；不会出现「业务已写、租约未完成」导致的重复导入。

/// 写事务守卫：在事务内校验执行权，并在业务写入完成后收尾。
///
/// 实现方在事务开始时调用 [`WriteGuard::check`]，业务写入成功后调用
/// [`WriteGuard::complete`]。任一步失败都会让外层事务回滚。
pub trait WriteGuard {
    /// 入口已经取得执行权的请求 ID；业务不得另外申请幂等占位。
    fn request_id(&self) -> Option<&str> {
        None
    }

    /// 事务开始时校验：执行权是否仍属于本次执行者。
    fn check(&self, conn: &Connection) -> AppResult<()>;

    /// 业务写入成功后收尾：把执行权标记为已用尽（与业务数据同事务提交）。
    fn complete(&self, conn: &Connection) -> AppResult<()>;

    /// 记录本次业务提交产生的资源指针（与业务数据同事务）。
    ///
    /// 只有需要「提交结果可恢复」的守卫（REST 幂等）实现它；其余守卫默认忽略。
    /// 实现方必须在事务内校验 fencing token，令牌失效即报错回滚。
    fn record_operation(&self, _conn: &Connection, _kind: &str, _id: &str) -> AppResult<()> {
        Ok(())
    }

    /// 已有领域原生版本的操作可直接传提交后的版本。恢复缓存仍使用同一资源指针。
    fn record_operation_at_revision(
        &self,
        conn: &Connection,
        kind: &str,
        id: &str,
        _revision: i64,
    ) -> AppResult<()> {
        self.record_operation(conn, kind, id)
    }

    /// 可恢复性要求更高的写入（例如删除）在事务内暂存成功响应；普通守卫无需实现。
    fn record_response(&self, _conn: &Connection, _response_json: &str) -> AppResult<()> {
        Ok(())
    }
}

/// 不做任何校验的守卫（普通业务写入用）。
pub struct NoGuard;

impl WriteGuard for NoGuard {
    fn check(&self, _conn: &Connection) -> AppResult<()> {
        Ok(())
    }

    fn complete(&self, _conn: &Connection) -> AppResult<()> {
        Ok(())
    }
}
