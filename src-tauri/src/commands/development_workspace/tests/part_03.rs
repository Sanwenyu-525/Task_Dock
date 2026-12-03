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
