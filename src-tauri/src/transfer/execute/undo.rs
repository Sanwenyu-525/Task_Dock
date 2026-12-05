//! 发送执行：undo 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 已提交删除任务后等待真实终态；超时返回 None（由调用方如实报告「仍在进行」）。
pub(crate) fn wait_job(registry: &fsops::JobRegistry, job_id: &str) -> Option<fsops::JobSnapshot> {
    let deadline = std::time::Instant::now() + UNDO_WAIT;
    loop {
        let snapshot = registry.get(job_id).map(|handle| handle.snapshot());
        match &snapshot {
            Some(s)
                if matches!(
                    s.status.as_str(),
                    "completed" | "partial" | "failed" | "cancelled"
                ) =>
            {
                return snapshot
            }
            None => return None,
            _ => {}
        }
        if std::time::Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// 撤销进行中的批次 id：避免用户连点造成重复删除任务（状态列没有 running，
/// 迁移 79 的 CHECK 白名单不允许扩展；这里用进程内互斥保证幂等）。
pub(crate) static UNDO_IN_FLIGHT: std::sync::Mutex<Option<std::collections::HashSet<String>>> =
    std::sync::Mutex::new(None);

pub(crate) fn undo_lock(batch_id: &str) -> bool {
    let mut guard = UNDO_IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
    let set = guard.get_or_insert_with(Default::default);
    set.insert(batch_id.to_string())
}

pub(crate) fn undo_unlock(batch_id: &str) {
    let mut guard = UNDO_IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(set) = guard.as_mut() {
        set.remove(batch_id);
    }
}

/// 撤销：只把「本批次新生成/复制出的文件」移入回收站；移动类操作不承诺撤销。
///
/// 只有文件任务真实到达终态、且确有文件被移入回收站时才标记 `used`；
/// 失败保留 `available`，用户可以再次撤销。
pub fn undo(app: &AppHandle, batch_id: &str) -> AppResult<BatchUndoResult> {
    let db = app.state::<Arc<Db>>().inner().clone();
    let row = batches::load_row(&db, batch_id)?;
    if !undo_lock(batch_id) {
        return Ok(BatchUndoResult {
            batch_id: batch_id.to_string(),
            ok: false,
            moved: 0,
            message: "撤销仍在进行中，请稍候".into(),
        });
    }
    let result = undo_locked(app, &db, &row);
    undo_unlock(batch_id);
    result
}

pub(crate) fn undo_locked(
    app: &AppHandle,
    db: &Db,
    row: &batches::BatchRow,
) -> AppResult<BatchUndoResult> {
    let batch_id = row.id.clone();
    if row.undo_state != "available" && row.undo_state != "partial" {
        return Ok(BatchUndoResult {
            batch_id: batch_id.to_string(),
            ok: false,
            moved: 0,
            message: match row.undo_state.as_str() {
                "used" => "该批次已撤销过".into(),
                _ => "该批次包含移动操作或没有可撤销的文件".into(),
            },
        });
    }
    let existing: Vec<String> = batches::undo_paths(row)
        .into_iter()
        .filter(|p| Path::new(p).exists())
        .collect();
    if existing.is_empty() {
        return Ok(BatchUndoResult {
            batch_id: batch_id.clone(),
            ok: false,
            moved: 0,
            message: "可撤销的文件已被移动或删除".into(),
        });
    }
    let protected = fsops::protected_dirs_pub(app);
    let existing_count = existing.len();
    let snapshot = fsops::start_delete(app, existing, false, protected, None)?;
    let job_id = snapshot.id.clone();
    let registry = app.state::<Arc<fsops::JobRegistry>>().inner().clone();
    let Some(terminal) = wait_job(&registry, &job_id) else {
        // 超时：保持 available（用户可再点一次），不提前标记 used、也不谎报成功。
        return Ok(BatchUndoResult {
            batch_id,
            ok: false,
            moved: 0,
            message: "撤销已提交，文件任务仍在处理中".into(),
        });
    };
    let report = registry.get(&job_id).and_then(|handle| handle.report());
    let moved = report
        .as_ref()
        .map(|r| r.entries.iter().filter(|e| e.status == "ok").count())
        .unwrap_or(0);
    let failed = report
        .as_ref()
        .map(|r| r.entries.iter().filter(|e| e.status != "ok").count())
        .unwrap_or_else(|| {
            if terminal.status == "completed" {
                0
            } else {
                existing_count
            }
        });
    let (state, ok, message) = if moved > 0 && failed == 0 {
        ("used", true, format!("已把 {moved} 个生成文件移入回收站"))
    } else if moved > 0 {
        (
            "partial",
            true,
            format!("已撤销 {moved} 项，{failed} 项未能移入回收站"),
        )
    } else {
        (
            "available",
            false,
            format!("撤销未完成：{failed} 个文件未能移入回收站"),
        )
    };
    batches::set_undo_state(db, &batch_id, state)?;
    if let Ok(batch) = batches::get(db, &batch_id) {
        let _ = app.emit(BATCH_EVENT, &batch);
    }
    Ok(BatchUndoResult {
        batch_id,
        ok,
        moved,
        message,
    })
}
