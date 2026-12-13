//! 一个工作篮条目对应多个路径时的回执、重试、在途保护和撤销边界。

use super::reconciliation_tests::{finish, job, prepare, result, running};
use super::*;
use std::time::Duration;

#[test]
fn review_uses_batch_time_even_if_quick_restore_reverses_rows() {
    let db = db();
    let mut item = store::add_items(&db, vec![text_input("核对", "内容")])
        .unwrap()
        .items
        .remove(0);
    item.error_code = "FS_OP_UNKNOWN".into();
    let results = serde_json::json!([{
        "itemId": item.id, "label":"核对", "status":"skipped",
        "code":item.error_code, "message":"", "target":null
    }])
    .to_string();
    db.with_conn(|conn| {
        let add = |id, time| {
            conn.execute(
                "INSERT INTO transfer_batches
                 (id,target_module,target_ref,operation,status,results_json,created_at,updated_at)
                 VALUES (?1,'files',?1,'copy','partial',?2,?3,?3)",
                rusqlite::params![id, results, time],
            )
        };
        add("latest", "2026-12-12")?;
        add("first", "2026-12-11")?;
        let target = || {
            crate::transfer::review::required(conn, std::slice::from_ref(&item))
                .unwrap()
                .remove(0)
                .target
        };
        assert_eq!(target().as_deref(), Some("latest"));
        add("ambiguous", "2026-12-12")?;
        assert_eq!(target(), None);
        Ok(())
    })
    .unwrap();
}

#[test]
fn clipboard_paths_share_one_item_but_keep_all_successful_file_proofs() {
    for second in ["ok", "failed"] {
        let dir = temp_dir("clipboard");
        let db = db();
        let (ids, mut plan) = prepare(&db, 1, &dir);
        plan.written.clear();
        let mut results = Vec::new();
        for (name, status) in [("a.txt", "ok"), ("b.txt", second)] {
            let source = dir
                .join("sources")
                .join(name)
                .to_string_lossy()
                .into_owned();
            let path = dir.join(name);
            if status == "ok" {
                std::fs::write(&path, name).unwrap();
            }
            results.push(result(&source, &path, status));
            plan.copies.push(PlannedPath {
                item_id: ids[0].clone(),
                label: "剪贴板文件".into(),
                path: source,
                is_dir: false,
                size: 1,
            });
        }
        let registry = fsops::JobRegistry::new();
        let handle = job(&registry, "copy", 2);
        let row = running(&db, &dir, &plan, &handle);
        finish(&handle, results, false);
        let (batch, _) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
        assert_eq!((batch.total, batch.entries.len()), (1, 1));
        assert!(batch.entries[0].target.is_none());
        assert!(batch.entries[0].message.contains("共 2 个文件"));
        assert!(retry_ids(&batch.entries).is_empty());
        let done = batches::load_row(&db, &row.id).unwrap();
        let (paths, rejected) = verified_undo_paths(&done).unwrap();
        assert_eq!(rejected, 0);
        if second == "ok" {
            assert_eq!((batch.ok, paths.len()), (1, 2));
            assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sent");
            let mut remaining = batches::undo_identities(&done);
            remaining.remove(&paths[0]);
            assert_eq!(
                batches::finish_undo(&db, &done, &remaining)
                    .unwrap()
                    .undo_state,
                "partial"
            );
            let current = batches::load_row(&db, &row.id).unwrap();
            assert_eq!(verified_undo_paths(&current).unwrap().0, paths[1..]);
        } else {
            assert_eq!(
                (batch.status.as_str(), batch.skipped, paths.len()),
                ("partial", 1, 1)
            );
            assert_eq!(store::get(&db, &ids[0]).unwrap().status, "ready");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn active_claim_blocks_rebuild_and_an_interrupted_attachment_can_be_reconciled() {
    let dir = temp_dir("claim");
    let db = db();
    let (ids, plan) = prepare(&db, 1, &dir);
    let target = TransferTarget::new("files", dir.to_string_lossy());
    let (pending, mut recorded) = prepare_batch(
        &db,
        &plan,
        &dir,
        &target,
        &TransferOptions::default(),
        false,
    )
    .unwrap();
    let patch = crate::transfer::TransferItemPatch {
        status: Some("ready".into()),
        ..Default::default()
    };
    assert!(store::update(&db, &ids[0], &patch).is_err());
    assert!(store::remove(&db, &ids).is_err());
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER bad_attach BEFORE UPDATE ON transfer_batches
          WHEN NEW.status = 'running' BEGIN SELECT RAISE(ABORT,'injected'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    let registry = fsops::JobRegistry::new();
    let handle = job(&registry, "write", 1);
    assert!(handle.begin_running(true));
    let jobs = [handle.snapshot().id];
    assert!(attach_submitted(&db, &pending.0, &mut recorded, &jobs, None).is_err());
    cancel_submitted(&registry, &pending.0, &jobs, true);
    assert_eq!(handle.snapshot().status, "cancelling");
    let active = batches::active_ids(&db).unwrap();
    assert_eq!(active, vec![pending.0.clone()]);
    drop(pending);
    let row = batches::load_row(&db, &active[0]).unwrap();
    let (waiting, committed) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert_eq!(waiting.status, "pending");
    assert!(!committed);
    assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sending");
    assert!(store::remove(&db, &ids).is_err());
    finish(
        &handle,
        vec![result(&ids[0], &dir.join(&plan.written[0].name), "ok")],
        true,
    );
    let (batch, _) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert_eq!(batch.ok, 1);
    assert_eq!(batch.undo_state, "unavailable");
    assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sent");
    assert!(batches::active_ids(&db).unwrap().is_empty());
    assert_eq!(store::update(&db, &ids[0], &patch).unwrap().status, "ready");
    assert_eq!(store::remove(&db, &ids).unwrap(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn non_overwrite_commit_preserves_late_target_and_cleans_staging() {
    let dir = temp_dir("no-replace");
    let path = dir.join("late.txt");
    std::fs::write(&path, "晚到的原文件").unwrap();
    // 直接进写透与提交层，模拟完成 exists 检查后目标被创建。
    assert!(fsops::write_atomic(&path, Some("本次写入"), None, false).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "晚到的原文件");
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    fsops::write_atomic(&path, Some("允许覆盖"), None, true).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "允许覆盖");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn proof_precedes_batch_settlement_and_remains_required_after_queueing() {
    let dir = temp_dir("proof");
    let db = db();
    let (ids, plan) = prepare(&db, 1, &dir);
    let registry = fsops::JobRegistry::new();
    let handle = job(&registry, "write", 1);
    let row = running(&db, &dir, &plan, &handle);
    let path = dir.join(&plan.written[0].name);
    std::fs::write(&path, "原始写入").unwrap();
    finish(&handle, vec![result(&ids[0], &path, "ok")], false);
    std::fs::write(&path, "在整个批次结束前被改写").unwrap();
    reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    let done = batches::load_row(&db, &row.id).unwrap();
    assert_eq!(verified_undo_paths(&done).unwrap(), (Vec::new(), 1));
    let proofs = batches::undo_identities(&done);
    let (path, proof) = proofs.iter().next().unwrap();
    assert!(!identity_matches(path, proof));
    let guard = UndoGuard::acquire(&row.id).unwrap();
    assert!(UndoGuard::acquire(&row.id).is_none());
    drop(guard);
    assert!(UndoGuard::acquire(&row.id).is_some());
    std::fs::remove_dir_all(dir).unwrap();
}
