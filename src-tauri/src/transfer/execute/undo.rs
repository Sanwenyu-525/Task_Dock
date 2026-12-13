//! 撤销只处理逐项成功时留下身份凭据的新文件。工作线程负责复核、执行及最终回写。

use super::*;
use std::collections::BTreeSet;
use std::sync::{mpsc, Mutex};

static UNDO_IN_FLIGHT: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub(super) struct UndoGuard(String);

impl UndoGuard {
    pub(super) fn acquire(id: &str) -> Option<Self> {
        UNDO_IN_FLIGHT
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_string())
            .then(|| Self(id.to_string()))
    }
}

impl Drop for UndoGuard {
    fn drop(&mut self) {
        UNDO_IN_FLIGHT
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}

/// 旧记录只有预估路径。多路径工作篮条目则必须持有每个成功落点各自的凭据。
pub(super) fn verified_undo_paths(row: &batches::BatchRow) -> AppResult<(Vec<String>, usize)> {
    if !matches!(row.status.as_str(), "completed" | "partial") || row.undo_kind != "recycle" {
        return Ok((Vec::new(), 0));
    }
    let entries: Vec<BatchEntry> = serde_json::from_str(&row.entries_json)?;
    let mut paths = Vec::new();
    let mut rejected = 0;
    for (path, proof) in batches::undo_identities(row) {
        let successful = entries.iter().any(|entry| {
            entry.item_id == proof.item_id
                && (entry.status == "sent" || entry.code == "FS_OP_PARTIAL")
                && entry.target.as_ref().is_none_or(|target| target == &path)
        });
        if successful && identity_matches(&path, &proof) {
            paths.push(path);
        } else {
            rejected += 1;
        }
    }
    Ok((paths, rejected))
}

pub(super) fn identity_matches(path: &str, proof: &batches::CreatedFile) -> bool {
    fw::transfer_identity(Path::new(path)).as_ref() == Some(&proof.identity)
}

fn has_recycle_bin(dir: &str) -> bool {
    use crate::recycle::volume;
    let Ok(actual) = std::fs::canonicalize(dir) else {
        return false;
    };
    let actual = fw::normalize_lexical(&actual);
    let drive = volume::volume_label_of_path(&actual.to_string_lossy());
    !volume::is_under_recycle_bin(&actual)
        && volume::known_bin_volumes()
            .iter()
            .any(|bin| bin.volume == drive && bin.root.is_dir())
}

fn declined(id: &str, message: &str) -> BatchUndoResult {
    BatchUndoResult {
        batch_id: id.to_string(),
        ok: false,
        moved: 0,
        message: message.into(),
    }
}

/// 不给普通删除重试入口留下裸路径。超时只结束 IPC 等待，互斥随作业执行体释放。
pub fn undo(app: &AppHandle, batch_id: &str) -> AppResult<BatchUndoResult> {
    let Some(guard) = UndoGuard::acquire(batch_id) else {
        return Ok(declined(batch_id, "撤销仍在进行中，请稍候"));
    };
    let row = batches::load_row(&app.state::<Arc<Db>>(), batch_id)?;
    if !matches!(row.undo_state.as_str(), "available" | "partial") {
        let message = if row.undo_state == "used" {
            "该批次已撤销过"
        } else {
            "没有可确认的新文件，无法撤销"
        };
        return Ok(declined(batch_id, message));
    }
    let (paths, _) = verified_undo_paths(&row)?;
    if paths.is_empty() {
        return Ok(declined(
            batch_id,
            "无法确认新文件身份，文件可能已被移动、替换或修改",
        ));
    }
    if !has_recycle_bin(&row.target_ref) {
        return Ok(declined(
            batch_id,
            "目标卷没有可核实的本机回收站，已保留文件",
        ));
    }
    let (sender, receiver) = mpsc::sync_channel(1);
    fsops::submit(
        app,
        fsops::JobSpec {
            kind: "delete",
            total: paths.len(),
            message: None,
            cancelable: true,
        },
        move |app, worker| {
            let _guard = guard;
            let result = undo_files(app, worker, &row, &paths);
            if let Err(error) = &result {
                tracing::warn!(
                    code = error.code(),
                    "工作篮撤销结果未能保存，请核对目标目录"
                );
            }
            fsops::finish(worker, worker.cancel_requested());
            fsops::emit_progress(app, worker);
            // 接收方超时退出后，工作线程仍会完成上面的状态回写。
            let _ = sender.send(result);
        },
    )?;
    match receiver.recv_timeout(UNDO_WAIT) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            Ok(declined(batch_id, "撤销已提交，文件任务仍在处理中"))
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Ok(declined(batch_id, "撤销任务已中止，请核对目标目录"))
        }
    }
}

fn undo_files(
    app: &AppHandle,
    worker: &fsops::JobHandle,
    row: &batches::BatchRow,
    paths: &[String],
) -> AppResult<BatchUndoResult> {
    let protected = fsops::protected_dirs_pub(app);
    let mut remaining = batches::undo_identities(row);
    let mut removed = Vec::new();
    let mut report = fw::FsOpReport::empty();
    let can_recycle = has_recycle_bin(&row.target_ref);
    for path in paths {
        if worker.should_stop() {
            break;
        }
        // 可能在队列或暂停中等待很久，实际执行前必须重新核对这一项。
        let entry = if can_recycle
            && remaining
                .get(path)
                .is_some_and(|p| identity_matches(path, p))
        {
            match fw::delete_paths(std::slice::from_ref(path), false, None, &protected) {
                Ok(mut result) => result.entries.pop(),
                Err(error) => Some(fw::FsEntryReport {
                    source: path.clone(),
                    target: None,
                    status: "failed",
                    reason: Some("文件移除失败".into()),
                    code: Some(error.code().into()),
                    stage: Some("recycle".into()),
                }),
            }
        } else {
            None
        };
        let entry = entry.unwrap_or_else(|| fw::FsEntryReport {
            source: path.clone(),
            target: None,
            status: "skipped",
            reason: Some("文件身份或回收站状态无法核实，未确认移除".into()),
            code: Some("FS_OP_UNVERIFIED".into()),
            stage: Some("prepare".into()),
        });
        if entry.status == "ok" {
            remaining.remove(path);
            removed.push(path.clone());
        }
        fsops::record_result(worker, fsops::entry_of(&entry));
        report.push(entry);
    }
    fsops::record_transfer_report(worker, Ok(report), paths, None);
    if removed.is_empty() {
        return Ok(declined(&row.id, "未确认移除任何新文件，请核对目标目录"));
    }
    if let Some(service) = app.try_state::<Arc<crate::recycle::RecycleService>>() {
        crate::recycle::note_deleted_paths(app, service.inner(), &removed);
    }
    let batch = batches::finish_undo(&app.state::<Arc<Db>>(), row, &remaining)?;
    if app.emit(BATCH_EVENT, &batch).is_err() {
        tracing::warn!("工作篮撤销结果已保存，状态通知发送失败");
    }
    let moved = removed.len();
    let message = if remaining.is_empty() {
        format!("已移除本次新建的 {moved} 个文件，能否恢复取决于系统设置")
    } else {
        format!(
            "已移除 {moved} 个文件，另有 {} 项未确认移除",
            remaining.len()
        )
    };
    Ok(BatchUndoResult {
        batch_id: row.id.clone(),
        ok: true,
        moved,
        message,
    })
}
