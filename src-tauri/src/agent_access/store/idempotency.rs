//! REST 幂等占位（v82）与运维日志裁剪（自 store.rs 拆分）。

use super::*;

// ── REST 幂等占位（v82）──────────────────────────────────────────

/// 幂等占位结果。指纹不一致必须由调用方转成 409，不能重放。
#[derive(Clone, Debug)]
pub enum CacheClaim {
    /// 抢到占位，可以真正执行。`attempt` 是本次占位的 fencing token。
    Acquired { attempt: u32 },
    /// 已完成：返回缓存响应（调用方需自行比对指纹）。
    Done {
        fingerprint: String,
        response_json: String,
        status_code: u16,
    },
    /// 业务已提交，但响应尚未写入（进程在提交与缓存之间退出）。
    ///
    /// **禁止重新执行业务**：调用方必须按 `operation_kind/operation_id` 重建响应，
    /// 无法重建时返回明确的「需要恢复」错误。
    Committed {
        fingerprint: String,
        attempt: u32,
        operation_kind: String,
        operation_id: String,
        committed_at: String,
    },
    /// 其他请求正在执行同一 Key。
    InProgress { fingerprint: String },
}

/// 原子占位：`state` 从 `inflight` → `committed` → `done`；过期行可被抢占。
///
/// `lease_secs` 是 inflight 租约（默认 300 秒），`ttl_hours` 是完成后缓存寿命（默认 24 小时）。
///
/// 抢占过期行时 `attempt` 自增：**新占位者拿到更大的 fencing token**，
/// 旧占位者随后调用 `cache_complete` / `cache_fail` 会因 `attempt` 不匹配而
/// 落空（影响行数为 0），因此**旧请求无法完成或删除新请求的占位**。
///
/// `state='committed'` 的行**永不因租约过期被抢占**：它代表业务事务已经提交，
/// 重新执行会造成重复写入；调用方必须走 [`CacheClaim::Committed`] 恢复路径。
pub fn cache_claim(
    db: &Db,
    agent_row_id: &str,
    interface: &str,
    key: &str,
    fingerprint: &str,
    method: &str,
    path: &str,
    lease_secs: i64,
    ttl_hours: i64,
) -> AppResult<CacheClaim> {
    let now = crate::agents::now_iso();
    let lease = format!("+{lease_secs} seconds");
    let _ = ttl_hours; // 完成后由 cache_complete 写入真实 TTL
    db.with_conn(|conn| {
        let got: Option<i64> = conn
            .query_row(
                "INSERT INTO agent_request_cache
                   (id, agent_row_id, interface, idempotency_key, request_hash, request_method,
                    request_path, response_json, status_code, state, attempt, created_at, expires_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,'',0,'inflight',1,?8,
                         strftime('%Y-%m-%dT%H:%M:%S','now',?9))
                 ON CONFLICT(agent_row_id, interface, idempotency_key) DO UPDATE SET
                   request_hash=excluded.request_hash,
                   request_method=excluded.request_method,
                   request_path=excluded.request_path,
                   response_json='',
                   status_code=0,
                   state='inflight',
                   operation_kind='',
                   operation_id='',
                   committed_at=NULL,
                   attempt=agent_request_cache.attempt+1,
                   created_at=excluded.created_at,
                   expires_at=excluded.expires_at
                 WHERE agent_request_cache.state IN ('inflight','done')
                   AND agent_request_cache.expires_at
                       <= strftime('%Y-%m-%dT%H:%M:%S','now')
                 RETURNING attempt",
                rusqlite::params![
                    uuid::Uuid::new_v4().to_string(),
                    agent_row_id,
                    interface,
                    key,
                    fingerprint,
                    method,
                    path,
                    now,
                    lease,
                ],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(AppError::from)?;
        if let Some(attempt) = got {
            return Ok(CacheClaim::Acquired {
                attempt: attempt.max(1) as u32,
            });
        }
        let row: Option<(String, String, String, i64, i64, String, String, Option<String>)> = conn
            .query_row(
                "SELECT request_hash, response_json, state, status_code, attempt,
                        operation_kind, operation_id, committed_at
                 FROM agent_request_cache
                 WHERE agent_row_id=?1 AND interface=?2 AND idempotency_key=?3",
                rusqlite::params![agent_row_id, interface, key],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .optional()
            .map_err(AppError::from)?;
        Ok(match row {
            Some((fp, text, state, code, _, kind, id, _)) if state == "done" => CacheClaim::Done {
                fingerprint: fp,
                response_json: text,
                status_code: code as u16,
            },
            Some((fp, _, state, _, attempt, kind, id, committed_at)) if state == "committed" => {
                CacheClaim::Committed {
                    fingerprint: fp,
                    attempt: attempt.max(1) as u32,
                    operation_kind: kind,
                    operation_id: id,
                    committed_at: committed_at.unwrap_or_default(),
                }
            }
            Some((fp, _, _, _, _, _, _, _)) => CacheClaim::InProgress { fingerprint: fp },
            // 行刚被并发删除（失败释放）：按「未完成」处理，调用方可重试。
            None => CacheClaim::InProgress {
                fingerprint: String::new(),
            },
        })
    })
}

/// 完成占位：写入响应并延长到 24 小时。
///
/// **fencing**：只有 `attempt` 仍等于本次占位令牌时才允许写入。
/// 返回 `false` 表示占位已被他人抢占（本次结果作废，不得覆盖对方的响应）。
///
/// 允许从 `inflight`（正常提交）或 `committed`（崩溃恢复后重建响应）进入 `done`。
pub fn cache_complete(
    db: &Db,
    agent_row_id: &str,
    interface: &str,
    key: &str,
    fingerprint: &str,
    attempt: u32,
    response_json: &str,
    status_code: u16,
) -> AppResult<bool> {
    let now = crate::agents::now_iso();
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE agent_request_cache
             SET state='done', response_json=?6, status_code=?7, created_at=?8,
                 expires_at=strftime('%Y-%m-%dT%H:%M:%S','now','+24 hours')
             WHERE agent_row_id=?1 AND interface=?2 AND idempotency_key=?3
               AND request_hash=?4 AND attempt=?5 AND state IN ('inflight','committed')",
            rusqlite::params![
                agent_row_id,
                interface,
                key,
                fingerprint,
                attempt as i64,
                response_json,
                status_code as i64,
                now,
            ],
        )?;
        Ok(n > 0)
    })
}

/// 失败：删除占位，绝不把失败缓存成成功结果。
///
/// **fencing**：只允许删除**自己持有的**占位（`attempt` 必须匹配），
/// 否则旧请求失败时会误删新请求正在使用的占位，导致业务写入被执行两次。
pub fn cache_fail(
    db: &Db,
    agent_row_id: &str,
    interface: &str,
    key: &str,
    fingerprint: &str,
    attempt: u32,
) -> AppResult<bool> {
    db.with_conn(|conn| {
        let n = conn.execute(
            "DELETE FROM agent_request_cache
             WHERE agent_row_id=?1 AND interface=?2 AND idempotency_key=?3
               AND request_hash=?4 AND attempt=?5 AND state='inflight'",
            rusqlite::params![agent_row_id, interface, key, fingerprint, attempt as i64],
        )?;
        Ok(n > 0)
    })
}

/// 按时间裁剪运维日志（活动/同步事件/幂等缓存）。单次最多 5000 行，失败不影响启动。
pub fn prune(db: &Db) -> AppResult<u32> {
    let mut removed = 0u32;
    db.with_conn(|conn| {
        removed += conn
            .execute(
                "DELETE FROM agent_request_cache
                 WHERE state <> 'committed'
                   AND expires_at <= strftime('%Y-%m-%dT%H:%M:%S','now')",
                [],
            )
            .unwrap_or(0) as u32;
        removed += conn
            .execute(
                "DELETE FROM agent_activity_logs WHERE id IN (
                   SELECT id FROM agent_activity_logs
                   WHERE created_at < strftime('%Y-%m-%dT%H:%M:%S','now','-90 days')
                   ORDER BY created_at LIMIT 5000)",
                [],
            )
            .unwrap_or(0) as u32;
        removed += conn
            .execute(
                "DELETE FROM agent_sync_events WHERE id IN (
                   SELECT id FROM agent_sync_events
                   WHERE created_at < strftime('%Y-%m-%dT%H:%M:%S','now','-90 days')
                   ORDER BY created_at LIMIT 5000)",
                [],
            )
            .unwrap_or(0) as u32;
        Ok(())
    })?;
    Ok(removed)
}

/// 任意来源的 `Source` 标签（供 UI 展示/导出）。
pub fn source_label(source: Source) -> &'static str {
    source.as_str()
}

/// 角色标签（供 UI 展示）。
pub fn actor_label(kind: ActorKind) -> &'static str {
    kind.as_str()
}

