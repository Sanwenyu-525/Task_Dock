use super::{setup, Db};
use serde_json::{json, to_value, Value};
use std::{fs, path::PathBuf, process::Command};
use task_dock_lib::commands::development_workspace::{dws_build_commit_impl, dws_build_trace_impl};

pub(super) struct Repo {
    repo: PathBuf,
    pub(super) sha: String,
}
impl Drop for Repo {
    fn drop(&mut self) {
        if self.repo.canonicalize().is_ok_and(|p| {
            p == self.repo
                && p.parent() == fs::canonicalize(std::env::temp_dir()).ok().as_deref()
                && p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("td-build-commit-")
        }) {
            let _ = fs::remove_dir_all(&self.repo);
        }
    }
}

impl Repo {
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
                "user.name=Repo",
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

    pub(super) fn new(db: &Db, id: &str) -> Self {
        let repo = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("td-build-commit-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&repo).unwrap();
        let mut r = Self {
            repo,
            sha: String::new(),
        };
        r.git(&["init", "--template=", "--initial-branch=main"]);
        fs::write(r.repo.join("source"), id).unwrap();
        r.git(&["add", "source"]);
        r.git(&["commit", "-m", "同名提交"]);
        r.sha = r.git(&["rev-parse", "HEAD"]);
        r.git(&["commit", "--allow-empty", "-m", "同名提交"]);
        fs::create_dir_all(r.ledger().join("builds/b1")).unwrap();
        fs::create_dir_all(r.ledger().join("snapshots")).unwrap();
        r.snapshot(json!({"id":"s1","commit":r.sha}));
        r.build(r.record());
        db.with_transaction(|conn|{
            conn.execute("INSERT INTO dev_projects(id,name,root_path,created_at,updated_at) VALUES (?1,?1,?2,'now','now')",[id,r.repo.to_string_lossy().as_ref()])?;
            conn.execute_batch(if id=="main" {
                "UPDATE workspace_projects SET dev_project_id='main' WHERE id='a'"
            } else {
                "UPDATE dws_task_links SET dev_project_id='second' WHERE id='d2'"
            })?;
            Ok(())
        }).unwrap();
        r
    }

    pub(super) fn ledger(&self) -> PathBuf {
        self.repo.join("tmp/integration")
    }
    pub(super) fn record(&self) -> Value {
        json!({"id":"b1","snapshot":"s1","commit":self.sha,"status":"succeeded","dirty":false})
    }
    pub(super) fn snapshot(&self, data: Value) {
        fs::write(self.ledger().join("snapshots/s1.json"), data.to_string()).unwrap();
    }
    pub(super) fn build(&self, data: Value) {
        fs::write(self.ledger().join("builds/b1/build.json"), data.to_string()).unwrap();
    }
}

pub(super) fn digest(db: &Db, dev: &str) -> String {
    dws_build_trace_impl(db, "a", None)
        .unwrap()
        .builds
        .into_iter()
        .find(|b| b.repo_name == dev && b.id == "b1")
        .unwrap()
        .ledger_digest
        .unwrap()
}

fn verify(db: &Db, dev: &str, state: &str) -> Value {
    let token = digest(db, dev);
    let result = to_value(dws_build_commit_impl(db, "a", dev, "b1", &token).unwrap()).unwrap();
    assert_eq!(result["projectId"], "a");
    assert_eq!(result["devProjectId"], dev);
    assert_eq!(result["buildId"], "b1");
    assert_eq!(result["ledgerDigest"], token);
    let v = &result["verification"];
    assert_eq!(v["state"], state, "{v}");
    assert!(!v["reason"].as_str().unwrap().is_empty());
    chrono::DateTime::parse_from_rfc3339(v["observedAt"].as_str().unwrap()).unwrap();
    v.clone()
}

#[test]
fn archived_preview_reads_selected_historical_commit_in_each_repo_without_writes() {
    let db = setup();
    let main = Repo::new(&db, "main");
    let second = Repo::new(&db, "second");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let changes = || {
        db.with_read(|conn| {
            Ok(conn.query_row("SELECT total_changes()", [], |r| r.get::<_, i64>(0))?)
        })
        .unwrap()
    };
    let before = changes();
    for (id, repo) in [("main", &main), ("second", &second)] {
        let v = verify(&db, id, "verified");
        assert_eq!(v["snapshotId"], "s1");
        assert_eq!(v["declaredCommit"], repo.sha);
        assert_eq!(v["snapshotCommit"], repo.sha);
        assert_eq!(v["gitCommit"]["sha"], repo.sha);
        assert_eq!(v["gitCommit"]["subject"], "同名提交");
        assert_eq!(
            v["gitCommit"]["committedAt"],
            repo.git(&["show", "-s", "--format=%cI", &repo.sha])
        );
    }
    assert_eq!(changes(), before);
}

#[test]
fn rejects_wrong_project_repo_build_and_stale_ledger() {
    let db = setup();
    let main = Repo::new(&db, "main");
    let second = Repo::new(&db, "second");
    second.build(main.record());
    let token = digest(&db, "main");
    for (project, dev, id) in [
        ("b", "main", "b1"),
        ("a", "second", "b1"),
        ("a", "main", "../b1"),
        ("a", "main", ""),
    ] {
        assert!(dws_build_commit_impl(&db, project, dev, id, &token).is_err());
    }
    assert!(dws_build_commit_impl(&db, "a", "main", "b1", "bad").is_err());
    let mut changed = main.record();
    changed["dirty"] = json!(true);
    main.build(changed);
    assert!(dws_build_commit_impl(&db, "a", "main", "b1", &token).is_err());
    verify(&db, "main", "dirty");
}

#[test]
fn verification_distinguishes_final_status_cleanliness_and_incomplete_records() {
    let db = setup();
    let repo = Repo::new(&db, "main");
    for (key, value, state) in [
        ("status", json!("failed"), "verified"),
        ("status", json!("running"), "incomplete"),
        ("status", json!("blocked"), "incomplete"),
        ("dirty", json!(true), "dirty"),
        ("dirty", json!("false"), "incomplete"),
        ("dirty", Value::Null, "incomplete"),
        ("commit", json!(&repo.sha[..8]), "incomplete"),
        ("snapshot", Value::Null, "incomplete"),
        (
            "shortCommit",
            json!(if repo.sha.starts_with("0000000") {
                "1111111"
            } else {
                "0000000"
            }),
            "conflict",
        ),
    ] {
        let mut build = repo.record();
        if value.is_null() {
            build.as_object_mut().unwrap().remove(key);
        } else {
            build[key] = value;
        }
        repo.build(build);
        verify(&db, "main", state);
    }
}

#[test]
fn conflicting_missing_or_non_commit_evidence_never_falls_back_to_head() {
    let db = setup();
    let repo = Repo::new(&db, "main");
    for (snapshot, state) in [
        (json!({"id":"other","commit":repo.sha}), "conflict"),
        (
            json!({"id":"s1","commit":repo.git(&["rev-parse","HEAD"])}),
            "conflict",
        ),
        (json!({"id":"s1"}), "incomplete"),
    ] {
        repo.snapshot(snapshot);
        assert!(verify(&db, "main", state)["gitCommit"].is_null());
    }
    fs::remove_file(repo.ledger().join("snapshots/s1.json")).unwrap();
    assert!(verify(&db, "main", "unavailable")["gitCommit"].is_null());
    for sha in ["a".repeat(40), repo.git(&["rev-parse", "HEAD:source"])] {
        let mut build = repo.record();
        build["commit"] = json!(sha);
        repo.build(build);
        repo.snapshot(json!({"id":"s1","commit":sha}));
        assert!(verify(&db, "main", "unavailable")["gitCommit"].is_null());
    }
}

#[test]
fn build_runner_binds_selected_snapshot_native_confirmation_and_receipt() {
    use task_dock_lib::commands::development_workspace::build_run::{run, BuildRequest};
    let db = setup();
    let repo = Repo::new(&db, "main");
    let snapshot = repo.ledger().join("snapshots/snap-01.json");
    fs::write(
        &snapshot,
        json!({"id":"snap-01","commit":repo.sha}).to_string(),
    )
    .unwrap();
    let script = repo.repo.join("scripts/taskdock-integration.mjs");
    fs::create_dir(script.parent().unwrap()).unwrap();
    fs::write(&script,r#"import fs from 'node:fs';
const [, , cmd, flag, snapshot, platformFlag, platform, shaFlag, expectedCommit, receipt] = process.argv;
if (cmd !== 'build' || flag !== '--snapshot' || platformFlag !== '--platform' || shaFlag !== '--expected-commit' || receipt !== '--desktop-receipt') process.exit(3);
fs.writeFileSync('tmp/integration/builds/b1/build.json',JSON.stringify({id:'b1',snapshot,platform,commit:expectedCommit,exitCode:0,status:'succeeded',dirty:false,artifacts:[{name:'app.exe'}]}));
console.log('TASKDOCK_BUILD_ID=b1');"#).unwrap();
    let mut req = BuildRequest {
        project_id: "a".into(),
        dev_project_id: "main".into(),
        snapshot: "snap-01".into(),
        commit: repo.sha.clone(),
        platform: "desktop".into(),
    };
    assert!(run(&db, &req, |_| false).is_err());
    assert_eq!(run(&db, &req, |msg| msg.contains(&repo.sha)).unwrap(), "b1");
    req.platform = "web --command".into();
    assert!(run(&db, &req, |_| panic!()).is_err());
    req.platform = "web".into();
    req.project_id = "b".into();
    assert!(run(&db, &req, |_| panic!()).is_err());
    req.project_id = "a".into();
    assert!(run(&db, &req, |_| {
        fs::write(&snapshot, "{}").unwrap();
        true
    })
    .is_err());
}
