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
    Ok(session_dir(data_dir, session_id))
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

/// 归属校验：先词法，再（存在时）真实路径。链接指进受信根内允许，
/// 指到根外继续拒绝。
pub(crate) fn ensure_within(path: &Path, root: &Path, what: &str) -> AppResult<()> {
    if is_within(path, root) {
        return Ok(());
    }
    let real_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    if let Ok(real) = std::fs::canonicalize(path) {
        if is_within(&real, &real_root) {
            return Ok(());
        }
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
    let session = checked_session_dir(data_dir, &journal.session_id)?;
    Ok(TrustedPlan {
        data_dir: data_dir.to_owned(),
        staging: session.join("staging"),
        vault: session.join("vault"),
        dest_roots: trusted_dest_roots(data_dir),
    })
}

pub(crate) fn within_any(path: &Path, roots: &[PathBuf]) -> bool {
    if roots.iter().any(|root| is_within(path, root)) {
        return true;
    }
    match std::fs::canonicalize(path) {
        Ok(real) => roots.iter().any(|root| {
            let real_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.clone());
            is_within(&real, &real_root)
        }),
        Err(_) => false,
    }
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
    ensure_within(Path::new(&file.staged), &trusted.staging, "暂存路径")?;
    ensure_within(Path::new(&file.vault), &trusted.vault, "恢复前副本路径")?;
    let dest = Path::new(&file.dest);
    if file.kind == "asset"
        && (file.rel.starts_with("knowledge/") || file.rel.starts_with("skills/"))
    {
        let expected =
            backup::capability_assets::ensure_capability_destination(&trusted.data_dir, &file.rel)?;
        if dest != expected
            || Path::new(&file.staged) != trusted.staging.join("assets").join(&file.rel)
            || Path::new(&file.vault) != trusted.vault.join("assets").join(&file.rel)
        {
            return Err(AppError::Validation(
                "恢复日志中的能力资产路径不匹配".into(),
            ));
        }
        return Ok(());
    }
    if !within_any(dest, &trusted.dest_roots) {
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
            Path::new(pre),
            &data_dir.join("backups"),
            "恢复前完整备份路径",
        )?;
    }
    Ok(())
}
