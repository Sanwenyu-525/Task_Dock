//! db 测试分片 02/07。

use super::*;

#[test]
fn v11_to_v13_upgrade_keeps_rows_and_isolates_provable_test_data() {
    let dir = std::env::temp_dir().join(format!("td-mig13-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    let now = "2026-10-27T09:00:00+00:00";
    {
        // 先按 v11 建库并放入旧结构数据（模拟用户升级前的真实库）
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..11]).unwrap();
        conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-real', 'codex', 'real-sess', '真实会话', 'failed', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, status, started_at, updated_at)
                 VALUES ('run-real', 'sess-real', 'codex', 'real-run', 'failed', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO agent_events (id, source_id, session_external_id, run_external_id, state, received_at)
                 VALUES ('evt-real', 'codex', 'real-sess', 'real-run', 'failed', ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        // 自测会话：保留前缀，可证明
        conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-self', 'codex', 'taskdock-selftest-codex', '自测会话', 'idle', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        conn.execute(
            "INSERT INTO agent_events (id, source_id, session_external_id, state, received_at)
                 VALUES ('evt-self', 'codex', 'taskdock-selftest-codex', 'running', ?1)",
            rusqlite::params![now],
        )
        .unwrap();
        // 压测轮次：会话与轮次双前缀，可证明
        conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-perf', 'codex', 'http-perf-sess', '压测会话', 'idle', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, status, started_at, updated_at)
                 VALUES ('run-perf', 'sess-perf', 'codex', 'http-perf-run', 'failed', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO notification_history (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at)
                 VALUES ('notif-1', 'agent_failed', '失败', '', 'agent_run', 'run-real', 'occ-1', 0, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
    }

    // 用新版本打开同一文件 → 触发 v12/v13 迁移与一次性回填
    let db = Db::open(&path).unwrap();
    db.with_conn(|c| {
        let version: i64 = c
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(AppError::from)?;
        assert_eq!(
            version,
            MIGRATIONS[MIGRATIONS.len() - 1].0,
            "升级后应到达最新迁移版本"
        );
        // 老数据一行不少
        for (table, expected) in [
            ("agent_sessions", 3),
            ("agent_runs", 2),
            ("agent_events", 2),
            ("notification_history", 1),
        ] {
            let n: i64 = c
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(n, expected, "{} 的行数在升级后不得变化", table);
        }
        // 旧行默认判为真实；可证明的自测/压测数据被回填隔离
        let origin_of = |table: &str, id: &str| -> AppResult<String> {
            c.query_row(
                &format!("SELECT origin FROM {table} WHERE id = ?1"),
                rusqlite::params![id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        };
        assert_eq!(origin_of("agent_events", "evt-real")?, "real");
        assert_eq!(origin_of("agent_runs", "run-real")?, "real");
        assert_eq!(origin_of("agent_sessions", "sess-real")?, "real");
        assert_eq!(origin_of("agent_events", "evt-self")?, "selftest");
        assert_eq!(origin_of("agent_sessions", "sess-self")?, "selftest");
        assert_eq!(origin_of("agent_sessions", "sess-perf")?, "benchmark");
        assert_eq!(origin_of("agent_runs", "run-perf")?, "benchmark");
        // 通知按所属轮次归类
        let notif_origin: String = c
            .query_row(
                "SELECT agent_origin FROM notification_history WHERE id = 'notif-1'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(notif_origin, "real", "真实轮次的通知应保持 real");
        // 隐藏的压测来源已注册且被隔离
        let (category, hidden): (String, i64) = c
            .query_row(
                "SELECT category, hidden FROM agent_sources WHERE id = 'bench'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(AppError::from)?;
        assert_eq!(category, "benchmark");
        assert_eq!(hidden, 1, "压测来源必须隐藏，不可被选中");
        // v13 的分页索引齐备
        for idx in [
            "idx_events_origin_received_id",
            "idx_events_origin_source_received_id",
            "idx_notifications_origin_created_id",
            "idx_notifications_origin_kind_created_id",
        ] {
            let n: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?1",
                    rusqlite::params![idx],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(n, 1, "v13 索引 {} 必须存在", idx);
        }
        // 外键无破损
        let fk: i64 = c
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .map_err(AppError::from)?;
        assert_eq!(fk, 0, "升级后不得出现外键破损");
        Ok::<_, AppError>(())
    })
    .unwrap();

    // 幂等：再次打开不重复回填、不改写既有归类
    let db2 = Db::open(&path).unwrap();
    db2.with_conn(|c| {
        let n: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM application_settings WHERE key = 'origin_backfill_v12'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(n, 1, "回填标记只应写一次");
        let origin: String = c
            .query_row(
                "SELECT origin FROM agent_events WHERE id = 'evt-self'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(origin, "selftest", "重复打开不得改变归类");
        Ok::<_, AppError>(())
    })
    .unwrap();
    std::fs::remove_dir_all(&dir).ok();
}

/// 逐个历史 schema 版本升级到最新：版本推进、任务行不丢、
/// 外键零违规、重复打开幂等。覆盖 v0.1–v0.4 各历史库的真实升级入口。
///
/// 前缀长度与版本号不再假设相等：v87 被有意跳过（v86.1 占用 v88），
/// 夹具版本必须取「前缀最后一条迁移的真实版本号」。
#[test]
fn every_historical_schema_version_upgrades_to_latest_without_losing_rows() {
    let latest = MIGRATIONS[MIGRATIONS.len() - 1].0;
    let now = "2026-10-27T09:00:00+00:00";
    for (idx, (from, _)) in MIGRATIONS.iter().enumerate() {
        let dir = std::env::temp_dir().join(format!("td-migall-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            apply_migrations(&conn, 0, &MIGRATIONS[..idx + 1]).unwrap();
            // 每个历史版本都放一条任务：验证升级前后任务行不丢
            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at)
                     VALUES ('task-old', '历史任务', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            let version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap();
            assert_eq!(version, *from, "夹具的 schema 版本应等于 {}", from);
        }

        let db = Db::open(&path).unwrap();
        db.with_conn(|c| {
            let version: i64 = c
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(version, latest, "v{} 升级后应到达最新迁移版本", from);
            let tasks: i64 = c
                .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(tasks, 1, "v{} 升级后历史任务不得丢失", from);
            let fk: i64 = c
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)?;
            assert_eq!(fk, 0, "v{} 升级后不得出现外键破损", from);
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 幂等：再次打开版本不再推进、数据仍在
        let db2 = Db::open(&path).unwrap();
        db2.with_conn(|c| {
            let version: i64 = c
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(version, latest, "v{} 重复打开不得再次推进版本", from);
            let tasks: i64 = c
                .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(tasks, 1, "v{} 重复打开后历史任务不得丢失", from);
            Ok::<_, AppError>(())
        })
        .unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }
}

/// v47 夹具：把 `shelf_file_ops` 还原成旧版单值 CHECK。
///
/// 历史构建曾用 `op IN ('move')` 建表，随后源码把 v34 原地改成双值；
/// 已有库的 `user_version` 已是 46，迁移不会重放，复制写日志必然失败。
fn install_legacy_move_only_journal(conn: &Connection) {
    conn.execute_batch(
        r#"
DROP TABLE shelf_file_ops;
CREATE TABLE shelf_file_ops (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('move')),
  phase TEXT NOT NULL CHECK (phase IN ('intent','copied','moved')),
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_shelf_file_ops_created ON shelf_file_ops(created_at);
"#,
    )
    .unwrap();
}

/// v47：旧版 move-only 约束库升级后允许 copy，未完成日志与索引原样保留，
/// 重复启动不再改写；这是用户实际数据库（user_version=46 + 单值 CHECK）的回归。
#[test]
fn v47_repairs_legacy_move_only_journal_and_preserves_pending_rows() {
    let dir = std::env::temp_dir().join(format!("td-mig47-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    let now = "2026-11-12T10:00:00+00:00";
    {
        let conn = Connection::open(&path).unwrap();
        // 只应用到 v46（v47 之前的最后一条），再手工还原旧版约束；
        // 按版本号定位，避免依赖「最后一条迁移」（v48 之后 len-1 不再是 v46）。
        let idx46 = MIGRATIONS.iter().position(|(v, _)| *v == 46).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx46 + 1]).unwrap();
        install_legacy_move_only_journal(&conn);
        conn.execute(
                "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                 VALUES ('pending-move', 'item-1', 'move', 'intent', 'C:\\src\\a.png', 'C:\\dst\\a.png.part', ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        // 旧约束现场：复制写日志必须失败（用户看到的就是这个错误文本）
        let err = conn
                .execute(
                    "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                     VALUES ('copy-1', 'item-1', 'copy', 'intent', 'C:\\src\\b.png', 'C:\\dst\\b.png.part', ?1)",
                    rusqlite::params![now],
                )
                .unwrap_err();
        assert!(
            err.to_string().contains("CHECK constraint failed"),
            "旧库夹具应复现单值约束: {err}"
        );
    }

    let db = Db::open(&path).unwrap();
    db.with_conn(|c| {
            let version: i64 = c
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0);
            let sql: String = c
                .query_row(
                    "SELECT sql FROM sqlite_master WHERE type='table' AND name='shelf_file_ops'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert!(sql.contains("'move','copy'"), "约束应修正为双值: {sql}");
            let index: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_shelf_file_ops_created'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(index, 1, "重建后必须恢复 created_at 索引");
            // 未完成操作日志逐字段保留
            let row = c
                .query_row(
                    "SELECT item_id, op, phase, source, target, created_at FROM shelf_file_ops WHERE id='pending-move'",
                    [],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
                        ))
                    },
                )
                .map_err(AppError::from)?;
            assert_eq!(
                row,
                (
                    "item-1".to_string(),
                    "move".to_string(),
                    "intent".to_string(),
                    "C:\\src\\a.png".to_string(),
                    "C:\\dst\\a.png.part".to_string(),
                    now.to_string()
                )
            );
            // 升级后 copy 与 move 都能写入
            c.execute(
                "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                 VALUES ('copy-2', 'drop:batch-1', 'copy', 'intent', 'C:\\src\\b.png', 'C:\\dst\\b.png.part', ?1)",
                rusqlite::params![now],
            )
            .map_err(AppError::from)?;
            c.execute(
                "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                 VALUES ('move-2', 'item-2', 'move', 'copied', 'C:\\src\\c.png', 'C:\\dst\\c.png', ?1)",
                rusqlite::params![now],
            )
            .map_err(AppError::from)?;
            let n: i64 = c
                .query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(n, 3, "历史日志与新日志都必须保留");
            Ok::<_, AppError>(())
        })
        .unwrap();

    // 重复启动：版本不推进，日志行不被重复重建或丢失
    let db2 = Db::open(&path).unwrap();
    db2.with_conn(|c| {
        let version: i64 = c
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(AppError::from)?;
        assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0);
        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))
            .map_err(AppError::from)?;
        assert_eq!(n, 3, "重复启动不得丢失操作日志");
        Ok::<_, AppError>(())
    })
    .unwrap();
    std::fs::remove_dir_all(&dir).ok();
}

/// v47 失败路径：出现无法解释的 op（外部改库/绕过约束写入）时整条迁移回滚，
/// 不静默丢行、不把 user_version 推到 47。
#[test]
fn v47_rolls_back_when_journal_has_unexpected_values() {
    let dir = std::env::temp_dir().join(format!("td-mig47bad-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    let conn = Connection::open(&path).unwrap();
    // 只应用到 v46，再手工还原旧版约束（模拟已发布构建留下的表结构）；
    // 按版本号定位 v47，避免依赖「最后一条迁移」。
    let idx47 = MIGRATIONS.iter().position(|(v, _)| *v == 47).unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..idx47]).unwrap();
    install_legacy_move_only_journal(&conn);
    conn.pragma_update(None, "ignore_check_constraints", "ON")
        .unwrap();
    conn.execute(
            "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
             VALUES ('weird', 'item-x', 'link', 'intent', 'C:\\src\\x', 'C:\\dst\\x', '2026-11-12T10:00:00+00:00')",
            [],
        )
        .unwrap();
    conn.pragma_update(None, "ignore_check_constraints", "OFF")
        .unwrap();

    let err = apply_migrations(&conn, 46, &MIGRATIONS[idx47..]).unwrap_err();
    assert!(
        matches!(err, AppError::Db(_)),
        "约束失败应映射为数据库错误: {err:?}"
    );
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 46, "失败迁移不得推进 user_version");
    let sql: String = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='shelf_file_ops'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(sql.contains("op IN ('move')"), "回滚后旧表保持不变");
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM shelf_file_ops WHERE id='weird'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 1, "无法解释的恢复日志必须保留，不能静默删除");
    let leftover: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='shelf_file_ops_v47_rebuild'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(leftover, 0, "回滚后不得残留重建临时表");
    drop(conn);
    std::fs::remove_dir_all(&dir).ok();
}

/// v4（0.4 统一导航）：从 v3 库升级 —— 新表齐备、旧数据原样、task_agent_links 兼容并存。
#[test]
fn v3_to_v4_upgrade_adds_navigation_tables_and_keeps_old_links() {
    let dir = std::env::temp_dir().join(format!("td-mig4-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    {
        let db = Db::open(&path).unwrap(); // 全新库 → v4
        let now = "2026-10-26T09:00:00+00:00";
        // 构造 v3 时代的旧数据：任务 + Agent 会话 + 旧式关联
        db.with_conn(|c| {
                c.execute(
                    "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                     VALUES ('t1', '旧任务', '', 2, 'pending', '', '[]', 0, ?1, ?1)",
                    rusqlite::params![now],
                )?;
                c.execute(
                    "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                     VALUES ('sess1', 'codex', 'old-sess', '旧会话', 'running', ?1, ?1)",
                    rusqlite::params![now],
                )?;
                c.execute(
                    "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                     VALUES ('l1', 't1', 'codex', 'old-sess', ?1)",
                    rusqlite::params![now],
                )?;
                Ok::<_, AppError>(())
            })
            .unwrap();
    }
    // 重新打开（幂等重放已迁移库不应再执行任何迁移）
    let db2 = Db::open(&path).unwrap();
    let version: i64 = db2
        .with_conn(|c| {
            c.query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0);
    // 旧关联原样保留
    let old_links: i64 = db2
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(old_links, 1, "旧 Agent 关联不得被迁移触碰");
    // 新表可写且约束生效
    db2.with_conn(|c| {
            c.execute(
                "INSERT INTO navigation_targets (id, display_name, target_type, app_key, created_at, updated_at)
                 VALUES ('n1', 'GitHub', 'url', 'https://github.com', ?1, ?1)",
                rusqlite::params!["2026-10-26T09:05:00+00:00"],
            )?;
            c.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('nl1', 't1', 'n1', 0, 1, 'open', '2026-10-26T09:05:00+00:00')",
                [],
            )?;
            // 同任务同目标唯一
            let dup = c.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, created_at)
                 VALUES ('nl2', 't1', 'n1', '2026-10-26T09:06:00+00:00')",
                [],
            );
            assert!(dup.is_err(), "UNIQUE(task_id, target_id) 必须生效");
            // 非法 launch_behavior 被 CHECK 拒绝
            let bad = c.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, launch_behavior, created_at)
                 VALUES ('nl3', 't1', 'n1', 'evil', '2026-10-26T09:06:00+00:00')",
                [],
            );
            assert!(bad.is_err(), "launch_behavior CHECK 必须生效");
            // 级联：删任务 → 新旧关联同时消失
            c.execute("DELETE FROM tasks WHERE id = 't1'", [])?;
            let nl: i64 =
                c.query_row("SELECT COUNT(*) FROM task_navigation_targets", [], |r| r.get(0))?;
            let ol: i64 =
                c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))?;
            assert_eq!((nl, ol), (0, 0), "任务删除应级联清理两种关联");
            Ok::<_, AppError>(())
        })
        .unwrap();
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn migration_failure_rolls_back_atomically_and_can_retry() {
    // 迁移 SQL 中途失败：DDL + user_version 必须整体回滚，重试可成功
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let broken: &[(i64, &str)] = &[
        (1, MIGRATIONS[0].1),
        (
            2,
            "CREATE TABLE partial_step (id TEXT PRIMARY KEY);
                 CREATE TABLE partial_step (id TEXT PRIMARY KEY);", // 第二条必失败
        ),
    ];
    conn.execute_batch("BEGIN").unwrap();
    conn.execute_batch(MIGRATIONS[0].1).unwrap();
    conn.pragma_update(None, "user_version", 1).unwrap();
    conn.execute_batch("COMMIT").unwrap();

    let err = apply_migrations(&conn, 1, broken).unwrap_err();
    assert!(!err.to_string().is_empty());
    // user_version 未推进
    let v: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, 1, "失败的迁移不得推进 user_version");
    // 半套 DDL 已回滚：v2 特有表不存在
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='agent_instances'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(exists, 0, "失败迁移创建的表必须回滚");
    // 修复后重试（真实迁移列表）成功
    apply_migrations(&conn, 1, MIGRATIONS.as_slice()).unwrap();
    let v: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, MIGRATIONS[MIGRATIONS.len() - 1].0);
}

#[test]
fn v3_adds_transport_verified_column() {
    let db = Db::open_in_memory().unwrap();
    let n: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('agent_sources') WHERE name = 'transport_verified'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
    assert_eq!(n, 1, "v3 必须新增 transport_verified 列");
}

/// v5：task_agent_links.origin 所有权语义。
/// 手工关联（无同时间戳的导航关联）保持 user；v0.4-dev 自动补写的影子记录
/// （created_at 与导航关联严格相等 + 同身份会话目标存在）回填为 auto。
#[test]
fn v5_backfills_auto_compat_links_and_keeps_user_links() {
    let dir = temp_dir("mig5");
    // 用正式历史迁移构造 v4 夹具：只应用 v1..v4，绝不在最新库上人工回滚 schema。
    // 后者会与后续迁移新增的列（如 v33 的 shortcut_kind）冲突，导致升级时重复加列。
    let path = db_file_with_version(&dir, 4);
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let now_auto = "2026-10-27T08:00:00.123456789+00:00";
        let now_user = "2026-10-20T08:00:00+00:00";
        conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t1','任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_user],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t2','任务2','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_user],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('s1','codex','sess-1','会话','running',?1,?1)",
                rusqlite::params![now_user],
            )
            .unwrap();
        // 手工关联（v0.3 时间戳，无导航关联）
        conn.execute(
            "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                 VALUES ('l-user','t1','codex','sess-1',?1)",
            rusqlite::params![now_user],
        )
        .unwrap();
        // v0.4-dev 自动影子记录：created_at 与导航关联严格相等
        conn.execute(
                "INSERT INTO navigation_targets (id, display_name, target_type, app_key, agent_source_id, agent_session_id, created_at, updated_at)
                 VALUES ('nt1','会话','agent_session','codex:sess-1','codex','sess-1',?1,?1)",
                rusqlite::params![now_auto],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('nl1','t2','nt1',0,0,'default',?1)",
                rusqlite::params![now_auto],
            )
            .unwrap();
        conn.execute(
            "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                 VALUES ('l-auto','t2','codex','sess-1',?1)",
            rusqlite::params![now_auto],
        )
        .unwrap();
    }
    // 重新打开 → 应用 v5 迁移
    let db = Db::open(&path).unwrap();
    let origin_of = |id: &str| -> AppResult<String> {
        db.with_conn(|c| {
            c.query_row(
                "SELECT origin FROM task_agent_links WHERE id = ?1",
                rusqlite::params![id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
    };
    assert_eq!(
        origin_of("l-user").unwrap(),
        "user",
        "手工关联必须保持 user"
    );
    assert_eq!(
        origin_of("l-auto").unwrap(),
        "auto",
        "同事务影子记录应回填为 auto"
    );
    // 幂等：再次打开不重复回填/报错
    let db2 = Db::open(&path).unwrap();
    let n: i64 = db2
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(n, 2);
    std::fs::remove_dir_all(&dir).ok();
}

/// 历史库升级回归：v4 旧库升到最新版本后旧数据保留、新列默认值正确、
/// 迁移重复执行安全（不重复加列、不重复回填、不丢数据）。
#[test]
fn historical_v4_upgrade_to_latest_is_idempotent_and_preserves_data() {
    let dir = temp_dir("mig-upgrade");
    let path = db_file_with_version(&dir, 4);
    let created = "2026-10-20T08:00:00+00:00";
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t-old','旧任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![created],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO navigation_targets (id, display_name, target_type, app_key, created_at, updated_at)
                 VALUES ('nt-old','旧应用','application','c:/tools/old.exe',?1,?1)",
                rusqlite::params![created],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('nl-old','t-old','nt-old',0,1,'default',?1)",
                rusqlite::params![created],
            )
            .unwrap();
        conn.execute(
            "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                 VALUES ('l-old','t-old','codex','sess-old',?1)",
            rusqlite::params![created],
        )
        .unwrap();
    }

    let latest = MIGRATIONS[MIGRATIONS.len() - 1].0;
    let db = Db::open(&path).unwrap();
    let snapshot = |db: &Db| {
        db.with_conn(|c| {
                let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                let tasks: i64 = c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))?;
                let navs: i64 =
                    c.query_row("SELECT COUNT(*) FROM navigation_targets", [], |r| r.get(0))?;
                let nav_links: i64 =
                    c.query_row("SELECT COUNT(*) FROM task_navigation_targets", [], |r| r.get(0))?;
                let links: i64 =
                    c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))?;
                let (shortcut_kind, bound_identity): (String, String) = c.query_row(
                    "SELECT shortcut_kind, bound_window_identity FROM navigation_targets WHERE id='nt-old'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let origin: String = c.query_row(
                    "SELECT origin FROM task_agent_links WHERE id='l-old'",
                    [],
                    |r| r.get(0),
                )?;
                Ok::<_, AppError>((
                    version,
                    tasks,
                    navs,
                    nav_links,
                    links,
                    shortcut_kind,
                    bound_identity,
                    origin,
                ))
            })
            .unwrap()
    };

    let first = snapshot(&db);
    assert_eq!(first.0, latest, "历史库必须升级到最新版本");
    assert_eq!(
        (first.1, first.2, first.3, first.4),
        (1, 1, 1, 1),
        "升级不得丢失旧任务 / 导航目标 / 关联"
    );
    assert_eq!(first.5, "app", "新增 shortcut_kind 对旧数据默认 app");
    assert_eq!(first.6, "", "新增 bound_window_identity 对旧数据默认空");
    assert_eq!(
        first.7, "user",
        "旧手工关联必须保持 user，不得被回填为 auto"
    );

    // 再次打开 = 在最新版本上重复执行迁移，必须安全且不改变数据。
    let again = snapshot(&Db::open(&path).unwrap());
    assert_eq!(again, first, "迁移重复执行必须幂等");

    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn clipboard_paste_intervals_keep_conservative_defaults() {
    let s = Settings::default();
    assert_eq!(s.clipboard_paste_interval_ms, 350);
    assert_eq!(s.clipboard_paste_interval_html_ms, 600);
    assert_eq!(s.clipboard_paste_interval_files_ms, 900);
    assert_eq!(s.clipboard_paste_interval_image_ms, 1200);
}

// ── 剪贴板配置 fail-closed 故障注入（P0）──
