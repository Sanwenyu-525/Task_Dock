//! 恢复目录、路径信任与校验。

use super::*;

pub(crate) fn restore_root(data_dir: &Path) -> PathBuf {
    data_dir.join("restore")
}

pub(crate) fn sessions_dir(data_dir: &Path) -> PathBuf {
    restore_root(data_dir).join("sessions")
}

pub(crate) fn journal_path(data_dir: &Path) -> PathBuf {
    restore_root(data_dir).join("journal.json")
}

pub(crate) fn session_dir(data_dir: &Path, session_id: &str) -> PathBuf {
    sessions_dir(data_dir).join(session_id)
}

/// 会话标识只接受安全字符（UUID 形态）。`cleanup_session` 会对其做递归删除，
/// 任何分隔符/上跳分量必须在进入文件系统前被拒绝——恢复日志被篡改时不能删到
/// 会话目录之外。
pub(crate) fn is_safe_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// 校验日志里的 session_id 并返回可信会话目录。
pub(crate) fn checked_session_dir(data_dir: &Path, session_id: &str) -> AppResult<PathBuf> {
    if !is_safe_session_id(session_id) {
        return Err(AppError::Validation(format!(
            "恢复日志的会话标识非法，拒绝任何文件操作: {session_id}"
        )));
    }
    let path = session_dir(data_dir, session_id);
    ensure_managed_directory(data_dir, &path)?;
    Ok(path)
}

/// Windows 路径词法规范化（复用文件工作区的统一实现）+ 小写比较键。
pub(crate) fn restore_path_key(path: &Path) -> String {
    crate::file_workspace::normalize_lexical(path)
        .to_string_lossy()
        .to_ascii_lowercase()
}

/// `path` 是否位于 `root` 之内（含相等）。词法规范化后按分量边界比较，
/// `C:\AppData` 不会匹配 `C:\AppDataBackup`。
pub(crate) fn is_within(path: &Path, root: &Path) -> bool {
    let inner = restore_path_key(path);
    let outer = restore_path_key(root);
    !inner.is_empty() && (inner == outer || inner.starts_with(&format!("{outer}\\")))
}

fn invalid_path(path: &Path) -> AppError {
    AppError::Validation(format!("恢复路径不可信：{}", path.display()))
}

fn validate_absolute(path: &Path) -> AppResult<()> {
    use std::path::Component;
    if !path.is_absolute() {
        return Err(invalid_path(path));
    }
    for component in path.components() {
        match component {
            Component::ParentDir => return Err(invalid_path(path)),
            #[cfg(windows)]
            Component::Prefix(prefix) => {
                use std::path::Prefix;
                if !matches!(
                    prefix.kind(),
                    Prefix::Disk(_) | Prefix::VerbatimDisk(_) | Prefix::UNC(_, _) | Prefix::VerbatimUNC(_, _)
                ) {
                    return Err(invalid_path(path));
                }
            }
            #[cfg(windows)]
            Component::Normal(name) => {
                let name = name.to_string_lossy();
                if name.contains(':')
                    || name.ends_with('.')
                    || name.ends_with(' ')
                    || name.chars().any(char::is_control)
                {
                    return Err(invalid_path(path));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn reparse(meta: &std::fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

fn physical_within(path: &Path, root: &Path) -> bool {
    // Both paths have resolved existing prefixes. Do not case-fold canonical
    // names: Windows also supports case-sensitive directories.
    path.starts_with(root)
}

/// Resolve the existing prefix without treating a dangling link or an IO error
/// as a missing directory. Only the actually absent suffix may be appended.
fn physical_path(path: &Path) -> AppResult<PathBuf> {
    validate_absolute(path)?;
    let mut ancestor = path;
    let mut suffix = Vec::new();
    loop {
        match std::fs::symlink_metadata(ancestor) {
            Ok(_) => {
                let real = std::fs::canonicalize(ancestor)?;
                if !suffix.is_empty() && !std::fs::metadata(&real)?.is_dir() {
                    return Err(invalid_path(path));
                }
                return Ok(suffix.into_iter().rev().fold(real, |mut out: PathBuf, name| {
                    out.push(name);
                    out
                }));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                suffix.push(ancestor.file_name().ok_or_else(|| invalid_path(path))?);
                ancestor = ancestor.parent().ok_or_else(|| invalid_path(path))?;
            }
            Err(error) => return Err(error.into()),
        }
    }
}

/// The app's configured data directory is the trusted anchor, not a path from
/// the journal. Resolve the configured alias before any restore side effect.
/// Preserve the normal Windows spelling expected by existing path consumers.
pub(crate) fn checked_data_dir(data_dir: &Path) -> AppResult<PathBuf> {
    if data_dir.is_absolute() {
        validate_absolute(data_dir)?;
    }
    let path = std::fs::canonicalize(data_dir)?;
    validate_absolute(&path)?;
    if !std::fs::metadata(&path)?.is_dir() {
        return Err(invalid_path(&path));
    }
    #[cfg(windows)]
    let path = crate::file_workspace::normalize_lexical(&path);
    Ok(path)
}

/// Every managed root below the configured anchor must be a normal directory
/// in its expected location. Missing suffixes are legal; redirects of the
/// managed root itself, including inward redirects, are not.
fn managed_physical(data_dir: &Path, path: &Path, directory: bool) -> AppResult<PathBuf> {
    validate_absolute(path)?;
    let anchor = std::fs::canonicalize(data_dir)?;
    let relative = path.strip_prefix(data_dir).map_err(|_| invalid_path(path))?;
    if relative.as_os_str().is_empty() || !std::fs::metadata(&anchor)?.is_dir() {
        return Err(invalid_path(path));
    }
    let mut current = data_dir.to_path_buf();
    for part in relative.components() {
        current.push(part.as_os_str());
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if reparse(&meta) => return Err(invalid_path(&current)),
            Ok(meta) if current != path || directory => {
                if !meta.is_dir() {
                    return Err(invalid_path(&current));
                }
            }
            Ok(meta) if !meta.is_file() => return Err(invalid_path(&current)),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(error.into()),
        }
    }
    let actual = physical_path(path)?;
    let expected = anchor.join(relative);
    // No reparse point occurred below the configured anchor. Its spelling
    // may differ in case on ordinary Windows directories; containment must
    // still match the actual canonical anchor exactly.
    #[cfg(windows)]
    let expected_location = is_within(&actual, &expected) && is_within(&expected, &actual);
    #[cfg(not(windows))]
    let expected_location = actual == expected;
    if !expected_location || !physical_within(&actual, &anchor) {
        return Err(invalid_path(path));
    }
    Ok(actual)
}

pub(crate) fn ensure_managed_directory(data_dir: &Path, path: &Path) -> AppResult<()> {
    managed_physical(data_dir, path, true).map(|_| ())
}

pub(crate) fn ensure_managed_file(data_dir: &Path, path: &Path) -> AppResult<()> {
    managed_physical(data_dir, path, false).map(|_| ())
}

/// Validate both the resolved leaf and its operation parent. A file operation
/// such as rename uses the parent even when the leaf resolves elsewhere.
pub(crate) fn physical_pair_within(
    path: &Path,
    real_root: &Path,
    resolve: impl Fn(&Path) -> AppResult<PathBuf>,
) -> AppResult<bool> {
    validate_absolute(path)?;
    let parent = path.parent().ok_or_else(|| invalid_path(path))?;
    Ok(physical_within(&resolve(path)?, real_root)
        && physical_within(&resolve(parent)?, real_root))
}

pub(crate) fn ensure_within(data_dir: &Path, path: &Path, root: &Path, what: &str) -> AppResult<()> {
    validate_absolute(path)?;
    let real_root = managed_physical(data_dir, root, true)?;
    if physical_pair_within(path, &real_root, physical_path)? {
        // A final file link cannot be safely moved/copied/restored as a regular
        // asset; directory aliases remain valid when their resolved paths agree.
        match std::fs::symlink_metadata(path) {
            Ok(meta) if reparse(&meta) || !meta.is_file() => return Err(invalid_path(path)),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        return Ok(());
    }
    Err(AppError::Validation(format!(
        "恢复日志中的{what}越界（不在允许目录内）: {}",
        path.display()
    )))
}

/// 恢复目标的可信根：与应用数据目录的布局一致，绝不由日志决定。
pub(crate) fn trusted_dest_roots(data_dir: &Path) -> Vec<PathBuf> {
    vec![
        data_dir.join("clipboard"),
        data_dir.join("shelf"),
        data_dir.join("audio").join("voice-packs"),
        // 协作中心可视化图片：与剪贴板资产同等对待，仍限制在应用数据目录内。
        data_dir.join("collab-assets"),
        crate::agents::retention::archive_dir(data_dir),
    ]
}

/// 一次恢复会话的可信路径集合：staging/vault 只能落在会话目录，
/// 目标文件只能落在应用数据目录的资产/归档子目录。
pub(crate) struct TrustedPlan {
    data_dir: PathBuf,
    staging: PathBuf,
    vault: PathBuf,
    dest_roots: Vec<PathBuf>,
}

pub(crate) fn trusted_plan(data_dir: &Path, journal: &RestoreJournal) -> AppResult<TrustedPlan> {
    trusted_session_plan(data_dir, &journal.session_id)
}

pub(crate) fn trusted_session_plan(data_dir: &Path, session_id: &str) -> AppResult<TrustedPlan> {
    let session = checked_session_dir(data_dir, session_id)?;
    let staging = session.join("staging");
    let vault = session.join("vault");
    ensure_managed_directory(data_dir, &staging)?;
    ensure_managed_directory(data_dir, &vault)?;
    let dest_roots = trusted_dest_roots(data_dir);
    for root in &dest_roots {
        ensure_managed_directory(data_dir, root)?;
    }
    Ok(TrustedPlan {
        data_dir: data_dir.to_owned(),
        staging,
        vault,
        dest_roots,
    })
}

pub(crate) fn within_any(data_dir: &Path, path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| ensure_within(data_dir, path, root, "").is_ok())
}

/// 逐项校验日志里的路径：不信任日志保存的绝对路径，只用它做「是否落在可信根内」
/// 的判断。越界即整体拒绝（fail-closed），不做任何文件操作。
pub(crate) fn validate_planned(trusted: &TrustedPlan, file: &PlannedFile) -> AppResult<()> {
    if file.kind != "asset" && file.kind != "archive" {
        return Err(AppError::Validation(format!(
            "恢复日志里的文件类型非法: {}",
            file.kind
        )));
    }
    ensure_within(&trusted.data_dir, Path::new(&file.staged), &trusted.staging, "暂存路径")?;
    ensure_within(&trusted.data_dir, Path::new(&file.vault), &trusted.vault, "恢复前副本路径")?;
    let dest = Path::new(&file.dest);
    if file.kind == "asset"
        && (file.rel.starts_with("knowledge/") || file.rel.starts_with("skills/"))
    {
        let expected =
            backup::capability_assets::ensure_capability_destination(&trusted.data_dir, &file.rel)?;
        // Older journals may use the original configured data-dir alias.
        // Require the same exact physical destinations, not an equivalent name
        // at another location, and retain the capability-specific strict guard.
        ensure_within(
            &trusted.data_dir,
            dest,
            &trusted.data_dir.join(if file.rel.starts_with("knowledge/") { "knowledge" } else { "skills" }),
            "capability",
        )?;
        if physical_path(dest)? != physical_path(&expected)?
            || physical_path(Path::new(&file.staged))?
                != physical_path(&trusted.staging.join("assets").join(&file.rel))?
            || physical_path(Path::new(&file.vault))?
                != physical_path(&trusted.vault.join("assets").join(&file.rel))?
        {
            return Err(AppError::Validation(
                "恢复日志中的能力资产路径不匹配".into(),
            ));
        }
        return Ok(());
    }
    if !within_any(&trusted.data_dir, dest, &trusted.dest_roots) {
        return Err(AppError::Validation(format!(
            "恢复日志中的目标文件越界（不在允许目录内）: {}",
            dest.display()
        )));
    }
    if file.kind == "asset" {
        backup::safe_asset_rel(&file.rel)?;
    } else if file.rel.contains('\\') || file.rel.contains('/') || file.rel.contains("..") {
        return Err(AppError::Validation(format!(
            "恢复日志中的归档名非法: {}",
            file.rel
        )));
    }
    Ok(())
}

/// 完整校验整份日志（提交/回滚/续跑前调用）。
pub(crate) fn validate_journal_paths(data_dir: &Path, journal: &RestoreJournal) -> AppResult<()> {
    let trusted = trusted_plan(data_dir, journal)?;
    for file in &journal.plan {
        validate_planned(&trusted, file)?;
    }
    if let Some(pre) = journal.pre_backup.as_deref() {
        ensure_within(
            data_dir,
            Path::new(pre),
            &data_dir.join("backups"),
            "恢复前完整备份路径",
        )?;
    }
    Ok(())
}
