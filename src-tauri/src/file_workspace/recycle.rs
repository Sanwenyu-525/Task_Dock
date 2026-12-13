//! 回收站/永久删除入口与 Shell 结果复核。

use super::*;

/// `SHFileOperationW` 的 Shell 错误码 → 稳定错误码。
///
/// 0x71–0x83 是 Shell 的 `DE_*` 区间（不同 Windows 版本的个别常量命名略有差异，
/// 但数值与含义稳定）；其余是 Win32 码（`SHFileOperationW` 也会直接回传）。
pub(crate) fn shell_delete_code(code: i32) -> &'static str {
    match code {
        // DE_ACCESSDENIEDSRC：源拒绝访问（ACL / 只读卷）。
        0x71 => FS_OP_ACCESS_DENIED,
        // DE_ACCESSDENIEDDST：目标（回收站存储）拒绝访问。
        0x78 => FS_OP_ACCESS_DENIED,
        // 路径过长：属于输入侧限制，不是「源不存在」；按校验拒绝归类，
        // 前端提示用户缩短路径/改用上级目录，而不是让用户以为文件消失了。
        0x72 => FS_OP_VALIDATION,
        // DE_INVALIDFILES：文件名无效 / 源无法被 Shell 识别为可删除对象。
        0x7C => FS_OP_SOURCE_MISSING,
        // DE_FILENOTFOUND：源已不存在。
        0x74 => FS_OP_SOURCE_MISSING,
        // DE_SHAREVIOLATION：源被其他进程以不共享方式打开。
        0x75 => FS_OP_FILE_BUSY,
        // DE_LOCKVIOLATION：源被锁（锁字节区间 / 独占）。
        0x76 => FS_OP_FILE_BUSY,
        // DE_DELETESFROMREADONLY：只读属性导致拒绝删除。
        0x7A => FS_OP_ACCESS_DENIED,
        // ERROR_CANCELLED（Win32 1223）：用户在系统确认框/进度框取消。
        1223 => FS_OP_CANCELLED,
        // Win32 ERROR_ACCESS_DENIED。
        5 => FS_OP_ACCESS_DENIED,
        // Win32 ERROR_FILE_NOT_FOUND / ERROR_PATH_NOT_FOUND。
        2 | 3 => FS_OP_SOURCE_MISSING,
        // Win32 ERROR_SHARING_VIOLATION / ERROR_LOCK_VIOLATION。
        32 | 33 => FS_OP_FILE_BUSY,
        // 其余（含 DE_* 区间里未单列的码与未知 Win32 码）一律按 IO 故障。
        _ => FS_OP_IO,
    }
}

/// 一次「源是否还在」的判定结果。三种状态必须分开：
/// - `Gone`：读取确认不存在（`NotFound` / Win32 2、3）；
/// - `Present`：仍然存在；
/// - `Unknown`：读取失败但不是 `NotFound`（拒绝访问 / 共享冲突 / 其他 IO）——
///   既不能当成功，也不能断言失败。
///
/// 刻意**不用** `Path::exists()`：它把权限错误、共享冲突都吞成 `false`，
/// 会把「读不到」误判成「已经删掉」，正是本模块要修掉的 P1 缺陷。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SourceState {
    Gone,
    Present,
    Unknown,
}

pub(crate) fn source_state(path: &Path) -> SourceState {
    match fs::symlink_metadata(path) {
        Ok(_) => SourceState::Present,
        Err(err) => {
            use std::io::ErrorKind;
            // `NotFound` 是「确认不存在」的唯一可靠信号；
            // raw 2/3 覆盖 ErrorKind 映射不到的路径不存在场景。
            if err.kind() == ErrorKind::NotFound {
                return SourceState::Gone;
            }
            match err.raw_os_error() {
                Some(2) | Some(3) => SourceState::Gone,
                // 5 拒绝访问、32/33 共享冲突，以及其余一切错误：无法证明。
                _ => SourceState::Unknown,
            }
        }
    }
}

/// 单个条目的回收站结果判定。`code` 是 `SHFileOperationW` 的整批返回码，
/// `aborted` 是整批的 `fAnyOperationsAborted`。
///
/// 语义（整批判定 + 单项状态复核，二者交叉验证）：
/// | 源状态   | 整批返回                        | 结果 |
/// |----------|---------------------------------|------|
/// | Gone     | code == 0 且未中止              | Ok：Shell 报告整批成功，源已离开原位置 |
/// | Gone     | aborted                         | Ok：中止前已处理的条目确实已移走 |
/// | Gone     | code != 0 且未中止              | Err(UNVERIFIED)：整批报错，无法确认这条是被 Shell 移入回收站还是被别的进程删掉 |
/// | Present  | code == 0 且未中止              | Err(IO)：Shell 说成功但源仍在，状态不一致，不能报成功 |
/// | Present  | aborted                         | Err(CANCELLED) |
/// | Present  | code != 0                       | Err(shell_delete_code(code)) |
/// | Unknown  | 任意                            | Err(UNVERIFIED)：读不到源状态，无法证明 |
pub(crate) fn classify_recycle_outcome(
    state: SourceState,
    code: i32,
    aborted: bool,
) -> Result<(), FsFailure> {
    match state {
        SourceState::Gone => {
            if aborted || code == 0 {
                Ok(())
            } else {
                Err(FsFailure::new(
                    FS_OP_UNVERIFIED,
                    "recycle",
                    format!(
                        "Shell 批量删除返回错误码 {code}，源已不在原位置，但无法确认是否由本次操作移入回收站"
                    ),
                ))
            }
        }
        SourceState::Present => {
            if aborted {
                Err(FsFailure::new(FS_OP_CANCELLED, "recycle", "操作被系统中止"))
            } else if code == 0 {
                // Shell 报整批成功却仍有源存在：状态不一致，绝不报成功。
                Err(FsFailure::new(
                    FS_OP_IO,
                    "recycle",
                    "Shell 报告成功但源仍然存在（状态不一致）",
                ))
            } else {
                Err(FsFailure::new(
                    shell_delete_code(code),
                    "recycle",
                    format!("回收站删除失败（Shell 返回码 {code}）"),
                ))
            }
        }
        SourceState::Unknown => Err(FsFailure::new(
            FS_OP_UNVERIFIED,
            "recycle",
            "无法读取源路径状态（拒绝访问或被占用），不能确认回收站删除是否生效",
        )),
    }
}

/// 一次 Shell 调用删除整批路径：`pFrom` 是双 NUL 结尾的多路径列表，
/// 对 500 项只需 **1 次** `SHFileOperationW`，而不是逐项一次。
///
/// 逐项结果以「源是否还留在原位置」复核，并按
/// [`classify_recycle_outcome`] 的三态语义判定：确认成功才 ok，确认失败才 failed，
/// 读不到状态或整批报错但源已消失则标记 `FS_OP_UNVERIFIED`。
/// 注意：`FOF_ALLOWUNDO` 在卷不支持回收站时由系统改为永久删除，这与
/// 逐项调用的既有语义一致，不因批量化而改变。
#[cfg(windows)]
pub(crate) fn recycle_delete_batch(paths: &[PathBuf]) -> Vec<Result<(), FsFailure>> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    if paths.is_empty() {
        return Vec::new();
    }
    #[cfg(test)]
    shell_recycle_call_count_bump();
    #[cfg(test)]
    if let Some(code) = run_shell_recycle_mock(paths) {
        return verify_recycled(paths, code as i32, shell_recycle_mock_aborted());
    }

    let mut from: Vec<u16> = Vec::with_capacity(paths.len() * 64 + 2);
    for path in paths {
        from.extend(path.to_string_lossy().encode_utf16());
        from.push(0);
    }
    from.push(0);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: Default::default(),
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        pTo: PCWSTR::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
        fAnyOperationsAborted: windows::core::BOOL(0),
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: PCWSTR::null(),
    };
    let code = unsafe { SHFileOperationW(&mut op) };
    verify_recycled(paths, code, op.fAnyOperationsAborted.as_bool())
}

/// 逐项复核回收站删除：返回与输入同序、等长的结果。
///
/// 只做「读源状态 + 三态判定」，不再出现「任何读取错误都当成功」。
#[cfg(windows)]
pub(crate) fn verify_recycled(
    paths: &[PathBuf],
    code: i32,
    aborted: bool,
) -> Vec<Result<(), FsFailure>> {
    paths
        .iter()
        .map(|path| classify_recycle_outcome(source_state(path), code, aborted))
        .collect()
}

#[cfg(not(windows))]
pub(crate) fn recycle_delete_batch(paths: &[PathBuf]) -> Vec<Result<(), FsFailure>> {
    paths
        .iter()
        .map(|_| {
            Err(FsFailure::new(
                FS_OP_UNSUPPORTED,
                "recycle",
                "当前平台不支持回收站删除",
            ))
        })
        .collect()
}

/// 删除入口：`permanent=false` 走回收站（整批一次 Shell 调用），
/// `permanent=true` 有界递归永久删除。逐项如实报告，顺序与输入一致。
pub fn delete_paths(
    paths: &[String],
    permanent: bool,
    operation_id: Option<String>,
    protected: &[PathBuf],
) -> AppResult<FsOpReport> {
    if paths.len() > MAX_OP_PATHS {
        return Err(AppError::Validation(format!(
            "单批最多 {} 项",
            MAX_OP_PATHS
        )));
    }
    // 先验证整批路径格式；不能永久删除前几项后才因后续非法路径整体报错。
    let sources = paths
        .iter()
        .map(|raw| validate_abs_path(raw))
        .collect::<AppResult<Vec<_>>>()?;
    // 拒绝受保护路径也是整批校验；先检查，避免前面的项目已被永久删除。
    // 实际执行前仍逐项检查，避免扩大目录被替换的竞态窗口。
    if permanent {
        for src in &sources {
            ensure_not_protected(src, protected)?;
        }
    }
    let mut report = FsOpReport::empty().with_operation(operation_id);
    // 占位保序：回收站条目统一的 Shell 结果要回填到各自输入下标。
    let mut entries: Vec<Option<FsEntryReport>> = Vec::with_capacity(paths.len());
    let mut recycle: Vec<(usize, PathBuf)> = Vec::new();
    for src in sources {
        ensure_not_protected(&src, protected)?;
        // 盘符根 / UNC share 根绝不删除。判定必须在任何删除动作之前——
        // 第一轮用 components().count()<=1 判断，而 `C:\` 的分量数是 2，
        // 检查形同虚设（当时靠 ACL 失败偶然中止，属 P0 级缺陷）。
        if is_root_path(&src) {
            entries.push(Some(fail_report(
                &src,
                FsFailure::new(FS_OP_VALIDATION, "prepare", "不允许删除盘符根目录或共享根"),
            )));
            continue;
        }
        // 不跟随链接；单项元数据错误写入报告，不抹掉此前已执行的结果。
        let meta = match fs::symlink_metadata(&src) {
            Ok(meta) => meta,
            Err(error) => {
                let failure = if error.kind() == std::io::ErrorKind::NotFound {
                    FsFailure::new(FS_OP_SOURCE_MISSING, "prepare", "路径不存在")
                } else {
                    FsFailure::io("prepare", &error)
                };
                entries.push(Some(fail_report(&src, failure)));
                continue;
            }
        };
        // 重解析点（junction/符号链接）必须优先于 is_dir 判定：symlink_metadata
        // 对链接 is_dir()==false，直接走 remove_file 会以「拒绝访问」失败
        // （DeleteFileW 不能删目录重解析点）。删链接本身统一走 delete_tree。
        let is_reparse = meta.file_type().is_symlink()
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
        let is_dir = meta.is_dir();
        if permanent {
            let outcome = if is_reparse || is_dir {
                delete_tree(&src)
            } else {
                fs::remove_file(&src).map_err(|e| FsFailure::io("transfer", &e))
            };
            entries.push(Some(match outcome {
                Ok(()) => FsEntryReport {
                    source: src.to_string_lossy().into_owned(),
                    target: None,
                    status: "ok",
                    reason: None,
                    code: None,
                    stage: None,
                },
                Err(failure) => fail_report(&src, failure),
            }));
        } else {
            // 词法规范化但不 canonicalize：不跟随重解析点，删链接本身。
            recycle.push((entries.len(), normalize_lexical(&src)));
            entries.push(None);
        }
    }
    if !recycle.is_empty() {
        let batch: Vec<PathBuf> = recycle.iter().map(|(_, path)| path.clone()).collect();
        let results = recycle_delete_batch(&batch);
        for ((index, src), result) in recycle.into_iter().zip(results) {
            entries[index] = Some(match result {
                Ok(()) => FsEntryReport {
                    source: src.to_string_lossy().into_owned(),
                    target: None,
                    status: "ok",
                    reason: None,
                    code: None,
                    stage: None,
                },
                Err(failure) => fail_report(&src, failure),
            });
        }
    }
    for entry in entries.into_iter().flatten() {
        report.push(entry);
    }
    Ok(report)
}

// ── 诊断：一次文件操作的权威业务结果 ──────────────────────────────────
