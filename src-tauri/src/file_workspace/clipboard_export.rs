//! Explicit file export from File Workspace; independent of its internal clipboard.
//!
//! 语义边界：
//! - 只写 CF_HDROP 文件对象，不写 CUT 标记，不动内部文件剪贴板；
//! - 路径元数据检查与剪贴板写入在**同一个**原生任务内完成，调用方等待有截止时间；
//! - 执行槽只在原生任务真正返回（含 panic 展开）后释放：超时只放弃等待，不取消工作，
//!   也不允许超时后再启动第二个重复任务。
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;

use super::paths::{ensure_not_protected, path_key, validate_abs_path};
use crate::clipboard::platform::{self, ClipboardPayload, WriteOutcome};
use crate::clipboard::MAX_FILE_COUNT;
use crate::error::AppResult;

/// 调用方等待上限。超过即返回 `Timeout`；原生任务继续持槽直到真实返回。
pub const EXPORT_DEADLINE: Duration = Duration::from_secs(6);

/// 导出结果状态。前端按 `status` 映射文案，不解析错误字符串。
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum ClipboardExport {
    Written { copied: usize, requested: usize },
    Empty,
    TooMany { limit: usize },
    InvalidPath,
    UnavailablePath,
    ProtectedPath,
    /// 剪贴板序列号已变化（用户复制了新内容），本次没有覆盖对方。
    Changed,
    /// 已有导出任务仍在执行；本次没有启动第二个任务。
    Busy,
    /// 调用方等待超时；原生任务仍在执行并持续占槽。
    Timeout,
    /// 当前平台没有 CF_HDROP 写入能力。
    Unsupported,
    /// 平台写入失败（含系统剪贴板被其他程序占用）。
    WriteFailed,
}

/// 单任务执行槽。释放只由持有 `ExportReservation` 的原生任务结束触发。
#[derive(Default)]
pub struct ExportSlot {
    running: AtomicBool,
}

/// 执行槽凭证；`Drop` 时释放（正常返回或 panic 展开都会释放）。
pub struct ExportReservation {
    slot: Arc<ExportSlot>,
}

impl Drop for ExportReservation {
    fn drop(&mut self) {
        self.slot.running.store(false, Ordering::Release);
    }
}

impl ExportSlot {
    /// 非阻塞占用执行槽；已占用时返回 `None`，调用方按 `Busy` 处理。
    pub fn try_reserve(self: &Arc<Self>) -> Option<ExportReservation> {
        if self
            .running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return None;
        }
        Some(ExportReservation {
            slot: Arc::clone(self),
        })
    }
}

/// 在独立原生线程执行导出，调用方最多等待 `deadline`。
///
/// 线程创建失败时不启动任何工作并立即释放执行槽；等待超时只返回 `Timeout`，
/// 工作线程继续持有执行槽直到 `work` 真正返回。
pub fn dispatch(
    slot: &Arc<ExportSlot>,
    deadline: Duration,
    work: impl FnOnce() -> ClipboardExport + Send + 'static,
) -> ClipboardExport {
    let Some(reservation) = slot.try_reserve() else {
        return ClipboardExport::Busy;
    };
    let (sender, receiver) = mpsc::channel();
    let spawn = std::thread::Builder::new()
        .name("fw-system-file-export".into())
        .spawn(move || {
            let _reservation = reservation;
            let _ = sender.send(work());
        });
    if spawn.is_err() {
        // 闭包（含执行槽凭证）随 spawn 失败被丢弃并释放；没有启动重复任务。
        return ClipboardExport::WriteFailed;
    }
    match receiver.recv_timeout(deadline) {
        Ok(result) => result,
        Err(RecvTimeoutError::Timeout) => ClipboardExport::Timeout,
        // 工作线程 panic 后凭证已随栈展开释放；不得把内部失败冒充成功。
        Err(RecvTimeoutError::Disconnected) => ClipboardExport::WriteFailed,
    }
}

/// 生产入口：路径存在性检查使用真实元数据。
pub fn export_paths(
    paths: &[String],
    protected: &[PathBuf],
    write: impl FnOnce(&ClipboardPayload) -> AppResult<WriteOutcome>,
) -> ClipboardExport {
    export_paths_with_probe(
        paths,
        protected,
        |path| std::fs::metadata(path).is_ok_and(|meta| meta.is_file() || meta.is_dir()),
        write,
    )
}

/// 桌面层剪切导出：校验与截止语义和 `export_paths` 相同，写入动作由调用方完成
/// （额外写 `Preferred DropEffect = DROPEFFECT_MOVE` 由平台写入层负责）。
pub fn export_paths_cut(
    paths: &[String],
    protected: &[PathBuf],
    write: impl FnOnce(&ClipboardPayload) -> AppResult<WriteOutcome>,
) -> ClipboardExport {
    export_with_probe(
        paths,
        protected,
        |path| std::fs::metadata(path).is_ok_and(|meta| meta.is_file() || meta.is_dir()),
        |ready| write(&ClipboardPayload::Files { paths: ready }),
    )
}

/// 与 `export_paths` 相同，但可注入路径探测（测试用慢探测模拟网络共享阻塞）。
pub(crate) fn export_paths_with_probe(
    paths: &[String],
    protected: &[PathBuf],
    probe: impl Fn(&Path) -> bool,
    write: impl FnOnce(&ClipboardPayload) -> AppResult<WriteOutcome>,
) -> ClipboardExport {
    export_with_probe(paths, protected, probe, |ready| {
        write(&ClipboardPayload::Files { paths: ready })
    })
}

fn export_with_probe(
    paths: &[String],
    protected: &[PathBuf],
    probe: impl Fn(&Path) -> bool,
    write: impl FnOnce(Vec<String>) -> AppResult<WriteOutcome>,
) -> ClipboardExport {
    if !platform::supports_file_export() {
        return ClipboardExport::Unsupported;
    }
    if paths.is_empty() {
        return ClipboardExport::Empty;
    }
    if paths.len() > MAX_FILE_COUNT {
        return ClipboardExport::TooMany {
            limit: MAX_FILE_COUNT,
        };
    }

    let mut seen = HashSet::new();
    let mut ready = Vec::with_capacity(paths.len());
    for raw in paths {
        let Ok(path) = validate_abs_path(raw) else {
            return ClipboardExport::InvalidPath;
        };
        if ensure_not_protected(&path, protected).is_err()
            || protected
                .iter()
                .any(|root| ensure_not_protected(root, std::slice::from_ref(&path)).is_err())
        {
            // Don't export a parent folder containing private app data either.
            return ClipboardExport::ProtectedPath;
        }
        if !probe(&path) {
            return ClipboardExport::UnavailablePath;
        }
        if seen.insert(path_key(&path)) {
            ready.push(path.to_string_lossy().into_owned());
        }
    }

    let requested = ready.len();
    match write(ready) {
        Ok(WriteOutcome::Written {
            effective: ClipboardPayload::Files { paths },
            ..
        }) if !paths.is_empty() => {
            // The platform revalidates existence; report the actual CF_HDROP, not the snapshot.
            ClipboardExport::Written {
                copied: paths.len(),
                requested,
            }
        }
        // 平台没有写出任何文件对象：辅助文本格式不算成功。
        Ok(WriteOutcome::Written { .. }) => ClipboardExport::WriteFailed,
        Ok(WriteOutcome::SequenceChanged) => ClipboardExport::Changed,
        Ok(WriteOutcome::Unverifiable) | Err(_) => ClipboardExport::WriteFailed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::Instant;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("taskdock-b2-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn str_path(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn written(paths: Vec<String>) -> AppResult<WriteOutcome> {
        Ok(WriteOutcome::Written {
            seq: 42,
            effective: ClipboardPayload::Files { paths },
            degraded: Vec::new(),
        })
    }

    fn slot() -> Arc<ExportSlot> {
        Arc::new(ExportSlot::default())
    }

    #[test]
    fn exports_mixed_unicode_paths_in_order_without_duplicates() {
        let dir = TempDir::new();
        let file = dir.path().join("第一章.md");
        fs::write(&file, "稿").unwrap();
        let folder = dir.path().join("资料");
        fs::create_dir(&folder).unwrap();
        let file = str_path(&file);
        let folder = str_path(&folder);
        let result = export_paths(
            &[file.clone(), folder.clone(), file.clone()],
            &[],
            |payload| {
                assert_eq!(
                    payload,
                    &ClipboardPayload::Files {
                        paths: vec![file.clone(), folder.clone()]
                    }
                );
                written(vec![file, folder])
            },
        );
        assert_eq!(
            result,
            ClipboardExport::Written {
                copied: 2,
                requested: 2
            }
        );
    }

    #[test]
    fn invalid_selection_never_calls_the_writer() {
        let dir = TempDir::new();
        let private = dir.path().join("app-private");
        fs::create_dir(&private).unwrap();
        let data = private.join("data.txt");
        fs::write(&data, "protected").unwrap();
        let existing = dir.path().join("valid.txt");
        fs::write(&existing, "valid").unwrap();
        let protected = [private.clone()];
        for (paths, status) in [
            (vec![], ClipboardExport::Empty),
            (
                vec![str_path(&existing); MAX_FILE_COUNT + 1],
                ClipboardExport::TooMany {
                    limit: MAX_FILE_COUNT,
                },
            ),
            (vec!["relative.txt".into()], ClipboardExport::InvalidPath),
            (
                vec![str_path(&existing), str_path(&dir.path().join("gone.txt"))],
                ClipboardExport::UnavailablePath,
            ),
            (vec![str_path(&data)], ClipboardExport::ProtectedPath),
            (vec![str_path(dir.path())], ClipboardExport::ProtectedPath),
        ] {
            assert_eq!(
                export_paths(&paths, &protected, |_| panic!("must not write")),
                status
            );
        }
    }

    #[test]
    fn lost_paths_and_clipboard_conflicts_are_not_reported_as_complete() {
        let dir = TempDir::new();
        let file = dir.path().join("手稿.md");
        fs::write(&file, "demo").unwrap();
        let paths = [str_path(dir.path()), str_path(&file)];
        assert_eq!(
            export_paths(&paths, &[], |_| written(vec![paths[0].clone()])),
            ClipboardExport::Written {
                copied: 1,
                requested: 2
            }
        );
        assert_eq!(
            export_paths(&paths, &[], |_| Ok(WriteOutcome::SequenceChanged)),
            ClipboardExport::Changed
        );
        assert_eq!(
            export_paths(&paths, &[], |_| Ok(WriteOutcome::Unverifiable)),
            ClipboardExport::WriteFailed
        );
        assert_eq!(
            export_paths(&paths, &[], |_| {
                Ok(WriteOutcome::Written {
                    seq: 7,
                    effective: ClipboardPayload::Files { paths: vec![] },
                    degraded: vec!["纯文本".into()],
                })
            }),
            ClipboardExport::WriteFailed
        );
        assert_eq!(
            export_paths(&paths, &[], |_| Err(crate::error::AppError::Validation(
                "busy".into()
            ))),
            ClipboardExport::WriteFailed
        );
    }

    #[test]
    fn deadline_reports_timeout_and_keeps_the_slot_until_native_work_returns() {
        let slot = slot();
        let started = Instant::now();
        let result = dispatch(&slot, Duration::from_millis(50), || {
            std::thread::sleep(Duration::from_millis(150));
            ClipboardExport::Written {
                copied: 1,
                requested: 1,
            }
        });
        assert_eq!(result, ClipboardExport::Timeout);
        assert!(
            started.elapsed() >= Duration::from_millis(50),
            "must wait for the caller deadline"
        );

        // 超时后原生任务仍在工作：第二次请求不得启动第二个任务。
        let second = dispatch(&slot, Duration::from_millis(50), || {
            panic!("a second native task must not start")
        });
        assert_eq!(second, ClipboardExport::Busy);

        // 原生任务真正返回后才释放执行槽。
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(
            dispatch(&slot, Duration::from_millis(50), || ClipboardExport::Empty),
            ClipboardExport::Empty
        );
    }

    #[test]
    fn blocked_path_probe_inside_export_times_out_without_spawning_a_duplicate() {
        let slot = slot();
        let dir = TempDir::new();
        let file = dir.path().join("网络稿.md");
        fs::write(&file, "demo").unwrap();
        let paths = vec![str_path(&file)];
        let result = dispatch(&slot, Duration::from_millis(50), move || {
            export_paths_with_probe(
                &paths,
                &[],
                // 模拟不可达网络共享：元数据检查长时间不返回。
                |_| {
                    std::thread::sleep(Duration::from_millis(150));
                    true
                },
                |_| written(vec![str_path(&file)]),
            )
        });
        assert_eq!(result, ClipboardExport::Timeout);
        assert_eq!(
            dispatch(&slot, Duration::from_millis(50), || ClipboardExport::Empty),
            ClipboardExport::Busy
        );
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(
            dispatch(&slot, Duration::from_millis(50), || ClipboardExport::Empty),
            ClipboardExport::Empty
        );
    }
}
