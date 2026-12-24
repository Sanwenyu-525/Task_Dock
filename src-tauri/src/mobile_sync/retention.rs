//! 手机同步变更日志的保留期整理（P1）。
//!
//! `sync_changes` 由 SQLite 触发器驱动，记录每次写入。它不能按时间直接删除旧行：
//! 手机端可能拿着很旧的游标回来，删掉中间行会让它缺变更。因此整理策略是
//! **折叠历史而不是丢弃历史**：
//!
//! - 超过 [`SYNC_CHANGES_RETENTION_DAYS`] 天的行，如果同一条记录（`entity + id`）
//!   还有更新的行，就删除这条旧行；
//! - 每条记录永远保留它的**最新一行**（哪怕它也已经超过保留期；删除的墓碑同理），
//!   所以对任意旧游标 `since` 来说，所有「在 `since` 之后有变化」的记录都仍能拉到
//!   自己的最新状态，`rev = MAX(seq)` 也不变，push 的 `base_rev` 校验与冲突判定
//!   完全不受影响；
//! - 最近 90 天内的行一行不删，增量拉取与正常同步行为不变；
//! - 协议零改动：`/v1/changes` 与 `/v1/ops` 的请求/响应字段不变，旧手机端无需升级。
//!
//! 局限：`sync_ops`（push 幂等表）不在此整理范围内；墓碑的最新一行会一直保留，
//! 但每个被删除过的记录最多只剩一行，日志规模由「记录数 × 1 + 最近 90 天写入量」
//! 有界，不再随历史编辑次数无限增长。

use chrono::{DateTime, SecondsFormat, Utc};
use std::sync::Arc;
use std::time::Duration;

use crate::db::Db;
use crate::error::{AppError, AppResult};

/// 历史变更保留天数：超过窗口的中间历史折叠为「每条记录仅保留最新一条」。
pub const SYNC_CHANGES_RETENTION_DAYS: i64 = 90;

/// 主程序里两次整理之间的间隔（启动时立即执行一次，之后每 24 小时一次）。
pub const RETENTION_SWEEP_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// 折叠 `sync_changes` 中超过 `retention_days` 天的中间历史，返回删除的行数。
///
/// 时间比较走 SQLite `julianday()`：`changed_at` 来自各表的 `updated_at`
/// （可能带 `Z` 或 `+00:00` 偏移）以及墓碑的 `strftime('%Y-%m-%dT%H:%M:%fZ')`，
/// 统一按时间值比较，不做字符串前缀比较；无法解析的时间视为不旧、不删除（保守）。
///
/// 幂等：同一时刻重复调用，第二次返回 0。
pub fn prune_sync_changes(db: &Db, now_ms: i64, retention_days: i64) -> AppResult<usize> {
    if retention_days <= 0 {
        return Err(AppError::Validation("同步日志保留天数必须大于 0".into()));
    }
    let cutoff_ms = now_ms.saturating_sub(retention_days.saturating_mul(DAY_MS));
    let cutoff = DateTime::<Utc>::from_timestamp_millis(cutoff_ms)
        .ok_or_else(|| AppError::Validation("同步日志保留截止时间无效".into()))?
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    db.with_conn(|conn| {
        // 只删「已经旧了，且同记录还有更新一行」的中间行；最新一行永不被此语句命中。
        // 子查询走既有索引 idx_sync_changes_entity_id(entity, id, seq)。
        let deleted = conn.execute(
            "DELETE FROM sync_changes
             WHERE julianday(changed_at) < julianday(?1)
               AND EXISTS (
                 SELECT 1 FROM sync_changes AS newer
                 WHERE newer.entity = sync_changes.entity
                   AND newer.id = sync_changes.id
                   AND newer.seq > sync_changes.seq
               )",
            rusqlite::params![cutoff],
        )?;
        Ok(deleted)
    })
}

/// 启动后台保留期整理任务：立即执行一次，之后每 24 小时一次；应用退出信号到达即退出。
///
/// 与手机接入开关无关：即使「允许手机连接」关闭，触发器仍会向 `sync_changes` 写行，
/// 所以整理常驻运行，而不是挂在监听服务或主管的监听循环里（后者在服务运行时会长期
/// 阻塞在 `server::serve`，无法按日触发）。
pub fn spawn_retention_worker(db: Arc<Db>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let sweep_db = db.clone();
            let joined = tokio::task::spawn_blocking(move || {
                sweep_once_inner(sweep_db);
            })
            .await;
            if let Err(join_error) = joined {
                tracing::warn!("手机同步变更日志整理任务异常: {join_error}");
            }
            tokio::select! {
                _ = crate::agents::shutdown_signal::wait() => break,
                _ = tokio::time::sleep(RETENTION_SWEEP_INTERVAL) => {}
            }
            if crate::agents::shutdown_signal::is_set() {
                break;
            }
        }
    });
}

fn sweep_once_inner(db: Arc<Db>) {
    let now = crate::util::time::now_ms();
    match prune_sync_changes(&db, now, SYNC_CHANGES_RETENTION_DAYS) {
        Ok(0) => {}
        Ok(count) => {
            tracing::info!("手机同步变更日志整理：折叠 {count} 条超过 90 天的中间历史");
        }
        Err(error) => tracing::warn!("手机同步变更日志整理失败: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile_sync::sync::{apply_push, pull, SyncOp};
    use rusqlite::params;
    use serde_json::{json, Map, Value};

    const BASE_MS: i64 = 1_800_000_000_000; // 固定基准时间，避免测试受真实时钟影响

    fn iso(ms: i64) -> String {
        DateTime::<Utc>::from_timestamp_millis(ms)
            .unwrap()
            .to_rfc3339_opts(SecondsFormat::Millis, true)
    }

    fn test_db() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn insert_task_at(db: &Db, id: &str, title: &str, at_ms: i64) {
        let at = iso(at_ms);
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags,
                                    advance_minutes, created_at, updated_at)
                 VALUES (?1, ?2, '', 2, 'pending', '', '[]', 0, ?3, ?3)",
                params![id, title, at],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn update_task_at(db: &Db, id: &str, title: &str, at_ms: i64) {
        let at = iso(at_ms);
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE tasks SET title = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, title, at],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn delete_task(db: &Db, id: &str) {
        db.with_conn(|conn| {
            conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
            Ok(())
        })
        .unwrap();
    }

    /// (seq, entity, id, deleted)，按 seq 升序。
    fn log_rows(db: &Db) -> Vec<(i64, String, String, i64)> {
        db.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT seq, entity, id, deleted FROM sync_changes ORDER BY seq ASC",
            )?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .unwrap()
    }

    fn latest_rev(db: &Db, entity: &str, id: &str) -> i64 {
        db.with_conn(|conn| {
            let rev = conn.query_row(
                "SELECT MAX(seq) FROM sync_changes WHERE entity = ?1 AND id = ?2",
                params![entity, id],
                |row| row.get::<_, Option<i64>>(0),
            )?;
            Ok(rev.unwrap_or(0))
        })
        .unwrap()
    }

    fn push_op(op_id: &str, id: &str, base_rev: i64, patch: Value) -> SyncOp {
        SyncOp {
            op_id: op_id.into(),
            entity: "task".into(),
            id: id.into(),
            base_rev,
            patch: patch.as_object().cloned().unwrap_or_else(Map::new),
            deleted: false,
            base_fields: Map::new(),
        }
    }

    #[test]
    fn folds_history_older_than_retention_and_keeps_latest_and_recent() {
        let db = test_db();
        let old = BASE_MS - 120 * DAY_MS;
        let recent = BASE_MS - 10 * DAY_MS;

        // A：三次写入都超过 90 天 → 只保留最新一行（第三次）。
        insert_task_at(&db, "a", "A1", old);
        update_task_at(&db, "a", "A2", old + DAY_MS);
        update_task_at(&db, "a", "A3", old + 2 * DAY_MS);
        // B：旧写入 + 新写入 → 旧行删除，新行保留。
        insert_task_at(&db, "b", "B1", old);
        update_task_at(&db, "b", "B2", recent);
        // C：两次写入都在窗口内 → 一行不删。
        insert_task_at(&db, "c", "C1", recent);
        update_task_at(&db, "c", "C2", recent + 60_000);
        // D：只有一条旧行 → 它是记录的最新行，必须保留。
        insert_task_at(&db, "d", "D1", old);
        // E：旧行的 changed_at 使用 `+00:00` 偏移（非 Z 结尾），同样要能识别为旧。
        insert_task_at(&db, "e", "E1", old);
        update_task_at(&db, "e", "E2", old + DAY_MS);
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE sync_changes SET changed_at = replace(changed_at, 'Z', '+00:00')
                 WHERE entity = 'task' AND id = 'e'",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let removed = prune_sync_changes(&db, BASE_MS, SYNC_CHANGES_RETENTION_DAYS).unwrap();
        // 删除：A 的 1、2，B 的 1，E 的 1。
        assert_eq!(removed, 4, "只应删除超过 90 天且有更新行的中间历史");

        let rows = log_rows(&db);

        // 每条记录的保留集合：A 只剩最新行，B 只剩 B2，C 两行都在，D 的 D1 保留，E 只剩 E2。
        let count_for = |id: &str| rows.iter().filter(|(_, _, row_id, _)| row_id == id).count();
        assert_eq!(count_for("a"), 1);
        assert_eq!(count_for("b"), 1);
        assert_eq!(count_for("c"), 2);
        assert_eq!(count_for("d"), 1);
        assert_eq!(count_for("e"), 1);

        // A 保留的是最大 seq（第三次写入）。
        let a_revs: Vec<i64> = rows
            .iter()
            .filter(|(_, _, row_id, _)| row_id == "a")
            .map(|(seq, _, _, _)| *seq)
            .collect();
        assert_eq!(a_revs, vec![latest_rev(&db, "task", "a")]);

        // 记录的最新 rev 与整理前一致（push base_rev 契约不变）。
        let a_latest = latest_rev(&db, "task", "a");
        assert_eq!(pull(&db, 0, 500).unwrap().changes.iter().find(|c| c.id == "a").unwrap().rev, a_latest);

        // 第二次调用幂等：没有可折叠的行。
        assert_eq!(prune_sync_changes(&db, BASE_MS, SYNC_CHANGES_RETENTION_DAYS).unwrap(), 0);
        assert_eq!(log_rows(&db).len(), rows.len());
    }

    #[test]
    fn pruned_log_still_supports_stale_cursor_pull_and_push_base_rev() {
        let db = test_db();
        let old = BASE_MS - 120 * DAY_MS;
        insert_task_at(&db, "a", "A1", old);
        let stale_cursor = log_rows(&db)[0].0; // 客户端在 A1 之后同步过一次
        update_task_at(&db, "a", "A2", old + DAY_MS);
        update_task_at(&db, "a", "A3", old + 2 * DAY_MS);
        insert_task_at(&db, "b", "B1", BASE_MS - DAY_MS);

        let removed = prune_sync_changes(&db, BASE_MS, SYNC_CHANGES_RETENTION_DAYS).unwrap();
        assert_eq!(removed, 2, "A 的前两次写入应被折叠");

        // 拿着很旧游标的客户端仍能拉到 A 的最新状态（A3）与 B，且 rev 等于最新 seq。
        let page = pull(&db, stale_cursor, 500).unwrap();
        let a = page.changes.iter().find(|c| c.id == "a").expect("应返回 A 的最新变更");
        assert_eq!(a.fields["title"], "A3");
        assert_eq!(a.rev, latest_rev(&db, "task", "a"));
        let b = page.changes.iter().find(|c| c.id == "b").expect("应返回 B");
        assert_eq!(b.fields["title"], "B1");

        // push 的 base_rev 校验不变：旧 rev 冲突、最新 rev 成功。
        let stale_push = apply_push(
            &db,
            "device-1",
            &[push_op("op-stale", "a", stale_cursor, json!({"title": "旧版本覆盖"}))],
        )
        .unwrap();
        assert_eq!(stale_push.conflicts.len(), 1, "旧 base_rev 必须冲突");
        assert_eq!(stale_push.conflicts[0].reason, "revision_mismatch");
        assert_eq!(
            stale_push.conflicts[0].server_record.as_ref().unwrap().rev,
            a.rev,
            "冲突快照应指向保留的最新行"
        );

        let fresh_push = apply_push(
            &db,
            "device-1",
            &[push_op("op-fresh", "a", a.rev, json!({"title": "A4"}))],
        )
        .unwrap();
        assert_eq!(fresh_push.ack, vec!["op-fresh".to_string()]);
        assert!(fresh_push.conflicts.is_empty());
        // 新写入正常追加新日志行，后续 pull 能拉到 A4。
        let after = pull(&db, page.cursor.parse::<i64>().unwrap(), 500).unwrap();
        let a4 = after.changes.iter().find(|c| c.id == "a").expect("新写入应有日志");
        assert_eq!(a4.fields["title"], "A4");
    }

    #[test]
    fn keeps_latest_tombstone_and_is_idempotent() {
        let db = test_db();
        let old = BASE_MS - 200 * DAY_MS;
        insert_task_at(&db, "x", "X1", old);
        update_task_at(&db, "x", "X2", old + DAY_MS);
        delete_task(&db, "x"); // 墓碑 changed_at 为 now（真实时钟）→ 属于最近行，一定保留

        // 为了覆盖「墓碑本身也超过保留期」的场景，把 x 的整组日志时间改写到很久以前。
        let old_iso = iso(old + 2 * DAY_MS);
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE sync_changes SET changed_at = ?1 WHERE entity = 'task' AND id = 'x'",
                params![old_iso],
            )?;
            Ok(())
        })
        .unwrap();

        let before = log_rows(&db);
        assert_eq!(before.len(), 3);
        let removed = prune_sync_changes(&db, BASE_MS, SYNC_CHANGES_RETENTION_DAYS).unwrap();
        assert_eq!(removed, 2, "保留最新的墓碑行，折叠更早的插入/更新行");

        let rows = log_rows(&db);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].3, 1, "保留的应是墓碑（deleted=1）");
        assert_eq!(rows[0].0, before.iter().map(|(seq, _, _, _)| *seq).max().unwrap());

        // 旧游标客户端会收到墓碑而不是旧的“存在”记录。
        let page = pull(&db, 0, 500).unwrap();
        let x = page.changes.iter().find(|c| c.id == "x").unwrap();
        assert!(x.deleted);
        assert_eq!(x.rev, rows[0].0);

        // 幂等。
        assert_eq!(prune_sync_changes(&db, BASE_MS, SYNC_CHANGES_RETENTION_DAYS).unwrap(), 0);
    }

    #[test]
    fn rejects_non_positive_retention_days() {
        let db = test_db();
        assert!(prune_sync_changes(&db, BASE_MS, 0).is_err());
        assert!(prune_sync_changes(&db, BASE_MS, -1).is_err());
    }
}