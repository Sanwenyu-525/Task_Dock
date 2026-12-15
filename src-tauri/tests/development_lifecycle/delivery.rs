use super::*;
use serde_json::{json, Value};
use task_dock_lib::development_lifecycle::{feature_task, quality_queue};
use task_dock_lib::development_lifecycle::{quality, releases, roadmap};
use task_dock_lib::error::AppResult;

#[test]
fn feature_task_link_replay_does_not_remove_a_newer_relationship() {
    let db = setup();
    let mut action = feature_task::FeatureTaskRequest {
        workspace_project_id: "a".into(),
        feature_id: "f1".into(),
        task_id: "t2".into(),
        relation: "tests".into(),
        expected_feature_revision: 1,
        expected_task_revision: "2026-12-05".into(),
        operation_id: "add-first".into(),
        remove_link_id: None,
    };
    let first = feature_task::write(&db, &action).unwrap();
    assert_eq!(feature_task::write(&db, &action).unwrap(), first);
    action.remove_link_id = Some(first.clone());
    action.operation_id = "remove-first".into();
    assert_eq!(feature_task::write(&db, &action).unwrap(), first);
    action.remove_link_id = None;
    action.operation_id = "add-second".into();
    let second = feature_task::write(&db, &action).unwrap();
    assert_ne!(first, second);
    action.remove_link_id = Some(first);
    action.operation_id = "obsolete-remove".into();
    assert!(matches!(
        feature_task::write(&db, &action),
        Err(AppError::Conflict(_))
    ));
    action.remove_link_id = Some(second.clone());
    action.workspace_project_id = "b".into();
    assert!(feature_task::write(&db, &action).is_err());
    action.workspace_project_id = "a".into();
    assert_eq!(feature_task::write(&db, &action).unwrap(), second);
}

#[test]
fn quality_queue_filters_and_a_partial_evidence_source_preserve_scoped_results() {
    let db = setup();
    seed(&db);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE planning_features SET status='review',priority='P0' WHERE id='f1'",
            [],
        )?;
        conn.execute(
            "ALTER TABLE dev_handoff_packs RENAME TO unavailable_handoffs",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let mut filter = LifecycleRequest {
        query: Some("预览".into()),
        status_filter: Some("feature:review".into()),
        priority_filter: Some("feature:P0".into()),
        ..request()
    };
    let page = quality_queue::read(&db, &filter).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.features[0].r#ref.id, "f1");
    filter.status_filter = Some("issue:review".into());
    assert_eq!(quality_queue::read(&db, &filter).unwrap().total, 0);
    let q = quality::read(&db, "a", "f1").unwrap();
    assert_eq!(q.unavailable_sources, vec!["任务交接"]);
    assert!(q
        .evidence
        .iter()
        .any(|e| e.id == "manual-record" && e.available));
    accept(&db, review(&db)).unwrap();
    let saved = quality::read(&db, "a", "f1").unwrap();
    assert_eq!(
        saved.history[0].results[0].evidence_title.as_deref(),
        Some("人工核对两条预览标准")
    );
}

#[test]
fn quality_build_evidence_reports_exit_code_without_changing_availability() {
    struct LedgerFixture(std::path::PathBuf);
    impl Drop for LedgerFixture {
        fn drop(&mut self) {
            let relative = "tmp/integration/builds/evid-01";
            let _ = std::fs::remove_file(self.0.join(relative).join("build.json"));
            for dir in [relative, "tmp/integration/builds", "tmp/integration", "tmp"] {
                let _ = std::fs::remove_dir(self.0.join(dir));
            }
            let _ = std::fs::remove_dir(&self.0);
        }
    }

    let root = std::env::temp_dir().join(format!("taskdock-evid-01-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let fixture = LedgerFixture(root);
    let dir = fixture.0.join("tmp/integration/builds/evid-01");
    std::fs::create_dir_all(&dir).unwrap();
    let ledger = dir.join("build.json");

    let db = setup();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO dev_projects(id,name,root_path,created_at,updated_at)
             VALUES('evid-repo','隔离台账',?1,'now','now')",
            [fixture.0.to_str().unwrap()],
        )?;
        conn.execute(
            "UPDATE dws_task_links SET dev_project_id='evid-repo',build_id='evid-01'
             WHERE id='d1' AND project_id='a' AND task_id='t1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();

    for (exit_code, expected_suffix) in [
        (Some(0), "构建成功 · 退出码 0"),
        (Some(1), "构建状态与退出码不一致 · 退出码 1"),
        (None, "台账标记成功，但未记录退出码，证据不足"),
    ] {
        let mut record = json!({"id": "evid-01", "status": "succeeded"});
        if let Some(code) = exit_code {
            record["exitCode"] = json!(code);
        }
        std::fs::write(&ledger, serde_json::to_vec(&record).unwrap()).unwrap();
        let quality = quality::read(&db, "a", "f1").unwrap();
        let evidence = quality
            .evidence
            .iter()
            .find(|row| row.kind == "build" && row.id == "d1")
            .expect("real linked ledger evidence");
        assert!(evidence.available, "{exit_code:?}");
        assert_eq!(evidence.title, "evid-01");
        assert!(evidence.detail.ends_with(expected_suffix), "{}", evidence.detail);
        assert!(quality.history.is_empty(), "build evidence is not manual acceptance");
    }
}

#[test]
fn build_trace_orders_observed_repositories_before_global_build_limit() {
    use std::{fs, path::PathBuf};
    use task_dock_lib::commands::development_workspace::{
        dws_build_trace_impl, MAX_LEDGER_BUILDS,
    };

    struct TempLedgers {
        root: PathBuf,
        builds: Vec<PathBuf>,
    }
    impl TempLedgers {
        fn build(&mut self, repo: &str, id: &str, started: Option<&str>) {
            let dir = self.root.join(repo).join("tmp/integration/builds").join(id);
            fs::create_dir(&dir).unwrap();
            self.builds.push(dir.clone());
            let data = json!({"id": id, "startedAt": started, "status": "succeeded", "exitCode": 0});
            fs::write(dir.join("build.json"), serde_json::to_vec(&data).unwrap()).unwrap();
        }
    }
    impl Drop for TempLedgers {
        fn drop(&mut self) {
            for dir in &self.builds {
                let _ = fs::remove_file(dir.join("build.json"));
                let _ = fs::remove_dir(dir);
            }
            for repo in ["a-repo", "b-repo"] {
                for dir in ["tmp/integration/builds", "tmp/integration", "tmp", ""] {
                    let _ = fs::remove_dir(self.root.join(repo).join(dir));
                }
            }
            let _ = fs::remove_dir(&self.root);
        }
    }

    let root = std::env::temp_dir().join(format!("taskdock-ledger01-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let mut ledger = TempLedgers { root, builds: Vec::new() };
    let db = setup();
    db.with_transaction(|conn| {
        for (repo, link) in [("a-repo", "d1"), ("b-repo", "d2")] {
            let dir = ledger.root.join(repo);
            conn.execute(
                "INSERT INTO dev_projects(id,name,root_path,created_at,updated_at)
                 VALUES(?1,?1,?2,'now','now')",
                rusqlite::params![repo, dir.to_str().unwrap()],
            )?;
            conn.execute(
                "UPDATE dws_task_links SET dev_project_id=?1 WHERE id=?2 AND project_id='a'",
                rusqlite::params![repo, link],
            )?;
        }
        conn.execute("UPDATE workspace_projects SET dev_project_id='a-repo' WHERE id='a'", [])?;
        Ok(())
    })
    .unwrap();
    for repo in ["a-repo", "b-repo"] {
        fs::create_dir_all(ledger.root.join(repo).join("tmp/integration/builds")).unwrap();
    }
    ledger.build("a-repo", "a-tie", Some("2026-12-11T13:00:00Z"));
    ledger.build("a-repo", "older", Some("2026-12-11T14:30:00+02:00"));
    ledger.build("a-repo", "unparsed", Some("unknown"));
    ledger.build("b-repo", "newer", Some("2026-12-11T08:00:00.100-05:00"));
    ledger.build("b-repo", "b-tie", Some("2026-12-11T08:00:00-05:00"));

    let first = dws_build_trace_impl(&db, "a", None).unwrap();
    assert_eq!(first.sources.len(), 2);
    assert_eq!(first.sources[0].dev_project_id.as_deref(), Some("a-repo"));
    assert_eq!(
        first.builds.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(),
        ["newer", "a-tie", "b-tie", "older", "unparsed"]
    );

    // Both sources are under their read cap; only the combined result is over its cap.
    for index in 0..(MAX_LEDGER_BUILDS - 4) {
        let repo = if index % 2 == 0 { "a-repo" } else { "b-repo" };
        ledger.build(repo, &format!("filler-{index:03}"), Some("2026-12-10T00:00:00Z"));
    }
    let limited = dws_build_trace_impl(&db, "a", None).unwrap();
    assert!(limited.sources.iter().all(|source| source.available && !source.truncated));
    assert_eq!(limited.sources.iter().map(|source| source.build_count).sum::<usize>(), MAX_LEDGER_BUILDS + 1);
    assert_eq!(limited.builds.len(), MAX_LEDGER_BUILDS);
    assert_eq!(limited.builds[0].id, "newer");
    assert!(!limited.builds.iter().any(|row| row.id == "unparsed"));
    assert!(limited.ledger_reason.as_deref().is_some_and(|reason| reason.contains("超过上限")));
}

#[test]
fn development_risk_probe_preserves_sha256_head_on_branch_and_detached() {
    use std::{fs, path::{Path, PathBuf}, process::{Command, Output, Stdio}};
    use task_dock_lib::commands::development_workspace::dws_git_risk_probe_impl;

    struct TempRepo {
        parent: PathBuf,
        path: PathBuf,
    }
    impl Drop for TempRepo {
        fn drop(&mut self) {
            // Only remove the UUID-named directory we created under the resolved temp root.
            if fs::canonicalize(&self.path).is_ok_and(|path| {
                path == self.path && path.parent() == Some(self.parent.as_path())
                    && path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("taskdock-git-oid-"))
            }) {
                let _ = fs::remove_dir_all(&self.path);
            }
        }
    }

    fn run_git(repo: &Path, args: &[&str]) -> Output {
        let mut cmd = Command::new("git");
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().to_ascii_uppercase().starts_with("GIT_") {
                cmd.env_remove(&key);
            }
        }
        cmd.env("LC_ALL", "C")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", repo.join("no-global-config"))
            .arg("-C")
            .arg(repo)
            .args(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid"])
            .args(["-c", "core.hooksPath=.git/no-hooks", "-c", "commit.gpgSign=false"])
            .args(args)
            .stdin(Stdio::null())
            .output()
            .expect("Git executable is required for this fixture")
    }

    fn git(repo: &Path, args: &[&str]) -> String {
        let output = run_git(repo, args);
        assert!(output.status.success(), "{args:?}: {}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    let parent = fs::canonicalize(std::env::temp_dir()).unwrap();
    let path = parent.join(format!("taskdock-git-oid-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&path).unwrap();
    let fixture = TempRepo { parent, path };
    let repo = &fixture.path;
    let init_args = ["init", "--object-format=sha256", "--initial-branch=fixture", "--template="];
    let init = run_git(repo, &init_args);
    if !init.status.success() {
        let stderr = String::from_utf8_lossy(&init.stderr);
        // Inspect only the diagnostic, not the usage block which also lists these flags.
        let unsupported = stderr.lines().any(|line| {
            let line = line.to_ascii_lowercase();
            (line.contains("unknown option") && line.contains("object-format"))
                || ((line.contains("unknown hash algorithm") || line.contains("invalid object format"))
                    && line.contains("sha256"))
        });
        if unsupported {
            eprintln!("SHA-256 Git fixture not supported by installed Git: {stderr}");
            return;
        }
        panic!("isolated Git initialization failed: {stderr}");
    }
    let tree = git(repo, &["mktree"]);
    let oid = git(repo, &["commit-tree", &tree, "-m", "isolated fixture"]);
    git(repo, &["update-ref", "refs/heads/fixture", &oid]);
    assert_eq!(oid.len(), 64);
    assert!(oid.bytes().all(|byte| byte.is_ascii_hexdigit()));

    let db = setup();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET root_path=?1 WHERE id='a'",
            [repo.to_str().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();

    let branch = dws_git_risk_probe_impl(&db, "a", None).unwrap();
    assert_eq!(branch.repos.len(), 1);
    assert_eq!(branch.repos[0].git.branch.as_deref(), Some("fixture"));
    assert!(!branch.repos[0].git.detached);
    assert_eq!(branch.repos[0].git.head_sha.as_deref(), Some(oid.as_str()));

    git(repo, &["update-ref", "--no-deref", "HEAD", &oid]);
    let detached = dws_git_risk_probe_impl(&db, "a", None).unwrap();
    assert_eq!(detached.repos.len(), 1);
    assert!(detached.repos[0].git.detached);
    assert_eq!(detached.repos[0].git.branch, None);
    assert_eq!(detached.repos[0].git.head_sha.as_deref(), Some(oid.as_str()));
}

#[test]
fn explicit_build_repo_remains_bound_when_project_default_changes() {
    use std::{fs, path::PathBuf};
    use task_dock_lib::commands::development_workspace::dws_task_link_save_impl;

    struct TempBuilds(PathBuf);
    impl Drop for TempBuilds {
        fn drop(&mut self) {
            for repo in ["default-a", "explicit-b"] {
                let relative = "tmp/integration/builds/shared-id";
                let path = self.0.join(repo);
                let _ = fs::remove_file(path.join(relative).join("build.json"));
                for dir in [relative, "tmp/integration/builds", "tmp/integration", "tmp", ""] {
                    let _ = fs::remove_dir(path.join(dir));
                }
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    let path = std::env::temp_dir().join(format!("taskdock-build-ref-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&path).unwrap();
    let fixture = TempBuilds(path);
    let db = setup();
    for (repo, status, code) in [("default-a", "failed", 7), ("explicit-b", "succeeded", 0)] {
        let path = fixture.0.join(repo);
        let dir = path.join("tmp/integration/builds/shared-id");
        fs::create_dir_all(&dir).unwrap();
        let record = json!({"id": "shared-id", "status": status, "exitCode": code});
        fs::write(dir.join("build.json"), serde_json::to_vec(&record).unwrap()).unwrap();
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO dev_projects(id,name,root_path,created_at,updated_at)
                 VALUES(?1,?1,?2,'now','now')",
                rusqlite::params![repo, path.to_str().unwrap()],
            )?;
            Ok(())
        })
        .unwrap();
    }
    let set_fixture_default = |repo: &str| {
        db.with_transaction(|conn| {
            conn.execute("UPDATE workspace_projects SET dev_project_id=?1 WHERE id='a'", [repo])?;
            Ok(())
        })
        .unwrap()
    };
    set_fixture_default("default-a");
    let explicit = dws_task_link_save_impl(
        &db, "a", Some("t1".into()), Some("explicit-b".into()),
        None, Some("shared-id".into()), None, None,
    )
    .unwrap();
    assert_eq!(explicit.dev_project_id.as_deref(), Some("explicit-b"));

    // Add a legacy unqualified link as a control; its repository follows the default.
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE dws_task_links SET build_id='shared-id' WHERE id='d1' AND project_id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    for (repo, legacy_suffix) in [
        ("default-a", "构建失败 · 退出码 7"),
        ("explicit-b", "构建成功 · 退出码 0"),
        ("default-a", "构建失败 · 退出码 7"),
    ] {
        set_fixture_default(repo);
        let quality = quality::read(&db, "a", "f1").unwrap();
        let explicit_evidence = quality.evidence.iter()
            .find(|row| row.kind == "build" && row.id == explicit.id).unwrap();
        assert!(explicit_evidence.available);
        assert!(explicit_evidence.detail.contains("已绑定仓库「explicit-b」"));
        assert!(explicit_evidence.detail.ends_with("构建成功 · 退出码 0"));
        let legacy = quality.evidence.iter().find(|row| row.kind == "build" && row.id == "d1").unwrap();
        assert!(legacy.available && legacy.detail.ends_with(legacy_suffix), "{}", legacy.detail);
        assert!(legacy.detail.contains(&format!("未绑定来源（按当前默认仓库「{repo}」尝试）")));
    }

    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_projects SET dev_project_id=NULL WHERE id='a'", [])?;
        Ok(())
    })
    .unwrap();
    let missing = dws_task_link_save_impl(
        &db, "a", Some("t1".into()), Some("explicit-b".into()),
        None, Some("not-in-ledger".into()), None, None,
    )
    .unwrap();
    let quality = quality::read(&db, "a", "f1").unwrap();
    let legacy = quality.evidence.iter().find(|row| row.kind == "build" && row.id == "d1").unwrap();
    assert!(!legacy.available);
    assert!(legacy.detail.contains("来源未知（未绑定仓库）"));
    let missing = quality.evidence.iter().find(|row| row.kind == "build" && row.id == missing.id).unwrap();
    assert!(!missing.available);
    assert!(missing.detail.contains("已绑定仓库「explicit-b」"));
    assert!(quality.evidence.iter().any(|row| row.id == explicit.id && row.available));
}

pub(super) fn seed(db: &Db) {
    db.with_transaction(|c|{
        c.execute_batch("UPDATE planning_features SET acceptance_criteria='打开预览\n显示下一页',target_date='2026-12-17' WHERE id='f1';
          UPDATE planning_milestones SET start_date='2026-12-10',target_date='2026-12-18' WHERE id='phase';
          INSERT INTO collab_issue_feature_links VALUES('if','a','i1','f1','implemented_by','local-user','2026-12-05');
          INSERT INTO collab_issue_task_links VALUES('it','a','b1','t1','fixed_by','local-user','2026-12-05');
          INSERT INTO development_lifecycle_import_items VALUES('im','a','i1','清单',1,'预览','import','local-user','2026-12-05');
          INSERT INTO dev_acceptance_records(id,subject_kind,subject_id,verdict,summary,created_at)
            VALUES('manual-record','task','t1','pass','人工核对两条预览标准','2026-12-05');
          INSERT INTO project_deliverables(id,project_id,title,status,evidence,created_at,updated_at)
            VALUES('artifact','a','预览构建产物','accepted','build-001/report','2026-12-05','2026-12-05');")?;
        Ok(())
    }).unwrap();
}
pub(super) fn review(db: &Db) -> Value {
    let q = quality::read(db, "a", "f1").unwrap();
    let results = ["打开预览", "显示下一页"].map(|criterion| {
        json!({"criterion": criterion, "verdict": "pass", "evidenceKind": "acceptance",
               "evidenceId": "manual-record", "note": ""})
    });
    json!({"operationId":"review-op","expectedRevision":q.revision,"criteriaVersion":q.criteria_version,"scopeVersion":q.scope_version,"codeSnapshot":"snapshot/unit-1",
      "results": results})
}
pub(super) fn accept(db: &Db, v: Value) -> AppResult<String> {
    quality::accept(db, "a", "f1", &serde_json::from_value(v).unwrap())
}
pub(super) fn write(db: &Db, root: &str, v: Value) -> AppResult<String> {
    releases::write(db, root, &serde_json::from_value(v).unwrap())
}
pub(super) fn draft() -> Value {
    json!({"kind":"create","operationId":"version-op","version":"1.0","targetDate":"2026-12-17","notes":"改进预览","knownIssues":"旧文档需回归",
   "items":[{"kind":"feature","id":"f1"},{"kind":"bug","id":"b1"},{"kind":"deliverable","id":"artifact"}]})
}
pub(super) fn publish(id: &str, revision: i64) -> Value {
    json!({"kind":"publish","operationId":"publish-op","releaseId":id,"expectedRevision":revision,
   "target":"隔离测试环境","method":"手工登记","evidence":"build-001 签收记录"})
}

#[test]
fn old_release_remains_reachable_by_scoped_id_and_stable_cursor() {
    let db = setup();
    db.with_transaction(|c| {
        c.execute_batch("WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM n WHERE v<22)
            INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at)
            SELECT 'a-r'||v,'a','version-'||v,'','','[]','human','same time' FROM n")?;
        Ok(())
    }).unwrap();
    let first = releases::read(&db, "a").unwrap();
    assert_eq!(first.releases.len(), 20);
    let next = first.next_before_id.unwrap();
    db.with_transaction(|c| {
        c.execute("INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at)
            VALUES ('new','a','new','','','[]','human','same time')", [])?;
        Ok(())
    }).unwrap();
    let second = releases::read_page(&db, "a", None, Some(&next)).unwrap();
    assert_eq!(second.releases.len(), 2);
    assert!(second.next_before_id.is_none());
    let oldest = releases::read_page(&db, "a", Some("a-r1"), None).unwrap();
    assert_eq!(oldest.releases[0].version, "version-1");
    assert!(releases::read_page(&db, "b", Some("a-r1"), None)
        .unwrap()
        .releases
        .is_empty());
}
pub(super) fn feedback(id: &str, revision: i64) -> Value {
    json!({"kind":"feedback","operationId":"feedback-op","releaseId":id,"expectedRevision":revision,
   "planningProjectId":"current","problem":"预览字号过小","cause":"默认字号不足","action":"增加可读性检查","issueKind":"improvement"})
}

#[test]
fn roadmap_exposes_real_dates_and_phase_dependencies() {
    let db = setup();
    seed(&db);
    db.with_transaction(|c|{c.execute_batch("INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at) VALUES('previous','current','设计','phase','a','a');
       INSERT INTO plan_dependencies VALUES('d','a','phase','previous','2026-12-05');")?;Ok(())}).unwrap();
    let result = roadmap::read(&db, &request()).unwrap();
    let phase = result.rows.iter().find(|r| r.id == "phase").unwrap();
    assert_eq!(phase.start_at.as_deref(), Some("2026-12-10"));
    assert_eq!(phase.depends_on[0].id, "previous");
    assert!(result.rows.iter().any(|r| r.id == "f1"
        && r.start_at.is_none()
        && r.due_at.as_deref() == Some("2026-12-17")));
    assert!(result
        .rows
        .iter()
        .any(|r| r.id == "t1" && r.start_at.is_none() && r.due_at.is_none()));
    let page = roadmap::read(
        &db,
        &LifecycleRequest {
            limit: Some(1),
            ..request()
        },
    )
    .unwrap();
    assert!(page.truncated && page.total == result.total && page.rows.len() == 1);
}

#[test]
fn manual_review_keeps_history_rejects_stale_scope_and_foreign_evidence() {
    let db = setup();
    seed(&db);
    let input = review(&db);
    assert!(quality::read(&db, "b", "f1").is_err());
    let mut foreign = input.clone();
    foreign["results"][0]["evidenceId"] = json!("unrelated");
    assert!(accept(&db, foreign).is_err());
    let id = accept(&db, input.clone()).unwrap();
    assert_eq!(accept(&db, input.clone()).unwrap(), id);
    let mut other = input.clone();
    other["codeSnapshot"] = json!("new");
    assert!(matches!(accept(&db, other), Err(AppError::Conflict(_))));
    assert!(quality::read(&db, "a", "f1").unwrap().history[0].current);
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_issues SET revision=revision+1 WHERE id='i1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let mut old = input;
    old["operationId"] = json!("retry-old");
    assert!(matches!(accept(&db, old), Err(AppError::Conflict(_))));
    let q = quality::read(&db, "a", "f1").unwrap();
    assert_eq!(q.history.len(), 1);
    assert!(!q.history[0].current);
    let mut after = review(&db);
    after["operationId"] = json!("second");
    accept(&db, after).unwrap();
    db.with_transaction(|c|{c.execute("INSERT INTO dws_workspace_probes(id,project_id,probed_at,head_sha,dirty_count) VALUES ('p','a','2026-12-06','newhead',0)",[])?;Ok(())}).unwrap();
    assert!(quality::read(&db, "a", "f1")
        .unwrap()
        .history
        .iter()
        .all(|h| !h.current));
}

#[test]
fn release_snapshot_feedback_withdrawal_scope_and_idempotency() {
    let db = setup();
    seed(&db);
    accept(&db, review(&db)).unwrap();
    let id = write(&db, "a", draft()).unwrap();
    assert_eq!(write(&db, "a", draft()).unwrap(), id);
    assert!(write(&db, "b", publish(&id, 1)).is_err());
    write(&db, "a", publish(&id, 1)).unwrap();
    let issue = write(&db, "a", feedback(&id, 2)).unwrap();
    assert_eq!(write(&db, "a", feedback(&id, 2)).unwrap(), issue);
    let mut withdraw = publish(&id, 3);
    withdraw["kind"] = json!("withdraw");
    withdraw["operationId"] = json!("withdraw");
    write(&db, "a", withdraw).unwrap();
    let releases = releases::read(&db, "a").unwrap();
    let rel = &releases.releases[0];
    assert_eq!(rel.status, "withdrawn");
    assert_eq!(rel.events.len(), 2);
    assert_eq!(rel.retros[0].issue_id.as_deref(), Some(issue.as_str()));
    assert!(rel.items[0]
        .trace
        .iter()
        .any(|r| r.kind == "requirement" && r.id == "i1"));
    assert!(rel.items[0]
        .trace
        .iter()
        .any(|r| r.kind == "review" && r.detail.contains("manual-record")));
    assert!(rel.items[1]
        .trace
        .iter()
        .any(|r| r.kind == "task" && r.id == "t1"));
    assert!(rel.items[2].detail.contains("build-001/report"));
    assert!(releases::read(&db, "b").unwrap().releases.is_empty());
    let detail = get_object(&db, &object("issue", &issue)).unwrap();
    assert_eq!(detail.item.native_status.value, "open");
    db.with_transaction(|c| {
        c.execute("DELETE FROM collab_issues WHERE id=?1", [issue])?;
        Ok(())
    })
    .unwrap();
    assert!(releases::read(&db, "a").unwrap().releases[0].retros[0]
        .issue_id
        .is_none());
}

#[test]
fn resampling_dirty_files_invalidates_coverage_and_a_clean_head_can_be_resampled() {
    let db = setup();
    seed(&db);
    let probe = |id: &str, dirty: i64| {
        db.with_transaction(|c| {
            c.execute(
                "INSERT INTO dws_workspace_probes(id,project_id,probed_at,head_sha,dirty_count)
                   VALUES (?1,'a',?1,'git-unit-sha',?2)",
                rusqlite::params![id, dirty],
            )?;
            Ok(())
        })
        .unwrap()
    };
    let check = |expected: bool| {
        let feature = quality::read(&db, "a", "f1").unwrap();
        assert_eq!(feature.history[0].current, expected);
        let queue = quality_queue::read(&db, &request()).unwrap();
        assert_eq!(
            queue
                .features
                .iter()
                .find(|f| f.r#ref.id == "f1")
                .unwrap()
                .quality_state,
            if expected { "current" } else { "stale" }
        );
    };
    probe("1", 1);
    accept(&db, review(&db)).unwrap();
    check(true);
    probe("2", 1);
    check(false);
    probe("3", 0);
    let mut input = review(&db);
    input["operationId"] = json!("historical-code");
    accept(&db, input.clone()).unwrap();
    check(false);
    input["operationId"] = json!("clean-commit");
    input["codeSnapshot"] = json!("git-unit-sha");
    accept(&db, input).unwrap();
    probe("4", 0);
    check(true);
}

#[test]
fn stale_manifest_requires_refresh_and_published_snapshot_survives_hard_delete() {
    let db = setup();
    seed(&db);
    let id = write(&db, "a", draft()).unwrap();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE project_deliverables SET evidence='updated record' WHERE id='artifact'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        write(&db, "a", publish(&id, 1)),
        Err(AppError::Conflict(_))
    ));
    let mut edit = draft();
    edit["kind"] = json!("edit");
    edit["operationId"] = json!("edit");
    edit["releaseId"] = json!(id);
    edit["expectedRevision"] = json!(1);
    write(&db, "a", edit).unwrap();
    write(&db, "a", publish(&id, 2)).unwrap();
    db.with_transaction(|c| {
        c.execute("DELETE FROM collab_issues WHERE id='i1'", [])?;
        c.execute("DELETE FROM project_deliverables WHERE id='artifact'", [])?;
        Ok(())
    })
    .unwrap();
    let release = releases::read(&db, "a").unwrap().releases.remove(0);
    assert!(release.items[0].trace.iter().any(|r| r.id == "i1"));
    assert!(release.items[2].detail.contains("updated record"));
}
