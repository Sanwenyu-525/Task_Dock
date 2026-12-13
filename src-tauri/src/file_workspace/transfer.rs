//! 冲突策略、报告与复制。

use super::*;

// ── 冲突策略与目标命名 ───────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Conflict {
    /// 目标已存在 → 该条跳过并报告。
    Skip,
    /// 目标已存在 → 「名称 (2).ext」保留两者。
    Rename,
    /// 文件直接覆盖；目录并入已有目录（递归合并）。
    Overwrite,
}

pub fn parse_conflict(raw: &str) -> AppResult<Conflict> {
    match raw {
        "skip" => Ok(Conflict::Skip),
        "rename" => Ok(Conflict::Rename),
        "overwrite" => Ok(Conflict::Overwrite),
        _ => Err(AppError::Validation(format!(
            "未知冲突策略: {raw}（允许 skip/rename/overwrite）"
        ))),
    }
}

/// One explicit decision for a top-level source. Target path is always derived by the backend.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferDecision {
    pub source: String,
    pub strategy: String,
    pub target_identity: Option<String>,
}

struct ResolvedDecision {
    policy: Conflict,
    target_identity: Option<String>,
}

pub(crate) struct TransferDecisions(std::collections::HashMap<String, ResolvedDecision>);

/// Capture a stable identity only for a plain file, never a reparse point or directory.
pub(crate) fn transfer_identity(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return None;
    }
    let id = identity::snapshot_path(path).ok()?;
    if !id.is_stable() || id.file_index == 0 || !identity::verify_path(path, &id).is_match() {
        return None;
    }
    Some(format!("{:x}:{:x}:{:x}:{:x}", id.volume_serial, id.file_index, id.size, id.modified_100ns))
}

impl TransferDecisions {
    pub(crate) fn new(paths: &[String], decisions: &[TransferDecision]) -> AppResult<Self> {
        use std::collections::{HashMap, HashSet};
        if decisions.len() > paths.len() {
            return Err(AppError::Validation("冲突决策超过来源数量".into()));
        }
        let mut sources = HashMap::new();
        let mut names = HashMap::new();
        let mut source_names = HashSet::new();
        for raw in paths {
            let path = validate_abs_path(raw)?;
            let key = path_key(&path);
            if source_names.insert(key.clone()) {
                if let Some(name) = path.file_name() {
                    let name = name.to_string_lossy().to_lowercase();
                    *names.entry(name.clone()).or_insert(0usize) += 1;
                    sources.insert(key, name);
                }
            }
        }
        let mut result = HashMap::new();
        for d in decisions {
            let key = path_key(&validate_abs_path(&d.source)?);
            let name = sources.get(&key)
                .ok_or_else(|| AppError::Validation("冲突决策必须对应本次来源".into()))?;
            let policy = parse_conflict(&d.strategy)?;
            if policy == Conflict::Overwrite
                && (names.get(name) != Some(&1) || !d.target_identity.as_deref().is_some_and(valid_transfer_identity))
            {
                return Err(AppError::Validation("替换需要可复核的普通文件身份，且不能有多个来源写入同一个名称".into()));
            }
            let decision = ResolvedDecision { policy, target_identity: d.target_identity.clone() };
            if result.insert(key, decision).is_some() {
                return Err(AppError::Validation("重复的冲突决策".into()));
            }
        }
        Ok(Self(result))
    }

    pub(crate) fn choose<'a>(&'a self, source: &Path, fallback: Conflict) -> (Conflict, bool, Option<&'a str>) {
        self.0.get(&path_key(source)).map_or(
            (fallback, false, None),
            |choice| (choice.policy, choice.policy == Conflict::Skip,
                if choice.policy == Conflict::Overwrite { choice.target_identity.as_deref() } else { None }),
        )
    }
}

fn valid_transfer_identity(value: &str) -> bool {
    if value.len() > 131 { return false; }
    let parts: Vec<_> = value.split(':').collect();
    parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.len() <= 32 && p.bytes().all(|c| c.is_ascii_hexdigit()))
}

pub(crate) fn verify_transfer_target(dst: &Path, expected: Option<&str>) -> Result<(), FsFailure> {
    if let Some(expected) = expected {
        if transfer_identity(dst).as_deref() != Some(expected) {
            return Err(FsFailure::new(FS_OP_CONFLICT, "prepare", "目标文件已变化或身份无法复核，请重新选择处理方式"));
        }
    }
    Ok(())
}

/// 目标已存在时按策略给出「 (n)」序号名：base(2).ext、base(3).ext…
pub(crate) fn unique_target(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let stem_ext = Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().into_owned());
    let stem = match &stem_ext {
        Some(ext) => name
            .strip_suffix(&format!(".{ext}"))
            .unwrap_or(name)
            .to_string(),
        None => name.to_string(),
    };
    for n in 2..=1000u32 {
        let attempt = match &stem_ext {
            Some(ext) => format!("{stem} ({n}).{ext}"),
            None => format!("{stem} ({n})"),
        };
        let candidate = dir.join(&attempt);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem} (dup)"))
}

/// 为「工作篮 → 文件目标」解析单个写入目标：
/// 校验目录存在、清洗单段名称、按冲突策略给出最终路径。
///
/// 返回 `None` 表示 `skip` 策略下目标已存在，调用方应把该条如实标记为 skipped。
/// 覆盖目录会被拒绝（不能用文件覆盖目录）。
pub fn resolve_write_target(
    dir: &Path,
    name: &str,
    conflict: Conflict,
) -> AppResult<Option<PathBuf>> {
    let dir = validate_dir(dir)?;
    let name = sanitize_name(name)?;
    let target = dir.join(&name);
    if !target.exists() {
        return Ok(Some(target));
    }
    match conflict {
        Conflict::Skip => Ok(None),
        Conflict::Rename => Ok(Some(unique_target(&dir, &name))),
        Conflict::Overwrite => {
            if target.is_dir() {
                return Err(AppError::Validation(
                    "目标已存在且是目录，不能用文件覆盖".into(),
                ));
            }
            Ok(Some(target))
        }
    }
}

/// 路径是否在 `root` 之内（公开只读版本，供跨模块做目标归属判断）。
pub fn path_is_under(path: &Path, root: &Path) -> bool {
    is_under(path, root)
}

// ── 稳定失败分类 ────────────────────────────────────────────────────────
//
// 逐条 `reason` 是给人读的中文 / OS 文案，**不可用于聚合与筛选**。诊断中心需要
// 稳定错误码，因此每个失败在产生点就带上 `FS_OP_*` 码与阶段，前端与 Rust 共用
// 同一套取值（与暂存架 `SHELF_DROP_*` 同构，不新建第二套日志语义）。

/// 源不存在或已被移动。
pub const FS_OP_SOURCE_MISSING: &str = "FS_OP_SOURCE_MISSING";
/// 权限不足（ACL / 只读 / 拒绝访问）。
pub const FS_OP_ACCESS_DENIED: &str = "FS_OP_ACCESS_DENIED";
/// 被其他进程占用（共享冲突 / 锁）。
pub const FS_OP_FILE_BUSY: &str = "FS_OP_FILE_BUSY";
/// 同名冲突且策略不允许覆盖。
pub const FS_OP_CONFLICT: &str = "FS_OP_CONFLICT";
/// 其他 IO 故障（含磁盘满、路径过长、跨卷中断）。
pub const FS_OP_IO: &str = "FS_OP_IO";
/// 校验拒绝（自身内部、路径策略、递归上限）。
pub const FS_OP_VALIDATION: &str = "FS_OP_VALIDATION";
/// 当前平台 / 不支持的操作。
pub const FS_OP_UNSUPPORTED: &str = "FS_OP_UNSUPPORTED";
/// 用户或系统中止（回收站取消），不是内部故障。
pub const FS_OP_CANCELLED: &str = "FS_OP_CANCELLED";
/// 无法确认回收站操作是否生效（源路径状态不可读 / Shell 整批返回错误但源已消失）。
///
/// 这是「既不能证明成功、也不能断言失败」的第三态：`SHFileOperationW` 只有整批
/// 返回码与整批中止标志，没有逐项回调，因此这些条目的真实归属不可证明。
/// 宁可显式标为未确认，也不伪造成功（旧实现把所有读取错误当成功，属 P1 缺陷）。
pub const FS_OP_UNVERIFIED: &str = "FS_OP_UNVERIFIED";
/// 未分类。
pub const FS_OP_UNKNOWN: &str = "FS_OP_UNKNOWN";
/// 多种错误码并存时汇总使用。
pub const FS_OP_MULTI_FAILURE: &str = "FS_OP_MULTI_FAILURE";

/// 稳定错误码 → 诊断分类（取值与 `error::ErrorCategory` 的字符串一致）。
pub fn fs_op_category(code: &str) -> &'static str {
    match code {
        FS_OP_SOURCE_MISSING => "not_found",
        FS_OP_ACCESS_DENIED => "permission",
        FS_OP_FILE_BUSY | FS_OP_IO => "io",
        FS_OP_CONFLICT => "conflict",
        FS_OP_VALIDATION => "validation",
        FS_OP_UNSUPPORTED => "unsupported",
        FS_OP_CANCELLED => "cancelled",
        // 未确认不是「已确认的 IO 故障」：归到 io 会把它与磁盘错误、占用混在
        // 一起统计，掩盖「结果不可证明」这一独立性质；归到 unknown 更诚实。
        FS_OP_UNVERIFIED => "unknown",
        _ => "unknown",
    }
}

/// 由 `std::io::Error` 判定稳定错误码。Windows 的 `raw_os_error` 比 `ErrorKind`
/// 更精确：5=拒绝访问、32/33=共享冲突、80/183=已存在。
pub(crate) fn classify_io_error(err: &std::io::Error) -> &'static str {
    use std::io::ErrorKind;
    match err.kind() {
        ErrorKind::NotFound => FS_OP_SOURCE_MISSING,
        ErrorKind::PermissionDenied => FS_OP_ACCESS_DENIED,
        ErrorKind::AlreadyExists => FS_OP_CONFLICT,
        _ => match err.raw_os_error() {
            Some(2) | Some(3) => FS_OP_SOURCE_MISSING,
            Some(5) => FS_OP_ACCESS_DENIED,
            Some(32) | Some(33) => FS_OP_FILE_BUSY,
            Some(80) | Some(183) => FS_OP_CONFLICT,
            _ => FS_OP_IO,
        },
    }
}

/// 内部失败：稳定错误码 + 阶段 + 可读原因。
///
/// `reason` 只用于界面展示；诊断事件只取 `code` / `stage`，**不写原因文本**
/// （其中可能包含完整路径）。
#[derive(Debug, Clone)]
pub struct FsFailure {
    pub code: &'static str,
    /// prepare | transfer | recycle | cleanup
    pub stage: &'static str,
    pub reason: String,
    /// 源已部分处理（如目录已并入目标但删除源失败）：逐条状态记为 partial。
    pub partial: bool,
    // 完整复制已经提交的历史回执；不保证该路径此刻仍可访问。
    committed_copy_target: Option<PathBuf>,
}

impl FsFailure {
    pub(crate) fn new(code: &'static str, stage: &'static str, reason: impl Into<String>) -> Self {
        Self {
            code,
            stage,
            reason: reason.into(),
            partial: false,
            committed_copy_target: None,
        }
    }

    /// 由 IO 错误构造（原因保留 OS 文案，便于用户判断）。
    pub(crate) fn io(stage: &'static str, err: &std::io::Error) -> Self {
        Self::new(classify_io_error(err), stage, err.to_string())
    }

    /// 由 IO 错误构造并加中文前缀（界面文案与旧实现保持一致）。
    fn io_ctx(stage: &'static str, what: &str, err: &std::io::Error) -> Self {
        Self::new(classify_io_error(err), stage, format!("{what}: {err}"))
    }

    pub(crate) fn mark_partial(mut self) -> Self {
        self.partial = true;
        self
    }

    pub(super) fn after_committed_copy(mut self, target: &Path) -> Self {
        self.partial = true;
        self.committed_copy_target = Some(target.to_path_buf());
        self
    }
}

/// 单条操作结果（复制/移动/删除共用）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsEntryReport {
    pub source: String,
    pub target: Option<String>,
    /// ok | failed | skipped | partial
    pub status: &'static str,
    pub reason: Option<String>,
    /// 稳定失败分类（诊断聚合用；界面仍展示 `reason`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// 失败阶段：prepare / transfer / recycle / cleanup。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsOpReport {
    /// 与前端共享的操作 ID（诊断按此关联；前端未传时后端生成）。
    pub operation_id: String,
    pub attempted: usize,
    pub ok: usize,
    pub failed: usize,
    pub skipped: usize,
    /// 「部分完成」条数（内容已落地但源未删除等）。
    pub partial: usize,
    pub entries: Vec<FsEntryReport>,
}

impl FsOpReport {
    pub(crate) fn empty() -> Self {
        Self {
            operation_id: crate::diagnostics::new_operation_id(),
            attempted: 0,
            ok: 0,
            failed: 0,
            skipped: 0,
            partial: 0,
            entries: Vec::new(),
        }
    }
    pub(crate) fn with_operation(mut self, operation_id: Option<String>) -> Self {
        if let Some(id) = operation_id.map(|id| id.trim().to_string()) {
            if !id.is_empty() {
                self.operation_id = id;
            }
        }
        self
    }
    pub(crate) fn push(&mut self, report: FsEntryReport) {
        self.attempted += 1;
        match report.status {
            "ok" => self.ok += 1,
            "failed" => self.failed += 1,
            "partial" => self.partial += 1,
            _ => self.skipped += 1,
        }
        self.entries.push(report);
    }
}

/// 逐条失败报告（自由函数：FsEntryReport 是数据结构，不带构造语义）。
pub(crate) fn fail_report(source: &Path, failure: FsFailure) -> FsEntryReport {
    FsEntryReport {
        source: source.to_string_lossy().into_owned(),
        target: failure
            .committed_copy_target
            .map(|path| path.to_string_lossy().into_owned()),
        status: if failure.partial { "partial" } else { "failed" },
        reason: Some(failure.reason),
        code: Some(failure.code.to_string()),
        stage: Some(failure.stage.to_string()),
    }
}

/// 临时文件的**可展示名**：只取文件名，绝不带目录。reason 会进 UI 与诊断日志，
/// 完整绝对路径（含 Windows 用户目录）对外既无必要也不安全（D-11）。
pub(crate) fn tmp_display_name(tmp: &Path) -> String {
    tmp.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "临时文件".to_string())
}

pub(crate) fn transfer_cancelled() -> FsFailure {
    FsFailure::new(FS_OP_CANCELLED, "transfer", "文件操作已取消")
}

#[cfg(windows)]
pub(crate) fn copy_file_to_stage(
    src: &Path,
    stage: &Path,
    cancelled: &dyn Fn() -> bool,
) -> std::io::Result<()> {
    use std::{ffi::c_void, os::windows::ffi::OsStrExt};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            CopyFileExW, COPY_FILE_FAIL_IF_EXISTS, PROGRESS_CANCEL, PROGRESS_CONTINUE,
        },
    };

    unsafe extern "system" fn on_progress(
        _: i64,
        _: i64,
        _: i64,
        _: i64,
        _: u32,
        _: u32,
        _: HANDLE,
        _: HANDLE,
        context: *const c_void,
    ) -> u32 {
        // CopyFileExW invokes this synchronously. Never unwind through its callback.
        let cancelled = unsafe { &*context.cast::<&dyn Fn() -> bool>() };
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| cancelled())) {
            Ok(false) => PROGRESS_CONTINUE,
            _ => PROGRESS_CANCEL,
        }
    }

    let src = src.canonicalize()?;
    let stage = stage
        .parent()
        .expect("stage has a parent")
        .canonicalize()?
        .join("data");
    let wide = |path: &Path| -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    // The paths and callback context remain valid until CopyFileExW returns.
    let result = unsafe {
        CopyFileExW(
            wide(&src).as_ptr(),
            wide(&stage).as_ptr(),
            Some(on_progress),
            (&cancelled as *const &dyn Fn() -> bool).cast(),
            std::ptr::null_mut(),
            COPY_FILE_FAIL_IF_EXISTS,
        )
    };
    if result == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
pub(crate) fn copy_file_to_stage(
    src: &Path,
    stage: &Path,
    _: &dyn Fn() -> bool,
) -> std::io::Result<()> {
    fs::copy(src, stage).map(|_| ())
}

pub(crate) fn commit_file(src: &Path, dst: &Path, conflict: Conflict) -> std::io::Result<()> {
    if conflict == Conflict::Overwrite {
        fs::rename(src, dst)
    } else {
        crate::shelf::fsops::rename_no_replace(src, dst)
    }
}

/// Stage the copy beside its final destination. Cancel or failed commit never removes a user target.
///
/// 暂存目录由 `stage` 账本托管：目录名固定前缀、内含归属标记、账本登记。
/// 正常结束/失败/取消都清掉；进程被杀时账本条目留下，由启动恢复按标记校验后清理。
pub(crate) fn copy_file(
    src: &Path,
    dst: &Path,
    conflict: Conflict,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), FsFailure> {
    copy_file_guarded(src, dst, conflict, cancelled, None)
}

pub(crate) fn copy_file_guarded(
    src: &Path,
    dst: &Path,
    conflict: Conflict,
    cancelled: &dyn Fn() -> bool,
    expected_target: Option<&str>,
) -> Result<(), FsFailure> {
    verify_transfer_target(dst, expected_target)?;

    if cancelled() {
        return Err(transfer_cancelled());
    }
    let guard = stage::begin_file_stage(src, dst).map_err(|e| FsFailure::io("transfer", &e))?;
    let stage_path = guard.data_path();
    let result = match copy_file_to_stage(src, &stage_path, cancelled) {
        _ if cancelled() => Err(transfer_cancelled()),
        Err(error) => Err(FsFailure::io("transfer", &error)),
        Ok(()) => verify_transfer_target(dst, expected_target).and_then(|()| {
            commit_file(&stage_path, dst, conflict)
                .map_err(|error| FsFailure::io_ctx("transfer", "目标提交失败", &error))
        }),
    };
    if result.is_err() {
        // Windows may copy the read-only attribute. Only change the operation's own staged file.
        #[cfg(windows)]
        if let Ok(meta) = stage_path.metadata() {
            let mut permissions = meta.permissions();
            if permissions.readonly() {
                permissions.set_readonly(false);
                let _ = fs::set_permissions(&stage_path, permissions);
            }
        }
    }
    // 无论成功失败都注销账本；目录里若还有未知内容，`finish` 会保留目录与条目。
    guard.finish();
    result
}

/// 递归复制目录：重解析点（符号链接/junction）不跟随；深度与总量有上限。
/// 只有 Overwrite 允许合并已有目录；子项沿用同一策略。
pub(crate) fn copy_dir(
    src: &Path,
    dst: &Path,
    depth: usize,
    budget: &mut usize,
    cancelled: &dyn Fn() -> bool,
    conflict: Conflict,
) -> Result<(), FsFailure> {
    copy_dir_recording(src, dst, depth, budget, cancelled, conflict, None)
}

pub(super) fn copy_dir_recording(
    src: &Path,
    dst: &Path,
    depth: usize,
    budget: &mut usize,
    cancelled: &dyn Fn() -> bool,
    conflict: Conflict,
    mut cleanup: Option<&mut super::move_ops::MoveCleanup>,
) -> Result<(), FsFailure> {
    if cancelled() {
        return Err(transfer_cancelled());
    }
    if depth > MAX_RECURSE_DEPTH {
        return Err(FsFailure::new(
            FS_OP_VALIDATION,
            "transfer",
            format!("目录嵌套超过 {MAX_RECURSE_DEPTH} 层，已中止"),
        ));
    }
    if cleanup.is_some() {
        let metadata =
            fs::symlink_metadata(src).map_err(|error| FsFailure::io("transfer", &error))?;
        if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(FsFailure::new(
                FS_OP_UNSUPPORTED,
                "transfer",
                "源目录类型已变化，源已保留",
            ));
        }
    }
    let mut changed = match fs::create_dir(dst) {
        Ok(()) => true,
        Err(error)
            if conflict == Conflict::Overwrite
                && error.kind() == std::io::ErrorKind::AlreadyExists =>
        {
            let meta = fs::symlink_metadata(dst).map_err(|e| FsFailure::io("transfer", &e))?;
            if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(FsFailure::new(
                    FS_OP_CONFLICT,
                    "transfer",
                    "目标目录不可合并",
                ));
            }
            false
        }
        Err(error) => return Err(FsFailure::io_ctx("transfer", "创建目录失败", &error)),
    };
    let result = (|| {
        let read =
            fs::read_dir(src).map_err(|e| FsFailure::io_ctx("transfer", "读取目录失败", &e))?;
        for item in read {
            if cancelled() {
                return Err(transfer_cancelled());
            }
            if *budget == 0 {
                return Err(FsFailure::new(
                    FS_OP_VALIDATION,
                    "transfer",
                    "目录内容超过上限（20 万项），已中止",
                ));
            }
            *budget -= 1;
            let item =
                item.map_err(|e| FsFailure::io_ctx("transfer", "枚举目录条目失败，源已保留", &e))?;
            let ft = item
                .file_type()
                .map_err(|e| FsFailure::io_ctx("transfer", "读取条目类型失败，源已保留", &e))?;
            let child_src = item.path();
            let child_dst = dst.join(item.file_name());
            // 不完整复制必须失败，否则跨卷移动随后删源会把被跳过的条目也删除。
            let attrs = item
                .metadata()
                .map(|m| m.file_attributes())
                .map_err(|e| FsFailure::io("transfer", &e))?;
            if attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 || ft.is_symlink() {
                return Err(FsFailure::new(
                    FS_OP_UNSUPPORTED,
                    "transfer",
                    "目录含重解析点，未完整复制；源已保留",
                ));
            }
            if ft.is_dir() {
                copy_dir_recording(
                    &child_src,
                    &child_dst,
                    depth + 1,
                    budget,
                    cancelled,
                    conflict,
                    cleanup.as_deref_mut(),
                )?;
            } else if let Some(cleanup) = cleanup.as_deref_mut() {
                cleanup.copy_file(&child_src, &child_dst, conflict, cancelled, None)?;
            } else {
                copy_file(&child_src, &child_dst, conflict, cancelled)?;
            }
            changed = true;
        }
        if let Some(cleanup) = cleanup.as_deref_mut() {
            cleanup.record_directory(src);
        }
        Ok(())
    })();
    result.map_err(|failure: FsFailure| {
        if changed {
            failure.mark_partial()
        } else {
            failure
        }
    })
}

/// 目录是否包含 target（移动目录进自身子树拒绝）。词法规范化 + 小写比较。
pub(crate) fn contains_path(outer: &Path, inner: &Path) -> bool {
    let inner = path_key(inner);
    let outer = path_key(outer);
    inner != outer && inner.starts_with(&format!("{outer}\\"))
}

/// 通用复制入口：paths → target_dir，逐条报告。目录复制失败保留已复制部分（如实报告）。
pub fn copy_paths(
    paths: &[String],
    target_dir: &Path,
    conflict: Conflict,
    operation_id: Option<String>,
    protected: &[PathBuf],
) -> AppResult<FsOpReport> {
    copy_paths_with_progress(
        paths,
        target_dir,
        conflict,
        operation_id,
        protected,
        &|| false,
        &|_| {},
    )
}

/// 在顶层条目边界取消；当前单个文件/目录必须完成后才停止，不回滚已完成结果。
pub fn copy_paths_with_progress(
    paths: &[String],
    target_dir: &Path,
    conflict: Conflict,
    operation_id: Option<String>,
    protected: &[PathBuf],
    cancelled: &dyn Fn() -> bool,
    progress: &dyn Fn(&FsEntryReport),
) -> AppResult<FsOpReport> {
    copy_paths_with_decisions(paths, target_dir, conflict, operation_id, protected, cancelled, progress, None)
}

pub(crate) fn copy_paths_with_decisions(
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
    // 父目录优先：先复制父目录时子项随父复制，再单独复制会重复 → 跳过。
    let mut sources: Vec<PathBuf> = paths
        .iter()
        .map(|p| validate_abs_path(p))
        .collect::<AppResult<Vec<_>>>()?;
    sources.sort_by_key(|p| p.components().count());
    let mut copied_roots: Vec<PathBuf> = Vec::new();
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
        if copied_roots
            .iter()
            .any(|root| contains_path(root, src) || same_path(root, src))
        {
            report.push(FsEntryReport {
                source: src.to_string_lossy().into_owned(),
                target: None,
                status: "skipped",
                reason: Some("父目录已在本批次中复制".into()),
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
                reason: Some("符号链接不复制（避免跟随出目录边界）".into()),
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
        // 目标命名：冲突 rename 时先求唯一名；其余策略直接用原名。
        let dst = if conflict == Conflict::Rename && dir.join(&name).exists() {
            unique_target(&dir, &name)
        } else {
            dir.join(&name)
        };
        if same_path(src, &dir) {
            report.push(fail_report(
                src,
                FsFailure::new(FS_OP_VALIDATION, "prepare", "源与目标目录相同"),
            ));
            continue;
        }
        if contains_path(src, &dir) {
            report.push(fail_report(
                src,
                FsFailure::new(FS_OP_VALIDATION, "prepare", "不能把目录复制到其自身内部"),
            ));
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
        let outcome = if meta.is_dir() {
            // 目录复制没有暂存目录：只在账本里留一条中断记录（进程被杀时用于「上次未完成」报告），
            // 成功/失败/取消都会注销；目标目录内容永不自动清理。
            let note = stage::note_dir_copy(src, &dst);
            let result = copy_dir(src, &dst, 0, &mut budget, cancelled, conflict);
            note.finish();
            result
        } else {
            copy_file_guarded(src, &dst, conflict, cancelled, expected_target)
        };
        match outcome {
            Ok(()) => {
                copied_roots.push(src.clone());
                report.push(FsEntryReport {
                    source: src.to_string_lossy().into_owned(),
                    target: Some(dst.to_string_lossy().into_owned()),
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

#[cfg(test)]
mod decision_tests;
