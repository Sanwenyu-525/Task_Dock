//! 业务事务内提交 Agent 操作状态和版本。

use std::sync::Mutex;

use rusqlite::Connection;

use crate::agent_access::store::{read_revision, WriteGuard};
use crate::error::AppResult;

use super::{complete_tx, OperationResult};

/// 把一次业务写入的真实结果（资源 + revision）与状态提交绑定在同一事务。
///
/// 收尾是 **best-effort**：操作可视化的任何问题都不得让已成功的业务写入回滚
/// （契约 §四.8）。真正需要严格校验的是业务守卫（幂等占位/导入租约），
/// 它们在 `CompositeGuard` 里先执行。
pub struct OperationGuard {
    operation_id: String,
    captured: Mutex<Option<(String, String, i64)>>,
}

impl OperationGuard {
    pub fn new(operation_id: impl Into<String>) -> Self {
        Self {
            operation_id: operation_id.into(),
            captured: Mutex::new(None),
        }
    }

    pub fn operation_id(&self) -> &str {
        &self.operation_id
    }

    /// 事务内已经写入的终态（提交后供入口补发事件）。
    fn result(&self) -> OperationResult {
        match self.captured.lock().ok().and_then(|slot| slot.clone()) {
            Some((kind, id, revision)) => OperationResult::new()
                .resource(kind, id)
                .revision(Some(revision)),
            None => OperationResult::new(),
        }
    }
}

impl WriteGuard for OperationGuard {
    fn check(&self, _conn: &Connection) -> AppResult<()> {
        // 执行权由业务守卫负责；这里不做额外校验，避免把可视化变成写入前置条件。
        Ok(())
    }

    fn record_operation(&self, conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
        if self.operation_id.is_empty() {
            return Ok(());
        }
        // 与 `bump_revision` 同事务、且在其之后调用：读到的就是本次写入产生的版本。
        let (revision, _, _) = read_revision(conn, kind, id)?;
        self.record_operation_at_revision(conn, kind, id, revision)
    }

    fn record_operation_at_revision(
        &self,
        _conn: &Connection,
        kind: &str,
        id: &str,
        revision: i64,
    ) -> AppResult<()> {
        if !self.operation_id.is_empty() {
            if let Ok(mut slot) = self.captured.lock() {
                *slot = Some((kind.to_string(), id.to_string(), revision));
            }
        }
        Ok(())
    }

    fn complete(&self, conn: &Connection) -> AppResult<()> {
        let result = self.result();
        match complete_tx(conn, &self.operation_id, &result) {
            Ok(_) => Ok(()),
            Err(err) => {
                tracing::warn!(
                    operation_id = %self.operation_id,
                    "事务内写入 Agent 操作终态失败（不影响业务提交）: {}",
                    err.user_message()
                );
                Ok(())
            }
        }
    }
}
