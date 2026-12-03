//! 备份快照：文件命名、写入磁盘、保留天数清理与启动自动备份判定。

use super::*;
pub(super) fn backup_file_path(dir: &Path, kind: BackupKind) -> PathBuf {
    dir.join(format!(
        "backup-{}-{}.json",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        kind.as_str()
    ))
}

pub(super) fn backup_to_dir(
    data_dir: &Path,
    dir: &Path,
    db: &Db,
    kind: BackupKind,
    passphrase: Option<&str>,
    with_recovery: bool,
) -> AppResult<(
    String,
    crate::commands::backup::BackupWriteResult,
    Option<String>,
)> {
    use crate::commands::backup::BackupSources;
    std::fs::create_dir_all(dir)?;
    let path = backup_file_path(dir, kind);
    let archive = crate::agents::retention::archive_dir(data_dir);
    let clipboard = data_dir.join("clipboard");
    let shelf = data_dir.join("shelf");
    let sources = BackupSources {
        archive_dir: if kind.is_full() {
            Some(archive.as_path())
        } else {
            None
        },
        clipboard_dir: Some(clipboard.as_path()),
        shelf_dir: Some(shelf.as_path()),
        data_dir: Some(data_dir),
    };
    let (result, recovery_code) = match passphrase {
        Some(secret) if with_recovery => {
            let (result, code) = crate::commands::backup::write_bundle_sealed_with_recovery(
                db, sources, &path, kind, secret,
            )?;
            (result, code)
        }
        Some(secret) => (
            crate::commands::backup::write_bundle_sealed(db, sources, &path, kind, secret)?,
            None,
        ),
        None => (
            crate::commands::backup::write_bundle(db, sources, &path, kind)?,
            None,
        ),
    };
    Ok((path.to_string_lossy().to_string(), result, recovery_code))
}

pub(super) fn backup_now_inner(
    app: &tauri::AppHandle,
    db: &Db,
    kind: BackupKind,
    passphrase: Option<&str>,
) -> AppResult<String> {
    let data_dir = app_data(app)?;
    let dir = backup_dir(app)?;
    let (path, result, _) = backup_to_dir(&data_dir, &dir, db, kind, passphrase, false)?;
    prune_backups(app, db)?;
    tracing::info!(
        "本地备份完成: {}（{}，部分={}，{} 字节，SHA-256 {}）",
        path,
        result.kind,
        result.partial,
        result.bytes,
        result.sha256
    );
    Ok(path)
}

pub(super) fn prune_backups(app: &tauri::AppHandle, db: &Db) -> AppResult<()> {
    let settings = crate::db::Settings::load(db)?;
    let retain = settings.backup_retain_days.max(1) as i64;
    let dir = backup_dir(app)?;
    let cutoff =
        std::time::SystemTime::now() - std::time::Duration::from_secs((retain * 86400) as u64);
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let meta = entry.metadata()?;
        let name = entry.file_name().to_string_lossy().to_string();
        if meta.is_file() && !name.starts_with('.') {
            if let Ok(modified) = meta.modified() {
                if modified < cutoff {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
    Ok(())
}

/// 启动时自动备份（距上次备份超过 24 小时才执行）。
pub fn auto_backup_if_needed_inner(app: &tauri::AppHandle, db: &Db) -> AppResult<Option<String>> {
    let settings = crate::db::Settings::load(db)?;
    if !settings.auto_backup {
        return Ok(None);
    }
    let dir = backup_dir(app)?;
    let last = std::fs::read_dir(&dir).ok().and_then(|entries| {
        entries
            .filter_map(|e| e.ok())
            .filter_map(|e| e.metadata().ok())
            .filter_map(|m| m.modified().ok())
            .max()
    });
    let stale = match last {
        Some(t) => t
            .elapsed()
            .map(|d| d > std::time::Duration::from_secs(24 * 3600))
            .unwrap_or(true),
        None => true,
    };
    if stale {
        // 自动备份走快速备份：始终显式标记 partial，绝不伪装成完整备份。
        // 自动备份不加密剪贴板段（无用户口令可用），保持原明文分块格式。
        let path = backup_now_inner(app, db, BackupKind::Quick, None)?;
        tracing::info!("启动自动备份完成: {}", path);
        return Ok(Some(path));
    }
    Ok(None)
}
