//! 开发工作空间测试分片 03/03。

use super::*;

#[test]
fn handoff_rejects_tasks_outside_project_scope_and_keeps_weak_ref_history() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, parch, pg, _dev) = seed_projects(&db, &now);

    // 第二个开发项目 B + 任务 T2（当前只关联 A）。
    insert_project(&db, "proj-b", "开发 B", "active", &now);
    insert_task(&db, "task-2", "任务 T2", &now);
    link_workspace_task(&db, &pa, "task-2", &now);

    // T2 的既有交接包与人工验收记录（dev_workbench 按 task_id 全局存放）。
    dev::dev_handoff_save_impl(
        &db,
        Some("task-2".into()),
        "T2 交接".into(),
        "# c".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    dev::dev_acceptance_record_create_impl(
        &db,
        "task".into(),
        "task-2".into(),
        "fail".into(),
        "未通过".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();

    // A：T2 属于本项目范围 → 正常读取。
    let a = dws_task_handoff_impl(&db, &pa, "task-2").unwrap();
    assert_eq!(a.packs.len(), 1);
    assert_eq!(a.acceptance_record_count, 1);
    assert_eq!(a.task_title.as_deref(), Some("任务 T2"));

    // B：T2 未关联 B → 拒绝读取（不能只凭 tasks 表里存在就放行）。
    let err = dws_task_handoff_impl(&db, "proj-b", "task-2").unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");
    // B 读 A 独有的 task-1 同样拒绝，不因为「任务存在」而越权。
    let err = dws_task_handoff_impl(&db, "proj-b", "task-1").unwrap_err();
    assert_eq!(err.code(), "NOT_FOUND");

    // 明确的共享任务策略：B 显式关联 T2 后才允许读取同一份历史。
    dws_task_link_save_impl(
        &db,
        "proj-b",
        Some("task-2".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let b = dws_task_handoff_impl(&db, "proj-b", "task-2").unwrap();
    assert_eq!(b.packs.len(), 1);
    assert_eq!(b.acceptance_record_count, 1);

    // 归档项目：既有关联仍可只读（历史不因归档丢失），写入仍被拒绝。
    link_workspace_task(&db, &parch, "task-1", &now);
    let arch = dws_task_handoff_impl(&db, &parch, "task-1").unwrap();
    assert_eq!(arch.task_id, "task-1");
    let err = dws_task_link_save_impl(
        &db,
        &parch,
        Some("task-1".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");

    // 任务实体已删除（弱引用）但关联仍在：保留历史，不报错也不丢记录。
    // `dws_task_links.task_id` 是弱引用（无外键），正是为「任务实体消失后仍留痕」设计；
    // `workspace_task_links.task_id` 有外键，不能用来表达这种历史。
    dws_task_link_save_impl(
        &db,
        &pa,
        Some("task-ghost".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let ghost = dws_task_handoff_impl(&db, &pa, "task-ghost").unwrap();
    assert_eq!(ghost.task_id, "task-ghost");
    assert!(ghost.task_title.is_none());
    assert!(ghost.packs.is_empty());

    // 非 development 项目仍然拒绝。
    let err = dws_task_handoff_impl(&db, &pg, "task-1").unwrap_err();
    assert_eq!(err.code(), "VALIDATION_ERROR");
}

#[test]
fn ledger_isolation_between_two_development_projects() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let root_a = temp_dir("iso-a");
    let root_b = temp_dir("iso-b");
    insert_project(&db, "proj-a", "项目 A", "active", &now);
    insert_project(&db, "proj-b", "项目 B", "active", &now);
    insert_dev_project(&db, "dev-a", "仓库 A", &root_a.to_string_lossy(), &now);
    insert_dev_project(&db, "dev-b", "仓库 B", &root_b.to_string_lossy(), &now);
    insert_task(&db, "task-a", "任务 A", &now);
    insert_task(&db, "task-b", "任务 B", &now);
    dws_task_link_save_impl(
        &db,
        "proj-a",
        Some("task-a".into()),
        Some("dev-a".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    dws_task_link_save_impl(
        &db,
        "proj-b",
        Some("task-b".into()),
        Some("dev-b".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();

    // 仓库里还没有台账：如实不可用，且不因为别的项目有台账就拿来充数。
    let before = dws_build_trace_impl(&db, "proj-a", None).unwrap();
    assert!(!before.ledger_available);
    assert_eq!(before.sources.len(), 1);
    assert!(!before.sources[0].available);
    assert!(before.tasks.is_empty() && before.builds.is_empty());
    let reason = before.ledger_reason.clone().unwrap_or_default();
    assert!(reason.contains("tmp/integration"), "{reason}");

    // 两个仓库各自的项目级台账。
    write_ledger(&root_a, "task-a", "bld-a", &["src/a.ts"]);
    write_ledger(&root_b, "task-b", "bld-b", &["shared.ts"]);

    let a = dws_build_trace_impl(&db, "proj-a", None).unwrap();
    assert!(a.ledger_available);
    assert_eq!(a.sources.len(), 1);
    assert_eq!(a.sources[0].name, "仓库 A");
    assert_eq!(a.sources[0].dev_project_id.as_deref(), Some("dev-a"));
    let dir = a.sources[0].ledger_dir.clone().unwrap_or_default();
    assert!(
        Path::new(&dir).ends_with(Path::new("tmp").join("integration")),
        "台账必须来自该仓库自己的 tmp/integration: {dir}"
    );
    assert_eq!(a.tasks.len(), 1);
    assert_eq!(a.tasks[0].id, "task-a");
    assert_eq!(a.tasks[0].repo_name, "仓库 A");
    assert_eq!(a.tasks[0].repo_root, root_a.to_string_lossy());
    assert_eq!(a.builds.len(), 1);
    assert_eq!(a.builds[0].id, "bld-a");
    assert_eq!(a.builds[0].repo_name, "仓库 A");
    // 严格不掺入另一个项目的数据。
    assert!(a.tasks.iter().all(|t| t.id != "task-b"));
    assert!(a.builds.iter().all(|b| b.id != "bld-b"));
    assert!(!a.tasks.iter().any(|t| t.repo_name == "仓库 B"));

    let b = dws_build_trace_impl(&db, "proj-b", None).unwrap();
    assert!(b.ledger_available);
    assert_eq!(b.tasks.len(), 1);
    assert_eq!(b.tasks[0].id, "task-b");
    assert_eq!(b.tasks[0].repo_name, "仓库 B");
    assert_eq!(b.builds.len(), 1);
    assert_eq!(b.builds[0].id, "bld-b");
    assert!(b.tasks.iter().all(|t| t.id != "task-a"));
    assert!(b.builds.iter().all(|x| x.id != "bld-a"));

    // 显式目录无效：如实不可用，绝不回退去读仓库（更不会读另一个项目）的台账。
    let bad = dws_build_trace_impl(&db, "proj-a", Some("Z:/no/such/ledger-d1".into())).unwrap();
    assert!(!bad.ledger_available);
    assert!(bad.tasks.is_empty() && bad.builds.is_empty());
    assert!(bad.sources.is_empty());
    assert!(bad
        .ledger_reason
        .clone()
        .unwrap_or_default()
        .contains("不存在"));

    let _ = std::fs::remove_dir_all(&root_a);
    let _ = std::fs::remove_dir_all(&root_b);
}

#[test]
fn ledger_enforces_size_count_and_type_limits() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    insert_project(&db, "proj-lim", "限额项目", "active", &now);
    insert_dev_project(&db, "dev-lim", "限额仓库", "", &now);
    dws_task_link_save_impl(
        &db,
        "proj-lim",
        None,
        Some("dev-lim".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let ok_task = serde_json::json!({
        "id": "task-ok", "module": "m", "owner": "o", "status": "ready",
        "paths": ["a.ts"], "updatedAt": "2026-11-16T00:00:00Z", "checks": []
    });

    // 1) 非普通文件（目录伪装成 .json）被类型检查拒绝。
    let typed = temp_dir("limit-type");
    std::fs::create_dir_all(typed.join("tasks").join("dir.json")).unwrap();
    std::fs::write(
        typed.join("tasks").join("ok.json"),
        serde_json::to_vec(&ok_task).unwrap(),
    )
    .unwrap();
    let t =
        dws_build_trace_impl(&db, "proj-lim", Some(typed.to_string_lossy().to_string())).unwrap();
    assert_eq!(t.tasks.len(), 1);
    assert!(t.sources[0]
        .reason
        .clone()
        .unwrap_or_default()
        .contains("不是普通文件"));

    // 2) 损坏 JSON 跳过并如实说明，不当作空数据。
    let broken = temp_dir("limit-broken");
    std::fs::create_dir_all(broken.join("tasks")).unwrap();
    std::fs::write(broken.join("tasks").join("broken.json"), b"{not-json").unwrap();
    std::fs::write(
        broken.join("tasks").join("ok.json"),
        serde_json::to_vec(&ok_task).unwrap(),
    )
    .unwrap();
    let t =
        dws_build_trace_impl(&db, "proj-lim", Some(broken.to_string_lossy().to_string())).unwrap();
    assert_eq!(t.tasks.len(), 1);
    assert!(t.sources[0]
        .reason
        .clone()
        .unwrap_or_default()
        .contains("JSON 无法解析"));

    // 3) 单文件超过 512 KiB 上限：跳过，不读进内存解析。
    let big = temp_dir("limit-big");
    std::fs::create_dir_all(big.join("tasks")).unwrap();
    let pad = "x".repeat(MAX_LEDGER_JSON_BYTES as usize + 1024);
    std::fs::write(
        big.join("tasks").join("big.json"),
        format!("{{\"id\":\"big\",\"pad\":\"{pad}\"}}").as_bytes(),
    )
    .unwrap();
    std::fs::write(
        big.join("tasks").join("ok.json"),
        serde_json::to_vec(&ok_task).unwrap(),
    )
    .unwrap();
    let t = dws_build_trace_impl(&db, "proj-lim", Some(big.to_string_lossy().to_string())).unwrap();
    assert_eq!(t.tasks.len(), 1);
    assert!(t.sources[0]
        .reason
        .clone()
        .unwrap_or_default()
        .contains("单文件超过"));

    // 4) 记录数上限：205 个合法任务 → 只保留 200，并标记 truncated。
    let many = temp_dir("limit-count");
    std::fs::create_dir_all(many.join("tasks")).unwrap();
    for i in 0..205 {
        let v = serde_json::json!({
            "id": format!("t-{i:03}"),
            "updatedAt": format!("2026-11-{:02}T00:00:00Z", (i % 28) + 1),
            "paths": ["a.ts"],
            "checks": []
        });
        std::fs::write(
            many.join("tasks").join(format!("t-{i:03}.json")),
            serde_json::to_vec(&v).unwrap(),
        )
        .unwrap();
    }
    let t =
        dws_build_trace_impl(&db, "proj-lim", Some(many.to_string_lossy().to_string())).unwrap();
    assert_eq!(t.tasks.len(), MAX_LEDGER_TASKS);
    assert!(t.sources[0].truncated);
    assert!(t.sources[0]
        .reason
        .clone()
        .unwrap_or_default()
        .contains("截断"));

    for d in [typed, broken, big, many] {
        let _ = std::fs::remove_dir_all(&d);
    }
}

#[test]
fn probe_snapshots_are_readable_bounded_and_marked_transient() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let root = temp_dir("probe-plain");
    insert_project(&db, "proj-p", "探针项目", "active", &now);
    insert_dev_project(&db, "dev-p", "探针仓库", &root.to_string_lossy(), &now);
    insert_task(&db, "task-p", "任务 P", &now);
    dws_task_link_save_impl(
        &db,
        "proj-p",
        Some("task-p".into()),
        Some("dev-p".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();

    // 非 Git 目录也能探测并落瞬时快照（不依赖 git 是否安装）。
    let first = dws_git_risk_probe_impl(&db, "proj-p", None).unwrap();
    assert!(first.persisted);
    assert_eq!(first.repos.len(), 1);
    assert_eq!(first.history.len(), 1);
    assert_eq!(first.history[0].repo_count, 1);
    assert_eq!(first.history[0].git_status, "not_a_repo");
    assert!(first.repos[0].risks.iter().any(|r| r.code == "not_a_repo"));

    // 旧格式（changed_files_json 是裸数组）读取时按「仓库数未知」处理，不 panic。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dws_workspace_probes
                 (id, project_id, probed_at, git_status, branch, detached, head_sha, dirty_count,
                  is_worktree, main_repo_path, changed_files_json, risks_json)
                 VALUES ('legacy-1', 'proj-p', '2026-01-01T00:00:00Z', 'ok', 'main', 0, NULL, 0,
                  0, NULL, '[{\"path\":\"a.ts\",\"status\":\"M\",\"group\":\"src\"}]', '[]')",
            [],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let with_legacy = dws_git_risk_probe_impl(&db, "proj-p", None).unwrap();
    let legacy = with_legacy
        .history
        .iter()
        .find(|h| h.id == "legacy-1")
        .expect("旧格式快照必须可读");
    assert_eq!(legacy.repo_count, 0, "旧格式没有仓库归属 → 仓库数未知");

    // 历史读取有上限（最多 5 条），不一次倒出全部行。
    for _ in 0..6 {
        let _ = dws_git_risk_probe_impl(&db, "proj-p", None).unwrap();
    }
    let capped = dws_git_risk_probe_impl(&db, "proj-p", None).unwrap();
    assert_eq!(capped.history.len(), PROBE_HISTORY_LIMIT as usize);

    // 归档项目：只当次返回，不写探测快照表。
    insert_project(&db, "proj-par", "归档探针", "archived", &now);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dws_task_links
                 (id, project_id, dev_project_id, task_id, handoff_pack_id, build_id,
                  acceptance_record_id, note, created_at, updated_at)
                 VALUES ('dl-arch', 'proj-par', 'dev-p', '', '', '', '', '', ?1, ?1)",
            [&now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let arch = dws_git_risk_probe_impl(&db, "proj-par", None).unwrap();
    assert!(!arch.persisted, "归档项目不得写入探测快照");
    assert!(arch.history.is_empty());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn probe_snapshot_limit_includes_current_write_and_failed_writes_preserve_history() {
    let db = Db::open_in_memory().unwrap();
    let project = "bounded";
    insert_project(&db, project, "bounded", "active", &now_iso());
    for _ in 0..PROBE_SNAPSHOT_KEEP + 3 {
        assert!(
            dws_git_risk_probe_impl(&db, project, None)
                .unwrap()
                .persisted
        );
    }
    let ids = || {
        db.with_read(|conn| {
            let mut stmt = conn
                .prepare("SELECT id FROM dws_workspace_probes WHERE project_id=?1 ORDER BY id")?;
            let mapped = stmt.query_map([project], |r| r.get::<_, String>(0))?;
            Ok(mapped.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .unwrap()
    };
    let before = ids();
    assert_eq!(before.len(), PROBE_SNAPSHOT_KEEP as usize);
    for timing in ["INSERT", "DELETE"] {
        db.with_conn(|conn| {
            conn.execute_batch(&format!(
                "CREATE TRIGGER fault BEFORE {timing} ON dws_workspace_probes BEGIN SELECT RAISE(ABORT,'fixture'); END;"
            ))?;
            Ok(())
        }).unwrap();
        let result = dws_git_risk_probe_impl(&db, project, None).unwrap();
        assert!(!result.persisted, "write failure must not report success");
        assert_eq!(
            ids(),
            before,
            "{timing} failure must preserve all existing snapshots"
        );
        db.with_conn(|conn| {
            conn.execute_batch("DROP TRIGGER fault")?;
            Ok(())
        })
        .unwrap();
    }
}

#[test]
fn git_risk_overlap_only_uses_own_repo_ledger() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let root_a = temp_dir("risk-a");
    let root_b = temp_dir("risk-b");
    insert_project(&db, "proj-a", "项目 A", "active", &now);
    insert_project(&db, "proj-b", "项目 B", "active", &now);
    insert_dev_project(&db, "dev-a", "仓库 A", &root_a.to_string_lossy(), &now);
    insert_dev_project(&db, "dev-b", "仓库 B", &root_b.to_string_lossy(), &now);
    insert_task(&db, "task-a", "任务 A", &now);
    insert_task(&db, "task-b", "任务 B", &now);
    dws_task_link_save_impl(
        &db,
        "proj-a",
        Some("task-a".into()),
        Some("dev-a".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    dws_task_link_save_impl(
        &db,
        "proj-b",
        Some("task-b".into()),
        Some("dev-b".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();

    // A 仓库有真实改动 shared.ts；B 仓库的台账声明了 shared.ts。
    git_in(&root_a, &["init", "-q"]);
    std::fs::write(root_a.join("shared.ts"), "v1\n").unwrap();
    git_in(&root_a, &["add", "."]);
    git_in(&root_a, &["commit", "-q", "-m", "init"]);
    std::fs::write(root_a.join("shared.ts"), "v2\n").unwrap();
    write_ledger(&root_a, "task-a", "bld-a", &["src/keep.ts"]);
    write_ledger(&root_b, "task-b", "bld-b", &["shared.ts"]);

    let probe_a = dws_git_risk_probe_impl(&db, "proj-a", None).unwrap();
    let repo_a = &probe_a.repos[0];
    assert!(repo_a.changed_files_known, "改动清单必须真的读到");
    assert!(repo_a.changed_files.iter().any(|f| f.path == "shared.ts"));
    let codes: Vec<&str> = repo_a.risks.iter().map(|r| r.code.as_str()).collect();
    assert!(
        !codes.contains(&"task_path_overlap"),
        "另一个仓库的台账不得参与本项目的重叠判定: {codes:?}"
    );

    // 只有把声明写进 A 仓库自己的台账，才应判定重叠。
    write_ledger(&root_a, "task-a", "bld-a", &["shared.ts"]);
    let probe_a2 = dws_git_risk_probe_impl(&db, "proj-a", None).unwrap();
    let overlap = probe_a2.repos[0]
        .risks
        .iter()
        .find(|r| r.code == "task_path_overlap")
        .expect("本仓库台账声明同文件时必须有重叠风险");
    assert!(overlap.files.iter().any(|f| f == "shared.ts"));
    assert!(overlap.message.contains("task-a"));
    assert!(!overlap.message.contains("task-b"));

    let _ = std::fs::remove_dir_all(&root_a);
    let _ = std::fs::remove_dir_all(&root_b);
}

#[test]
fn build_trace_keeps_the_newest_tasks_and_snapshots_across_repositories() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    insert_project(&db, "aggregate", "Aggregate", "active", &now);
    let roots = [temp_dir("aggregate-a"), temp_dir("aggregate-b")];
    for (idx, root) in roots.iter().enumerate() {
        let repo_id = format!("repo-{idx}");
        insert_dev_project(&db, &repo_id, &repo_id, &root.to_string_lossy(), &now);
        dws_task_link_save_impl(
            &db,
            "aggregate",
            None,
            Some(repo_id),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        for (category, time_key, cap) in [
            ("tasks", "updatedAt", MAX_LEDGER_TASKS),
            ("snapshots", "createdAt", MAX_LEDGER_SNAPSHOTS),
        ] {
            let dir = root.join("tmp").join("integration").join(category);
            std::fs::create_dir_all(&dir).unwrap();
            // Interleave time stamps across both repositories so that neither
            // enumeration order can accidentally pass the global-order check.
            for n in (idx..=cap).step_by(2) {
                let id = format!("{n:04}");
                let time = format!(
                    "2026-12-25T{:02}:{:02}:{:02}Z",
                    n / 3600,
                    (n / 60) % 60,
                    n % 60
                );
                let mut record = serde_json::json!({"id": id});
                record[time_key] = serde_json::Value::String(time);
                std::fs::write(
                    dir.join(format!("{id}.json")),
                    serde_json::to_vec(&record).unwrap(),
                )
                .unwrap();
            }
        }
    }
    let trace = dws_build_trace_impl(&db, "aggregate", None).unwrap();
    for root in &roots {
        std::fs::remove_dir_all(root).unwrap();
    }
    assert_eq!(trace.sources.len(), 2);
    assert!(trace.sources.iter().all(|s| s.available && !s.truncated));
    assert!(trace
        .ledger_reason
        .as_deref()
        .is_some_and(|s| s.contains("超过上限")));
    for (actual, cap) in [
        (
            trace.tasks.iter().map(|r| &r.id).collect::<Vec<_>>(),
            MAX_LEDGER_TASKS,
        ),
        (
            trace.snapshots.iter().map(|r| &r.id).collect::<Vec<_>>(),
            MAX_LEDGER_SNAPSHOTS,
        ),
    ] {
        let expected: Vec<_> = (1..=cap).rev().map(|n| format!("{n:04}")).collect();
        assert_eq!(actual, expected.iter().collect::<Vec<_>>());
    }
}

#[test]
fn ledger_directory_read_failures_are_not_reported_as_complete_empty_data() {
    let db = Db::open_in_memory().unwrap();
    insert_project(&db, "ledger-errors", "Ledger", "active", &now_iso());
    let root = temp_dir("ledger-dir-error");
    std::fs::create_dir_all(root.join("snapshots")).unwrap();
    std::fs::write(root.join("snapshots").join("ok.json"), b"{\"id\":\"ok\"}").unwrap();
    let read = || {
        dws_build_trace_impl(
            &db,
            "ledger-errors",
            Some(root.to_string_lossy().to_string()),
        )
        .unwrap()
    };
    let absent = read();
    assert!(absent.ledger_available);
    assert_eq!(absent.snapshots.len(), 1);
    assert!(
        absent.sources[0].reason.is_none(),
        "missing optional categories are legitimate"
    );
    // A path with the expected category name exists, but it cannot be read as a directory.
    std::fs::write(root.join("tasks"), "not a directory").unwrap();
    let malformed = read();
    assert_eq!(malformed.snapshots.len(), 1, "preserve readable categories");
    assert!(malformed.tasks.is_empty());
    let reason = malformed.sources[0].reason.as_deref().unwrap();
    assert!(
        reason.contains("目录枚举失败") && reason.contains("tasks"),
        "{reason}"
    );
    assert!(
        !malformed.sources[0].truncated,
        "read failure differs from entry limit"
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn ledger_scan_budget_counts_every_directory_entry_before_extension_filtering() {
    let db = Db::open_in_memory().unwrap();
    insert_project(&db, "ledger-limit", "Ledger", "active", &now_iso());
    let root = temp_dir("ledger-unrelated");
    let tasks = root.join("tasks");
    let builds = root.join("builds");
    for category in [&tasks, &builds] {
        std::fs::create_dir_all(category).unwrap();
        for i in 0..MAX_LEDGER_DIR_ENTRIES {
            std::fs::write(category.join(format!("unrelated-{i:04}.txt")), b"").unwrap();
        }
    }
    let read = || {
        dws_build_trace_impl(
            &db,
            "ledger-limit",
            Some(root.to_string_lossy().to_string()),
        )
        .unwrap()
    };
    let within = read();
    assert!(!within.sources[0].truncated);
    assert!(within.sources[0].reason.is_none());
    std::fs::write(tasks.join("extra.txt"), b"").unwrap();
    let task_cut = read();
    assert!(
        task_cut.sources[0].truncated
            && task_cut.sources[0]
                .reason
                .as_deref()
                .unwrap()
                .contains("截断")
    );
    std::fs::remove_file(tasks.join("extra.txt")).unwrap();
    std::fs::write(builds.join("extra.txt"), b"").unwrap();
    let build_cut = read();
    assert!(
        build_cut.sources[0].truncated
            && build_cut.sources[0]
                .reason
                .as_deref()
                .unwrap()
                .contains("截断")
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn linked_dotted_build_record_roundtrips_through_trace_and_details() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let root = temp_dir("dotted-build");
    let repo = root.to_string_lossy().to_string();
    insert_project(&db, "dotted-project", "Dotted build", "active", &now);
    insert_dev_project(&db, "dotted-repo", "Repo", &repo, &now);
    insert_task(&db, "dotted-task", "Task", &now);
    for build_id in ["build-01_test", "v1.2.3"] {
        write_ledger(&root, "dotted-task", build_id, &["src/x"]);
        let link = dws_task_link_save_impl(
            &db,
            "dotted-project",
            Some("dotted-task".into()),
            Some("dotted-repo".into()),
            None,
            Some(build_id.into()),
            None,
            None,
        )
        .unwrap();
        assert_eq!(link.build_id, build_id);
        let trace = dws_build_trace_impl(&db, "dotted-project", None).unwrap();
        let build = trace.builds.iter().find(|b| b.id == build_id).unwrap();
        let digest = build.ledger_digest.as_deref().unwrap();
        let detail = serde_json::to_value(
            dws_build_commit_impl(&db, "dotted-project", "dotted-repo", build_id, digest).unwrap(),
        )
        .unwrap();
        assert_eq!(detail["buildId"], build_id);
        let mut budget = MAX_LEDGER_JSON_BYTES;
        let record =
            serde_json::to_value(read_linked_build_record(&repo, build_id, &mut budget).unwrap())
                .unwrap();
        assert_eq!(record["status"], "succeeded");
        assert_eq!(record["exitCode"], 0);
    }
}

#[test]
fn new_build_associations_require_readable_id_without_losing_weak_history() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (project, _, _, dev) = seed_projects(&db, &now);
    let save = |build_id: Option<String>, note: Option<String>| {
        dws_task_link_save_impl(
            &db,
            &project,
            Some("task-1".into()),
            Some(dev.clone()),
            None,
            build_id,
            None,
            note,
        )
    };
    for bad in [".", "..", "build.", "build with spaces", "目录"] {
        let err = save(Some(bad.into()), None).unwrap_err();
        assert_eq!(err.code(), "VALIDATION_ERROR", "{bad}");
    }
    assert_eq!(
        save(Some("x".repeat(129)), None).unwrap_err().code(),
        "VALIDATION_ERROR"
    );
    let boundary = "a".repeat(128);
    assert!(valid_linked_build_id(&boundary));
    assert_eq!(
        save(Some(boundary.clone()), None).unwrap().build_id,
        boundary
    );
    // A legitimate missing build remains a weak reference; leaving it blank is also
    // supported for ordinary task-only associations.
    assert_eq!(
        save(Some("not-yet-in-ledger.1".into()), None)
            .unwrap()
            .build_id,
        "not-yet-in-ledger.1"
    );
    assert!(save(None, None).unwrap().build_id.is_empty());
    // Pre-migration history is not rewritten or removed by a new input rule.
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dws_task_links
             (id, project_id, dev_project_id, task_id, build_id, created_at, updated_at)
             VALUES ('legacy-build', ?1, ?2, 'task-1', 'legacy.', ?3, ?3)",
            params![project, dev, now],
        )?;
        Ok(())
    })
    .unwrap();
    let updated = save(Some("legacy.".into()), Some("keep old evidence".into())).unwrap();
    assert_eq!(updated.id, "legacy-build");
    let persisted = dws_task_link_list_impl(&db, &project, None).unwrap();
    assert_eq!(persisted.len(), 4);
    assert!(persisted.iter().any(|row| row.id == "legacy-build"
        && row.build_id == "legacy."
        && row.note == "keep old evidence"));
}

#[test]
fn git_risk_explicit_ledger_is_bound_to_one_repository_in_multi_repo_project() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let a = temp_dir("explicit-a");
    let b = temp_dir("explicit-b");
    insert_project(&db, "multi-explicit", "Multi", "active", &now);
    for (root, repo_id, task, declared) in [
        (&a, "repo-a", "default-a", "shared.ts"),
        (&b, "repo-b", "default-b", "own.ts"),
    ] {
        insert_dev_project(&db, repo_id, repo_id, &root.to_string_lossy(), &now);
        dws_task_link_save_impl(
            &db,
            "multi-explicit",
            None,
            Some(repo_id.into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        git_in(root, &["init", "-q"]);
        std::fs::write(root.join("shared.ts"), "A changed").unwrap();
        std::fs::write(root.join("own.ts"), "B changed").unwrap();
        write_ledger(root, task, &format!("build-{repo_id}"), &[declared]);
    }
    let explicit = a.join("manual-ledger");
    std::fs::create_dir_all(explicit.join("tasks")).unwrap();
    std::fs::write(
        explicit.join("tasks").join("override-a.json"),
        r#"{"id":"override-a","paths":["shared.ts"],"updatedAt":"2026-12-26T00:00:00Z"}"#,
    )
    .unwrap();
    let result = dws_git_risk_probe_impl(
        &db,
        "multi-explicit",
        Some(explicit.to_string_lossy().into_owned()),
    )
    .unwrap();
    let a_risk = result
        .repos
        .iter()
        .find(|r| r.dev_project_id.as_deref() == Some("repo-a"))
        .unwrap();
    let b_risk = result
        .repos
        .iter()
        .find(|r| r.dev_project_id.as_deref() == Some("repo-b"))
        .unwrap();
    let overlap = |r: &DwsRepoRisk| {
        assert!(r.changed_files_known);
        r.risks
            .iter()
            .find(|f| f.code == "task_path_overlap")
            .unwrap()
            .message
            .clone()
    };
    let first = overlap(a_risk);
    let second = overlap(b_risk);
    assert!(first.contains("override-a") && !first.contains("default-a"));
    assert!(second.contains("default-b") && !second.contains("override-a"));
    assert!(!result
        .risks
        .iter()
        .any(|f| f.code == "ledger_scope_unverified"));
}

#[test]
fn git_risk_invalid_or_ambiguous_explicit_ledger_is_visible_without_false_overlap() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let a = temp_dir("invalid-explicit-a");
    let b = temp_dir("invalid-explicit-b");
    let external = temp_dir("ambiguous-ledger");
    // An existing explicit ledger outside project repositories remains supported only
    // for an unambiguous single registered repository.
    std::fs::create_dir_all(external.join("tasks")).unwrap();
    std::fs::write(
        external.join("tasks").join("manual.json"),
        r#"{"id":"manual","paths":["shared.ts"],"updatedAt":"2026-12-26T00:00:00Z"}"#,
    )
    .unwrap();
    insert_project(&db, "ledger-scope", "Multi", "active", &now);
    for (root, repo_id) in [(&a, "scope-a"), (&b, "scope-b")] {
        insert_dev_project(&db, repo_id, repo_id, &root.to_string_lossy(), &now);
        git_in(root, &["init", "-q"]);
        std::fs::write(root.join("shared.ts"), "changed").unwrap();
        write_ledger(
            root,
            &format!("task-{repo_id}"),
            &format!("build-{repo_id}"),
            &["shared.ts"],
        );
    }
    let link = |repo_id: &str| {
        dws_task_link_save_impl(
            &db,
            "ledger-scope",
            None,
            Some(repo_id.into()),
            None,
            None,
            None,
            None,
        )
        .unwrap()
    };
    link("scope-a");
    let single = dws_git_risk_probe_impl(
        &db,
        "ledger-scope",
        Some(external.to_string_lossy().into_owned()),
    )
    .unwrap();
    assert!(single.repos[0]
        .risks
        .iter()
        .any(|f| f.code == "task_path_overlap" && f.message.contains("manual")));
    let invalid = dws_git_risk_probe_impl(
        &db,
        "ledger-scope",
        Some(a.join("missing").to_string_lossy().into_owned()),
    )
    .unwrap();
    // Failure must not fall back to A's default ledger and misreport it as selected.
    let incomplete = |result: &DwsGitRisk| {
        assert!(!result.risks.iter().any(|f| f.code == "task_path_overlap"));
        for repo in &result.repos {
            assert!(repo.changed_files_known);
            let warning = repo
                .risks
                .iter()
                .find(|f| f.code == "ledger_scope_unverified")
                .unwrap();
            assert_eq!(warning.severity, "unknown");
            assert!(warning.message.contains("不能据此判断没有重叠"));
        }
    };
    incomplete(&invalid);
    link("scope-b");
    let ambiguous = dws_git_risk_probe_impl(
        &db,
        "ledger-scope",
        Some(external.to_string_lossy().into_owned()),
    )
    .unwrap();
    assert_eq!(ambiguous.repos.len(), 2);
    incomplete(&ambiguous);
    // Former default API behavior is still independent and provides actual overlaps.
    let normal = dws_git_risk_probe_impl(&db, "ledger-scope", None).unwrap();
    assert!(normal
        .repos
        .iter()
        .all(|r| r.risks.iter().any(|f| f.code == "task_path_overlap")));
}

#[test]
fn git_risk_rename_from_public_path_includes_source_without_duplicate_changed_rows() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let root = temp_dir("risk-rename-source");
    let old_path = "src/lib/bridge.ts";
    let new_path = "docs/old-bridge.ts";
    insert_project(&db, "rename-project", "Rename", "active", &now);
    insert_dev_project(&db, "rename-repo", "Repo", &root.to_string_lossy(), &now);
    dws_task_link_save_impl(
        &db,
        "rename-project",
        None,
        Some("rename-repo".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    git_in(&root, &["init", "-q"]);
    git_in(&root, &["config", "status.renames", "true"]);
    std::fs::create_dir_all(root.join("src/lib")).unwrap();
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::write(root.join(old_path), "tracked bridge\n").unwrap();
    std::fs::write(root.join(".gitignore"), "tmp/\n").unwrap();
    git_in(&root, &["add", "."]);
    git_in(&root, &["commit", "-q", "-m", "fixture baseline"]);
    git_in(&root, &["mv", old_path, new_path]);
    write_ledger(&root, "owner-old", "build-old", &[old_path]);
    write_ledger(&root, "owner-new", "build-new", &[new_path]);
    let result = dws_git_risk_probe_impl(&db, "rename-project", None).unwrap();
    let repo = &result.repos[0];
    assert!(repo.changed_files_known && !repo.truncated);
    assert_eq!(repo.git.dirty_count, Some(1));
    assert_eq!(repo.changed_files.len(), 1);
    assert_eq!(repo.changed_files[0].path, new_path);
    assert_eq!(repo.changed_files[0].status, "R ");
    let public = repo
        .risks
        .iter()
        .find(|f| f.code == "public_file_touch")
        .unwrap();
    assert_eq!(public.files, vec![old_path]);
    let overlap = repo
        .risks
        .iter()
        .find(|f| f.code == "task_path_overlap")
        .unwrap();
    assert_eq!(overlap.files, vec![new_path, old_path]);
    assert!(overlap.message.contains("owner-old") && overlap.message.contains("owner-new"));
    let _ = std::fs::remove_dir_all(&root);
}
