//! 移动与删除。

use super::*;

pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    path_key(a) == path_key(b)
}

/// 同卷优先 rename；跨卷回退「复制 + 删除源」。返回目标路径或失败原因。
/// 跨卷文件先提交完整副本再删除源；提交后取消或删源失败时报告部分完成。
pub(crate) fn move_one(
    src: &Path,
    dst: &Path,
    conflict: Conflict,
    depth: usize,
    budget: &mut usize,
    cancelled: &dyn Fn() -> bool,
) -> Result<PathBuf, FsFailure> {
    move_one_guarded(src, dst, conflict, depth, budget, cancelled, None)
}

fn move_one_guarded(
    src: &Path, dst: &Path, conflict: Conflict, depth: usize, budget: &mut usize,
    cancelled: &dyn Fn() -> bool, expected_target: Option<&str>,
) -> Result<PathBuf, FsFailure> {
    verify_transfer_target(dst, expected_target)?;

    if cancelled() {
        return Err(transfer_cancelled());
    }
    if dst.exists() {
        match conflict {
            Conflict::Skip => return Err(FsFailure::new(FS_OP_CONFLICT, "prepare", "目标已存在")),
            Conflict::Rename => {
                return Err(FsFailure::new(
                    FS_OP_CONFLICT,
                    "prepare",
                    "目标已存在（rename 冲突未解析）",
                ))
            }
            Conflict::Overwrite => {
                let meta = fs::symlink_metadata(dst).map_err(|e| FsFailure::io("prepare", &e))?;
                if meta.is_dir() {
                    // 目录并入：递归复制后删除源（不删除已有目标内容）。
                    copy_dir(src, dst, depth, budget, cancelled, conflict)?;
                    if cancelled() {
                        return Err(transfer_cancelled().mark_partial());
                    }
                    if let Err(e) = delete_tree(src) {
                        return Err(FsFailure::new(
                            e.code,
                            "cleanup",
                            format!("内容已并入目标，但删除源失败（源已保留）: {}", e.reason),
                        )
                        .mark_partial());
                    }
                    return Ok(dst.to_path_buf());
                }
                // 不先删除目标：同卷 rename 在 Windows 上原子替换；跨卷回退
                // 也会先复制到临时名、删除源成功后再落位。提前 remove_file
                // 会在后续复制/rename 失败时把用户原有目标文件丢掉。
            }
        }
    }
    verify_transfer_target(dst, expected_target)?;
    match commit_file(src, dst, conflict) {
        Ok(()) => Ok(dst.to_path_buf()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            Err(FsFailure::io("transfer", &e))
        }
        Err(_) => {
            // 跨卷或被占用：回退复制 + 删除源。目录复制失败时保留源（不丢数据）。
            let meta = fs::symlink_metadata(src).map_err(|e| FsFailure::io("transfer", &e))?;
            if meta.is_dir() {
                copy_dir(src, dst, depth, budget, cancelled, conflict)?;
                if cancelled() {
                    return Err(transfer_cancelled().mark_partial());
                }
                if let Err(e) = delete_tree(src) {
                    // 源保留 + 目标保留已复制部分：结果可解释，逐条报告给用户。
                    return Err(FsFailure::new(
                        e.code,
                        "cleanup",
                        format!(
                            "复制已完成，但删除源失败（源已保留，目标存在已复制副本）: {}",
                            e.reason
                        ),
                    )
                    .mark_partial());
                }
            } else {
                copy_file_guarded(src, dst, conflict, cancelled, expected_target)?;
                if cancelled() {
                    return Err(transfer_cancelled().mark_partial());
                }
                if let Err(e) = fs::remove_file(src) {
                    // 目标已是完整新内容，源仍在：这是可解释的 partial，不是丢数据。
                    return Err(FsFailure::new(
                        classify_io_error(&e),
                        "cleanup",
                        format!("目标已落位，但删除源失败（源已保留，可重试删除）: {e}"),
                    )
                    .mark_partial());
                }
            }
            Ok(dst.to_path_buf())
        }
    }
}

/// 有界递归删除（永久删除）：重解析点不跟随（只删链接本身），深度与总量有上限。
pub(crate) fn delete_tree(path: &Path) -> Result<(), FsFailure> {
    fn rec(path: &Path, depth: usize, budget: &mut usize) -> Result<(), FsFailure> {
        if depth > MAX_RECURSE_DEPTH {
            return Err(FsFailure::new(
                FS_OP_VALIDATION,
                "transfer",
                format!("目录嵌套超过 {MAX_RECURSE_DEPTH} 层，已中止"),
            ));
        }
        let meta = fs::symlink_metadata(path).map_err(|e| FsFailure::io("transfer", &e))?;
        // 重解析点：直接删链接本身，绝不递归进目标（防环、防越界）。
        if meta.file_type().is_symlink()
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            fs::remove_file(path)
                .or_else(|_| fs::remove_dir(path))
                .map_err(|e| {
                    FsFailure::new(
                        classify_io_error(&e),
                        "transfer",
                        format!("删除重解析点 {path:?} 失败: {e}"),
                    )
                })?;
            return Ok(());
        }
        if meta.is_dir() {
            let read = fs::read_dir(path).map_err(|e| FsFailure::io("transfer", &e))?;
            for item in read {
                *budget -= 1;
                if *budget <= 0 {
                    return Err(FsFailure::new(
                        FS_OP_VALIDATION,
                        "transfer",
                        "目录内容超过上限（20 万项），已中止",
                    ));
                }
                let Ok(item) = item else { continue };
                rec(&item.path(), depth + 1, budget)?;
            }
            fs::remove_dir(path).map_err(|e| FsFailure::io("transfer", &e))?;
        } else {
            fs::remove_file(path).map_err(|e| FsFailure::io("transfer", &e))?;
        }
        Ok(())
    }
    let mut budget = MAX_RECURSE_ITEMS;
    rec(path, 0, &mut budget)
}

/// 通用移动入口：语义与复制一致；目录不能移入自身子树。
pub fn move_paths(
    paths: &[String],
    target_dir: &Path,
    conflict: Conflict,
    operation_id: Option<String>,
    protected: &[PathBuf],
) -> AppResult<FsOpReport> {
    move_paths_with_progress(
        paths,
        target_dir,
        conflict,
        operation_id,
        protected,
        &|| false,
        &|_| {},
    )
}

pub fn move_paths_with_progress(
    paths: &[String],
    target_dir: &Path,
    conflict: Conflict,
    operation_id: Option<String>,
    protected: &[PathBuf],
    cancelled: &dyn Fn() -> bool,
    progress: &dyn Fn(&FsEntryReport),
) -> AppResult<FsOpReport> {
    move_paths_with_decisions(paths, target_dir, conflict, operation_id, protected, cancelled, progress, None)
}

pub(crate) fn move_paths_with_decisions(
    paths: &[String],
    target_dir: &Path,
    conflict: Conflict,
    operation_id: Option<String>,
    protected: &[PathBuf],
    cancelled: &dyn Fn() -> bool,
    progress: &dyn Fn(&FsEntryReport),
    decisions: Option<&TransferDecisions>,
) -> AppResult<FsOpReport> {
    if paths.len() > MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            MAX_OP_PATHS
        )));
    }
    ensure_not_protected(target_dir, protected)?;
    let dir = validate_dir(target_dir)?;
    let mut report = FsOpReport::empty().with_operation(operation_id);
    let mut sources: Vec<PathBuf> = paths
        .iter()
        .map(|p| validate_abs_path(p))
        .collect::<AppResult<Vec<_>>>()?;
    sources.sort_by_key(|p| p.components().count());
    let mut moved_roots: Vec<PathBuf> = Vec::new();
    let mut budget = MAX_RECURSE_ITEMS;
    let mut notified = 0;
    for src in &sources {
        for entry in &report.entries[notified..] {
            progress(entry);
        }
        notified = report.entries.len();
        if cancelled() {
            break;
        }
        if let Err(error) = ensure_not_protected(src, protected) {
            report.push(fail_report(
                src,
                FsFailure::new(FS_OP_VALIDATION, "prepare", error.to_string()),
            ));
            continue;
        }
        if moved_roots
            .iter()
            .any(|root| contains_path(root, src) || same_path(root, src))
        {
            report.push(FsEntryReport {
                source: src.to_string_lossy().into_owned(),
                target: None,
                status: "skipped",
                reason: Some("父目录已在本批次中移动".into()),
                code: None,
                stage: None,
            });
            continue;
        }
        if !src.exists() {
            report.push(fail_report(
                src,
                FsFailure::new(FS_OP_SOURCE_MISSING, "prepare", "源不存在或已被移动"),
            ));
            continue;
        }
        if contains_path(src, &dir) {
            report.push(fail_report(
                src,
                FsFailure::new(FS_OP_VALIDATION, "prepare", "不能把目录移动到其自身内部"),
            ));
            continue;
        }
        // 单条目的命名/元数据错误不得整批中止：源可能被其他程序并发删除或替换，
        // 一个坏条目只应该失败它自己（否则批量复制/移动时，第一个坏源就让整批不动）。
        let name = match src.file_name() {
            Some(n) => n.to_string_lossy().into_owned(),
            None => {
                report.push(fail_report(
                    src,
                    FsFailure::new(FS_OP_VALIDATION, "prepare", "源路径缺少文件名"),
                ));
                continue;
            }
        };
        let meta = match fs::symlink_metadata(src) {
            Ok(meta) => meta,
            Err(e) => {
                report.push(fail_report(src, FsFailure::io("prepare", &e)));
                continue;
            }
        };
        if meta.file_type().is_symlink()
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            report.push(FsEntryReport {
                source: src.to_string_lossy().into_owned(),
                target: None,
                status: "skipped",
                reason: Some("符号链接不移动".into()),
                code: None,
                stage: None,
            });
            continue;
        }
        if same_path(src.parent().unwrap_or(Path::new("")), &dir) {
            report.push(FsEntryReport {
                source: src.to_string_lossy().into_owned(),
                target: None,
                status: "skipped",
                reason: Some("源与目标目录相同".into()),
                code: None,
                stage: None,
            });
            continue;
        }
        let (conflict, explicit_skip, expected_target) = decisions
            .map_or((conflict, false, None), |choices| choices.choose(src, conflict));
        if explicit_skip {
            report.push(FsEntryReport {
                source: src.to_string_lossy().into_owned(), target: None, status: "skipped",
                reason: Some("按该条目的冲突决策跳过".into()), code: None, stage: None,
            });
            continue;
        }
        if expected_target.is_some() && !meta.is_file() {
            report.push(fail_report(src, FsFailure::new(FS_OP_CONFLICT, "prepare", "逐项替换仅支持普通文件")));
            continue;
        }
        // skip 策略：目标已存在直接跳过并如实报告（不是失败）。
        if conflict == Conflict::Skip && dir.join(&name).exists() {
            report.push(FsEntryReport {
                source: src.to_string_lossy().into_owned(),
                target: None,
                status: "skipped",
                reason: Some("目标已存在（skip 策略）".into()),
                code: None,
                stage: None,
            });
            continue;
        }
        let dst = if conflict == Conflict::Rename && dir.join(&name).exists() {
            unique_target(&dir, &name)
        } else {
            dir.join(&name)
        };
        match move_one_guarded(src, &dst, conflict, 0, &mut budget, cancelled, expected_target) {
            Ok(target) => {
                moved_roots.push(src.clone());
                report.push(FsEntryReport {
                    source: src.to_string_lossy().into_owned(),
                    target: Some(target.to_string_lossy().into_owned()),
                    status: "ok",
                    reason: None,
                    code: None,
                    stage: None,
                });
            }
            Err(failure) => report.push(fail_report(src, failure)),
        }
    }
    for entry in &report.entries[notified..] {
        progress(entry);
    }
    Ok(report)
}

// ── 删除 ────────────────────────────────────────────────────────────────

// ── 回收站删除的验证边界（评估结论，不重写为 IFileOperation）────────────
//
// 为什么仍是整批 `SHFileOperationW`：
// 1. `SHFileOperationW` 只有**一个**整批返回码与**一个**整批 `fAnyOperationsAborted`，
//    没有任何逐项回调。逐项证明（「这个文件究竟是不是被本次调用移入回收站」）必须
//    改用 `IFileOperation` + `IFileOperationProgressSink`（仓库内
//    `src-tauri/src/recycle/ops.rs` 有同类实现），整条普通文件删除链路都要重写。
// 2. 本轮不重写：批量一次 Shell 调用（500 项 1 次）是明确的性能与用户预期约束，
//    且 `delete_paths` 里的重解析点保护、盘符根/UNC 根保护都挂在现有链路上。
// 3. 代价必须如实呈现：整批报错时无法区分「这条已被 Shell 移入回收站」与
//    「这条被其他进程删掉 / 根本没处理」。因此引入 `FS_OP_UNVERIFIED` 第三态，
//    把不可证明的条目显式标为未确认，再由 UI 提示用户去回收站核对——绝不把
//    「读不到源状态」当成成功（旧实现的 P1 缺陷就在于此）。
// 4. 待办：若要逐项证明，改用 IFileOperation 并用 sink 的 PostDeleteItem 回填
//    每项 HRESULT，届时 `FS_OP_UNVERIFIED` 只会保留给「读状态失败」一种情形。

#[cfg(test)]
mod shell_seam {
    use super::*;
    use std::cell::{Cell, RefCell};

    thread_local! {
        // 计数按测试线程隔离：测试并行运行时全局 AtomicUsize 会互相干扰，
        // 让「整批 = 1 次 Shell 调用」这类断言偶发失败。
        static CALLS: Cell<usize> = const { Cell::new(0) };
        static MOCK: RefCell<Option<Box<dyn FnMut(&[PathBuf]) -> u32>>> = const { RefCell::new(None) };
        // 替身签名只有返回码，无法表达 `fAnyOperationsAborted`：单独存一个标志，
        // 仅被 `recycle_delete_batch` 的测试分支读取，生产路径完全不看它。
        static MOCK_ABORTED: Cell<bool> = const { Cell::new(false) };
    }

    pub(crate) fn shell_recycle_call_count() -> usize {
        CALLS.with(|calls| calls.get())
    }

    pub(crate) fn shell_recycle_call_count_bump() {
        CALLS.with(|calls| calls.set(calls.get() + 1));
    }

    pub(crate) fn set_shell_recycle_mock(mock: Option<Box<dyn FnMut(&[PathBuf]) -> u32>>) {
        MOCK.with(|slot| *slot.borrow_mut() = mock);
        // 每次装/卸替身都清空中止标志与计数，避免线程复用导致跨用例串味。
        MOCK_ABORTED.with(|flag| flag.set(false));
        CALLS.with(|calls| calls.set(0));
    }

    /// 设置整批中止标志；必须在 [`set_shell_recycle_mock`] 之后调用（后者会重置）。
    pub(crate) fn set_shell_recycle_aborted(aborted: bool) {
        MOCK_ABORTED.with(|flag| flag.set(aborted));
    }

    pub(crate) fn shell_recycle_mock_aborted() -> bool {
        MOCK_ABORTED.with(|flag| flag.get())
    }

    /// 测试替身：避免把测试文件真正放进用户回收站；仍走同一逐项复核路径。
    pub(crate) fn run_shell_recycle_mock(paths: &[PathBuf]) -> Option<u32> {
        MOCK.with(|slot| {
            let mut slot = slot.borrow_mut();
            slot.as_mut().map(|mock| mock(paths))
        })
    }
}

#[cfg(test)]
pub(crate) use shell_seam::{
    run_shell_recycle_mock, set_shell_recycle_aborted, set_shell_recycle_mock,
    shell_recycle_call_count, shell_recycle_call_count_bump, shell_recycle_mock_aborted,
};
