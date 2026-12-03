//! 计划文件提交与回滚。

use super::*;

pub(crate) fn read_marker(db: &Db) -> AppResult<Option<String>> {
    let Some(raw) = db.get_setting_raw(backup::RESTORE_COMMIT_KEY)? else {
        return Ok(None);
    };
    let value = serde_json::from_str::<serde_json::Value>(&raw)
        .unwrap_or(serde_json::Value::String(raw.clone()));
    Ok(value
        .as_str()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty()))
}

pub(crate) fn clear_marker(db: &Db) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM application_settings WHERE key = ?1",
            rusqlite::params![backup::RESTORE_COMMIT_KEY],
        )?;
        Ok(())
    })
}

pub(crate) fn simulated_crash() -> AppError {
    AppError::Agent("模拟进程中断：恢复日志与提交标记已保留，重启后自动续跑".into())
}

pub(crate) fn abort(
    data_dir: &Path,
    mut journal: RestoreJournal,
    cause: AppError,
) -> AppResult<RestoreOutcome> {
    journal.state = RestoreState::Aborted;
    journal.phase = "aborted".into();
    journal.error = Some(cause.to_string());
    let _ = write_journal(data_dir, &mut journal);
    cleanup_session(data_dir, &journal.session_id);
    remove_journal(data_dir);
    Err(cause)
}

pub(crate) fn file_matches(path: &Path, size: u64, sha256: &str) -> AppResult<bool> {
    if !path.exists() {
        return Ok(false);
    }
    let (actual_size, actual_sha) = backup::sha256_file(path)?;
    Ok(actual_size == size && actual_sha.eq_ignore_ascii_case(sha256))
}

pub(crate) fn commit_planned(trusted: &TrustedPlan, file: &PlannedFile) -> AppResult<()> {
    validate_planned(trusted, file)?;
    let staged = Path::new(&file.staged);
    let dest = Path::new(&file.dest);
    if !staged.exists() {
        // 已经提交过（崩溃续跑）：目标必须与恢复包内容一致
        if file_matches(dest, file.size, &file.sha256)? {
            return Ok(());
        }
        return Err(AppError::Validation(format!(
            "暂存文件缺失且目标校验失败: {}",
            file.rel
        )));
    }
    let (size, sha) = backup::sha256_file(staged)?;
    if size != file.size || !sha.eq_ignore_ascii_case(&file.sha256) {
        return Err(AppError::Validation(format!(
            "暂存文件校验失败（大小或 SHA-256 不一致）: {}",
            file.rel
        )));
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    backup::commit_file(staged, dest)
}

pub(crate) fn complete_planned_files(data_dir: &Path, journal: &RestoreJournal) -> AppResult<()> {
    let trusted = trusted_plan(data_dir, journal)?;
    for file in &journal.plan {
        commit_planned(&trusted, file)?;
    }
    Ok(())
}

pub(crate) fn rollback_file(trusted: &TrustedPlan, file: &PlannedFile) -> AppResult<()> {
    validate_planned(trusted, file)?;
    let dest = Path::new(&file.dest);
    if file.existed {
        let vault = Path::new(&file.vault);
        if !vault.exists() {
            return Err(AppError::Validation(format!(
                "恢复前副本缺失，无法还原: {}",
                file.rel
            )));
        }
        backup::preserve_file(vault, dest)?;
        if let Some(expect) = file.vault_sha256.as_deref() {
            let size = file.vault_size.unwrap_or(file.size);
            if !file_matches(dest, size, expect)? {
                return Err(AppError::Validation(format!(
                    "还原后校验失败: {}",
                    file.rel
                )));
            }
        }
    } else if dest.exists() {
        std::fs::remove_file(dest)?;
    }
    Ok(())
}
