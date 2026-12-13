//! P2 第三轮：项目任务关联新增的事务边界与失败无残留。
//!
//! 覆盖 deviate：独立写入口 `workspace_task_link_add_impl` 必须在一个
//! `BEGIN IMMEDIATE` 写事务内完成「归档状态检查 + 任务存在检查 + INSERT」；
//! 已有事务内的调用者继续复用 `workspace_task_link_add_tx`，不得嵌套事务。

use super::*;
use std::sync::mpsc;
use std::time::Duration;

fn insert_task(db: &Db, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?1, ?1, ?2, ?2)",
            params![id, now_iso()],
        )?;
        Ok(())
    })
    .unwrap();
}

fn link_count(db: &Db, project_id: &str) -> i64 {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT count(*) FROM workspace_task_links WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )
        .map_err(AppError::from)
    })
    .unwrap()
}

/// `_impl` 走独立写事务，但 `_tx` 仍可安全复用调用方已开启的事务（无嵌套 BEGIN）。
#[test]
fn tx_variant_reuses_callers_transaction_and_stays_idempotent() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "事务复用项目", "general");
    insert_task(&db, "tx-task");

    db.with_transaction(|conn| {
        workspace_task_link_add_tx(conn, &project.id, "tx-task")?;
        // 重复关联仍在同一事务内幂等，不触发第二次 BEGIN。
        workspace_task_link_add_tx(conn, &project.id, "tx-task")?;
        Ok(())
    })
    .unwrap();

    assert_eq!(link_count(&db, &project.id), 1);
}

#[test]
fn normal_add_is_idempotent_and_rejects_missing_task_without_partial_rows() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "正常项目", "general");
    insert_task(&db, "ok-task");

    workspace_task_link_add_impl(&db, &project.id, "ok-task").unwrap();
    workspace_task_link_add_impl(&db, &project.id, "ok-task").unwrap();
    assert_eq!(link_count(&db, &project.id), 1);

    // 任务不存在：NotFound，且不留下部分关联行。
    assert!(matches!(
        workspace_task_link_add_impl(&db, &project.id, "missing-task").unwrap_err(),
        AppError::NotFound(_)
    ));
    assert_eq!(link_count(&db, &project.id), 1);

    // 项目不存在：错误语义保持 NotFound，同样不落行。
    assert!(matches!(
        workspace_task_link_add_impl(&db, "missing-project", "ok-task").unwrap_err(),
        AppError::NotFound(_)
    ));
    assert_eq!(link_count(&db, &project.id), 1);
}

#[test]
fn archived_project_rejects_add_with_validation_and_keeps_relations() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "归档项目", "general");
    insert_task(&db, "before-archive");
    insert_task(&db, "after-archive");
    workspace_task_link_add_impl(&db, &project.id, "before-archive").unwrap();
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();

    match workspace_task_link_add_impl(&db, &project.id, "after-archive").unwrap_err() {
        AppError::Validation(message) => {
            assert!(
                message.contains("归档") && message.contains("只读"),
                "{message}"
            )
        }
        other => panic!("expected archived validation, got {other}"),
    }
    // 归档只拒绝新写入：已有关系不被回滚或删除。
    assert_eq!(link_count(&db, &project.id), 1);
}

/// 独立 SQLite 连接：归档事务先持有 `BEGIN IMMEDIATE`，新增随后进入。
///
/// - 正确实现：新增在拿到写锁后才读归档状态，因此看到 `archived` 并拒绝；
/// - 旧实现（`with_conn` 无事务）：新增先读到 `active` 快照，INSERT 阻塞到归档
///   提交后仍会成功，产生「归档后新增」的关联行。
///
/// 该握手是确定性的：归档线程先持锁并等待新增发起，再更新状态并提交。
#[test]
fn concurrent_archive_blocks_add_that_starts_while_lock_is_held() {
    let dir = temp_dir("task-link-concurrent-archive");
    let path = dir.join("task-dock.sqlite");
    let db = Db::open(&path).unwrap();
    let project = create_project(&db, "并发归档项目", "general");
    insert_task(&db, "concurrent-task");

    let archive_db = Db::open(&path).unwrap();
    let project_id = project.id.clone();
    let (ready_tx, ready_rx) = mpsc::channel::<()>();
    let archiver = std::thread::spawn(move || -> AppResult<()> {
        let conn = archive_db.open_worker_connection()?;
        conn.execute_batch("BEGIN IMMEDIATE")?;
        ready_tx.send(()).expect("通知新增发起");
        // 让新增真正进入写事务等待；200ms 远小于 busy_timeout(5s)。
        std::thread::sleep(Duration::from_millis(200));
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
            params![project_id],
        )?;
        conn.execute_batch("COMMIT")?;
        Ok(())
    });

    ready_rx.recv().expect("归档锁已持有");
    let result = workspace_task_link_add_impl(&db, &project.id, "concurrent-task");
    archiver
        .join()
        .expect("归档线程无 panic")
        .expect("归档事务提交");

    match result.unwrap_err() {
        AppError::Validation(message) => {
            assert!(
                message.contains("归档") && message.contains("只读"),
                "{message}"
            )
        }
        other => panic!("expected archived validation after concurrent archive, got {other}"),
    }
    assert_eq!(
        link_count(&db, &project.id),
        0,
        "归档完成后不得留下新增关联"
    );
    let status: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT status FROM workspace_projects WHERE id = ?1",
                params![project.id],
                |row| row.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(status, "archived");
}
