//! db 测试分片 01/07。

use super::*;
use crate::error::AppError;

#[test]
fn with_transaction_commits_success_and_rolls_back_errors() {
    let db = Db::open_in_memory().unwrap();

    db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('tx-commit', '1', 'now')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

    let result = db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('tx-rollback', '1', 'now')",
                [],
            )?;
            Err::<(), _>(AppError::Validation("force rollback".into()))
        });
    assert!(result.is_err());

    db.with_read(|conn| {
        let committed: i64 = conn.query_row(
            "SELECT COUNT(*) FROM application_settings WHERE key = 'tx-commit'",
            [],
            |row| row.get(0),
        )?;
        let rolled_back: i64 = conn.query_row(
            "SELECT COUNT(*) FROM application_settings WHERE key = 'tx-rollback'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(committed, 1);
        assert_eq!(rolled_back, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn clipboard_export_cleanup_settings_default_off_and_roundtrip() {
    let db = Db::open_in_memory().unwrap();
    let defaults = Settings::load(&db).unwrap();
    assert_eq!(defaults.clipboard_export_retention_days, 7);
    assert!(
        !defaults.clipboard_export_auto_purge,
        "自动清理默认关闭，不能在升级时静默删除用户导出"
    );

    db.set_setting("clipboard_export_retention_days", serde_json::json!(14))
        .unwrap();
    db.set_setting("clipboard_export_auto_purge", serde_json::json!(true))
        .unwrap();
    let loaded = Settings::load(&db).unwrap();
    assert_eq!(loaded.clipboard_export_retention_days, 14);
    assert!(loaded.clipboard_export_auto_purge);
    assert_eq!(
        Settings::clipboard_setting_default("clipboard_export_auto_purge"),
        Some(serde_json::json!(false))
    );
    assert_eq!(
        Settings::clipboard_setting_default("clipboard_export_retention_days"),
        Some(serde_json::json!(7))
    );
}

#[test]
fn v39_voice_pack_migration_creates_tables_and_defaults_settings() {
    let db = Db::open_in_memory().unwrap();
    let tables: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN
                     ('voice_packs','voice_assets','voice_pack_assets','voice_bindings')",
                [],
                |row| row.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(tables, 4);

    let settings = Settings::load(&db).unwrap();
    assert!(!settings.tts_voice_pack_enabled);
    assert!(settings.tts_voice_pack_id.is_empty());
    assert_eq!(settings.tts_voice_route, "auto");

    let now = chrono::Utc::now().to_rfc3339();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO voice_packs (id,name,created_at,updated_at) VALUES ('p','pack',?1,?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES ('a',?1,'audio/wav',1000,4,?2)",
                rusqlite::params!["a".repeat(64), now],
            )?;
            conn.execute(
                "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES ('p','a','a.wav',?1)",
                [&now],
            )?;
            let invalid_event = conn.execute(
                "INSERT INTO voice_bindings (pack_id,event_kind,asset_id) VALUES ('p','unknown','a')",
                [],
            );
            assert!(invalid_event.is_err(), "event_kind CHECK 必须生效");
            Ok::<_, AppError>(())
        })
        .unwrap();
}

#[test]
fn v56_dispatch_column_upgrades_existing_paste_job_without_losing_state() {
    // 用**非空库**验证升级：先在 v55 状态写入真实任务与逐项记录，再追加 v56。
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let idx55 = MIGRATIONS.iter().position(|(v, _)| *v == 55).unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..idx55 + 1]).unwrap();

    conn.execute(
        "INSERT INTO clipboard_paste_jobs
             (id, group_id, target_title, target_exe, status, total, sent, started_at,
              ended_at, message, remaining_items, uncertain_items, restored)
             VALUES ('job1','g','记事本','notepad.exe','paused',3,1,'t',NULL,'',?1,'[]',0)",
        [r#"["i2","i3"]"#],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO clipboard_paste_items
             (job_id, position, item_id, kind, state, error_message,
              started_at, finished_at, key_sent, confirmed, retry_safe)
             VALUES ('job1',0,'i1','image','input_sent','', 't', 't', 1, 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO clipboard_paste_items
             (job_id, position, item_id, kind, state, error_message,
              started_at, finished_at, key_sent, confirmed, retry_safe)
             VALUES ('job1',1,'i2','text','pending','', NULL, NULL, 0, 0, 1)",
        [],
    )
    .unwrap();

    apply_migrations(&conn, (idx55 + 1) as i64, &MIGRATIONS[idx55 + 1..]).unwrap();

    // 1) 旧数据仍在，顺序不变
    let (jobs, items, first_state, retry): (i64, i64, String, i64) = conn
        .query_row(
            "SELECT (SELECT COUNT(*) FROM clipboard_paste_jobs),
                        (SELECT COUNT(*) FROM clipboard_paste_items),
                        (SELECT state FROM clipboard_paste_items WHERE item_id='i1'),
                        (SELECT retry_safe FROM clipboard_paste_items WHERE item_id='i1')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(jobs, 1, "升级不得丢任务");
    assert_eq!(items, 2, "升级不得丢逐项记录");
    assert_eq!(first_state, "input_sent");
    assert_eq!(retry, 0, "已发按键的条目升级后仍然不可安全重试");

    // 2) 新列可为空且能写入投递时刻
    let dispatch: Option<String> = conn
        .query_row(
            "SELECT dispatch_started_at FROM clipboard_paste_items WHERE item_id='i1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(dispatch.is_none(), "历史行默认无投递时刻，不得伪造成已发送");
    conn.execute(
            "UPDATE clipboard_paste_items SET dispatch_started_at='2026-11-15T09:00:00Z' WHERE item_id='i1'",
            [],
        )
        .unwrap();
    let dispatch: Option<String> = conn
        .query_row(
            "SELECT dispatch_started_at FROM clipboard_paste_items WHERE item_id='i1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(dispatch.as_deref(), Some("2026-11-15T09:00:00Z"));

    // 3) 索引可用于按状态筛选 dispatching
    let names: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_clip_paste_items_state'",
                [],
                |r| r.get(0),
            )
            .unwrap();
    assert_eq!(names, 1);
}

#[test]
fn v40_window_geometry_column_preserves_rows_and_defaults_empty() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let idx39 = MIGRATIONS.iter().position(|(v, _)| *v == 39).unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..idx39 + 1]).unwrap();
    // 升级前写入既有规划数据
    conn.execute(
            "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
             VALUES ('s1', '现场', '', 'manual', 1, 't', 't')",
            [],
        )
        .unwrap();
    conn.execute(
            "INSERT INTO workspace_snapshot_items (id, snapshot_id, display_order, item_kind, display_name)
             VALUES ('i1', 's1', 0, 'application', '应用')",
            [],
        )
        .unwrap();
    // v39 → v40：ALTER 只加列，旧行保留
    apply_migrations(&conn, (idx39 + 1) as i64, &MIGRATIONS[idx39 + 1..]).unwrap();
    let (raw, total): (String, i64) = conn
        .query_row(
            "SELECT window_geometry_json, (SELECT COUNT(*) FROM workspace_snapshot_items)
                 FROM workspace_snapshot_items WHERE id = 'i1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(total, 1, "升级不得丢失既有条目");
    assert_eq!(raw, "", "历史条目默认无几何数据");
    // 新列可写入几何 JSON 并原样读回
    let json = r#"{"rect":{"x":-1820,"y":200,"w":800,"h":600},"monitor":"\\\\.\\DISPLAY1","monitor_rect":{"x":-1920,"y":0,"w":1920,"h":1080},"scale":1.25}"#;
    conn.execute(
        "UPDATE workspace_snapshot_items SET window_geometry_json = ?1 WHERE id = 'i1'",
        [json],
    )
    .unwrap();
    let back: String = conn
        .query_row(
            "SELECT window_geometry_json FROM workspace_snapshot_items WHERE id = 'i1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(back, json);
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        MIGRATIONS[MIGRATIONS.len() - 1].0,
        "迁移应推进到最新版本"
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
}

#[test]
fn v82_migration_84_adds_operation_pointer_to_existing_cache_rows() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let idx = MIGRATIONS
        .iter()
        .position(|(v, _)| *v == 84)
        .expect("迁移 84 必须已登记");
    apply_migrations(&conn, 0, &MIGRATIONS[..idx]).unwrap();
    // v83 形态的历史行（无 operation 指针）。
    conn.execute(
        "INSERT INTO agent_request_cache
               (id, agent_row_id, interface, idempotency_key, request_hash, response_json,
                status_code, created_at, expires_at)
             VALUES ('legacy', NULL, 'rest', 'legacy-key', 'fp', '{}', 200,
                     '2026-01-01T00:00:00', '2030-01-01T00:00:00')",
        [],
    )
    .unwrap();
    apply_migrations(&conn, 83, &MIGRATIONS[idx..]).unwrap();
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert!(
        version >= 84,
        "必须至少推进到 84（后续迁移可能继续追加）：{version}"
    );
    let (kind, id, state): (String, String, String) = conn
        .query_row(
            "SELECT operation_kind, operation_id, state FROM agent_request_cache WHERE id='legacy'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(kind, "", "旧行默认没有 operation 指针");
    assert_eq!(id, "");
    assert_eq!(state, "done", "v83 默认把历史行视为已完成");
    let committed: Option<String> = conn
        .query_row(
            "SELECT committed_at FROM agent_request_cache WHERE id='legacy'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(committed.is_none());
    // 重复执行同一段迁移必须是空操作（按真实 user_version 续跑）。
    apply_migrations(&conn, version, MIGRATIONS.as_slice()).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        MIGRATIONS[MIGRATIONS.len() - 1].0
    );
}

#[test]
fn v5_to_v6_preserves_links_and_defaults_to_reselection() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..5]).unwrap();
    conn.execute("INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('task', '任务', 'now', 'now')", []).unwrap();
    conn.execute("INSERT INTO navigation_targets (id, display_name, target_type, app_key, created_at, updated_at) VALUES ('target', '浏览器', 'application', 'browser', 'now', 'now')", []).unwrap();
    conn.execute("INSERT INTO task_navigation_targets (id, task_id, target_id, created_at) VALUES ('link', 'task', 'target', 'now')", []).unwrap();
    apply_migrations(&conn, 5, MIGRATIONS.as_slice()).unwrap();
    let (identity, fallback): (Option<String>, String) = conn.query_row("SELECT window_identity, window_fallback FROM task_navigation_targets WHERE id = 'link'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert!(identity.is_none());
    assert_eq!(fallback, "reselect");
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        MIGRATIONS[MIGRATIONS.len() - 1].0,
        "迁移应推进到最新版本（不依赖写死的版本号）"
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
}

#[test]
fn v37_revision_columns_new_tables_and_idempotency_index() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    // 建到 v36，写入既有规划数据后应用 v37，验证 ALTER 保留旧行并给默认 revision
    let idx36 = MIGRATIONS.iter().position(|(v, _)| *v == 36).unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..idx36 + 1]).unwrap();
    conn.execute(
        "INSERT INTO planning_projects (id, name, created_at, updated_at)
             VALUES ('p1', '项目', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO planning_features (id, project_id, title, created_at, updated_at)
             VALUES ('f1', 'p1', '功能', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    let idx37 = MIGRATIONS.iter().position(|(v, _)| *v == 37).unwrap();
    apply_migrations(
        &conn,
        MIGRATIONS[idx36].0,
        &[(MIGRATIONS[idx37].0, MIGRATIONS[idx37].1)],
    )
    .unwrap();

    // revision 列默认 1，不改写既有行
    let (pr, fr): (i64, i64) = conn
        .query_row(
            "SELECT (SELECT revision FROM planning_projects WHERE id='p1'),
                        (SELECT revision FROM planning_features WHERE id='f1')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((pr, fr), (1, 1), "v37 应给既有行默认 revision=1");

    // 幂等部分唯一索引：同 (agent, action, request_id) 只允许一条成功记录
    conn.execute(
            "INSERT INTO mcp_agents (id, agent_id, token_hash, scope, created_at, updated_at)
             VALUES ('a1', 'codex-main', 'deadbeef', 'project_rw', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    for _ in 0..2 {
        conn.execute(
                "INSERT INTO mcp_audit_log (id, agent_row_id, agent_id, action, request_id, success, authz, created_at)
                 VALUES (lower(hex(randomblob(16))), 'a1', 'codex-main', 'taskdock_update_project', 'req-1', 1, 1, '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap_or_else(|e| {
                assert!(
                    matches!(e, rusqlite::Error::SqliteFailure(_, _)),
                    "重复幂等键应被唯一索引拒绝: {e}"
                );
                0usize
            });
    }
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM mcp_audit_log WHERE action='taskdock_update_project'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 1, "第二次插入应触发 UNIQUE 冲突被拒绝");

    // 级联：删 Agent 清授权；删功能清会话关联
    conn.execute(
        "INSERT INTO mcp_agent_grants (id, agent_row_id, project_id, created_at)
             VALUES ('g1', 'a1', 'p1', '2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    conn.execute(
            "INSERT INTO feature_agent_links (id, feature_id, agent_source, session_id, last_event_at, created_at)
             VALUES ('l1', 'f1', 'codex', 's1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    conn.execute("DELETE FROM planning_features WHERE id='f1'", [])
        .unwrap();
    conn.execute("DELETE FROM mcp_agents WHERE id='a1'", [])
        .unwrap();
    let grants: i64 = conn
        .query_row("SELECT COUNT(*) FROM mcp_agent_grants", [], |r| r.get(0))
        .unwrap();
    let links: i64 = conn
        .query_row("SELECT COUNT(*) FROM feature_agent_links", [], |r| r.get(0))
        .unwrap();
    assert_eq!(grants, 0, "删 Agent 应级联清授权");
    assert_eq!(links, 0, "删功能应级联清会话关联");
}

#[test]
fn v33_window_shortcut_columns_default_to_plain_app_and_preserve_existing_rows() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..32]).unwrap();
    conn.execute(
            "INSERT INTO navigation_targets (id, display_name, target_type, app_key, exe_path, created_at, updated_at)
             VALUES ('old', '旧应用', 'application', 'C:\\App\\old.exe', 'C:\\App\\old.exe', 'now', 'now')",
            [],
        )
        .unwrap();
    apply_migrations(&conn, 32, MIGRATIONS.as_slice()).unwrap();
    let (kind, bound): (String, String) = conn
        .query_row(
            "SELECT shortcut_kind, bound_window_identity FROM navigation_targets WHERE id = 'old'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(kind, "app", "旧目标必须保持普通应用语义");
    assert!(bound.is_empty(), "旧目标不得凭空获得窗口绑定");
    let cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('navigation_targets') WHERE name IN ('shortcut_kind', 'bound_window_identity')",
                [],
                |r| r.get(0),
            )
            .unwrap();
    assert_eq!(cols, 2);
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        MIGRATIONS[MIGRATIONS.len() - 1].0
    );
}

#[test]
fn backfill_origin_marks_only_provable_test_data() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
            let now = "2026-10-20T10:00:00+00:00";
            // codex / mock 为迁移预置来源，直接复用
            for (id, source, external) in [
                ("real-sess", "codex", "real-1"),
                ("perf-sess", "codex", "http-perf-x-session-0"),
                ("perf-uncertain", "codex", "http-perf-y-session-0"),
                ("self-sess", "codex", "taskdock-selftest-codex"),
                ("mock-sess", "mock", "mock-1"),
            ] {
                conn.execute(
                    "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                     VALUES (?1, ?2, ?3, '', 'idle', ?4, ?4)",
                    rusqlite::params![id, source, external, now],
                )?;
            }
            conn.execute(
                "INSERT INTO agent_instances (id, source_id, instance_key, first_seen_at, last_seen_at)
                 VALUES ('perf-inst', 'codex', 'http-instance-0', ?1, ?1)",
                rusqlite::params![now],
            )?;
            conn.execute(
                "INSERT INTO agent_instances (id, source_id, instance_key, first_seen_at, last_seen_at)
                 VALUES ('shared-inst', 'codex', 'shared', ?1, ?1)",
                rusqlite::params![now],
            )?;
            for (id, session, run, state, instance) in [
                ("run-real", "real-sess", "real-run-1", "completed", "shared-inst"),
                ("run-perf", "perf-sess", "http-perf-x-run-0-0", "completed", "perf-inst"),
                ("run-shared", "real-sess", "real-run-2", "running", "shared-inst"),
            ] {
                conn.execute(
                    "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, status, started_at, updated_at, instance_id)
                     VALUES (?1, ?2, 'codex', ?3, ?4, ?5, ?5, ?6)",
                    rusqlite::params![id, session, run, state, now, instance],
                )?;
            }
            for (id, session, run) in [
                ("ev-real", "real-1", Some("real-run-1")),
                ("ev-self", "taskdock-selftest-codex", None),
                ("ev-perf", "http-perf-x-session-0", Some("http-perf-x-run-0-0")),
                // 只有会话前缀命中、轮次不符合：不可证明，保持 real 待人工确认
                ("ev-uncertain", "http-perf-y-session-0", Some("custom-run")),
            ] {
                conn.execute(
                    "INSERT INTO agent_events (id, source_id, session_external_id, run_external_id, state, received_at)
                     VALUES (?1, 'codex', ?2, ?3, 'completed', ?4)",
                    rusqlite::params![id, session, run, now],
                )?;
            }
            conn.execute(
                "INSERT INTO agent_events (id, source_id, session_external_id, state, received_at)
                 VALUES ('ev-mock', 'mock', 'mock-1', 'waiting', ?1)",
                rusqlite::params![now],
            )?;
            conn.execute(
                "INSERT INTO notification_history (id, kind, title, ref_type, ref_id, occurrence, created_at)
                 VALUES ('n-perf', 'agent_done', '完成', 'agent_run', 'run-perf', 'run-perf:completed', ?1)",
                rusqlite::params![now],
            )?;
            conn.execute(
                "INSERT INTO notification_history (id, kind, title, ref_type, ref_id, occurrence, created_at)
                 VALUES ('n-lost', 'agent_done', '完成', 'agent_run', 'run-deleted', 'run-deleted:completed', ?1)",
                rusqlite::params![now],
            )?;
            backfill_origin_labels(conn)?;
            Ok::<_, AppError>(())
        })
        .unwrap();

    let origin = |table: &str, id: &str| {
        db.with_conn(|conn| {
            conn.query_row(
                &format!("SELECT origin FROM {} WHERE id = ?1", table),
                rusqlite::params![id],
                |r| r.get::<_, String>(0),
            )
            .map_err(AppError::from)
        })
        .unwrap()
    };
    assert_eq!(origin("agent_sessions", "real-sess"), "real");
    assert_eq!(origin("agent_sessions", "perf-sess"), "benchmark");
    assert_eq!(
        origin("agent_sessions", "perf-uncertain"),
        "real",
        "缺少轮次佐证时不标记"
    );
    assert_eq!(origin("agent_sessions", "self-sess"), "selftest");
    assert_eq!(origin("agent_sessions", "mock-sess"), "mock");
    assert_eq!(origin("agent_runs", "run-perf"), "benchmark");
    assert_eq!(origin("agent_runs", "run-real"), "real");
    assert_eq!(origin("agent_events", "ev-perf"), "benchmark");
    assert_eq!(origin("agent_events", "ev-self"), "selftest");
    assert_eq!(origin("agent_events", "ev-uncertain"), "real");
    assert_eq!(origin("agent_events", "ev-mock"), "mock");
    assert_eq!(origin("agent_instances", "perf-inst"), "benchmark");
    assert_eq!(
        origin("agent_instances", "shared-inst"),
        "real",
        "被真实轮次引用过的实例不得标记为测试"
    );
    let n_origin = |id: &str| {
        db.with_conn(|conn| {
            conn.query_row(
                "SELECT agent_origin FROM notification_history WHERE id = ?1",
                rusqlite::params![id],
                |r| r.get::<_, String>(0),
            )
            .map_err(AppError::from)
        })
        .unwrap()
    };
    assert_eq!(n_origin("n-perf"), "benchmark");
    assert_eq!(n_origin("n-lost"), "real", "无法证明的通知保持 real");
    // 再一次回填必须幂等
    db.with_conn(|conn| {
        backfill_origin_labels(conn)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert_eq!(
        db.with_conn(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM agent_sessions WHERE origin <> 'real'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map_err(AppError::from)
        })
        .unwrap(),
        3
    );
}

#[test]
fn v1_to_v2_upgrade_preserves_data_and_fixes_run_ids() {
    let dir = std::env::temp_dir().join(format!("td-mig-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // 构造 v0.1 数据库：仅执行迁移 v1 + 手工预置数据
        conn.execute_batch(MIGRATIONS[0].1).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        let now = "2026-10-20T10:00:00+00:00";
        conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t1', '旧任务', '', 1, 'pending', '', '[]', 0, ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO agent_sources (id, display_name, kind, enabled, verified, homepage, note, config, created_at, updated_at)
                 VALUES ('codex', 'Codex CLI', 'transport', 1, 1, '', '', '{}', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess1', 'codex', 'old-sess', '旧会话', 'running', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        // v0.1 缺陷现场：缺失 run_id 被写成空字符串
        conn.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, pending_items, meta)
                 VALUES ('run1', 'sess1', 'codex', '', '旧轮次', 'completed', ?1, ?1, '[]', '{}')",
                rusqlite::params![now],
            )
            .unwrap();
    }
    // 重新打开 → 应用迁移 v2/v3
    let db = Db::open(&path).unwrap();
    let version: i64 = db
        .with_conn(|c| {
            c.query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    // 「最新版」以最后一条迁移的真实版本号为准：v87 被跳过后 len 不再等于版本号。
    assert_eq!(
        version,
        MIGRATIONS[MIGRATIONS.len() - 1].0,
        "应依次迁移至最新版"
    );
    // v3：transport_verified 分层验证列已加入
    let cols: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('agent_sources') WHERE name = 'transport_verified'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
    assert_eq!(cols, 1, "v3 应添加 transport_verified 列");
    // 旧任务保留
    let title: String = db
        .with_conn(|c| {
            c.query_row("SELECT title FROM tasks WHERE id = 't1'", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(title, "旧任务");
    // 空字符串 run_id 修复为 NULL
    let ext: Option<String> = db
        .with_conn(|c| {
            c.query_row(
                "SELECT external_run_id FROM agent_runs WHERE id = 'run1'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert!(ext.is_none(), "空字符串 run_id 应修复为 NULL");
    // P1-5：无真实联调证据的 verified 一律重置
    let verified: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT verified FROM agent_sources WHERE id = 'codex'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(verified, 0);
    // 新来源已注册
    let n: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM agent_sources", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert!(n >= 9, "新来源已并入（mock/7 Agent/bridge），实际 {}", n);
    // 新表可用
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO agent_instances (id, source_id, instance_key, first_seen_at, last_seen_at)
                 VALUES ('i1', 'codex', 'proc-1', '2026-10-25T10:00:00+00:00', '2026-10-25T10:00:00+00:00')",
                [],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    std::fs::remove_dir_all(&dir).ok();
}
