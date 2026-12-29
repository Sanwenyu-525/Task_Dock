//! 开发工作空间测试分片 02/03。

use super::*;

#[test]
fn probe_overlap_detects_two_tasks_touching_same_file() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    let repo = temp_dir("overlap");
    git_in(&repo, &["init", "-q"]);
    std::fs::write(repo.join("shared.ts"), "v1\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "-m", "init"]);
    std::fs::write(repo.join("shared.ts"), "v2\n").unwrap();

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

    // 台账里另一个任务声明写 shared.ts → 重叠风险。
    let ledger = temp_dir("ledger-overlap");
    std::fs::create_dir_all(ledger.join("tasks")).unwrap();
    std::fs::write(
        ledger.join("tasks").join("other.json"),
        r#"{"id":"task-other","module":"x","owner":"a","status":"developing",
               "paths":["shared.ts"],"updatedAt":"2026-11-16T00:00:00Z","checks":[]}"#,
    )
    .unwrap();

    let risk =
        dws_git_risk_probe_impl(&db, &pa, Some(ledger.to_string_lossy().to_string())).unwrap();
    let codes: Vec<&str> = risk.repos[0]
        .risks
        .iter()
        .map(|r| r.code.as_str())
        .collect();
    assert!(
        codes.contains(&"task_path_overlap"),
        "跨任务同文件必须报重叠: {codes:?}"
    );

    let _ = std::fs::remove_dir_all(&repo);
    let _ = std::fs::remove_dir_all(&ledger);
}

#[test]
fn probe_flags_detached_head_and_linked_worktree() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    let repo = temp_dir("detached");
    git_in(&repo, &["init", "-q"]);
    std::fs::write(repo.join("a.txt"), "v1\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "-m", "c1"]);
    std::fs::write(repo.join("a.txt"), "v2\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "-m", "c2"]);
    // detached 到前一个提交。
    git_in(&repo, &["checkout", "-q", "--detach", "HEAD~1"]);

    let linked = temp_dir("linked");
    let linked_path = linked.to_string_lossy().into_owned();
    git_in(
        &repo,
        &[
            "worktree",
            "add",
            "-q",
            linked_path.as_str(),
            "-b",
            "feature",
        ],
    );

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

    let main_risk = dws_git_risk_probe_impl(&db, &pa, None).unwrap();
    let main = &main_risk.repos[0];
    assert!(main.git.detached, "detached HEAD 必须如实标记");
    assert!(main.git.branch.is_none());
    assert!(main.risks.iter().any(|r| r.code == "detached_head"));

    // linked worktree 视角：is_worktree=true，主仓库路径可追溯。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dev_projects SET root_path = ?1 WHERE id = 'dev-1'",
            [linked.to_string_lossy().to_string()],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let linked_risk = dws_git_risk_probe_impl(&db, &pa, None).unwrap();
    let linked_repo = &linked_risk.repos[0];
    assert!(linked_repo.git.is_worktree);
    assert!(linked_repo.git.main_repo_path.is_some());
    assert!(linked_repo
        .risks
        .iter()
        .any(|r| r.code == "linked_worktree"));

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET root_path = ?1 WHERE id = 'proj-arch'",
            [linked.to_string_lossy().as_ref()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let auto_linked = dws_git_risk_probe_impl(&db, "proj-arch", None).unwrap();
    assert_eq!(auto_linked.repos.len(), 1);
    assert!(auto_linked.repos[0].dev_project_id.is_none());
    assert!(auto_linked.repos[0].git.is_worktree);
    assert!(!auto_linked.persisted);

    let _ = std::fs::remove_dir_all(&repo);
    let _ = std::fs::remove_dir_all(&linked);
}

#[test]
fn probe_flags_unresolved_merge_conflict() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    let repo = temp_dir("conflict");
    git_in(&repo, &["init", "-q"]);
    std::fs::write(repo.join("a.txt"), "base\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "-m", "c1"]);
    git_in(&repo, &["checkout", "-q", "-b", "side"]);
    std::fs::write(repo.join("a.txt"), "side version\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "-m", "side"]);
    git_in(&repo, &["checkout", "-q", "master"]);
    std::fs::write(repo.join("a.txt"), "main version\n").unwrap();
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "-q", "-m", "main"]);
    // 合并必然冲突（退出码 1），这是预期形态，不作为失败。
    let merge = Command::new("git")
        .arg("-C")
        .arg(&repo)
        .args(["merge", "-q", "side"])
        .output()
        .expect("spawn git merge");
    assert!(!merge.status.success(), "本夹具必须产生冲突");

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
    let repo_risk = &risk.repos[0];
    let conflict = repo_risk
        .risks
        .iter()
        .find(|r| r.code == "merge_conflict")
        .expect("冲突文件必须报 merge_conflict");
    assert!(conflict.files.iter().any(|f| f == "a.txt"));
    assert!(repo_risk
        .changed_files
        .iter()
        .any(|f| f.status == "UU" && f.path == "a.txt"));

    let _ = std::fs::remove_dir_all(&repo);
}

#[test]
fn probe_degrades_missing_path_without_panic() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    let gone = std::env::temp_dir().join(format!("td-dws-gone-{}", uuid::Uuid::new_v4().simple()));
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE dev_projects SET root_path = ?1 WHERE id = 'dev-1'",
            [gone.to_string_lossy().to_string()],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    // dev-1 经手工关联进入本项目的仓库清单（种子弱引用为空），否则探测不到失效条目。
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
    let repo_risk = &risk.repos[0];
    assert!(!repo_risk.exists);
    assert_eq!(repo_risk.git.status, DevGitStatus::PathMissing);
    assert!(repo_risk.risks.iter().any(|r| r.code == "path_missing"));
}

// ── D1 修复：项目隔离 / 台账隔离 / 资源上限 / 探测快照 ──────────────

#[test]
fn probe_uses_explicit_project_root_only_without_a_formal_repository() {
    if !require_git() {
        return;
    }
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (active, archived, _, _) = seed_projects(&db, &now);
    let repo = temp_dir("configured-project-root");
    git_in(&repo, &["init", "-q"]);
    std::fs::write(repo.join("only-local.txt"), "untracked\n").unwrap();
    let sub = repo.join("unrelated-subdirectory");
    std::fs::create_dir(&sub).unwrap();
    let configure = |id: &str, path: &Path| {
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET root_path = ?1 WHERE id = ?2",
                params![path.to_string_lossy().as_ref(), id],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    };

    configure(&active, &sub);
    let nested = dws_git_risk_probe_impl(&db, &active, None).unwrap();
    assert!(
        nested.repos.is_empty(),
        "must not adopt the ancestor repository"
    );

    configure(&active, &repo);
    configure(&archived, &repo);
    let automatic = dws_git_risk_probe_impl(&db, &active, None).unwrap();
    assert_eq!(automatic.repos.len(), 1);
    let first = &automatic.repos[0];
    assert!(first.dev_project_id.is_none());
    assert_eq!(first.root_path, repo.to_string_lossy().as_ref());
    assert!(first.git.branch.is_some());
    assert!(first.changed_files_known);
    assert!(first
        .changed_files
        .iter()
        .any(|row| row.path == "only-local.txt"));

    let archived_probe = dws_git_risk_probe_impl(&db, &archived, None).unwrap();
    assert_eq!(archived_probe.repos.len(), 1);
    assert!(!archived_probe.persisted);
    db.with_read(|conn| {
        let still_unlinked = conn.query_row(
            "SELECT dev_project_id FROM workspace_projects WHERE id = ?1",
            params![active],
            |row| row.get::<_, Option<String>>(0),
        )?;
        assert!(still_unlinked.is_none());
        let links: i64 = conn.query_row(
            "SELECT COUNT(*) FROM dws_task_links WHERE project_id = ?1",
            params![active],
            |row| row.get(0),
        )?;
        assert_eq!(links, 0);
        Ok::<_, AppError>(())
    })
    .unwrap();

    // An existing formal association remains authoritative, even if its path is unavailable.
    dws_task_link_save_impl(
        &db,
        &active,
        Some("task-1".into()),
        Some("dev-1".into()),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let linked = dws_git_risk_probe_impl(&db, &active, None).unwrap();
    assert_eq!(linked.repos.len(), 1);
    assert_eq!(linked.repos[0].dev_project_id.as_deref(), Some("dev-1"));
    assert!(linked.repos[0].root_path.is_empty());
    let _ = std::fs::remove_dir_all(&repo);
}

#[test]
fn untracked_public_path_filter_does_not_mark_unrelated_ignored_or_empty_paths() {
    if !require_git() {
        return;
    }
    let root = temp_dir("hidden-public-paths");
    git_in(&root, &["init", "-q"]);
    std::fs::create_dir_all(root.join("src/lib")).unwrap();
    std::fs::create_dir_all(root.join("src/styles-ui")).unwrap();
    std::fs::write(root.join("src/lib/other.ts"), "ordinary").unwrap();
    std::fs::write(root.join(".gitignore"), "src/lib/bridge.ts\n").unwrap();
    std::fs::write(root.join("src/lib/bridge.ts"), "excluded").unwrap();
    let targets = ["src/lib/bridge.ts", "src/styles-ui"];
    let (none, cut) = git::untracked_at_paths(&root.to_string_lossy(), &targets).unwrap();
    assert!(!cut && none.is_empty());
    std::fs::write(root.join(".gitignore"), "").unwrap();
    std::fs::write(root.join("src/styles-ui/test.css"), "p{}").unwrap();
    let (mut observed, cut) = git::untracked_at_paths(&root.to_string_lossy(), &targets).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
    observed.sort();
    assert!(!cut);
    assert_eq!(observed, ["src/lib/bridge.ts", "src/styles-ui/"]);
}
