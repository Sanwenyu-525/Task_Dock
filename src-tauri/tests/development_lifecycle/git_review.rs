use super::{setup, Db};
use serde_json::{json, to_value};
use std::{fs, path::PathBuf, process::Command, sync::Arc};
use task_dock_lib::development_lifecycle::task_execution::git_review::*;

struct Fixture {
    db: Arc<Db>,
    repo: PathBuf,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if self.repo.canonicalize().is_ok_and(|p| {
            p == self.repo
                && p.parent() == fs::canonicalize(std::env::temp_dir()).ok().as_deref()
                && p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("td-review-")
        }) {
            let _ = fs::remove_dir_all(&self.repo);
        }
    }
}

impl Fixture {
    fn git(&self, args: &[&str]) -> String {
        let mut git = Command::new("git");
        for (key, _) in std::env::vars_os() {
            if key
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("GIT_")
            {
                git.env_remove(key);
            }
        }
        let out = git
            .current_dir(&self.repo)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", self.repo.join("no-global-config"))
            .args([
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
            ])
            .args([
                "-c",
                "core.hooksPath=.git/no-hooks",
                "-c",
                "commit.gpgSign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap().trim().into()
    }

    fn new() -> Self {
        let repo = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("td-review-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&repo).unwrap();
        let f = Self { db: Arc::new(setup()), repo };
        f.git(&["init", "--template=", "--initial-branch=main"]);
        fs::write(f.repo.join("gone.txt"), "gone").unwrap();
        fs::write(f.repo.join("改 动.txt"), "before").unwrap();
        f.git(&["add", "--", "gone.txt", "改 动.txt"]);
        f.git(&["commit", "-m", "before"]);
        fs::remove_file(f.repo.join("gone.txt")).unwrap();
        fs::write(f.repo.join("改 动.txt"), "after").unwrap();
        fs::write(f.repo.join("added.txt"), "new").unwrap();
        f.git(&["add", "--", "gone.txt", "改 动.txt", "added.txt"]);
        f.git(&["commit", "-m", "t1 实现预览"]);
        fs::write(f.repo.join("added.txt"), "uncommitted").unwrap();
        fs::create_dir_all(f.ledger().parent().unwrap()).unwrap();
        fs::write(
            f.ledger(),
            json!({
                "id":"actual-task","module":"预览","owner":"worker","paths":["ledger-only.txt"],
                "from":f.git(&["rev-parse","HEAD^"]),"commit":f.git(&["rev-parse","HEAD"])
            })
            .to_string(),
        )
        .unwrap();
        f.db.with_transaction(|conn| {
            conn.execute("INSERT INTO dev_projects(id,name,root_path,created_at,updated_at)
                VALUES ('repo','登记仓库',?1,'now','now'),('foreign-repo','外项目仓库',?1 || '/.','now','now')",
                [f.repo.to_string_lossy().as_ref()])?;
            conn.execute_batch(r#"
                UPDATE workspace_projects SET dev_project_id=CASE id WHEN 'a' THEN 'repo' ELSE 'foreign-repo' END;
                INSERT INTO agent_handoffs(id,project_id,project_kind,task_id,status,created_at,updated_at)
                  VALUES ('h','a','workspace','t1','accepted','now','now'),
                         ('h2','a','workspace','t2','completed','now','now'),
                         ('hb','b','workspace','foreign-task','completed','now','now');
                INSERT INTO agent_work_reports(id,project_id,task_id,handoff_id,summary,files_changed,created_at)
                  VALUES ('r','a','t1','h','已修改预览','["claimed.txt"]','now'),
                         ('r2','a','t2','h2','其他任务','[]','now'),
                         ('rb','b','foreign-task','hb','其他项目','[]','now');
                INSERT INTO dev_acceptance_records(id,subject_kind,subject_id,verdict,created_at)
                  VALUES ('check','task','t1','blocked','now');
            "#)?;
            Ok(())
        }).unwrap();
        f
    }

    fn ledger(&self) -> PathBuf {
        self.repo.join("tmp/integration/tasks/actual-task.json")
    }

    fn sql(&self, sql: &str) {
        self.db
            .with_transaction(|conn| Ok(conn.execute_batch(sql)?))
            .unwrap();
    }

    fn page(&self, report: bool) -> GitReviewPage {
        read(
            &self.db,
            &GitReviewQuery {
                target: selection(report).target,
                dev_project_id: Some("repo".into()),
            },
        )
        .unwrap()
    }

    fn request(&self, report: bool, id: &str) -> ConfirmGitReview {
        let selection = selection(report);
        ConfirmGitReview {
            preview_token: preview(&self.db, &selection).unwrap().preview_token,
            selection,
            operation_id: id.into(),
            confirmed: true,
        }
    }

    fn assert_counts(&self, total: i64, report: i64) {
        let request = serde_json::from_value(json!({
            "workspaceProjectId":"a","taskId":"t1","handoffId":"h"
        }))
        .unwrap();
        let page = to_value(
            task_dock_lib::development_lifecycle::task_execution::query(&self.db, &request)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(page["gitReviewCount"], total);
        assert_eq!(page["reports"][0]["id"], "r");
        assert_eq!(page["reports"][0]["gitReviewCount"], report);
    }

    fn assert_records(&self, expected: i64) {
        self.db.with_read(|conn| {
            let counts: [i64; 2] = conn.query_row(
                "SELECT (SELECT count(*) FROM development_lifecycle_operations WHERE action='task_git_review'),
                        (SELECT count(*) FROM project_events WHERE kind='task_git_review' AND project_id='a')",
                [], |r| Ok([r.get(0)?,r.get(1)?]))?;
            assert_eq!(counts, [expected; 2]);
            Ok(())
        }).unwrap();
    }
}

fn selection(report: bool) -> GitReviewSelection {
    GitReviewSelection {
        target: GitReviewTarget {
            workspace_project_id: "a".into(),
            task_id: "t1".into(),
            handoff_id: report.then(|| "h".into()),
            report_id: report.then(|| "r".into()),
        },
        dev_project_id: "repo".into(),
        integration_task_id: "actual-task".into(),
    }
}

#[test]
fn only_manual_confirmation_records_a_real_range_once_and_preserves_history() {
    let f = Fixture::new();
    let before = f.git(&["status", "--porcelain"]);
    let page = f.page(true);
    assert_eq!(page.repositories.len(), 1);
    assert_eq!(page.candidates.len(), 1);
    assert!(page.history.is_empty());
    let checked = preview(&f.db, &selection(true)).unwrap();
    let snapshot = &checked.snapshot;
    assert_eq!(snapshot.report_summary.as_deref(), Some("已修改预览"));
    assert_eq!(snapshot.candidate.to_commit, f.git(&["rev-parse", "HEAD"]));
    assert_eq!(
        snapshot.candidate.from_commit,
        f.git(&["rev-parse", "HEAD^"])
    );
    assert!(!snapshot.files_truncated);
    let files: Vec<_> = snapshot
        .files
        .iter()
        .map(|v| (v.status.as_str(), v.path.as_str()))
        .collect();
    assert_eq!(
        files,
        [("A", "added.txt"), ("D", "gone.txt"), ("M", "改 动.txt")]
    );
    let mut req = ConfirmGitReview {
        selection: selection(true),
        preview_token: checked.preview_token,
        operation_id: "confirm".into(),
        confirmed: false,
    };
    assert!(confirm(&f.db, &req).is_err());
    f.assert_records(0);
    f.assert_counts(0, 0);
    assert!(f.page(true).history.is_empty());
    req.confirmed = true;
    let receipt = confirm(&f.db, &req).unwrap();
    assert_eq!(
        to_value(&receipt.snapshot).unwrap(),
        to_value(snapshot).unwrap()
    );
    assert_eq!(receipt.operation_id, "confirm");
    let saved = to_value(&receipt).unwrap();
    assert_eq!(to_value(confirm(&f.db, &req).unwrap()).unwrap(), saved);
    match confirm(&f.db, &f.request(true, "duplicate")) {
        Ok(replay) => assert_eq!(to_value(replay).unwrap(), saved),
        Err(task_dock_lib::error::AppError::Conflict(_)) => {}
        Err(error) => panic!("unexpected error: {error}"),
    }
    assert!(confirm(&f.db, &f.request(false, "confirm")).is_err());
    f.assert_records(1);
    assert_eq!(before, f.git(&["status", "--porcelain"]));
    assert_eq!(
        fs::read_to_string(f.repo.join("added.txt")).unwrap(),
        "uncommitted"
    );
    f.db.with_read(|conn| {
        let intact: bool = conn.query_row(
            r#"SELECT (SELECT status='pending' AND updated_at='2026-12-05' FROM tasks WHERE id='t1')
                AND (SELECT status='accepted' AND revision=1 FROM agent_handoffs WHERE id='h')
                AND (SELECT files_changed='["claimed.txt"]' FROM agent_work_reports WHERE id='r')
                AND (SELECT count(*)=1 AND min(verdict)='blocked' FROM dev_acceptance_records)"#,
            [],
            |r| r.get(0),
        )?;
        assert!(intact);
        Ok(())
    })
    .unwrap();
    fs::remove_file(f.ledger()).unwrap();
    f.assert_counts(1, 1);
    let history = f.page(true).history;
    assert_eq!(to_value(history).unwrap(), json!([saved]));
}

#[test]
fn task_confirmation_rolls_back_with_project_event_and_operation() {
    let f = Fixture::new();
    for table in ["project_events", "development_lifecycle_operations"] {
        f.sql(&format!(
            "CREATE TRIGGER fail_review BEFORE INSERT ON {table}
            BEGIN SELECT RAISE(ABORT,'fixture'); END;"
        ));
        assert!(confirm(&f.db, &f.request(false, table)).is_err());
        f.assert_records(0);
        assert!(f.page(false).history.is_empty());
        f.sql("DROP TRIGGER fail_review");
    }
    let receipt = confirm(&f.db, &f.request(false, "task")).unwrap();
    assert!(receipt.snapshot.target.report_id.is_none());
    assert!(receipt.snapshot.target.handoff_id.is_none());
    assert!(receipt.snapshot.report_summary.is_none());
    f.assert_records(1);
    assert_eq!(f.page(false).history.len(), 1);
    assert!(f.page(true).history.is_empty());
    f.assert_counts(1, 0);
}

#[test]
fn selection_and_token_are_bound_to_the_same_project_task_report_and_repository() {
    let f = Fixture::new();
    let req = f.request(true, "review");
    let mut forged = req.clone();
    forged.preview_token = "fake-token".into();
    assert!(confirm(&f.db, &forged).is_err());
    let mut swapped = req.clone();
    swapped.selection = selection(false);
    assert!(confirm(&f.db, &swapped).is_err());

    let mut cases = vec![selection(true); 9];
    cases[0].target.workspace_project_id = "b".into();
    cases[1].target.task_id = "foreign-task".into();
    cases[2].target.task_id = "t2".into();
    cases[3].target.handoff_id = Some("h2".into());
    cases[4].target.report_id = Some("r2".into());
    cases[5].target.handoff_id = None;
    cases[6].target.report_id = None;
    cases[7].dev_project_id = "foreign-repo".into();
    cases[8].target.handoff_id = Some("hb".into());
    cases[8].target.report_id = Some("rb".into());
    for selection in cases {
        assert!(preview(&f.db, &selection).is_err(), "{selection:?}");
        assert!(confirm(
            &f.db,
            &ConfirmGitReview {
                selection,
                ..req.clone()
            }
        )
        .is_err());
    }
    f.assert_records(0);
}

#[test]
fn stale_task_or_ledger_and_archived_sources_cannot_be_confirmed() {
    let f = Fixture::new();
    let stale = f.request(false, "stale");
    f.sql("UPDATE tasks SET updated_at='2026-12-12',title='新版预览' WHERE id='t1'");
    assert!(confirm(&f.db, &stale).is_err());
    let changed = f.request(true, "changed");
    let mut record: serde_json::Value =
        serde_json::from_slice(&fs::read(f.ledger()).unwrap()).unwrap();
    record["owner"] = json!("someone-else");
    fs::write(f.ledger(), record.to_string()).unwrap();
    assert!(confirm(&f.db, &changed).is_err());
    let archived = f.request(true, "archived");
    f.sql("UPDATE planning_projects SET archived=1 WHERE id='current'");
    assert!(f.page(true).read_only);
    assert!(confirm(&f.db, &archived).is_err());
    f.sql(
        "UPDATE planning_projects SET archived=0 WHERE id='current';
           UPDATE workspace_projects SET status='archived' WHERE id='a'",
    );
    assert!(f.page(true).read_only);
    assert!(confirm(&f.db, &archived).is_err());
    f.sql("UPDATE workspace_projects SET status='active' WHERE id='a'");
    record["commit"] = json!("f".repeat(40));
    fs::write(f.ledger(), record.to_string()).unwrap();
    assert!(preview(&f.db, &selection(true)).is_err());
    f.assert_records(0);
}

#[test]
fn recheck_missing_ledger_report_changes_and_repository_membership() {
    let f = Fixture::new();
    let report = f.request(true, "changed-report");
    f.sql("UPDATE agent_work_reports SET summary='新摘要' WHERE id='r'");
    assert!(confirm(&f.db, &report).is_err());

    let missing = f.request(true, "missing");
    let original = fs::read(f.ledger()).unwrap();
    fs::remove_file(f.ledger()).unwrap();
    assert!(matches!(
        confirm(&f.db, &missing),
        Err(task_dock_lib::error::AppError::Conflict(_))
    ));
    fs::write(f.ledger(), original).unwrap();
    let moved = f.request(false, "moved");
    f.sql("UPDATE workspace_projects SET dev_project_id=NULL WHERE id='a'");
    assert!(confirm(&f.db, &moved).is_err());
    assert!(read(
        &f.db,
        &GitReviewQuery {
            target: selection(false).target,
            dev_project_id: Some("repo".into()),
        }
    )
    .is_err());
    f.assert_records(0);
}

#[test]
fn rejects_untrusted_ledger_identity_non_ancestor_and_empty_changes() {
    let f = Fixture::new();
    let original: serde_json::Value =
        serde_json::from_slice(&fs::read(f.ledger()).unwrap()).unwrap();
    let mut bad = original.clone();
    bad["id"] = json!("another");
    fs::write(f.ledger(), bad.to_string()).unwrap();
    assert_eq!(f.page(false).candidates_skipped, 1);
    assert!(preview(&f.db, &selection(false)).is_err());
    let mut reversed = original.clone();
    reversed["commit"] = original["from"].clone();
    reversed["from"] = original["commit"].clone();
    fs::write(f.ledger(), reversed.to_string()).unwrap();
    assert!(preview(&f.db, &selection(false)).is_err());
    f.git(&["commit", "--allow-empty", "-m", "no file changes"]);
    let mut empty = original.clone();
    empty["from"] = original["commit"].clone();
    empty["commit"] = json!(f.git(&["rev-parse", "HEAD"]));
    fs::write(f.ledger(), empty.to_string()).unwrap();
    let request = f.request(false, "empty");
    assert!(confirm(&f.db, &request).is_err());
    f.assert_records(0);
}

#[test]
fn code_review_reject_fix_recheck_and_release_gates() {
    use crate::delivery;
    use decision::{Request, ReviewKey};
    let f = Fixture::new();
    delivery::seed(&f.db);
    let key = |id: &str, report: bool| ReviewKey {
        target: selection(report).target,
        receipt_id: id.into(),
    };
    let request = |id: &str, report: bool, verdict: &str, note: &str| {
        let key = key(id, report);
        let detail = decision::read(&f.db, &key).unwrap();
        assert!(
            detail
                .patch
                .as_deref()
                .is_some_and(|p| p.contains("added.txt")),
            "{:?}",
            detail.reason
        );
        Request {
            key,
            operation_id: uuid::Uuid::new_v4().to_string(),
            verdict: verdict.into(),
            note: note.into(),
            expected_digest: detail.digest.unwrap(),
        }
    };
    confirm(&f.db, &f.request(true, "first")).unwrap();
    let accept = || delivery::accept(&f.db, delivery::review(&f.db));
    assert!(accept().is_err());
    let draft = delivery::write(&f.db, "a", delivery::draft()).unwrap();
    assert!(delivery::write(&f.db, "a", delivery::publish(&draft, 1)).is_err());
    let old = request("first", true, "approve", "");
    let mut rejected = request("first", true, "changes_requested", "");
    assert!(decision::write(&f.db, &rejected).is_err());
    rejected.note = "处理空文件".into();
    decision::write(&f.db, &rejected).unwrap();
    assert!(decision::write(&f.db, &old).is_err());
    assert!(decision::read(&f.db, &key("first", false)).is_err());
    confirm(&f.db, &f.request(false, "same-sha")).unwrap();
    assert!(decision::write(&f.db, &request("same-sha", false, "approve", "")).is_err());
    let previous = f.git(&["rev-parse", "HEAD"]);
    f.git(&["add", "--", "added.txt"]);
    f.git(&["commit", "-m", "fix"]);
    let next = f.git(&["rev-parse", "HEAD"]);
    fs::write(
        f.ledger(),
        json!({"id":"actual-task","from":previous,"commit":next}).to_string(),
    )
    .unwrap();
    confirm(&f.db, &f.request(true, "fixed")).unwrap();
    let current = decision::read(&f.db, &key("fixed", true)).unwrap();
    assert_eq!(current.correction.unwrap().note, "处理空文件");
    assert!(!decision::read(&f.db, &key("first", true)).unwrap().current);
    let approve = request("fixed", true, "approve", "修复已复核");
    f.sql("CREATE TEMP TRIGGER fail_review BEFORE INSERT ON project_events WHEN NEW.kind='task_code_decision' BEGIN SELECT RAISE(ABORT,'rollback'); END");
    assert!(decision::write(&f.db, &approve).is_err());
    assert!(decision::read(&f.db, &key("fixed", true))
        .unwrap()
        .decision
        .is_none());
    f.sql("DROP TRIGGER fail_review");
    decision::write(&f.db, &approve).unwrap();
    assert_eq!(decision::write(&f.db, &approve).unwrap().to_commit, next);
    accept().unwrap();
    let mut edit = delivery::draft();
    edit["kind"] = json!("edit");
    edit["releaseId"] = json!(draft);
    edit["expectedRevision"] = json!(1);
    edit["operationId"] = json!("edit-reviewed");
    delivery::write(&f.db, "a", edit).unwrap();
    let ledger = fs::read(f.ledger()).unwrap();
    fs::write(f.ledger(), "{}").unwrap();
    assert!(delivery::write(&f.db, "a", delivery::publish(&draft, 2)).is_err());
    fs::write(f.ledger(), ledger).unwrap();
    delivery::write(&f.db, "a", delivery::publish(&draft, 2)).unwrap();
    f.sql("UPDATE workspace_projects SET status='archived' WHERE id='a'");
    assert!(decision::write(&f.db, &approve).is_err());
    assert!(decision::read(&f.db, &key("fixed", true))
        .unwrap()
        .decision
        .is_some());
}

#[test]
fn history_cursor_is_scoped_and_stable_across_same_time_submissions() {
    let f = Fixture::new();
    confirm(&f.db, &f.request(false, "task-only")).unwrap();
    confirm(&f.db, &f.request(true, "report-original")).unwrap();
    f.sql("WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<21)
        INSERT INTO development_lifecycle_operations(workspace_project_id,actor_id,operation_id,action,request_digest,result_json,created_at)
        SELECT workspace_project_id,actor_id,'page-'||n,action,request_digest,json_set(result_json,'$.operationId','page-'||n),created_at
        FROM development_lifecycle_operations,ids WHERE operation_id='report-original'");
    let first = f.page(true);
    assert_eq!(first.history.len(), 20);
    assert!(first.history_truncated);
    let request = GitReviewQuery {
        target: selection(true).target,
        dev_project_id: Some("repo".into()),
    };
    let second = read_before(
        &f.db,
        &request,
        Some(&first.history.last().unwrap().operation_id),
    )
    .unwrap();
    assert_eq!(second.history.len(), 2);
    assert!(!second.history_truncated);
    assert_eq!(
        second.history.last().unwrap().operation_id,
        "report-original"
    );
    assert!(read_before(&f.db, &request, Some("task-only")).is_err());
}

#[test]
fn ipc_git_review_read_preview_confirm_and_decision_are_bound_to_workbench_webview() {
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
    use tauri::{LogicalPosition, LogicalSize, WebviewUrl};

    struct ChildView(tauri::Webview<MockRuntime>);
    impl AsRef<tauri::Webview<MockRuntime>> for ChildView {
        fn as_ref(&self) -> &tauri::Webview<MockRuntime> {
            &self.0
        }
    }

    fn call<W: AsRef<tauri::Webview<MockRuntime>>>(
        view: &W, cmd: &str, args: serde_json::Value, url: tauri::Url,
    ) -> Result<serde_json::Value, serde_json::Value> {
        let webview = view.as_ref();
        webview.navigate(url.clone()).unwrap();
        assert_eq!(webview.url().unwrap(), url);
        get_ipc_response(view, tauri::webview::InvokeRequest {
            cmd: cmd.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url, body: tauri::ipc::InvokeBody::Json(args), headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        }).map(|body| body.deserialize().unwrap())
    }

    fn snapshot(db: &Db) -> Vec<String> {
        db.with_read(|conn| {
            [
                "SELECT json_group_array(json_array(workspace_project_id,actor_id,operation_id,action,request_digest,result_json)) FROM (SELECT * FROM development_lifecycle_operations ORDER BY workspace_project_id,actor_id,operation_id)",
                "SELECT json_group_array(json_array(id,project_id,kind,payload_json)) FROM (SELECT * FROM project_events ORDER BY id)",
                "SELECT json_group_array(json_array(id,project_id,task_id,revision,status)) FROM (SELECT * FROM agent_handoffs ORDER BY id)",
                "SELECT json_group_array(json_array(id,project_id,task_id,handoff_id,summary)) FROM (SELECT * FROM agent_work_reports ORDER BY id)",
                "SELECT json_group_array(json_array(id,title,status,updated_at)) FROM (SELECT * FROM tasks ORDER BY id)",
                "SELECT json_group_array(json_array(id,subject_kind,subject_id,verdict)) FROM (SELECT * FROM dev_acceptance_records ORDER BY id)",
            ].into_iter().map(|statement| Ok(conn.query_row(statement, [], |r| r.get(0))?)).collect()
        }).unwrap()
    }

    const LIST: &str = "development_lifecycle_git_reviews";
    const PREVIEW: &str = "development_lifecycle_preview_git_review";
    const CONFIRM: &str = "development_lifecycle_confirm_git_review";
    const DETAIL: &str = "development_code_review";
    const DECIDE: &str = "development_code_decide";

    // Real temporary Git repository + isolated SQLite fixture, not a mock service.
    let f = Fixture::new();
    let status_before = f.git(&["status", "--porcelain"]);
    let head_before = f.git(&["rev-parse", "HEAD"]);
    let ledger_before = fs::read(f.ledger()).unwrap();

    let mut context = mock_context::<MockRuntime, _>(noop_assets());
    context.config_mut().build.dev_url = Some("http://localhost:1420".parse().unwrap());
    let app = mock_builder().manage(Arc::clone(&f.db))
        .register_uri_scheme_protocol("taskdock-preview", |_, _| tauri::http::Response::new(Vec::<u8>::new()))
        .invoke_handler(tauri::generate_handler![
            development_lifecycle_git_reviews,
            development_lifecycle_preview_git_review,
            development_lifecycle_confirm_git_review,
            task_dock_lib::development_lifecycle::task_execution::git_review::decision::development_code_review,
            task_dock_lib::development_lifecycle::task_execution::git_review::decision::development_code_decide,
        ])
        .build(context).unwrap();
    let main = tauri::WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into())).build().unwrap();
    let workspace = tauri::WebviewWindowBuilder::new(&app, "workspace", WebviewUrl::App("workspace.html".into())).build().unwrap();
    let other = tauri::WebviewWindowBuilder::new(&app, "preview-fixture", WebviewUrl::App("index.html".into())).build().unwrap();
    let child = ChildView(workspace.as_ref().window().add_child(
        tauri::WebviewBuilder::new("browser-tab-fixture", WebviewUrl::App("index.html".into())),
        LogicalPosition::new(0.0, 0.0), LogicalSize::new(100.0, 100.0),
    ).unwrap());
    assert_eq!(child.0.window().label(), "workspace");

    let packaged: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    }.parse().unwrap();
    let preview_origin: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://taskdock-preview.localhost/test-token"
    } else {
        "taskdock-preview://localhost/test-token"
    }.parse().unwrap();

    let reject = |cmd: &str, args: &serde_json::Value| {
        assert_eq!(call(&main, cmd, args.clone(), preview_origin.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert_eq!(call(&workspace, cmd, args.clone(), preview_origin.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert_eq!(call(&other, cmd, args.clone(), packaged.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert_eq!(call(&child, cmd, args.clone(), packaged.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert!(call(&main, cmd, args.clone(), "http://localhost:1421/index.html".parse().unwrap()).is_err());
    };

    let selected = selection(true);
    let list_args = json!({"request":{"target":selected.target,"devProjectId":"repo"}});
    let preview_args = json!({"selection":selected});
    // Even a valid, already issued confirmation token must not bypass caller
    // trust. The actual preview service supplies the token; no fake token.
    let initial_confirm_args = json!({"request":f.request(true, "ipc-git-origin")});
    let before = snapshot(&f.db);
    reject(LIST, &list_args);
    reject(PREVIEW, &preview_args);
    reject(CONFIRM, &initial_confirm_args);
    assert_eq!(snapshot(&f.db), before);
    f.assert_records(0);

    for view in [&main, &workspace] {
        let list = call(view, LIST, list_args.clone(), packaged.clone()).unwrap();
        assert_eq!(list["repositories"][0]["devProjectId"], "repo");
        assert_eq!(list["candidates"][0]["integrationTaskId"], "actual-task");
    }
    let main_preview = call(&main, PREVIEW, preview_args.clone(), packaged.clone()).unwrap();
    let workbench_preview = call(&workspace, PREVIEW, preview_args.clone(), packaged.clone()).unwrap();
    assert_eq!(main_preview["snapshot"], workbench_preview["snapshot"]);
    assert_eq!(workbench_preview["snapshot"]["reportSummary"], "已修改预览");
    assert_eq!(workbench_preview["snapshot"]["candidate"]["toCommit"], head_before);
    assert_eq!(workbench_preview["snapshot"]["files"][0]["path"], "added.txt");

    let confirm_args = json!({"request":{
        "selection":selected,
        "previewToken":workbench_preview["previewToken"],
        "operationId":"ipc-git-origin",
        "confirmed":true,
    }});
    let saved = call(&main, CONFIRM, confirm_args.clone(), packaged.clone()).unwrap();
    assert_eq!(saved["operationId"], "ipc-git-origin");
    assert_eq!(call(&workspace, CONFIRM, confirm_args.clone(), packaged.clone()).unwrap(), saved);
    f.assert_records(1);

    let key = json!({"target":selected.target,"receiptId":"ipc-git-origin"});
    let detail_args = json!({"key":key});
    let mut detail = serde_json::Value::Null;
    for view in [&main, &workspace] {
        detail = call(view, DETAIL, detail_args.clone(), packaged.clone()).unwrap();
        assert!(detail["current"].as_bool().unwrap());
        assert!(detail["patch"].as_str().unwrap().contains("added.txt"));
        assert!(detail["patch"].as_str().unwrap().contains("+new"));
        assert!(detail["decision"].is_null());
    }
    let decide_args = json!({"input":{
        "key":key, "operationId":"ipc-git-origin-decision", "verdict":"approve",
        "note":"核对实际差异", "expectedDigest":detail["digest"],
    }});
    let before_decision = snapshot(&f.db);
    reject(DETAIL, &detail_args);
    reject(DECIDE, &decide_args);
    assert_eq!(snapshot(&f.db), before_decision);

    let decision = call(&workspace, DECIDE, decide_args.clone(), packaged.clone()).unwrap();
    assert_eq!(decision["verdict"], "approve");
    assert_eq!(decision["receiptId"], saved["operationId"]);
    assert_eq!(call(&main, DECIDE, decide_args.clone(), packaged.clone()).unwrap(), decision);
    let committed = snapshot(&f.db);
    f.db.with_read(|conn| {
        let counts: (i64, i64) = conn.query_row(
            "SELECT (SELECT count(*) FROM development_lifecycle_operations WHERE action='task_code_decision'),
                    (SELECT count(*) FROM project_events WHERE kind='task_code_decision')",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(counts, (1, 1));
        Ok(())
    }).unwrap();

    // The exact configured dev origin is trusted only in development builds.
    let dev: tauri::Url = "http://localhost:1420/workspace.html".parse().unwrap();
    for view in [&main, &workspace] {
        for (cmd, args) in [
            (LIST, &list_args), (PREVIEW, &preview_args), (CONFIRM, &confirm_args),
            (DETAIL, &detail_args), (DECIDE, &decide_args),
        ] {
            let response = call(view, cmd, args.clone(), dev.clone());
            if tauri::is_dev() {
                assert!(response.is_ok(), "{cmd}: {response:?}");
            } else {
                assert!(response.is_err(), "{cmd} must reject dev origin in release");
            }
        }
    }
    assert_eq!(snapshot(&f.db), committed, "trusted retries do not duplicate receipts or decisions");
    assert_eq!(f.git(&["status", "--porcelain"]), status_before);
    assert_eq!(f.git(&["rev-parse", "HEAD"]), head_before);
    assert_eq!(fs::read(f.ledger()).unwrap(), ledger_before);
}
