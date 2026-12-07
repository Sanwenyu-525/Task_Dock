//! 严格业务守卫与操作可视化收尾共用同一业务事务。

use super::*;
use crate::agent_access::store::WriteGuard;

pub struct CompositeGuard<'a> {
    business: &'a (dyn WriteGuard + Sync),
    operation: &'a OperationGuard,
}

impl<'a> CompositeGuard<'a> {
    pub fn new(business: &'a (dyn WriteGuard + Sync), operation: &'a OperationGuard) -> Self {
        Self {
            business,
            operation,
        }
    }
}

impl WriteGuard for CompositeGuard<'_> {
    fn request_id(&self) -> Option<&str> {
        self.business.request_id()
    }
    fn check(&self, conn: &Connection) -> AppResult<()> {
        self.business.check(conn)?;
        self.operation.check(conn)
    }
    fn record_operation(&self, conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
        self.business.record_operation(conn, kind, id)?;
        self.operation.record_operation(conn, kind, id)
    }
    fn record_operation_at_revision(
        &self,
        conn: &Connection,
        kind: &str,
        id: &str,
        revision: i64,
    ) -> AppResult<()> {
        self.business
            .record_operation_at_revision(conn, kind, id, revision)?;
        self.operation
            .record_operation_at_revision(conn, kind, id, revision)
    }
    fn record_response(&self, conn: &Connection, response_json: &str) -> AppResult<()> {
        self.business.record_response(conn, response_json)?;
        self.operation.record_response(conn, response_json)
    }
    fn complete(&self, conn: &Connection) -> AppResult<()> {
        self.business.complete(conn)?;
        self.operation.complete(conn)
    }
}
