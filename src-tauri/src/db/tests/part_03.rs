//! db 测试分片 03/07。

use std::collections::HashMap;

use super::*;

#[test]
fn legacy_agent_alert_sound_maps_to_event_switches() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "agent_alert_sound", "false");
    let settings = Settings::load(&db).unwrap();
    assert!(!settings.audio_sound_agent_waiting);
    assert!(!settings.audio_sound_agent_failed);
    assert!(
        settings.audio_sound_agent_done,
        "旧开关不得连带关闭其他新事件默认值"
    );

    raw_setting(&db, "audio_sound_agent_waiting", "true");
    let settings = Settings::load(&db).unwrap();
    assert!(
        settings.audio_sound_agent_waiting,
        "用户已在新设置页显式开启时，旧键不得覆盖"
    );
}

// ── 视觉预设收口（2026-11）──

/// 读侧归一化：缺失 / 历史值 / 损坏值都落到 frosted；不写库、不重置其他设置。
#[test]
fn visual_preset_normalizes_on_read_without_writing() {
    let db = Db::open_in_memory().unwrap();
    assert_eq!(
        Settings::load(&db).unwrap().visual_preset,
        "frosted",
        "全新库缺省必须为 frosted"
    );

    raw_setting(&db, "theme", "\"dark\"");
    raw_setting(&db, "material", "\"solid\"");
    for (raw, expected) in [
        ("\"liquid-glass\"", "frosted"),
        ("\"clear\"", "frosted"),
        ("\"frosted\"", "frosted"),
        ("\"dream-gradient\"", "dream-gradient"),
        ("\"neon\"", "frosted"),
    ] {
        raw_setting(&db, "visual_preset", raw);
        let before = sorted_raw(&db);
        let settings = Settings::load(&db).unwrap();
        assert_eq!(settings.visual_preset, expected, "输入 {}", raw);
        assert_eq!(settings.theme, "dark", "预设归一化不得重置主题");
        assert_eq!(settings.material, "solid", "预设归一化不得重置材质");
        assert_eq!(before, sorted_raw(&db), "读取归一化不得写库");
    }
}

/// 关闭行为（2026-11-22）：旧库缺键按 close_window 兼容，非法值读侧回退，
/// 不写库、不重置其他设置（破坏性迁移被明确禁止）。
#[test]
fn window_close_behavior_defaults_and_normalizes_on_read() {
    let db = Db::open_in_memory().unwrap();
    assert_eq!(
        Settings::load(&db).unwrap().window_close_behavior,
        "close_window",
        "旧库/全新库缺省必须为 close_window"
    );

    raw_setting(&db, "theme", "\"dark\"");
    for (raw, expected) in [
        ("\"close_window\"", "close_window"),
        ("\"quit_app\"", "quit_app"),
        ("\"exit\"", "close_window"),
        ("\"\"", "close_window"),
        ("null", "close_window"),
    ] {
        raw_setting(&db, "window_close_behavior", raw);
        let before = sorted_raw(&db);
        let settings = Settings::load(&db).unwrap();
        assert_eq!(settings.window_close_behavior, expected, "输入 {}", raw);
        assert_eq!(settings.theme, "dark", "关闭行为归一化不得重置主题");
        assert_eq!(before, sorted_raw(&db), "读取归一化不得写库");
    }
}

/// 显示模式读侧归一化（P1 空白屏防线）：
/// 非法/缺失/损坏值一律回退 `full`，其他设置不受影响，且不写库。
/// 模式是前端外壳唯一的视图判据；非法值会让三个视图槽同时失活。
#[test]
fn invalid_mode_normalizes_to_full_on_read() {
    let db = Db::open_in_memory().unwrap();
    assert_eq!(
        Settings::load(&db).unwrap().mode,
        "full",
        "全新库缺省必须为 full"
    );

    raw_setting(&db, "theme", "\"dark\"");
    raw_setting(&db, "material", "\"solid\"");
    for (raw, expected) in [
        ("\"minimal\"", "minimal"),
        ("\"compact\"", "compact"),
        ("\"full\"", "full"),
        ("\"Full\"", "full"),
        ("\"complete\"", "full"),
        ("\"\"", "full"),
        ("null", "full"),
    ] {
        raw_setting(&db, "mode", raw);
        let before = sorted_raw(&db);
        let settings = Settings::load(&db).unwrap();
        assert_eq!(settings.mode, expected, "输入 {}", raw);
        assert_eq!(settings.theme, "dark", "模式归一化不得重置主题");
        assert_eq!(settings.material, "solid", "模式归一化不得重置材质");
        assert_eq!(before, sorted_raw(&db), "读取归一化不得写库");
    }
}

/// 单个字段类型损坏时只回退该字段，不得重置其他合法设置，且不写库。
#[test]
fn broken_field_only_falls_back_itself() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "http_port", "\"not-a-port\"");
    raw_setting(&db, "theme", "\"dark\"");
    raw_setting(&db, "material", "\"solid\"");
    raw_setting(&db, "mode", "\"compact\"");
    raw_setting(
        &db,
        "navigation_layout",
        r#"{"left":["tasks","clipboard"],"right":["agents"]}"#,
    );
    raw_setting(&db, "clipboard_enabled", "false");
    let before = sorted_raw(&db);

    let s = Settings::load(&db).unwrap();
    assert_eq!(s.http_port, default_http_port(), "损坏字段单独回退默认值");
    assert_eq!(s.theme, "dark", "损坏无关字段不得重置主题");
    assert_eq!(s.material, "solid", "损坏无关字段不得重置材质");
    assert_eq!(s.mode, "compact", "损坏无关字段不得重置显示模式");
    assert_eq!(
        s.navigation_layout["left"],
        serde_json::json!(["tasks", "clipboard"]),
        "损坏无关字段不得重置导航布局"
    );
    assert!(!s.clipboard_enabled, "损坏无关字段不得重置剪贴板配置");
    assert_eq!(before, sorted_raw(&db), "读取不得写库覆盖原始值");
}

/// v29 数据迁移：只改 visual_preset 的旧值，其他键与数据不受影响，重复执行幂等。
#[test]
fn v29_normalizes_legacy_visual_preset_only() {
    let conn = Connection::open_in_memory().unwrap();
    // 只应用到 v28（v29 之前），按版本号定位，避免依赖「最后一条迁移」。
    let idx28 = MIGRATIONS.iter().position(|(v, _)| *v == 28).unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..idx28 + 1]).unwrap();
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES
             ('visual_preset', '\"liquid-glass\"', '2026-10-29T00:00:00+00:00'),
             ('theme', '\"dark\"', '2026-10-29T00:00:00+00:00'),
             ('material', '\"solid\"', '2026-10-29T00:00:00+00:00')",
        [],
    )
    .unwrap();

    // 并行任务随后追加了 v30，这里按版本号定位 v29，避免依赖「最后一条迁移」。
    let idx = MIGRATIONS.iter().position(|(v, _)| *v == 29).unwrap();
    let (version, sql) = MIGRATIONS[idx];
    apply_migrations(&conn, MIGRATIONS[idx - 1].0, &[(version, sql)]).unwrap();

    let read = |key: &str| -> String {
        conn.query_row(
            "SELECT value FROM application_settings WHERE key = ?1",
            [key],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert_eq!(read("visual_preset"), "\"frosted\"");
    assert_eq!(read("theme"), "\"dark\"", "迁移不得重置主题");
    assert_eq!(read("material"), "\"solid\"", "迁移不得重置材质");
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM application_settings", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(count, 3, "迁移不得增删其他设置键");

    // 幂等：重复执行不产生额外变化
    conn.execute_batch(sql).unwrap();
    assert_eq!(read("visual_preset"), "\"frosted\"");
    assert_eq!(read("theme"), "\"dark\"");
}

/// 提醒暂停键（v0.15）：旧库缺键默认 false，写入 true 后可读回；
/// 它是持久化意图，重启后保持不变（调度器每 tick 读取）。
#[test]
fn reminders_paused_defaults_false_and_persists() {
    let db = Db::open_in_memory().unwrap();
    assert!(
        !Settings::load(&db).unwrap().reminders_paused,
        "旧库/缺键必须默认不暂停"
    );
    db.set_setting("reminders_paused", serde_json::json!(true))
        .unwrap();
    assert!(Settings::load(&db).unwrap().reminders_paused);
    db.set_setting("reminders_paused", serde_json::json!(false))
        .unwrap();
    assert!(!Settings::load(&db).unwrap().reminders_paused);
}

/// 全新安装：seed 一次性写入默认值并标记来源，读取本身绝不自愈写入。
/// 2026-11-28 起：模块默认关闭 + 授权待确认，双重保证「默认不采集」。
#[test]
fn clipboard_fresh_install_seeds_defaults_and_marks_origin() {
    let db = Db::open_in_memory().unwrap();
    let before = sorted_raw(&db);
    let config = Settings::load_clipboard(&db);
    assert!(config.error.is_none());
    assert!(!config.settings.clipboard_enabled, "全新安装默认不采集");
    assert!(!config.settings.clipboard_paused);
    assert!(!config.capture_allowed());
    assert_eq!(
        config.origin.as_deref(),
        Some(CLIPBOARD_ORIGIN_FRESH),
        "全新安装来源必须可追溯"
    );
    let consent = config.consent.expect("全新安装必须写入待确认授权记录");
    assert_eq!(
        consent.state,
        crate::clipboard::consent::ConsentState::PendingNew
    );
    assert_eq!(consent.version, crate::clipboard::consent::CONSENT_VERSION);
    assert!(!consent.scopes.any(), "未授权状态不得残留可用范围");
    assert_eq!(before, sorted_raw(&db), "读取不得自愈写入");
}

/// 未授权时即使开关被直接写成 true，后端仍然拒绝采集；授权后才放行。
#[test]
fn consent_is_the_backend_gate_not_the_settings_toggle() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "clipboard_enabled", "true");
    raw_setting(&db, "clipboard_paused", "false");
    let config = Settings::load_clipboard(&db);
    assert!(!config.capture_allowed(), "前端/旧代码写开关不能绕过授权");
    assert!(!config.consent_granted());

    grant_full_consent(&db);
    let granted = Settings::load_clipboard(&db);
    assert!(granted.consent_granted());
    assert!(granted.capture_allowed());
    assert!(granted.kind_allowed("image"));
}

/// 授权记录损坏：按未授权处理并给出独立的错误类别，修复命令不得代替同意。
#[test]
fn corrupt_consent_fails_closed_and_repair_does_not_grant() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(
        &db,
        "clipboard_consent",
        "{\"version\":1,\"state\":\"granted\"}",
    );
    let config = Settings::load_clipboard(&db);
    assert_eq!(
        config.error.as_ref().map(|e| e.kind),
        Some(ClipboardConfigErrorKind::Consent)
    );
    assert!(config.consent.is_none());
    assert!(!config.capture_allowed());
    assert!(!config.consent_granted());

    let repaired = Settings::repair_clipboard(&db, true).unwrap();
    assert!(
        !repaired.consent_granted(),
        "配置修复不得把「未同意」变成「已同意」"
    );
    assert!(!repaired.capture_allowed());
    // 原始损坏记录保留，用户重新决定时才会覆盖。
    assert!(db.get_setting("clipboard_consent").unwrap().is_some());
}

/// 旧用户升级：只新增待确认记录，历史与采集偏好保持原样，确认前不采集。
#[test]
fn legacy_install_gets_pending_upgrade_without_touching_preferences() {
    let db = Db::open_in_memory().unwrap();
    let before_items: i64 = db
        .with_conn(|c| {
            Ok(
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();
    // 模拟「已有配置的旧库」：删掉授权记录、改写来源与用户偏好，再走一次 seed。
    db.with_conn(|c| {
        c.execute(
            "DELETE FROM application_settings WHERE key = 'clipboard_consent'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    raw_setting(&db, CLIPBOARD_ORIGIN_KEY, "\"existing\"");
    raw_setting(&db, "clipboard_enabled", "true");
    raw_setting(&db, "clipboard_paused", "false");
    raw_setting(&db, "clipboard_capture_images", "false");
    db.with_conn(|c| seed_clipboard_consent(c)).unwrap();

    let config = Settings::load_clipboard(&db);
    let consent = config.consent.clone().expect("升级后必须有待确认记录");
    assert_eq!(
        consent.state,
        crate::clipboard::consent::ConsentState::PendingUpgrade
    );
    let prior = consent.prior.expect("必须保留升级前偏好");
    assert!(prior.enabled);
    assert!(!prior.paused);
    assert!(!prior.scopes.images, "原始图片偏好必须被保留");
    assert!(!config.capture_allowed(), "确认前停止新采集");
    assert!(config.settings.clipboard_enabled, "不得静默改变用户设置");
    assert_eq!(
        before_items,
        db.with_conn(|c| {
            Ok(
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap(),
        "升级流程不得删除历史"
    );
}

/// 授权状态跨重启保持：重新打开同一数据库仍是已授权。
#[test]
fn consent_survives_restart() {
    let dir = temp_dir("clip-consent-restart");
    let path = dir.join("app.db");
    {
        let db = Db::open(&path).unwrap();
        grant_full_consent(&db);
        assert!(Settings::load_clipboard(&db).capture_allowed());
    }
    let reopened = Db::open(&path).unwrap();
    let config = Settings::load_clipboard(&reopened);
    assert!(config.consent_granted(), "授权必须跨重启保持");
    assert!(config.capture_allowed());
    let _ = std::fs::remove_dir_all(&dir);
}

/// 单个剪贴板键 JSON 损坏：停止采集，但不得把整套设置回退默认。
#[test]
fn clipboard_corrupt_json_fails_closed_and_keeps_unrelated_settings() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "theme", "\"dark\"");
    raw_setting(&db, "http_port", "50123");
    raw_setting(&db, "clipboard_enabled", "{not-json");
    let before = sorted_raw(&db);

    let config = Settings::load_clipboard(&db);
    let error = config.error.as_ref().expect("损坏配置必须报错");
    assert_eq!(error.kind, ClipboardConfigErrorKind::Json);
    assert!(error.keys.iter().any(|k| k == "clipboard_enabled"));
    assert!(!config.capture_allowed(), "配置损坏时绝不能采集");
    assert!(error.message().contains("clipboard_enabled"));
    assert!(
        !error.message().contains("not-json"),
        "错误信息不得包含原始值"
    );

    let settings = Settings::load(&db).unwrap();
    assert_eq!(settings.theme, "dark", "剪贴板损坏不得重置主题");
    assert_eq!(settings.http_port, 50123, "剪贴板损坏不得重置端口");
    let _ = Settings::load_display(&db).unwrap();
    assert_eq!(before, sorted_raw(&db), "所有读取路径都不得改写设置");
}

/// 类型错误（布尔键给字符串、字符串键给数字）→ fail-closed。
#[test]
fn clipboard_type_errors_fail_closed() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "clipboard_sensitive_filter", "\"yes\"");
    raw_setting(&db, "clipboard_exclude_apps", "42");
    let config = Settings::load_clipboard(&db);
    let error = config.error.as_ref().expect("类型错误必须报错");
    assert_eq!(error.kind, ClipboardConfigErrorKind::Type);
    assert!(error.keys.iter().any(|k| k == "clipboard_sensitive_filter"));
    assert!(error.keys.iter().any(|k| k == "clipboard_exclude_apps"));
    assert!(!config.capture_allowed());
}

/// 越界值（间隔、条目数）与非法排除名单（控制字符）→ fail-closed。
#[test]
fn clipboard_range_errors_fail_closed() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "clipboard_paste_interval_ms", "50");
    raw_setting(&db, "clipboard_max_items", "1");
    raw_setting(&db, "clipboard_exclude_apps", "\"a.exe\\u0000b.exe\"");
    let config = Settings::load_clipboard(&db);
    let error = config.error.as_ref().expect("越界必须报错");
    assert_eq!(error.kind, ClipboardConfigErrorKind::Range);
    for key in [
        "clipboard_paste_interval_ms",
        "clipboard_max_items",
        "clipboard_exclude_apps",
    ] {
        assert!(error.keys.iter().any(|k| k == key), "缺少 {}", key);
    }
    assert!(!config.capture_allowed());
}

/// 数据库读取失败：不得默认开启采集。
#[test]
fn clipboard_database_failure_fails_closed() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|c| {
        c.execute("DROP TABLE application_settings", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let config = Settings::load_clipboard(&db);
    let error = config.error.as_ref().expect("数据库失败必须报错");
    assert_eq!(error.kind, ClipboardConfigErrorKind::Database);
    assert!(!config.capture_allowed());
}

/// 用户已关闭/暂停时，其他键损坏不得把开关自动打开。
#[test]
fn clipboard_config_never_enables_after_user_disabled() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "clipboard_enabled", "false");
    raw_setting(&db, "clipboard_paused", "true");
    raw_setting(&db, "clipboard_group_window_secs", "0");
    let config = Settings::load_clipboard(&db);
    assert!(config.error.is_some());
    assert!(!config.settings.clipboard_enabled);
    assert!(config.settings.clipboard_paused);
    assert!(!config.capture_allowed());
    let repaired = Settings::repair_clipboard(&db, false).unwrap();
    assert!(!repaired.capture_allowed(), "修复后仍须保持暂停");
}

/// 显式修复：备份原始损坏值、只重写损坏键、默认保持暂停，恢复需显式 resume。
#[test]
fn clipboard_repair_backs_up_raw_values_and_requires_explicit_resume() {
    let db = Db::open_in_memory().unwrap();
    grant_full_consent(&db);
    raw_setting(&db, "clipboard_enabled", "true");
    raw_setting(&db, "clipboard_paused", "false");
    raw_setting(&db, "clipboard_max_items", "oops");

    let repaired = Settings::repair_clipboard(&db, false).unwrap();
    assert!(repaired.error.is_none(), "修复后应可解析");
    assert!(!repaired.capture_allowed(), "仅修复必须保持暂停");
    assert!(repaired.settings.clipboard_paused);

    let backup = db
        .get_setting("clipboard_config_corrupt_backup")
        .unwrap()
        .expect("原始损坏值必须备份");
    assert_eq!(
        backup.get("clipboard_max_items").and_then(|v| v.as_str()),
        Some("oops"),
        "备份必须是原始字符串，不得静默删除"
    );
    let raw: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
    assert_eq!(
        raw.get("clipboard_enabled").map(String::as_str),
        Some("true"),
        "用户的总开关偏好不得被改写"
    );
    assert_eq!(
        raw.get("clipboard_max_items").map(String::as_str),
        Some("1000"),
        "只重写损坏键"
    );

    let resumed = Settings::repair_clipboard(&db, true).unwrap();
    assert!(resumed.error.is_none());
    assert!(resumed.capture_allowed(), "显式恢复后应重新允许采集");
    assert!(
        db.get_setting("clipboard_config_corrupt_backup")
            .unwrap()
            .is_some(),
        "恢复采集不得丢弃备份"
    );
}

#[test]
fn with_read_skips_reader_held_by_long_snapshot() {
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};

    let dir = std::env::temp_dir().join(format!("td-readpool-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Db::open(&dir.join("t.db")).unwrap();
    assert_eq!(db.readers.len(), READ_POOL_SIZE);

    // 0 号读连接被完整备份式的长快照占用，且下一次轮询起点也指向它。
    let held = db.readers[0].lock().unwrap();
    db.next_reader.store(0, Ordering::Relaxed);
    let started = Instant::now();
    let value: i64 = db
        .with_read(|c| {
            c.query_row("SELECT 1", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(value, 1);
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "普通读不应排队等待长快照结束，实际 {:?}",
        started.elapsed()
    );
    drop(held);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 数据库损坏时 repair 不得假装成功写入。
#[test]
fn clipboard_repair_does_not_write_when_database_broken() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|c| {
        c.execute("DROP TABLE application_settings", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let config = Settings::repair_clipboard(&db, true).unwrap();
    assert_eq!(
        config.error.as_ref().map(|e| e.kind),
        Some(ClipboardConfigErrorKind::Database)
    );
    assert!(!config.capture_allowed());
}

// ── 缺失键初始化策略（P1-02）──

/// 没有剪贴板模块的旧库升级：写入默认值但强制暂停，其他设置不受影响。
#[test]
fn clipboard_legacy_upgrade_starts_paused() {
    let dir = temp_dir("legacy-clip");
    let path = db_file_with_version(&dir, 6);
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('theme', '\"dark\"', '2026-10-01T00:00:00+00:00')",
                [],
            )
            .unwrap();
    }
    let db = Db::open(&path).unwrap();
    let config = Settings::load_clipboard(&db);
    assert!(config.error.is_none());
    assert!(config.settings.clipboard_enabled);
    assert!(
        config.settings.clipboard_paused,
        "旧版本升级不得默认开始采集"
    );
    assert!(!config.capture_allowed());
    assert_eq!(
        config.origin.as_deref(),
        Some(CLIPBOARD_ORIGIN_LEGACY_PAUSED)
    );
    assert_eq!(Settings::load(&db).unwrap().theme, "dark");
    drop(db);

    let db = Db::open(&path).unwrap();
    assert!(
        Settings::load_clipboard(&db).settings.clipboard_paused,
        "重启后仍保持升级时的暂停状态"
    );
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 已初始化库的剪贴板键全部丢失：只记录 missing，绝不按默认值自动开启。
#[test]
fn clipboard_missing_config_never_reenables_across_restarts() {
    let dir = temp_dir("missing-clip");
    let path = db_file_with_version(&dir, MIGRATIONS.len());
    let db = Db::open(&path).unwrap();
    let config = Settings::load_clipboard(&db);
    let error = config
        .error
        .as_ref()
        .expect("已初始化库缺少全部剪贴板键必须报错");
    assert_eq!(error.kind, ClipboardConfigErrorKind::Missing);
    assert!(!config.capture_allowed());
    assert_eq!(config.origin.as_deref(), Some(CLIPBOARD_ORIGIN_MISSING));
    let raw: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
    for key in CLIPBOARD_SETTING_KEYS {
        assert!(
            !raw.contains_key(*key),
            "配置丢失后不得自动补默认键: {}",
            key
        );
    }
    drop(db);

    let db = Db::open(&path).unwrap();
    let config = Settings::load_clipboard(&db);
    assert_eq!(
        config.error.as_ref().map(|e| e.kind),
        Some(ClipboardConfigErrorKind::Missing),
        "重启不得把缺失配置当成首次安装"
    );
    assert!(!config.capture_allowed());
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 部分键缺失：不补齐、不恢复采集，重启后仍然 fail-closed。
#[test]
fn clipboard_partial_missing_is_not_filled_on_restart() {
    let dir = temp_dir("partial-clip");
    let path = dir.join("t.db");
    let db = Db::open(&path).unwrap();
    db.with_conn(|c| {
        c.execute(
            "DELETE FROM application_settings WHERE key = 'clipboard_paused'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    drop(db);

    let db = Db::open(&path).unwrap();
    let config = Settings::load_clipboard(&db);
    let error = config.error.as_ref().expect("缺失键必须 fail-closed");
    assert_eq!(error.kind, ClipboardConfigErrorKind::Missing);
    assert!(error.keys.iter().any(|k| k == "clipboard_paused"));
    assert!(!config.capture_allowed());
    let raw: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
    assert!(
        !raw.contains_key("clipboard_paused"),
        "重启不得静默补齐缺失键"
    );
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 用户明确关闭后某个键丢失：修复只能还原损坏键，不得静默恢复开启。
#[test]
fn clipboard_user_disabled_survives_key_loss_and_repair_only() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "clipboard_enabled", "false");
    raw_setting(&db, "clipboard_paused", "true");
    db.with_conn(|c| {
        c.execute(
            "DELETE FROM application_settings WHERE key = 'clipboard_max_items'",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let config = Settings::load_clipboard(&db);
    assert_eq!(
        config.error.as_ref().map(|e| e.kind),
        Some(ClipboardConfigErrorKind::Missing)
    );
    assert!(!config.settings.clipboard_enabled);
    assert!(!config.capture_allowed());

    let repaired = Settings::repair_clipboard(&db, false).unwrap();
    assert!(repaired.error.is_none());
    assert!(
        !repaired.settings.clipboard_enabled,
        "用户关闭意图不得因缺失键修复而改变"
    );
    assert!(repaired.settings.clipboard_paused);
    assert!(!repaired.capture_allowed());
}

/// 缺失的开关按最保守值修复；只有显式 resume 才允许恢复采集。
#[test]
fn clipboard_repair_missing_switch_is_conservative() {
    let db = Db::open_in_memory().unwrap();
    grant_full_consent(&db);
    db.with_conn(|c| {
        c.execute(
            "DELETE FROM application_settings WHERE key IN
                 ('clipboard_enabled', 'clipboard_paused', 'clipboard_capture_images')",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let config = Settings::load_clipboard(&db);
    assert_eq!(
        config.error.as_ref().map(|e| e.kind),
        Some(ClipboardConfigErrorKind::Missing)
    );

    let repaired = Settings::repair_clipboard(&db, false).unwrap();
    assert!(repaired.error.is_none());
    assert!(
        !repaired.settings.clipboard_enabled,
        "缺失的开关必须视为未授权"
    );
    assert!(repaired.settings.clipboard_paused);
    assert!(!repaired.capture_allowed());

    let backup = db
        .get_setting("clipboard_config_corrupt_backup")
        .unwrap()
        .expect("缺失键必须留下备份记录");
    assert!(
        backup.get("clipboard_enabled").map(|v| v.is_null()) == Some(true),
        "缺失键应以 null 记录，便于追溯"
    );
    let diagnostic = backup.get("_last_repair").expect("必须记录修复诊断");
    assert_eq!(
        diagnostic.get("kind").and_then(|v| v.as_str()),
        Some("missing")
    );
    assert_eq!(
        diagnostic.get("resume").and_then(|v| v.as_bool()),
        Some(false)
    );

    let resumed = Settings::repair_clipboard(&db, true).unwrap();
    assert!(resumed.capture_allowed(), "显式恢复是唯一允许采集的路径");
}

// ── P0-01 修复事务的并发与故障注入 ──
