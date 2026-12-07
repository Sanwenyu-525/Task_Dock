//! 幂等占位守卫；可选响应与业务结果同事务持久化。
use super::*;

impl RequestCacheGuard {
    pub fn new(
        agent_row_id: &str,
        interface: &str,
        key: &str,
        fingerprint: &str,
        attempt: u32,
    ) -> Self {
        Self {
            agent_row_id: agent_row_id.to_string(),
            interface: interface.to_string(),
            key: key.to_string(),
            fingerprint: fingerprint.to_string(),
            attempt,
            operation: std::sync::Mutex::new(None),
        }
    }

    /// 本次业务提交产生的资源指针（若业务函数已记录）。
    pub fn operation(&self) -> Option<(String, String)> {
        self.operation.lock().ok().and_then(|v| v.clone())
    }
}

impl WriteGuard for RequestCacheGuard {
    fn request_id(&self) -> Option<&str> {
        Some(&self.key)
    }

    fn check(&self, conn: &Connection) -> AppResult<()> {
        let matched: i64 = conn.query_row(
            "SELECT COUNT(*) FROM agent_request_cache
             WHERE agent_row_id=?1 AND interface=?2 AND idempotency_key=?3
               AND request_hash=?4 AND attempt=?5 AND state='inflight'
               AND expires_at > strftime('%Y-%m-%dT%H:%M:%S','now')",
            rusqlite::params![
                self.agent_row_id,
                self.interface,
                self.key,
                self.fingerprint,
                self.attempt as i64
            ],
            |r| r.get(0),
        )?;
        if matched == 0 {
            return Err(AppError::Conflict(
                "IDEMPOTENCY_FENCED: 幂等占位已失效（被抢占或已提交），本次执行被拒绝".into(),
            ));
        }
        Ok(())
    }

    fn record_operation(&self, conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
        let n = conn.execute(
            "UPDATE agent_request_cache
             SET operation_kind=?6, operation_id=?7
             WHERE agent_row_id=?1 AND interface=?2 AND idempotency_key=?3
               AND request_hash=?4 AND attempt=?5 AND state='inflight'",
            rusqlite::params![
                self.agent_row_id,
                self.interface,
                self.key,
                self.fingerprint,
                self.attempt as i64,
                kind,
                id
            ],
        )?;
        if n == 0 {
            return Err(AppError::Conflict(
                "IDEMPOTENCY_FENCED: 提交前幂等占位已失效，本次写入已回滚".into(),
            ));
        }
        if let Ok(mut slot) = self.operation.lock() {
            *slot = Some((kind.to_string(), id.to_string()));
        }
        Ok(())
    }

    fn record_response(&self, conn: &Connection, response_json: &str) -> AppResult<()> {
        let n = conn.execute(
            "UPDATE agent_request_cache SET response_json=?6, status_code=200
             WHERE agent_row_id=?1 AND interface=?2 AND idempotency_key=?3
               AND request_hash=?4 AND attempt=?5 AND state='inflight'",
            rusqlite::params![
                self.agent_row_id,
                self.interface,
                self.key,
                self.fingerprint,
                self.attempt as i64,
                response_json
            ],
        )?;
        if n != 1 {
            return Err(AppError::Conflict(
                "IDEMPOTENCY_FENCED: 响应提交前占位已失效".into(),
            ));
        }
        Ok(())
    }

    fn complete(&self, conn: &Connection) -> AppResult<()> {
        let n = conn.execute(
            "UPDATE agent_request_cache
             SET state=CASE WHEN status_code=200 AND length(response_json)>0 THEN 'done' ELSE 'committed' END,
                 committed_at=?6,
                 expires_at=CASE WHEN status_code=200 AND length(response_json)>0
                   THEN strftime('%Y-%m-%dT%H:%M:%S','now','+24 hours') ELSE expires_at END
             WHERE agent_row_id=?1 AND interface=?2 AND idempotency_key=?3
               AND request_hash=?4 AND attempt=?5 AND state='inflight'",
            rusqlite::params![
                self.agent_row_id,
                self.interface,
                self.key,
                self.fingerprint,
                self.attempt as i64,
                crate::agents::now_iso(),
            ],
        )?;
        if n == 0 {
            return Err(AppError::Conflict(
                "IDEMPOTENCY_FENCED: 提交前幂等占位已失效，本次写入已回滚".into(),
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prune_keeps_committed_recovery_barrier_but_expires_done_response() {
        let db = Db::open_in_memory().unwrap();
        let agent =
            crate::mcp::auth::create_agent(&db, "cache-prune-test", "缓存裁剪测试").unwrap();
        for (key, atomic) in [("recover-me", false), ("expire-me", true)] {
            let CacheClaim::Acquired { attempt } =
                cache_claim(&db, &agent.info.id, "cli", key, "fp", "", "test", 300, 24).unwrap()
            else {
                panic!("首次请求应取得占位")
            };
            let guard = RequestCacheGuard::new(&agent.info.id, "cli", key, "fp", attempt);
            db.with_transaction(|conn| {
                guard.check(conn)?;
                guard.record_operation(conn, "novel.chapter", "deleted-chapter")?;
                if atomic {
                    guard.record_response(conn, "{\"deleted\":true}")?;
                }
                guard.complete(conn)
            })
            .unwrap();
        }
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE agent_request_cache SET expires_at='2000-01-01T00:00:00'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        assert_eq!(prune(&db).unwrap(), 1, "只清理可过期的已完成响应");
        assert!(
            matches!(
                cache_claim(
                    &db,
                    &agent.info.id,
                    "cli",
                    "recover-me",
                    "fp",
                    "",
                    "test",
                    300,
                    24
                )
                .unwrap(),
                CacheClaim::Committed { .. }
            ),
            "已提交但响应未恢复的请求不能重新取得执行权"
        );
        assert!(matches!(
            cache_claim(
                &db,
                &agent.info.id,
                "cli",
                "expire-me",
                "fp",
                "",
                "test",
                300,
                24
            )
            .unwrap(),
            CacheClaim::Acquired { .. }
        ));
    }
}
