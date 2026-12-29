//! 恢复日志与标记读写。

use super::*;

pub(crate) fn read_journal(data_dir: &Path) -> AppResult<Option<RestoreJournal>> {
    let path = journal_path(data_dir);
    ensure_managed_file(data_dir, &path)?;
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)?;
    let journal: RestoreJournal = serde_json::from_str(&raw)
        .map_err(|e| AppError::Validation(format!("恢复日志损坏，无法判断上次恢复状态: {}", e)))?;
    if journal.version != JOURNAL_VERSION {
        return Err(AppError::Validation(format!(
            "不支持的恢复日志版本: {}",
            journal.version
        )));
    }
    if !is_safe_session_id(&journal.session_id) {
        return Err(AppError::Validation(
            "恢复日志的会话标识非法，已拒绝任何文件操作（请检查 restore/journal.json）".into(),
        ));
    }
    Ok(Some(journal))
}

pub(crate) fn write_journal(data_dir: &Path, journal: &mut RestoreJournal) -> AppResult<()> {
    journal.updated_at = now_iso();
    let path = journal_path(data_dir);
    ensure_managed_file(data_dir, &path)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(
        ".journal-{}.tmp",
        &uuid::Uuid::new_v4().to_string()[..8]
    ));
    ensure_managed_file(data_dir, &tmp)?;
    let bytes = serde_json::to_vec_pretty(journal)?;
    {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(())
}

pub(crate) fn remove_journal(data_dir: &Path) {
    if let Err(error) = ensure_managed_file(data_dir, &journal_path(data_dir))
        .and_then(|_| ensure_managed_directory(data_dir, &sessions_dir(data_dir)))
    {
        tracing::warn!("恢复日志清理被拒绝：{error}");
        return;
    }
    let _ = std::fs::remove_file(journal_path(data_dir));
    let _ = std::fs::remove_dir(sessions_dir(data_dir));
    let _ = std::fs::remove_dir(restore_root(data_dir));
}

pub(crate) fn cleanup_session(data_dir: &Path, session_id: &str) {
    // 递归删除前必须先证明会话目录归属：非法标识直接跳过并告警，
    // 绝不把被篡改的 session_id 拼成路径交给 remove_dir_all。
    match checked_session_dir(data_dir, session_id) {
        Ok(dir) => {
            let _ = std::fs::remove_dir_all(dir);
        }
        Err(error) => tracing::warn!("拒绝清理非法恢复会话目录: {error}"),
    }
}
