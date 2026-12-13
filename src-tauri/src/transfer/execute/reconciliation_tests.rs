//! 用真实迁移、作业句柄与逐项回执验证工作篮对账，不依赖 Tauri 窗口或真实等待。

use super::*;
use std::time::Duration;

pub(super) fn job(
    registry: &fsops::JobRegistry,
    kind: &'static str,
    total: usize,
) -> fsops::JobHandle {
    let handle = fsops::new_handle(fsops::JobSpec {
        kind,
        total,
        message: None,
        cancelable: true,
    });
    registry.insert(handle.clone());
    handle
}

pub(super) fn finish(handle: &fsops::JobHandle, entries: Vec<fw::FsEntryReport>, cancelled: bool) {
    let mut report = fw::FsOpReport::empty();
    for entry in entries {
        handle.record_created_file(&entry);
        report.push(entry);
    }
    fsops::record_transfer_report(handle, Ok(report), &[], None);
    fsops::finish(handle, cancelled);
}

pub(super) fn result(source: &str, target: &Path, status: &'static str) -> fw::FsEntryReport {
    fw::FsEntryReport {
        source: source.into(),
        target: Some(target.to_string_lossy().into_owned()),
        status,
        reason: (status != "ok").then(|| "本项未完成".into()),
        code: (status != "ok").then(|| "FS_OP_IO".into()),
        stage: None,
    }
}

pub(super) fn prepare(db: &Db, count: usize, dir: &Path) -> (Vec<String>, Plan) {
    let ids = (0..count)
        .map(|i| {
            store::add_items(
                db,
                vec![text_input(&format!("文件{i}"), &format!("正文{i}"))],
            )
            .unwrap()
            .items[0]
                .id
                .clone()
        })
        .collect::<Vec<_>>();
    let plan = plan_of(db, &ids, dir, &TransferOptions::default());
    (ids, plan)
}

pub(super) fn running(
    db: &Db,
    dir: &Path,
    plan: &Plan,
    handle: &fsops::JobHandle,
) -> batches::BatchRow {
    let target = TransferTarget::new("files", dir.to_string_lossy());
    let options = TransferOptions::default();
    let (pending, mut recorded) = prepare_batch(db, plan, dir, &target, &options, false).unwrap();
    assert!(!recorded.to_string().contains("正文"));
    attach_submitted(db, &pending.0, &mut recorded, &[handle.snapshot().id], None).unwrap();
    batches::load_row(db, &pending.0).unwrap()
}

#[test]
fn paused_monitor_deadline_keeps_running_until_late_success_and_only_one_commit() {
    let db = db();
    let dir = temp_dir("deadline");
    let (ids, plan) = prepare(&db, 1, &dir);
    let registry = fsops::JobRegistry::new();
    let handle = job(&registry, "write", 1);
    assert!(handle.begin_running(true));
    assert!(handle.pause());
    let row = running(&db, &dir, &plan, &handle);
    let (waiting, committed) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert!(!committed);
    assert_eq!(waiting.status, "running");
    assert_eq!(waiting.failed, 0);
    assert_eq!(waiting.undo_state, "unavailable");
    assert!(waiting.entries.is_empty());
    assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sending");
    assert!(handle.resume());
    let target = dir.join(&plan.written[0].name);
    std::fs::write(&target, "正文0").unwrap();
    finish(&handle, vec![result(&ids[0], &target, "ok")], false);
    let (done, committed) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert!(committed);
    assert_eq!(
        (done.status.as_str(), done.ok, done.failed),
        ("completed", 1, 0)
    );
    assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sent");
    assert_eq!(done.undo_state, "available");

    // 另一个刷新方已经拿到了相同旧行。即便注册表此时丢失，也不能再覆盖成功或撤销。
    batches::mark_undo_used(&db, &row.id).unwrap();
    let (again, committed) =
        reconcile(&db, &row, &fsops::JobRegistry::new(), Duration::ZERO).unwrap();
    assert!(!committed);
    assert_eq!(
        (again.status.as_str(), again.undo_state.as_str()),
        ("completed", "used")
    );
    assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sent");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn sqlite_failure_rolls_back_batch_and_every_item_then_reconciles_without_resubmission() {
    let dir = temp_dir("atomic");
    for table in ["transfer_items", "transfer_batches"] {
        let db = db();
        let (ids, plan) = prepare(&db, 2, &dir);
        let registry = fsops::JobRegistry::new();
        let handle = job(&registry, "write", 2);
        let row = running(&db, &dir, &plan, &handle);
        finish(
            &handle,
            vec![
                result(&ids[0], &dir.join(&plan.written[0].name), "ok"),
                result(&ids[1], &dir.join(&plan.written[1].name), "failed"),
            ],
            false,
        );
        db.with_conn(|conn| {
            conn.execute_batch(&format!(
                "CREATE TRIGGER block_finish BEFORE UPDATE ON {table}
                 WHEN NEW.status IN ('failed','partial')
                 BEGIN SELECT RAISE(ABORT,'injected failure'); END;"
            ))?;
            Ok(())
        })
        .unwrap();
        assert!(reconcile(&db, &row, &registry, Duration::ZERO).is_err());
        let unchanged = batches::get(&db, &row.id).unwrap();
        assert_eq!(unchanged.status, "running");
        assert!(unchanged.entries.is_empty());
        for id in &ids {
            assert_eq!(store::get(&db, id).unwrap().status, "sending");
        }
        db.with_conn(|conn| {
            conn.execute_batch("DROP TRIGGER block_finish")?;
            Ok(())
        })
        .unwrap();
        let (done, committed) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
        assert!(committed);
        assert_eq!((done.ok, done.failed, done.skipped), (1, 1, 0));
        assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sent");
        assert_eq!(store::get(&db, &ids[1]).unwrap().status, "failed");
        assert_eq!(retry_ids(&done.entries), vec![ids[1].clone()]);
        assert_eq!(registry.snapshots().len(), 1);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn interrupted_preparation_and_missing_registry_never_authorize_replay_or_undo() {
    let dir = temp_dir("interrupted");
    let db = db();
    let (ids, plan) = prepare(&db, 1, &dir);
    let target = TransferTarget::new("files", dir.to_string_lossy());
    let options = TransferOptions::default();
    let registry = fsops::JobRegistry::new();
    let (pending, _) = prepare_batch(&db, &plan, &dir, &target, &options, false).unwrap();
    let row = batches::load_row(&db, &pending.0).unwrap();
    assert!(!reconcile(&db, &row, &registry, Duration::ZERO).unwrap().1);
    assert!(prepare_batch(&db, &plan, &dir, &target, &options, false).is_err());
    assert_eq!(batches::list(&db, 20).unwrap().len(), 1);
    drop(pending);
    let (interrupted, _) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert_eq!(interrupted.skipped, 1);
    assert!(retry_ids(&interrupted.entries).is_empty());
    assert_eq!(store::get(&db, &ids[0]).unwrap().status, "ready");

    // 旧计划不能再次认领。当前状态须重新预览，并明确核对文件结果。
    assert!(prepare_batch(&db, &plan, &dir, &target, &options, false).is_err());
    let plan = plan_of(&db, &ids, &dir, &options);
    let preview = preview(&db, &dir, &ids, &target, &options).unwrap();
    assert_eq!(preview.review_items.len(), 1);
    assert_eq!(
        preview.review_items[0].target.as_ref(),
        Some(&target.target_ref)
    );
    let check = |key| crate::transfer::review::check(&plan.revisions, &target, &options, key);
    assert!(check(None).is_err());
    assert!(check(Some("stale")).is_err());
    assert!(check(Some(&preview.preview_key)).is_ok());
    let row = running(&db, &dir, &plan, &job(&registry, "write", 1));
    let (unknown, _) = reconcile(&db, &row, &fsops::JobRegistry::new(), Duration::ZERO).unwrap();
    assert_eq!((unknown.ok, unknown.failed, unknown.skipped), (0, 0, 1));
    assert!(unknown.message.contains("核对"));
    assert_eq!(unknown.undo_state, "unavailable");
    assert!(retry_ids(&unknown.entries).is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn cancellation_preserves_reported_success_and_accounts_for_every_missing_item() {
    let dir = temp_dir("cancel");
    let db = db();
    let (ids, plan) = prepare(&db, 2, &dir);
    let registry = fsops::JobRegistry::new();
    let handle = job(&registry, "write", 2);
    let row = running(&db, &dir, &plan, &handle);
    finish(
        &handle,
        vec![result(&ids[0], &dir.join(&plan.written[0].name), "ok")],
        true,
    );
    let (done, _) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert_eq!(
        (done.status.as_str(), done.ok, done.failed, done.skipped),
        ("partial", 1, 0, 1)
    );
    assert_eq!(store::get(&db, &ids[0]).unwrap().status, "sent");
    assert_eq!(store::get(&db, &ids[1]).unwrap().status, "ready");
    assert!(retry_ids(&done.entries).is_empty());
    assert!(prepare_batch(
        &db,
        &plan,
        &dir,
        &TransferTarget::new("files", dir.to_string_lossy()),
        &TransferOptions::default(),
        true,
    )
    .is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn copy_undo_only_uses_actual_renamed_file_and_rejects_changed_or_legacy_targets() {
    let dir = temp_dir("real-target");
    let db = db();
    let (ids, mut plan) = prepare(&db, 1, &dir);
    plan.written.clear();
    let source = dir.join("source").join("a.txt");
    let original = dir.join("a.txt");
    let actual = dir.join("a (2).txt");
    std::fs::write(&original, "用户原文件").unwrap();
    plan.copies.push(PlannedPath {
        item_id: ids[0].clone(),
        label: "a.txt".into(),
        path: source.to_string_lossy().into_owned(),
        is_dir: false,
        size: 1,
    });
    let registry = fsops::JobRegistry::new();
    let handle = job(&registry, "copy", 1);
    let row = running(&db, &dir, &plan, &handle);
    assert!(verified_undo_paths(&row).unwrap().0.is_empty());
    std::fs::write(&actual, "新文件").unwrap();
    finish(
        &handle,
        vec![result(&source.to_string_lossy(), &actual, "ok")],
        false,
    );
    let (done, _) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert_eq!(done.undo_state, "available");
    let mut current = batches::load_row(&db, &row.id).unwrap();
    let (paths, rejected) = verified_undo_paths(&current).unwrap();
    assert_eq!(paths, vec![actual.to_string_lossy().into_owned()]);
    assert_eq!(rejected, 0);
    std::fs::write(&actual, "用户后来修改的内容").unwrap();
    assert_eq!(verified_undo_paths(&current).unwrap(), (vec![], 1));
    current.undo_payload_json = json!({"paths": [original]}).to_string();
    assert!(verified_undo_paths(&current).unwrap().0.is_empty());
    assert_eq!(batches::row_to_batch(current).undo_state, "unavailable");
    assert_eq!(std::fs::read_to_string(&original).unwrap(), "用户原文件");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn overwrite_and_partial_moves_are_neither_undoable_nor_replayed() {
    let dir = temp_dir("non-replay");
    for moving in [false, true] {
        let db = db();
        let (ids, mut plan) = prepare(&db, 1, &dir);
        let registry = fsops::JobRegistry::new();
        let (kind, source, status, options) = if moving {
            plan.written.clear();
            let source = dir.join("old.txt").to_string_lossy().into_owned();
            plan.moves.push(PlannedPath {
                item_id: ids[0].clone(),
                label: "old.txt".into(),
                path: source.clone(),
                is_dir: false,
                size: 1,
            });
            (
                "move",
                source,
                "partial",
                TransferOptions {
                    file_operation: "move".into(),
                    ..Default::default()
                },
            )
        } else {
            (
                "write",
                ids[0].clone(),
                "ok",
                TransferOptions {
                    conflict: "overwrite".into(),
                    ..Default::default()
                },
            )
        };
        let path = if moving {
            dir.join("old.txt")
        } else {
            dir.join(&plan.written[0].name)
        };
        let handle = job(&registry, kind, 1);
        let target = TransferTarget::new("files", dir.to_string_lossy());
        let (pending, mut recorded) =
            prepare_batch(&db, &plan, &dir, &target, &options, false).unwrap();
        attach_submitted(
            &db,
            &pending.0,
            &mut recorded,
            &[handle.snapshot().id],
            None,
        )
        .unwrap();
        let row = batches::load_row(&db, &pending.0).unwrap();
        std::fs::write(&path, "已落地").unwrap();
        finish(&handle, vec![result(&source, &path, status)], false);
        let (done, _) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
        assert_eq!(done.undo_state, "unavailable");
        assert!(retry_ids(&done.entries).is_empty());
        if moving {
            assert_eq!(done.status, "partial");
            assert!(done.message.contains("核对"));
        } else {
            assert_eq!(done.ok, 1);
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn failed_second_submission_keeps_merged_success_and_retries_only_rejected_items() {
    let dir = temp_dir("submit");
    let db = db();
    let (ids, _) = prepare(&db, 3, &dir);
    let options = TransferOptions {
        text_mode: "merge".into(),
        ..Default::default()
    };
    let mut plan = plan_of(&db, &ids[..2], &dir, &options);
    plan.copies.push(PlannedPath {
        item_id: ids[2].clone(),
        label: "file".into(),
        path: dir.join("file").to_string_lossy().into_owned(),
        is_dir: false,
        size: 1,
    });
    let target = TransferTarget::new("files", dir.to_string_lossy());
    let (pending, mut recorded) =
        prepare_batch(&db, &plan, &dir, &target, &options, false).unwrap();
    let registry = fsops::JobRegistry::new();
    let handle = job(&registry, "write", 1);
    attach_submitted(
        &db,
        &pending.0,
        &mut recorded,
        &[handle.snapshot().id],
        Some("队列满"),
    )
    .unwrap();
    let row = batches::load_row(&db, &pending.0).unwrap();
    finish(
        &handle,
        vec![result(&ids[0], &dir.join(&plan.written[0].name), "ok")],
        false,
    );
    let (done, _) = reconcile(&db, &row, &registry, Duration::ZERO).unwrap();
    assert_eq!((done.total, done.ok, done.failed), (3, 2, 1));
    assert_eq!(retry_ids(&done.entries), vec![ids[2].clone()]);
    assert_eq!(store::get(&db, &ids[1]).unwrap().status, "sent");
    std::fs::remove_dir_all(dir).unwrap();
}
