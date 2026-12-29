//! 开发工作空间测试分片 01/03。

use super::*;

#[test]
fn summary_gates_kind_and_lists_links_without_cross_project_leak() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, pg, _dev) = seed_projects(&db, &now);

    let summary = dws_development_summary_impl(&db, &pa).unwrap();
    assert_eq!(summary.project_name, "开发 A");
    assert!(!summary.archived);
    assert_eq!(summary.tasks.len(), 1);
    assert_eq!(summary.tasks[0].task_id, "task-1");
    assert_eq!(summary.tasks[0].link_origin, "workspace_link");

    // 非开发项目 → Validation
    let err = dws_development_summary_impl(&db, &pg).unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 不存在 → NotFound
    let err = dws_development_summary_impl(&db, "missing").unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");

    // 手工关联写入后任务已在既有关联中，不重复出两行
    dws_task_link_save_impl(
        &db,
        &pa,
        Some("task-1".into()),
        None,
        None,
        None,
        None,
        Some("备注".into()),
    )
    .unwrap();
    let again = dws_development_summary_impl(&db, &pa).unwrap();
    assert_eq!(again.tasks.len(), 1);

    // 归档项目可读
    let archived = dws_development_summary_impl(&db, "proj-arch").unwrap();
    assert!(archived.archived);
}

#[test]
fn link_save_validates_refs_gates_archived_and_non_development() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, parch, pg, dev) = seed_projects(&db, &now);

    // 空关联拒绝
    let err = dws_task_link_save_impl(&db, &pa, None, None, None, None, None, None).unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");

    // 不存在的 dev_project → NotFound
    let err = dws_task_link_save_impl(
        &db,
        &pa,
        None,
        Some("no-such-dev".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");

    // 合法手工关联（挂到真实 dev_project）
    let link = dws_task_link_save_impl(
        &db,
        &pa,
        Some("task-1".into()),
        Some(dev.clone()),
        None,
        None,
        None,
        Some("跟进".into()),
    )
    .unwrap();
    assert_eq!(link.task_id, "task-1");
    assert_eq!(link.dev_project_name.as_deref(), Some("主仓库"));
    assert_eq!(link.task_title.as_deref(), Some("实现接续链路"));

    // 幂等：同键再写不重复
    let again = dws_task_link_save_impl(
        &db,
        &pa,
        Some("task-1".into()),
        Some(dev.clone()),
        None,
        None,
        None,
        Some("更新".into()),
    )
    .unwrap();
    assert_eq!(again.id, link.id);
    assert_eq!(again.note, "更新");
    let list = dws_task_link_list_impl(&db, &pa, None).unwrap();
    assert_eq!(list.len(), 1);

    // 归档项目写入拒绝
    let err = dws_task_link_save_impl(
        &db,
        &parch,
        Some("task-1".into()),
        Some(dev.clone()),
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
    // 非开发项目写入拒绝
    let err = dws_task_link_save_impl(
        &db,
        &pg,
        Some("task-1".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");

    // 删除：归属校验
    dws_task_link_delete_impl(&db, &pa, &format!(" {} ", link.id)).unwrap();
    let err = dws_task_link_delete_impl(&db, &pa, &link.id).unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
}

#[test]
fn link_save_rolls_back_if_readback_fails() {
    let db = Db::open_in_memory().unwrap();
    let (pa, ..) = seed_projects(&db, &now_iso());
    db.with_conn(|conn| {
        // 模拟写入后回读类型错误，验证接口报错时不会留下半成功的关联。
        conn.execute_batch(
            "CREATE TEMP TRIGGER break_link_readback AFTER INSERT ON dws_task_links
             BEGIN UPDATE dws_task_links SET note = x'ff' WHERE id = NEW.id; END;",
        )?;
        Ok(())
    })
    .unwrap();
    let result = dws_task_link_save_impl(
        &db,
        &pa,
        Some("task-1".into()),
        None,
        None,
        None,
        None,
        None,
    );
    assert!(result.is_err());
    assert!(dws_task_link_list_impl(&db, &pa, None).unwrap().is_empty());
}

#[test]
fn handoff_counts_all_task_records_beyond_the_detail_limit() {
    let db = Db::open_in_memory().unwrap();
    let (pa, ..) = seed_projects(&db, &now_iso());
    for i in 0..52 {
        dev::dev_acceptance_record_create_impl(
            &db,
            "task".into(),
            if i == 51 { "task-2" } else { "task-1" }.into(),
            "pass".into(),
            format!("验收 {i}"),
            None,
            None,
            None,
            None,
        )
        .unwrap();
    }
    let view = dws_task_handoff_impl(&db, &pa, "task-1").unwrap();
    assert_eq!(view.acceptance_record_count, 51);
    assert_eq!(view.acceptance_records.len(), 50);
    assert!(view
        .acceptance_records
        .iter()
        .all(|r| r.subject_id == "task-1"));
}

#[test]
fn handoff_distinguishes_agent_self_report_from_acceptance_verdict() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    // 先无验收记录、无完成轮次：latest verdict 为 None，不得伪造通过。
    let view = dws_task_handoff_impl(&db, &pa, "task-1").unwrap();
    assert!(view.latest_acceptance_verdict.is_none());
    assert_eq!(view.acceptance_record_count, 0);
    assert!(!view.agent_self_reported_completed);

    // 人工登记一条 fail 验收记录（只追加）
    dev::dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-1".into(),
        "fail".into(),
        "返工".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let after = dws_task_handoff_impl(&db, &pa, "task-1").unwrap();
    assert_eq!(after.latest_acceptance_verdict.as_deref(), Some("fail"));
    assert_eq!(after.acceptance_records.len(), 1);
    // Agent 自述完成标志仍只取决于真实轮次候选，与验收记录无关。
    assert!(!after.agent_self_reported_completed);

    // 非本类型项目拒绝
    let err = dws_task_handoff_impl(&db, "proj-game", "task-1").unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
}

#[test]
fn single_ledger_limits_keep_newest_records_even_when_filenames_sort_last() {
    let db = Db::open_in_memory().unwrap();
    let (pa, ..) = seed_projects(&db, &now_iso());
    let root = temp_dir("latest-per-category");
    for (category, key, cap) in [
        ("tasks", "updatedAt", MAX_LEDGER_TASKS),
        ("snapshots", "createdAt", MAX_LEDGER_SNAPSHOTS),
        ("builds", "startedAt", MAX_LEDGER_BUILDS),
    ] {
        let dir = root.join(category);
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..=cap {
            let id = format!("{i:04}");
            let path = if category == "builds" {
                std::fs::create_dir(dir.join(&id)).unwrap();
                dir.join(&id).join("build.json")
            } else {
                dir.join(format!("{id}.json"))
            };
            let time = format!("2026-12-25T00:{:02}:{:02}Z", i / 60, i % 60);
            let record = serde_json::json!({"id": id, (key): time});
            std::fs::write(path, serde_json::to_vec(&record).unwrap()).unwrap();
        }
    }
    let trace = dws_build_trace_impl(&db, &pa, Some(root.to_string_lossy().into_owned())).unwrap();
    std::fs::remove_dir_all(root).unwrap();
    assert!(trace.sources[0].truncated);
    assert_eq!(trace.tasks.len(), MAX_LEDGER_TASKS);
    assert_eq!(trace.snapshots.len(), MAX_LEDGER_SNAPSHOTS);
    assert_eq!(trace.builds.len(), MAX_LEDGER_BUILDS);
    assert_eq!(trace.tasks[0].id, format!("{MAX_LEDGER_TASKS:04}"));
    assert_eq!(trace.snapshots[0].id, format!("{MAX_LEDGER_SNAPSHOTS:04}"));
    assert_eq!(trace.builds[0].id, format!("{MAX_LEDGER_BUILDS:04}"));
}

#[test]
fn build_trace_parses_ledger_and_reports_unavailable_when_missing() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    // 显式指向不存在目录 → unavailable，不报错崩溃。
    let missing = dws_build_trace_impl(&db, &pa, Some("Z:/no/such/ledger-xyz".into())).unwrap();
    assert!(!missing.ledger_available);
    assert!(missing.ledger_reason.is_some());
    assert!(missing.builds.is_empty());

    // 构造临时台账目录。
    let root = temp_dir("ledger");
    std::fs::create_dir_all(root.join("tasks")).unwrap();
    std::fs::create_dir_all(root.join("snapshots")).unwrap();
    std::fs::create_dir_all(root.join("builds").join("b-demo-r1")).unwrap();
    std::fs::write(
            root.join("tasks").join("task-demo.json"),
            r#"{"id":"task-demo","module":"src/x","owner":"agent","status":"ready",
               "paths":["src/x/a.ts"],"snapshot":"snap-1","build":"b-demo-r1",
               "acceptance":null,"notes":"n","updatedAt":"2026-11-16T00:00:00Z",
               "checks":[{"cmd":"npx tsc","exitCode":0,"at":"2026-11-16T00:01:00Z","logPath":null}]}"#,
        )
        .unwrap();
    std::fs::write(
            root.join("snapshots").join("snap-1.json"),
            r#"{"id":"snap-1","branch":"integration","base":"aaa","commit":"bbb","tasks":["task-demo"],"note":"基线","createdAt":"2026-11-16T00:00:00Z"}"#,
        )
        .unwrap();
    std::fs::write(
            root.join("builds").join("b-demo-r1").join("build.json"),
            r#"{"id":"b-demo-r1","snapshot":"snap-1","commit":"bbb","shortCommit":"bbb","dirty":false,
               "platform":"web","config":"frontend-dist","status":"succeeded","exitCode":0,
               "startedAt":"2026-11-16T00:00:00Z","finishedAt":"2026-11-05T00:05:00Z","durationMs":30000,
               "tasks":["task-demo"],"logPath":"tmp/integration/builds/b-demo-r1/build.log",
               "artifacts":[{"name":"dist","kind":"dir","files":10,"bytes":1234,"sha256":"abc"}],
               "host":"win32-x64"}"#,
        )
        .unwrap();

    let trace = dws_build_trace_impl(&db, &pa, Some(root.to_string_lossy().to_string())).unwrap();
    assert!(trace.ledger_available);
    assert_eq!(trace.tasks.len(), 1);
    assert_eq!(trace.tasks[0].checks[0].exit_code, Some(0));
    assert_eq!(trace.snapshots.len(), 1);
    assert_eq!(trace.builds.len(), 1);
    assert_eq!(trace.builds[0].status, "succeeded");
    assert_eq!(trace.builds[0].artifacts[0].sha256.as_deref(), Some("abc"));

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn build_trace_reports_partial_acceptance_failure_without_dropping_readable_records() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);
    insert_task(&db, "task-2", "任务二", &now);
    link_workspace_task(&db, &pa, "task-2", &now);

    dev::dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-1".into(),
        "pass".into(),
        "人工通过".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    // 只有 task-2 的 created_at 列是 BLOB，row.get::<String> 会失败；
    // 这样能验证「单个任务失败不影响其他任务」，而不是整表失败。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dev_acceptance_records
                 (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                 VALUES ('bad-row', 'task', 'task-2', 'pass', '', '[]', x'00')",
            [],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let trace = dws_build_trace_impl(&db, &pa, None).unwrap();
    assert_eq!(trace.acceptance_tasks_total, 2);
    assert_eq!(trace.acceptance_tasks_covered, 1);
    assert_eq!(trace.acceptance_records.len(), 1);
    assert_eq!(trace.acceptance_records[0].summary, "人工通过");
    let error = trace.acceptance_error.clone().unwrap_or_default();
    assert!(error.contains("task-2"), "错误必须指向失败任务: {error}");
    assert!(!trace.acceptance_records_truncated);
}

#[test]
fn build_trace_single_task_acceptance_21_and_100_records_are_not_truncated() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);
    let add = |i: usize| {
        dev::dev_acceptance_record_create_impl(
            &db,
            "task".into(),
            "task-1".into(),
            "pass".into(),
            format!("验收 {i}"),
            None,
            None,
            None,
            None,
        )
        .unwrap();
    };

    for i in 0..21 {
        add(i);
    }
    let trace = dws_build_trace_impl(&db, &pa, None).unwrap();
    assert_eq!(trace.acceptance_tasks_total, 1);
    assert_eq!(trace.acceptance_tasks_covered, 1);
    assert_eq!(trace.acceptance_records.len(), 21);
    assert!(
        !trace.acceptance_records_truncated,
        "21 条未超过任何读取上限，不得误报截断"
    );

    for i in 21..100 {
        add(i);
    }
    let trace = dws_build_trace_impl(&db, &pa, None).unwrap();
    assert_eq!(trace.acceptance_records.len(), 100);
    assert!(
        !trace.acceptance_records_truncated,
        "恰好 100 条仍完整，不得误报截断"
    );
}

#[test]
fn build_trace_single_task_acceptance_101_records_marks_truncated() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);
    for i in 0..101 {
        dev::dev_acceptance_record_create_impl(
            &db,
            "task".into(),
            "task-1".into(),
            "pass".into(),
            format!("验收 {i}"),
            None,
            None,
            None,
            None,
        )
        .unwrap();
    }

    let trace = dws_build_trace_impl(&db, &pa, None).unwrap();
    assert_eq!(trace.acceptance_tasks_total, 1);
    assert_eq!(trace.acceptance_tasks_covered, 1);
    assert_eq!(trace.acceptance_records.len(), TRACE_ACCEPTANCE_CAP);
    assert!(
        trace.acceptance_records_truncated,
        "单任务超过 100 条必须在全局截断前识别并报告"
    );
    assert!(trace.acceptance_error.is_none());
}

#[test]
fn build_trace_multi_task_total_over_100_marks_truncated() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);
    insert_task(&db, "task-2", "任务二", &now);
    link_workspace_task(&db, &pa, "task-2", &now);

    for (task_id, label) in [("task-1", "A"), ("task-2", "B")] {
        for i in 0..60 {
            dev::dev_acceptance_record_create_impl(
                &db,
                "task".into(),
                task_id.into(),
                "pass".into(),
                format!("{label}-{i}"),
                None,
                None,
                None,
                None,
            )
            .unwrap();
        }
    }

    let trace = dws_build_trace_impl(&db, &pa, None).unwrap();
    assert_eq!(trace.acceptance_tasks_total, 2);
    assert_eq!(trace.acceptance_tasks_covered, 2);
    assert_eq!(trace.acceptance_records.len(), TRACE_ACCEPTANCE_CAP);
    assert!(
        trace.acceptance_records_truncated,
        "两个任务各 60 条，单任务均未溢出，但全局超过 100 必须报截断"
    );
    assert!(trace.acceptance_error.is_none());
}

#[test]
fn build_trace_caps_tasks_and_acceptance_records_with_stable_order() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    // 25 个任务、每任务 6 条验收记录：超过 20 任务上限，且读取结果超过 100 条。
    for i in 1..=25 {
        let task_id = format!("task-{i:02}");
        let title = format!("任务 {i}");
        insert_task(&db, &task_id, &title, &now);
        link_workspace_task(&db, &pa, &task_id, &now);
        for j in 0..6 {
            dev::dev_acceptance_record_create_impl(
                &db,
                "task".into(),
                task_id.clone(),
                "pass".into(),
                format!("验收 {i}-{j}"),
                None,
                None,
                None,
                None,
            )
            .unwrap();
        }
    }

    let trace = dws_build_trace_impl(&db, &pa, None).unwrap();
    assert_eq!(
        trace.acceptance_tasks_total, 26,
        "task-1 + 25 个任务都应计入总数"
    );
    assert_eq!(trace.acceptance_tasks_covered, TRACE_TASK_CAP);
    assert_eq!(trace.acceptance_records.len(), TRACE_ACCEPTANCE_CAP);
    assert!(trace.acceptance_records_truncated);
    assert!(trace.acceptance_error.is_none());

    // 稳定顺序：同一数据集重复读取，任务覆盖与首尾记录必须一致。
    let again = dws_build_trace_impl(&db, &pa, None).unwrap();
    assert_eq!(
        again.acceptance_tasks_covered,
        trace.acceptance_tasks_covered
    );
    let first_ids: Vec<_> = trace
        .acceptance_records
        .iter()
        .map(|r| r.id.clone())
        .collect();
    let second_ids: Vec<_> = again
        .acceptance_records
        .iter()
        .map(|r| r.id.clone())
        .collect();
    assert_eq!(
        first_ids, second_ids,
        "验收记录排序必须稳定（created_at + id）"
    );
}

#[test]
fn git_risk_probe_reads_real_repo_files_flags_public_touch_and_degrades_non_repo() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    // 真实 Git 仓库夹具：init + 初始提交。
    let repo = temp_dir("repo");
    git_in(&repo, &["init", "-q"]);
    std::fs::write(repo.join("README.md"), "init\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "-m", "init"]);
    // 改动：一个公共文件（未跟踪）+ 一个普通文件（修改）。
    std::fs::create_dir_all(repo.join("src").join("lib")).unwrap();
    std::fs::write(
        repo.join("src").join("lib").join("bridge.ts"),
        "// touched\n",
    )
    .unwrap();
    std::fs::write(repo.join("README.md"), "modified\n").unwrap();

    // dev_projects 指向真实仓库目录。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dev_projects SET root_path = ?1 WHERE id = 'dev-1'",
            [repo.to_string_lossy().to_string()],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    dws_task_link_save_impl(
        &db,
        &pa,
        Some("task-1".into()),
        Some("dev-1".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();

    let risk = dws_git_risk_probe_impl(&db, &pa, None).unwrap();
    assert_eq!(risk.repos.len(), 1);
    let repo_risk = &risk.repos[0];
    assert!(repo_risk.exists);
    assert_eq!(repo_risk.git.status, DevGitStatus::Ok);
    assert!(repo_risk.git.branch.is_some());
    assert!(repo_risk.changed_files_known);
    assert!(repo_risk.changed_files.len() >= 2);
    let codes: Vec<&str> = repo_risk.risks.iter().map(|r| r.code.as_str()).collect();
    assert!(
        codes.contains(&"public_file_touch"),
        "公共文件改动必须被标记: {codes:?}"
    );
    assert!(risk.persisted, "active 项目应落瞬时快照");

    // 非 Git 目录：降级 not_a_repo，不崩溃。
    let plain = temp_dir("plain");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dev_projects SET root_path = ?1 WHERE id = 'dev-1'",
            [plain.to_string_lossy().to_string()],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let degraded = dws_git_risk_probe_impl(&db, &pa, None).unwrap();
    assert_eq!(degraded.repos[0].git.status, DevGitStatus::NotARepo);
    assert!(!degraded.repos[0].changed_files_known);
    assert!(degraded.repos[0]
        .risks
        .iter()
        .any(|r| r.code == "not_a_repo"));

    let _ = std::fs::remove_dir_all(&repo);
    let _ = std::fs::remove_dir_all(&plain);
}
