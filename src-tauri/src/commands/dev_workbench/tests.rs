use super::*;
use crate::error::AppError;

/// 真实存在的临时目录（保存校验要求目录存在）。
fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "td-devwork-cmd-{}-{}",
        name,
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    dir
}

#[test]
fn project_save_list_and_exists_roundtrip() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("proj");
    let saved = dev_project_save_impl(
        &db,
        None,
        "  Task Dock  ".into(),
        dir.to_string_lossy().to_string(),
        Some("主仓库".into()),
    )
    .unwrap();
    // 名称与备注去首尾空白
    assert_eq!(saved.name, "Task Dock");
    assert_eq!(saved.note, "主仓库");
    assert!(saved.exists, "存在的目录必须报告 exists=true");

    let list = dev_project_list_impl(&db).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, saved.id);
    assert!(list[0].exists);

    // 不存在的路径登记后 exists=false（读时计算，不落库）
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('ghost', '消失', 'C:/no/such/dir-xyz', '', 't', 't')",
            [],
        )
        .map_err(AppError::from)
    })
    .unwrap();
    let list = dev_project_list_impl(&db).unwrap();
    assert_eq!(list.len(), 2);
    let ghost = list.iter().find(|p| p.id == "ghost").unwrap();
    assert!(!ghost.exists, "消失的目录必须报告 exists=false");
    // 列表按 name 排序（Task Dock < 消失）
    assert_eq!(list[0].name, "Task Dock");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn project_save_rejects_invalid_input() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("valid");

    // 空名称
    let err = dev_project_save_impl(
        &db,
        None,
        "  ".into(),
        dir.to_string_lossy().to_string(),
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 空路径
    let err = dev_project_save_impl(&db, None, "名称".into(), "  ".into(), None).unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 相对路径
    let err =
        dev_project_save_impl(&db, None, "名称".into(), "relative/path".into(), None).unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 不存在的目录
    let err = dev_project_save_impl(
        &db,
        None,
        "名称".into(),
        "C:/definitely/not/exist-taskdock".into(),
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 指向文件而非目录
    let file = dir.join("file.txt");
    std::fs::write(&file, "x").unwrap();
    let err = dev_project_save_impl(
        &db,
        None,
        "名称".into(),
        file.to_string_lossy().to_string(),
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    assert_eq!(dev_project_list_impl(&db).unwrap().len(), 0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn project_root_path_is_unique() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("dup");
    let path = dir.to_string_lossy().to_string();
    dev_project_save_impl(&db, None, "第一个".into(), path.clone(), None).unwrap();
    // 同目录再次登记 → Conflict
    let err = dev_project_save_impl(&db, None, "第二个".into(), path, None).unwrap_err();
    assert_eq!(err.code(), "CONFLICT");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn project_update_keeps_created_at_and_conflicts_on_taken_path() {
    let db = Db::open_in_memory().unwrap();
    let dir_a = temp_dir("upd-a");
    let dir_b = temp_dir("upd-b");
    let a = dev_project_save_impl(
        &db,
        None,
        "A".into(),
        dir_a.to_string_lossy().to_string(),
        None,
    )
    .unwrap();
    let _b = dev_project_save_impl(
        &db,
        None,
        "B".into(),
        dir_b.to_string_lossy().to_string(),
        None,
    )
    .unwrap();

    // 更新 A：改名称，created_at 不变
    let updated = dev_project_save_impl(
        &db,
        Some(a.id.clone()),
        "A2".into(),
        dir_a.to_string_lossy().to_string(),
        Some("备注".into()),
    )
    .unwrap();
    assert_eq!(updated.id, a.id);
    assert_eq!(updated.created_at, a.created_at, "更新必须保留 created_at");
    assert_eq!(updated.name, "A2");
    assert_ne!(updated.updated_at, "", "更新后 updated_at 刷新");

    // 更新 A 的路径为 B 已占用的路径 → Conflict
    let err = dev_project_save_impl(
        &db,
        Some(a.id.clone()),
        "A2".into(),
        dir_b.to_string_lossy().to_string(),
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "CONFLICT");
    let _ = std::fs::remove_dir_all(&dir_a);
    let _ = std::fs::remove_dir_all(&dir_b);
}

#[test]
fn project_save_rejects_physical_directory_aliases_without_rewriting_history() {
    let db = Db::open_in_memory().unwrap();
    let a = temp_dir("alias-a");
    let b = temp_dir("alias-b");
    let root_a = a.to_string_lossy().to_string();
    let root_b = b.to_string_lossy().to_string();
    let alias_a = format!("{root_a}{}.", std::path::MAIN_SEPARATOR);
    let trailing_a = format!("{root_a}{}", std::path::MAIN_SEPARATOR);
    assert_ne!(root_a, alias_a);
    assert_eq!(
        std::fs::canonicalize(&root_a).unwrap(),
        std::fs::canonicalize(&alias_a).unwrap()
    );
    let first = dev_project_save_impl(&db, None, "A".into(), root_a.clone(), None).unwrap();
    let err = dev_project_save_impl(&db, None, "Alias".into(), alias_a.clone(), None).unwrap_err();
    assert_eq!(err.code(), "CONFLICT");
    let second = dev_project_save_impl(&db, None, "B".into(), root_b.clone(), None).unwrap();
    let err = dev_project_save_impl(
        &db,
        Some(second.id.clone()),
        "B".into(),
        trailing_a.clone(),
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "CONFLICT");
    assert_eq!(
        dev_project_get_impl(&db, &second.id).unwrap().root_path,
        root_b
    );
    // Changing only this registration's own path spelling is legitimate.
    let alias = dev_project_save_impl(
        &db,
        Some(first.id.clone()),
        "A".into(),
        alias_a.clone(),
        Some("own alias".into()),
    )
    .unwrap();
    assert_eq!(alias.id, first.id);
    assert_eq!(alias.root_path, alias_a);
    // Existing aliases and unavailable registrations are never cleaned up in a
    // save call. A note-only update of a legacy duplicate still works.
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dev_projects (id,name,root_path,note,created_at,updated_at)
             VALUES ('legacy-alias','Legacy',?1,'','t','t')",
            params![root_a],
        )?;
        conn.execute(
            "INSERT INTO dev_projects (id,name,root_path,note,created_at,updated_at)
             VALUES ('missing','Missing',?1,'','t','t')",
            params![b.join("disabled-or-missing").to_string_lossy()],
        )?;
        Ok(())
    })
    .unwrap();
    let note = dev_project_save_impl(
        &db,
        Some("legacy-alias".into()),
        "Legacy".into(),
        root_a.clone(),
        Some("historical note".into()),
    )
    .unwrap();
    assert_eq!(note.root_path, root_a);
    assert_eq!(note.note, "historical note");
    assert!(!dev_project_get_impl(&db, "missing").unwrap().exists);
    let third = b.join("distinct-child");
    std::fs::create_dir_all(&third).unwrap();
    assert!(
        dev_project_save_impl(
            &db,
            None,
            "C".into(),
            third.to_string_lossy().to_string(),
            None,
        )
        .unwrap()
        .exists
    );
    let rows = dev_project_list_impl(&db).unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(
        dev_project_get_impl(&db, &first.id).unwrap().root_path,
        alias_a
    );
    let _ = std::fs::remove_dir_all(&a);
    let _ = std::fs::remove_dir_all(&b);
}

#[test]
fn concurrent_physical_alias_registrations_cannot_both_commit() {
    let db = std::sync::Arc::new(Db::open_in_memory().unwrap());
    let root = temp_dir("alias-race");
    let plain = root.to_string_lossy().to_string();
    let alias = format!("{plain}{}.", std::path::MAIN_SEPARATOR);
    let start = std::sync::Arc::new(std::sync::Barrier::new(2));
    let launch = |path: String| {
        let db = std::sync::Arc::clone(&db);
        let start = std::sync::Arc::clone(&start);
        std::thread::spawn(move || {
            start.wait();
            dev_project_save_impl(&db, None, "Repo".into(), path, None)
        })
    };
    let one = launch(plain);
    let two = launch(alias);
    let results = [one.join().unwrap(), two.join().unwrap()];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    let conflict = results
        .iter()
        .find_map(|result| result.as_ref().err())
        .unwrap();
    assert_eq!(conflict.code(), "CONFLICT");
    assert_eq!(dev_project_list_impl(&db).unwrap().len(), 1);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn project_delete_reports_not_found_for_missing() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("del");
    let saved = dev_project_save_impl(
        &db,
        None,
        "P".into(),
        dir.to_string_lossy().to_string(),
        None,
    )
    .unwrap();
    dev_project_delete_impl(&db, &saved.id).unwrap();
    assert_eq!(dev_project_list_impl(&db).unwrap().len(), 0);
    let err = dev_project_delete_impl(&db, &saved.id).unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    let err = dev_project_get_impl(&db, &saved.id).unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn handoff_version_increments_per_key_with_isolation() {
    let db = Db::open_in_memory().unwrap();
    let pack = |task_id: Option<&str>, title: &str| {
        dev_handoff_save_impl(
            &db,
            task_id.map(|s| s.to_string()),
            title.to_string(),
            format!("# {title}"),
            None,
            None,
            None,
            None,
        )
        .unwrap()
    };

    // task A 的版本序列：不同 title 共享同一 task 键
    assert_eq!(pack(Some("task-a"), "交接一").version, 1);
    assert_eq!(pack(Some("task-a"), "交接二").version, 2);
    // task B 独立计数
    assert_eq!(pack(Some("task-b"), "交接一").version, 1);
    // 无任务：按 title 计数，且不同 title 互不影响
    assert_eq!(pack(None, "自由交接").version, 1);
    assert_eq!(pack(None, "自由交接").version, 2);
    assert_eq!(pack(None, "另一篇").version, 1);

    // 列表按 task 过滤
    let list = dev_handoff_list_impl(&db, Some("task-a".into()), None).unwrap();
    assert_eq!(list.len(), 2);
    assert!(list.iter().all(|p| p.task_id.as_deref() == Some("task-a")));
}

#[test]
fn handoff_list_orders_by_created_at_then_version_and_caps_limit() {
    let db = Db::open_in_memory().unwrap();
    // 直接落库控制 created_at，验证同秒按 version 倒序
    db.with_conn(|conn| {
            for (id, version, created) in [
                ("h1", 1, "2026-01-01T00:00:00+00:00"),
                ("h2", 2, "2026-01-01T00:00:00+00:00"),
                ("h3", 3, "2026-01-01T00:00:00+00:00"),
                ("h4", 1, "2026-01-02T00:00:00+00:00"),
            ] {
                conn.execute(
                    "INSERT INTO dev_handoff_packs (id, task_id, title, version, content_md, created_at)
                     VALUES (?1, NULL, 't', ?2, 'md', ?3)",
                    params![id, version, created],
                )
                .map_err(AppError::from)?;
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
    let list = dev_handoff_list_impl(&db, None, None).unwrap();
    let ids: Vec<&str> = list.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(
        ids,
        vec!["h4", "h3", "h2", "h1"],
        "时间倒序，同秒 version 倒序"
    );

    // limit 默认 20、上限 100：灌 105 行后验证收敛
    db.with_conn(|conn| {
            for i in 0..105 {
                conn.execute(
                    "INSERT INTO dev_handoff_packs (id, task_id, title, version, content_md, created_at)
                     VALUES (?1, 'cap', 't', ?2, 'md', ?3)",
                    params![format!("cap-{i}"), i, format!("2026-02-03T00:00:{i:02}+00:00")],
                )
                .map_err(AppError::from)?;
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
    let all = dev_handoff_list_impl(&db, None, None).unwrap();
    assert_eq!(all.len(), 20, "缺省 limit 必须是 20");
    let capped = dev_handoff_list_impl(&db, None, Some(500)).unwrap();
    assert_eq!(capped.len(), 100, "limit 必须收敛到上限 100");
    let one = dev_handoff_list_impl(&db, None, Some(1)).unwrap();
    assert_eq!(one.len(), 1);

    // 空串 task_id 视为不过滤（与保存路径的空串归一一致）
    let empty_filter = dev_handoff_list_impl(&db, Some("  ".into()), Some(500)).unwrap();
    assert_eq!(empty_filter.len(), 100);
}

#[test]
fn handoff_get_and_delete_report_not_found() {
    let db = Db::open_in_memory().unwrap();
    let saved = dev_handoff_save_impl(
        &db,
        None,
        "交接".into(),
        "内容".into(),
        Some("{\"files\": 3}".into()),
        Some("{\"findings\": []}".into()),
        None,
        None,
    )
    .unwrap();
    let got = dev_handoff_get_impl(&db, &saved.id).unwrap();
    assert_eq!(got.source_summary, "{\"files\": 3}");
    assert_eq!(got.secret_scan, "{\"findings\": []}");

    dev_handoff_delete_impl(&db, &saved.id).unwrap();
    let err = dev_handoff_get_impl(&db, &saved.id).unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    let err = dev_handoff_delete_impl(&db, &saved.id).unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
}

#[test]
fn handoff_save_rejects_bad_title_and_bad_json_fields() {
    let db = Db::open_in_memory().unwrap();
    let err = dev_handoff_save_impl(
        &db,
        None,
        "  ".into(),
        "内容".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 非法 JSON / 非对象：写入前报错，不落库
    let err = dev_handoff_save_impl(
        &db,
        None,
        "交接".into(),
        "内容".into(),
        Some("not-json".into()),
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    let err = dev_handoff_save_impl(
        &db,
        None,
        "交接".into(),
        "内容".into(),
        None,
        Some("[1,2]".into()),
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 空串按缺省 "{}" 处理
    let pack = dev_handoff_save_impl(
        &db,
        None,
        "交接".into(),
        "内容".into(),
        Some("  ".into()),
        Some(String::new()),
        None,
        None,
    )
    .unwrap();
    assert_eq!(pack.source_summary, "{}");
    assert_eq!(pack.secret_scan, "{}");
}

#[test]
fn secret_scan_command_passthrough_reports_positions_only() {
    let out = dev_handoff_secret_scan_impl(vec![
        "safe\npassword=abcdef12345".into(),
        "AKIAIOSFODNN7EXAMPLE".into(),
    ]);
    assert_eq!(out.findings.len(), 2);
    assert_eq!(out.findings[0].kind, "generic_assignment");
    assert_eq!(out.findings[0].line, 2);
    assert_eq!(out.findings[1].kind, "aws_key_id");
    assert!(!out.truncated);
    let serialized = serde_json::to_string(&out).unwrap();
    assert!(!serialized.contains("abcdef12345"));
    assert!(!serialized.contains("AKIAIOSFODNN7EXAMPLE"));
}

#[test]
fn acceptance_create_validates_and_appends() {
    let db = Db::open_in_memory().unwrap();
    let record = dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        " 42 ".into(),
        "pass".into(),
        "核心链路通过".into(),
        Some(vec!["docs/a.md".into(), "docs/b.md".into()]),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(record.subject_id, "42");
    assert_eq!(record.evidence, vec!["docs/a.md", "docs/b.md"]);

    // 无证据 → '[]'
    let empty = dev_acceptance_record_create_impl(
        &db,
        "planning_feature".into(),
        "f1".into(),
        "blocked".into(),
        "阻塞".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    assert!(empty.evidence.is_empty());

    // 非法 subject_kind / verdict / 空 subject_id：命令层先拦截
    let err = dev_acceptance_record_create_impl(
        &db,
        "note".into(),
        "42".into(),
        "pass".into(),
        String::new(),
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    let err = dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "42".into(),
        "maybe".into(),
        String::new(),
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    let err = dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "  ".into(),
        "pass".into(),
        String::new(),
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
}

#[test]
fn acceptance_list_filters_orders_and_caps() {
    let db = Db::open_in_memory().unwrap();
    let mk = |kind: &str, sid: &str, verdict: &str, created: &str| {
        db.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                     VALUES (?1, ?2, ?3, ?4, '', '[]', ?5)",
                    params![uuid::Uuid::new_v4().to_string(), kind, sid, verdict, created],
                )
                .map_err(AppError::from)?;
                Ok::<_, AppError>(())
            })
            .unwrap();
    };
    mk("task", "t1", "pass", "2026-01-01T00:00:00+00:00");
    mk("task", "t1", "fail", "2026-01-02T00:00:00+00:00");
    mk(
        "planning_feature",
        "f1",
        "blocked",
        "2026-01-03T00:00:00+00:00",
    );

    // created_at 倒序
    let all = dev_acceptance_record_list_impl(&db, None, None, None).unwrap();
    assert_eq!(all.len(), 3);
    assert_eq!(all[0].verdict, "blocked");
    assert_eq!(all[2].verdict, "pass");

    // 双过滤
    let filtered =
        dev_acceptance_record_list_impl(&db, Some("task".into()), Some("t1".into()), None).unwrap();
    assert_eq!(filtered.len(), 2);
    assert!(filtered.iter().all(|r| r.subject_id == "t1"));
    // 只有 kind
    let by_kind =
        dev_acceptance_record_list_impl(&db, Some("planning_feature".into()), None, None).unwrap();
    assert_eq!(by_kind.len(), 1);
    assert_eq!(by_kind[0].subject_kind, "planning_feature");
    // 只有 subject_id
    let by_id = dev_acceptance_record_list_impl(&db, None, Some("t1".into()), None).unwrap();
    assert_eq!(by_id.len(), 2);

    // limit 上限 200：灌 210 行验证收敛
    db.with_conn(|conn| {
            for i in 0..210 {
                conn.execute(
                    "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                     VALUES (?1, 'task', 'bulk', 'pass', '', '[]', ?2)",
                    params![uuid::Uuid::new_v4().to_string(), format!("2026-03-01T00:00:{:05.2}+00:00", i as f64 / 100.0)],
                )
                .map_err(AppError::from)?;
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
    let default_list = dev_acceptance_record_list_impl(&db, None, None, None).unwrap();
    assert_eq!(default_list.len(), 50, "缺省 limit 必须是 50");
    let capped = dev_acceptance_record_list_impl(&db, None, None, Some(999)).unwrap();
    assert_eq!(capped.len(), 200, "limit 必须收敛到上限 200");
}

#[test]
fn acceptance_list_same_timestamp_is_stable_by_id_and_limit() {
    let db = Db::open_in_memory().unwrap();
    let created = "2026-01-01T00:00:00+00:00";
    // 逆序插入，确保结果不是偶然沿用 rowid；同时间戳时必须按 id ASC。
    db.with_conn(|conn| {
        for id in ["rec-e", "rec-d", "rec-c", "rec-b", "rec-a"] {
            conn.execute(
                "INSERT INTO dev_acceptance_records
                     (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                     VALUES (?1, 'task', 't-tie', 'pass', ?2, '[]', ?3)",
                params![id, format!("summary-{id}"), created],
            )
            .map_err(AppError::from)?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();

    let first =
        dev_acceptance_record_list_impl(&db, Some("task".into()), Some("t-tie".into()), Some(3))
            .unwrap();
    let ids: Vec<_> = first.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, ["rec-a", "rec-b", "rec-c"]);

    let all = dev_acceptance_record_list_impl(&db, Some("task".into()), Some("t-tie".into()), None)
        .unwrap();
    let all_ids: Vec<_> = all.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(all_ids, ["rec-a", "rec-b", "rec-c", "rec-d", "rec-e"]);
}

#[test]
fn acceptance_subject_kinds_and_verdicts_match_migration_check() {
    // 命令层常量必须与迁移 v48 的 CHECK 约束一致，避免「命令层放行、数据库拦截」
    let db = Db::open_in_memory().unwrap();
    for kind in SUBJECT_KINDS {
        for verdict in VERDICTS {
            dev_acceptance_record_create_impl(
                &db,
                (*kind).into(),
                "x".into(),
                (*verdict).into(),
                String::new(),
                None,
                None,
                None,
                None,
            )
            .unwrap_or_else(|e| panic!("{kind}/{verdict} 必须可写入: {e}"));
        }
    }
    let count: i64 = db
        .with_read(|conn| {
            conn.query_row("SELECT COUNT(*) FROM dev_acceptance_records", [], |r| {
                r.get(0)
            })
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(count as usize, SUBJECT_KINDS.len() * VERDICTS.len());
}

/// 真实 Agent 图的最小夹具：来源 / 会话 / 已完成轮次 / 任务 / 用户关联。
fn seed_agent_graph(db: &Db, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO agent_sources (id, display_name, created_at, updated_at)
                 VALUES ('src-a', '来源 A', ?1, ?1)",
            [now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO agent_sessions
                 (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-a', 'src-a', 'ext-a', '会话 A', 'idle', ?1, ?1)",
            [now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO agent_runs
                 (id, session_id, source_id, external_run_id, task_title, status,
                  started_at, updated_at, ended_at)
                 VALUES ('run-a', 'sess-a', 'src-a', 'run-ext-1', '实现登录', 'completed',
                         ?1, ?1, ?1)",
            [now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at)
                 VALUES ('task-x', '任务 X', ?1, ?1)",
            [now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO task_agent_links
                 (id, task_id, source_id, session_external_id, run_external_id, created_at)
                 VALUES ('link-x', 'task-x', 'src-a', 'ext-a', NULL, ?1)",
            [now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

#[test]
fn handoff_save_links_agent_session_and_derives_availability() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    seed_agent_graph(&db, &now);

    let pack = dev_handoff_save_impl(
        &db,
        Some("task-x".into()),
        "交接".into(),
        "内容".into(),
        None,
        None,
        Some("src-a".into()),
        Some("ext-a".into()),
    )
    .unwrap();
    assert_eq!(pack.agent_source_id.as_deref(), Some("src-a"));
    assert_eq!(pack.agent_session_external_id.as_deref(), Some("ext-a"));
    assert_eq!(pack.agent_session_title.as_deref(), Some("会话 A"));
    assert!(pack.agent_session_available);

    // 列表查询同样携带派生字段（不是只写不读）
    let list = dev_handoff_list_impl(&db, Some("task-x".into()), None).unwrap();
    assert_eq!(list[0].agent_session_title.as_deref(), Some("会话 A"));
    assert!(list[0].agent_session_available);

    // 会话被删除：历史版本保留，available=false 且不猜测标题
    db.with_conn(|conn| {
        conn.execute("DELETE FROM agent_sessions WHERE id = 'sess-a'", [])
            .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let after = dev_handoff_get_impl(&db, &pack.id).unwrap();
    assert!(!after.agent_session_available);
    assert!(after.agent_session_title.is_none());
    assert_eq!(after.content_md, "内容");
    assert_eq!(after.agent_session_external_id.as_deref(), Some("ext-a"));
}

#[test]
fn handoff_agent_session_requires_complete_pair_and_existing_session() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    seed_agent_graph(&db, &now);

    // 只给 source：形状不完整，写入前拒绝
    let err = dev_handoff_save_impl(
        &db,
        None,
        "交接".into(),
        "内容".into(),
        None,
        None,
        Some("src-a".into()),
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");

    // 会话不存在：不以标题/前缀猜测身份
    let err = dev_handoff_save_impl(
        &db,
        None,
        "交接".into(),
        "内容".into(),
        None,
        None,
        Some("src-a".into()),
        Some("missing".into()),
    )
    .unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");

    // 失败不落库
    assert!(dev_handoff_list_impl(&db, None, None).unwrap().is_empty());
}

#[test]
fn acceptance_records_agent_run_provenance_roundtrip_and_validation() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    seed_agent_graph(&db, &now);

    let rec = dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-x".into(),
        "pass".into(),
        "人工核对通过".into(),
        None,
        Some("src-a".into()),
        Some("ext-a".into()),
        Some("run-ext-1".into()),
    )
    .unwrap();
    assert_eq!(rec.agent_source_id.as_deref(), Some("src-a"));
    assert_eq!(rec.agent_session_external_id.as_deref(), Some("ext-a"));
    assert_eq!(rec.agent_run_external_id.as_deref(), Some("run-ext-1"));

    let list =
        dev_acceptance_record_list_impl(&db, Some("task".into()), Some("task-x".into()), None)
            .unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].agent_run_external_id.as_deref(), Some("run-ext-1"));

    // 轮次不存在 → NOT_FOUND（不伪造「某轮次已验收」）
    let err = dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-x".into(),
        "pass".into(),
        "x".into(),
        None,
        Some("src-a".into()),
        Some("ext-a".into()),
        Some("missing-run".into()),
    )
    .unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");

    // 三元组缺项 → VALIDATION_ERROR
    let err = dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-x".into(),
        "pass".into(),
        "x".into(),
        None,
        Some("src-a".into()),
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");

    // 不关联轮次的历史写法仍然可用（三个字段全空）
    let plain = dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-x".into(),
        "fail".into(),
        "历史写法".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    assert!(plain.agent_run_external_id.is_none());
}

#[test]
fn agent_run_candidates_are_task_scoped_completed_only_and_mark_accepted() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    seed_agent_graph(&db, &now);

    // 同会话的 running 轮次与缺 external_run_id 的完成轮次都不进候选
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO agent_runs
                 (id, session_id, source_id, external_run_id, task_title, status,
                  started_at, updated_at, ended_at)
                 VALUES ('run-live', 'sess-a', 'src-a', 'run-ext-live', '进行中', 'running',
                         ?1, ?1, NULL)",
            [&now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO agent_runs
                 (id, session_id, source_id, external_run_id, task_title, status,
                  started_at, updated_at, ended_at)
                 VALUES ('run-noext', 'sess-a', 'src-a', NULL, '无外部 ID', 'completed',
                         ?1, ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        // 未关联到任务的会话，即使完成也不属于本任务候选
        conn.execute(
            "INSERT INTO agent_sessions
                 (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-other', 'src-a', 'ext-other', '无关会话', 'idle', ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO agent_runs
                 (id, session_id, source_id, external_run_id, task_title, status,
                  started_at, updated_at, ended_at)
                 VALUES ('run-other', 'sess-other', 'src-a', 'run-ext-other', '无关', 'completed',
                         ?1, ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let out = dev_acceptance_agent_runs_impl(&db, "task-x".into(), None).unwrap();
    assert_eq!(out.runs.len(), 1, "只返回本任务关联会话的完成轮次");
    assert_eq!(out.runs[0].run_external_id, "run-ext-1");
    assert_eq!(out.runs[0].link_origin, "user");
    assert!(out.runs[0].accepted_record_id.is_none());
    assert!(!out.truncated);

    // 人工登记后：同一轮次标记已验收但仍返回（不隐藏历史）
    dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-x".into(),
        "pass".into(),
        "通过".into(),
        None,
        Some("src-a".into()),
        Some("ext-a".into()),
        Some("run-ext-1".into()),
    )
    .unwrap();
    let accepted = dev_acceptance_agent_runs_impl(&db, "task-x".into(), None).unwrap();
    assert_eq!(accepted.runs[0].accepted_verdict.as_deref(), Some("pass"));
    assert!(accepted.runs[0].accepted_record_id.is_some());

    // auto（导航目标影子关联）也作为真实关联链参与，并如实标注 origin
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO task_agent_links
                 (id, task_id, source_id, session_external_id, run_external_id, origin, created_at)
                 VALUES ('link-auto', 'task-x', 'src-a', 'ext-other', NULL, 'auto', ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let with_auto = dev_acceptance_agent_runs_impl(&db, "task-x".into(), None).unwrap();
    assert_eq!(with_auto.runs.len(), 2);
    let auto = with_auto
        .runs
        .iter()
        .find(|r| r.run_external_id == "run-ext-other")
        .expect("auto 关联轮次必须出现");
    assert_eq!(auto.link_origin, "auto");

    // limit 与截断提示
    let limited = dev_acceptance_agent_runs_impl(&db, "task-x".into(), Some(1)).unwrap();
    assert_eq!(limited.runs.len(), 1);
    assert!(limited.truncated, "超过 limit 必须如实标记 truncated");

    // 无关联任务为空；空 task_id 拒绝
    assert!(
        dev_acceptance_agent_runs_impl(&db, "task-other".into(), None)
            .unwrap()
            .runs
            .is_empty()
    );
    let err = dev_acceptance_agent_runs_impl(&db, "  ".into(), None).unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
}

#[test]
fn agent_run_candidates_include_handoff_bound_sessions_with_origin() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    // 只建交接包关联、不建 task_agent_links：完成轮次仍应进入候选
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO agent_sources (id, display_name, created_at, updated_at)
                 VALUES ('src-h', '来源 H', ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO agent_sessions
                 (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-h', 'src-h', 'ext-h', '交接包会话', 'idle', ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO agent_runs
                 (id, session_id, source_id, external_run_id, task_title, status,
                  started_at, updated_at, ended_at)
                 VALUES ('run-h', 'sess-h', 'src-h', 'run-ext-h', '交接包执行', 'completed',
                         ?1, ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at)
                 VALUES ('task-h', '任务 H', ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let pack = dev_handoff_save_impl(
        &db,
        Some("task-h".into()),
        "交接 H".into(),
        "内容".into(),
        None,
        None,
        Some("src-h".into()),
        Some("ext-h".into()),
    )
    .unwrap();
    assert!(pack.agent_session_available);

    let out = dev_acceptance_agent_runs_impl(&db, "task-h".into(), None).unwrap();
    assert_eq!(out.runs.len(), 1);
    assert_eq!(out.runs[0].run_external_id, "run-ext-h");
    assert_eq!(out.runs[0].link_origin, "handoff");

    // 同一会话同时有手工关联时，以 user 为最高优先级（不重复出两行）
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO task_agent_links
                 (id, task_id, source_id, session_external_id, run_external_id, origin, created_at)
                 VALUES ('link-h', 'task-h', 'src-h', 'ext-h', NULL, 'user', ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let merged = dev_acceptance_agent_runs_impl(&db, "task-h".into(), None).unwrap();
    assert_eq!(merged.runs.len(), 1, "同一会话不得重复出两行");
    assert_eq!(merged.runs[0].link_origin, "user");
}
