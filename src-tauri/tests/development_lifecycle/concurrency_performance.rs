//! LC07 uses separate Db connections to one on-disk WAL database. Timings are
//! opt-in observations, not CI timing assertions or native WebView measurements.
use super::super::{request, seed_lifecycle_fixture, Db};
use super::{graph, graph_input, link_input, links, Actor};
use std::path::PathBuf;
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};
use task_dock_lib::development_lifecycle::list_items;
use task_dock_lib::error::AppError;

struct TestDirectory(PathBuf);
impl TestDirectory {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("taskdock-lifecycle-bench-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn db(&self) -> Db {
        Db::open(&self.0.join("test.db")).unwrap()
    }
}
impl Drop for TestDirectory {
    fn drop(&mut self) {
        // Only the UUID directory created by this guard; never a workspace path.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn archive_holds_write_lock_first(archive_sql: &'static str) {
    let directory = TestDirectory::new();
    let archiver = Arc::new(directory.db());
    seed_lifecycle_fixture(&archiver);
    let writer = Arc::new(directory.db());
    let journal: String = archiver
        .with_read(|conn| Ok(conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?))
        .unwrap();
    assert_eq!(journal.to_ascii_lowercase(), "wal");
    let (held_tx, held_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let (started_tx, started_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let first = archiver.clone();
    let archive = std::thread::spawn(move || {
        first.with_transaction(|conn| {
            conn.execute(archive_sql, [])?;
            held_tx.send(()).unwrap();
            release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            Ok(())
        })
    });
    held_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let second = writer.clone();
    let waiting = std::thread::spawn(move || {
        started_tx.send(()).unwrap();
        let result = links::link(
            &second,
            &Actor::ui(),
            &link_input("i1", "feature", "f1", "implemented_by", "contended"),
        );
        done_tx.send(result.is_ok()).unwrap();
        result
    });
    started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    // Observation of intentional contention, not a delay in production code.
    let while_locked = done_rx.recv_timeout(Duration::from_millis(80));
    release_tx.send(()).unwrap();
    archive.join().unwrap().unwrap();
    let result = waiting.join().unwrap();
    assert!(matches!(while_locked, Err(mpsc::RecvTimeoutError::Timeout)));
    assert!(matches!(
        result,
        Err(AppError::Forbidden(_) | AppError::Validation(_))
    ));
    let rows: i64 = writer
        .with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM collab_issue_feature_links", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(
        rows, 0,
        "Write must re-check archive state after obtaining its write transaction"
    );
    println!(
        "LIFECYCLE_CONCURRENCY {}",
        serde_json::json!({"archiveSql":archive_sql,"connections":2,"journal":journal,"blockedDuringArchive":true,"rejectedAfterCommit":true,"partialRelations":rows})
    );
}

#[test]
fn root_archive_committed_before_waiting_relation_write_is_observed() {
    archive_holds_write_lock_first("UPDATE workspace_projects SET status='archived' WHERE id='a'");
}
#[test]
fn plan_archive_committed_before_waiting_relation_write_is_observed() {
    archive_holds_write_lock_first("UPDATE planning_projects SET archived=1 WHERE id='current'");
}

#[test]
fn concurrent_create_linked_feature_same_operation_across_connections_commits_once() {
    let directory = TestDirectory::new();
    let first_db = Arc::new(directory.db());
    seed_lifecycle_fixture(&first_db);
    let second_db = Arc::new(directory.db());
    let journal: String = first_db
        .with_read(|conn| Ok(conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?))
        .unwrap();
    assert_eq!(journal.to_ascii_lowercase(), "wal");

    let before = super::linked_feature_effect_counts(&first_db);
    let start = Arc::new(std::sync::Barrier::new(3));
    let first_start = start.clone();
    let second_start = start.clone();
    let first = first_db.clone();
    let second = second_db.clone();
    let first_call = std::thread::spawn(move || {
        let request = super::linked_feature_request("concurrent-unknown");
        first_start.wait();
        links::create_feature(&first, &Actor::ui(), &request)
    });
    let second_call = std::thread::spawn(move || {
        let request = super::linked_feature_request("concurrent-unknown");
        second_start.wait();
        links::create_feature(&second, &Actor::ui(), &request)
    });
    start.wait();
    let first_result = first_call.join().unwrap().unwrap();
    let second_result = second_call.join().unwrap().unwrap();
    assert_ne!(first_result.replayed, second_result.replayed);
    assert_eq!(first_result.feature_id, second_result.feature_id);
    assert_eq!(first_result.link.id, second_result.link.id);
    assert_eq!(super::linked_feature_effect_counts(&first_db), before.map(|n| n + 1));
    assert_eq!(super::linked_feature_effect_counts(&second_db), before.map(|n| n + 1));
}

fn measured(name: &str, samples: usize, mut run: impl FnMut()) {
    for _ in 0..5 {
        run();
    }
    let mut values = Vec::with_capacity(samples);
    for _ in 0..samples {
        let started = Instant::now();
        run();
        values.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    values.sort_by(f64::total_cmp);
    let p95 = values[((samples as f64 * 0.95).ceil() as usize).saturating_sub(1)];
    println!(
        "LIFECYCLE_BENCH {}",
        serde_json::json!({"name":name,"channel":"production-domain-service/on-disk-warm-WAL","warmup":5,"samples":samples,
        "minMs":values[0],"medianMs":values[samples/2],"p95Ms":p95,"maxMs":values[samples-1],"timingGate":false,"nativeUiTiming":false})
    );
}

#[test]
#[ignore = "专项记录 warm first-page p95；使用 --ignored --nocapture，不作为 CI 时间门限"]
fn benchmark_1000_work_items_first_page() {
    let directory = TestDirectory::new();
    let db = directory.db();
    seed_lifecycle_fixture(&db);
    db.with_transaction(|conn| {
        let mut insert = conn.prepare("INSERT INTO collab_issues(id,project_id,kind,title,description,created_at,updated_at) VALUES (?1,'current','feature',?2,'性能夹具','2026-12-05','2026-12-05')")?;
        for index in 0..989 { insert.execute(rusqlite::params![format!("bench-{index}"),format!("工作项 {index}")])?; }
        Ok(())
    }).unwrap();
    let request = task_dock_lib::development_lifecycle::LifecycleRequest {
        limit: Some(50),
        ..request()
    };
    measured("1000-work-items-first-page-50", 30, || {
        let page = list_items(&db, &request).unwrap();
        assert_eq!(page.coverage.total, Some(1000));
        assert_eq!(page.items.len(), 50);
        assert!(page.next_cursor.is_some() && page.coverage.truncated);
    });
}

#[test]
#[ignore = "专项记录 80-node neighborhood p95；不作为 CI 时间门限"]
fn benchmark_80_node_graph_and_hard_caps() {
    let directory = TestDirectory::new();
    let db = directory.db();
    seed_lifecycle_fixture(&db);
    db.with_transaction(|conn| {
        for index in 0..78 {
            let id = format!("graph-feature-{index}");
            conn.execute("INSERT INTO planning_features(id,project_id,title,created_at,updated_at) VALUES (?1,'current',?2,'2026-12-05','2026-12-05')",rusqlite::params![id,format!("邻接功能 {index}")])?;
            conn.execute("INSERT INTO collab_issue_feature_links(id,workspace_project_id,issue_id,feature_id,relation,created_by,created_at) VALUES (?1,'a','i1',?2,'implemented_by','local-user','2026-12-05')",rusqlite::params![format!("graph-link-{index}"),id])?;
        }
        Ok(())
    }).unwrap();
    let actor = Actor::ui();
    let mut input = graph_input("issue", "i1", 1);
    input.max_nodes = Some(80);
    input.max_edges = Some(160);
    measured("80-node-one-hop-graph", 20, || {
        let page = graph::graph(&db, &actor, &input).unwrap();
        assert_eq!(page.nodes.len(), 80);
        assert_eq!(page.edges.len(), 79);
        assert!(!page.coverage.truncated);
    });
    input.max_nodes = Some(40);
    input.max_edges = Some(25);
    let capped = graph::graph(&db, &actor, &input).unwrap();
    assert!(capped.nodes.len() <= 40 && capped.edges.len() <= 25 && capped.coverage.truncated);
    println!(
        "LIFECYCLE_GRAPH_CAP {}",
        serde_json::json!({"nodeCap":40,"edgeCap":25,"nodes":capped.nodes.len(),"edges":capped.edges.len(),"truncated":capped.coverage.truncated})
    );
}
