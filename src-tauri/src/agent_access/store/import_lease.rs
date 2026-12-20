//! 导入租约（v82）（自 store.rs 拆分）。

use super::*;

// ── 导入租约（v82）──────────────────────────────────────────────
//
// v81 的 `claim_import` 用 bool 表达「是否取得执行权」，把 `ok` 与 `inflight`
// 混成同一个 false，调用方无法区分「已导入」与「别人正在导入」，导致 scan 在
// 他人执行中途就把文件归档。这里改为租约：单一原子 UPSERT 抢租约，语义由
// `LeaseClaim` 三态表达；失败即释放，过期可抢占。

/// 一次导入租约的归属信息。
#[derive(Clone, Debug)]
pub struct ImportLease {
    /// 认领键（rel_path + kind + hash + actor 的 SHA-256）。
    pub claim_key: String,
    /// 本次执行者标识，用于「写入前复查仍是自己」。
    pub owner: String,
    /// 第几次尝试（1 起）。
    pub attempt: u32,
}

/// 认领结果。**禁止**再退化成 bool。
#[derive(Clone, Debug)]
pub enum LeaseClaim {
    /// 取得执行权。
    Acquired(ImportLease),
    /// 该请求此前已成功完成（同一 claim_key）。
    AlreadyImported { finished_at: String },
    /// 其他执行者持有未过期的租约。
    InProgress { owner: String, until: String },
}

/// 认领一次导入。`lease_secs` 为租约时长（默认 300 秒）。
///
/// 原子性由单条 `INSERT … ON CONFLICT DO UPDATE … WHERE … RETURNING` 保证：
/// 只有「未成功」且「无未过期租约」时才会被更新，否则不返回行。
pub fn claim_import_lease(
    db: &Db,
    workspace_row_id: &str,
    claim_key: &str,
    rel_path: &str,
    kind: &str,
    content_hash: &str,
    actor: &str,
    owner: &str,
    lease_secs: i64,
) -> AppResult<LeaseClaim> {
    let now = crate::agents::now_iso();
    let lease = format!("+{lease_secs} seconds");
    db.with_conn(|conn| {
        let attempt: Option<i64> = conn
            .query_row(
                "INSERT INTO agent_import_claims
                   (id, workspace_row_id, claim_key, rel_path, kind, content_hash, actor,
                    status, owner, claimed_at, expires_at, attempt, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,'inflight',?8,?9,
                         strftime('%Y-%m-%dT%H:%M:%S','now',?10),1,?9,?9)
                 ON CONFLICT(workspace_row_id, claim_key) DO UPDATE SET
                   status='inflight',
                   owner=excluded.owner,
                   claimed_at=excluded.claimed_at,
                   expires_at=excluded.expires_at,
                   attempt=agent_import_claims.attempt+1,
                   rel_path=excluded.rel_path,
                   kind=excluded.kind,
                   content_hash=excluded.content_hash,
                   actor=excluded.actor,
                   updated_at=excluded.updated_at
                 WHERE agent_import_claims.status <> 'ok'
                   AND (agent_import_claims.expires_at IS NULL
                        OR agent_import_claims.expires_at
                           <= strftime('%Y-%m-%dT%H:%M:%S','now'))
                 RETURNING attempt",
                rusqlite::params![
                    uuid::Uuid::new_v4().to_string(),
                    workspace_row_id,
                    claim_key,
                    rel_path,
                    kind,
                    content_hash,
                    actor,
                    owner,
                    now,
                    lease,
                ],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(AppError::from)?;
        if let Some(attempt) = attempt {
            return Ok(LeaseClaim::Acquired(ImportLease {
                claim_key: claim_key.to_string(),
                owner: owner.to_string(),
                attempt: attempt.max(1) as u32,
            }));
        }
        // 没抢到：读现状给出可区分的原因（不参与竞态判定）。
        let existing: Option<(String, String, String, Option<String>)> = conn
            .query_row(
                "SELECT status, owner, updated_at, expires_at FROM agent_import_claims
                 WHERE workspace_row_id = ?1 AND claim_key = ?2",
                rusqlite::params![workspace_row_id, claim_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(AppError::from)?;
        Ok(match existing {
            Some((status, _, updated_at, _)) if status == "ok" => LeaseClaim::AlreadyImported {
                finished_at: updated_at,
            },
            Some((_, owner, _, until)) => LeaseClaim::InProgress {
                owner,
                until: until.unwrap_or_default(),
            },
            None => LeaseClaim::InProgress {
                owner: String::new(),
                until: String::new(),
            },
        })
    })
}

/// 写入业务数据前复查租约仍归自己所有（防止过期执行者继续写）。
pub fn holds_import_lease(
    db: &Db,
    workspace_row_id: &str,
    claim_key: &str,
    owner: &str,
) -> AppResult<bool> {
    db.with_read(|conn| {
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM agent_import_claims
             WHERE workspace_row_id=?1 AND claim_key=?2 AND owner=?3 AND status='inflight'
               AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%S','now'))",
            rusqlite::params![workspace_row_id, claim_key, owner],
            |r| r.get(0),
        )?;
        Ok(n > 0)
    })
}

/// 成功：标记 `ok`，清空租约（保留 attempt 与时间用于审计）。
pub fn finish_import_lease(db: &Db, workspace_row_id: &str, claim_key: &str, owner: &str) -> bool {
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE agent_import_claims
             SET status='ok', expires_at=NULL, owner='', updated_at=?4
             WHERE workspace_row_id=?1 AND claim_key=?2 AND owner=?3 AND status='inflight'",
            rusqlite::params![workspace_row_id, claim_key, owner, crate::agents::now_iso()],
        )?;
        Ok(n > 0)
    })
    .unwrap_or(false)
}

/// 失败：删除租约，允许后续重试（不得写成 imported/ok）。
pub fn release_import_lease(db: &Db, workspace_row_id: &str, claim_key: &str, owner: &str) -> bool {
    db.with_conn(|conn| {
        let n = conn.execute(
            "DELETE FROM agent_import_claims
             WHERE workspace_row_id=?1 AND claim_key=?2 AND owner=?3 AND status='inflight'",
            rusqlite::params![workspace_row_id, claim_key, owner],
        )?;
        Ok(n > 0)
    })
    .unwrap_or(false)
}

/// 清理过期租约（启动恢复用）。返回删除行数。
pub fn reclaim_expired_import_leases(db: &Db) -> AppResult<u32> {
    db.with_conn(|conn| {
        let n = conn.execute(
            "DELETE FROM agent_import_claims
             WHERE status='inflight' AND expires_at IS NOT NULL
               AND expires_at <= strftime('%Y-%m-%dT%H:%M:%S','now')",
            [],
        )?;
        Ok(n as u32)
    })
}



/// 导入租约守卫：校验 `owner + attempt` 且租约未过期。
#[derive(Clone, Debug)]
pub struct ImportLeaseGuard {
    pub workspace_row_id: String,
    pub claim_key: String,
    pub owner: String,
    pub attempt: u32,
}

impl ImportLeaseGuard {
    pub fn new(workspace_row_id: &str, claim_key: &str, owner: &str, attempt: u32) -> Self {
        Self {
            workspace_row_id: workspace_row_id.to_string(),
            claim_key: claim_key.to_string(),
            owner: owner.to_string(),
            attempt,
        }
    }
}

impl WriteGuard for ImportLeaseGuard {
    fn check(&self, conn: &Connection) -> AppResult<()> {
        let matched: i64 = conn.query_row(
            "SELECT COUNT(*) FROM agent_import_claims
             WHERE workspace_row_id=?1 AND claim_key=?2 AND owner=?3 AND attempt=?4
               AND status='inflight'
               AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%S','now'))",
            rusqlite::params![
                self.workspace_row_id,
                self.claim_key,
                self.owner,
                self.attempt as i64
            ],
            |r| r.get(0),
        )?;
        if matched == 0 {
            return Err(AppError::Conflict(format!(
                "导入租约已失效（claim_key={} attempt={}）：本次执行被 fencing 拒绝，未写入任何业务数据",
                &self.claim_key[..self.claim_key.len().min(12)],
                self.attempt
            )));
        }
        Ok(())
    }

    fn complete(&self, conn: &Connection) -> AppResult<()> {
        let n = conn.execute(
            "UPDATE agent_import_claims
             SET status='ok', expires_at=NULL, owner='', updated_at=?5
             WHERE workspace_row_id=?1 AND claim_key=?2 AND owner=?3 AND attempt=?4
               AND status='inflight'",
            rusqlite::params![
                self.workspace_row_id,
                self.claim_key,
                self.owner,
                self.attempt as i64,
                crate::agents::now_iso()
            ],
        )?;
        if n == 0 {
            // 理论上不可达：`check` 刚通过。若发生说明租约在事务内被外部改动，
            // 必须让事务回滚，否则会留下「业务已写、租约未完成」的重复导入窗口。
            return Err(AppError::Conflict(
                "导入租约在提交前失效，本次写入已回滚".into(),
            ));
        }
        Ok(())
    }
}

/// 在**同一个写事务**内完成「fencing 校验 → 业务写入 → 租约置 ok」。
///
/// 原子性依据：
/// - `db.with_transaction` 使用 `BEGIN IMMEDIATE`，事务全程持有 SQLite 写锁，
///   抢占租约所需的 `UPDATE` 无法插进「校验 → 写入」之间；
/// - 校验条件包含 `attempt`（单调递增 fencing token），旧执行者必然校验失败；
/// - 业务数据与「租约置 ok」同事务提交：中途崩溃则两者都不生效，可安全重试。
///
/// 闭包内**不得**再调用 `db.with_conn` / `db.with_transaction`（写连接互斥，会死锁）。
pub fn with_import_lease_transaction<T>(
    db: &Db,
    guard: &ImportLeaseGuard,
    body: impl FnOnce(&Connection) -> AppResult<T>,
) -> AppResult<T> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = body(conn)?;
        guard.complete(conn)?;
        Ok(value)
    })
}

