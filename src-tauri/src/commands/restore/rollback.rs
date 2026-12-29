//! 数据库与配置回滚。

use super::*;

/// 让 `StagedAsset` / `StagedArchive` 共用建计划逻辑。
pub(crate) trait StagedAssetLike {
    fn staged_path(&self) -> &Path;
    fn staged_size(&self) -> u64;
    fn staged_sha(&self) -> &str;
}

impl StagedAssetLike for StagedAsset {
    fn staged_path(&self) -> &Path {
        &self.path
    }
    fn staged_size(&self) -> u64 {
        self.size
    }
    fn staged_sha(&self) -> &str {
        &self.sha256
    }
}

impl StagedAssetLike for StagedArchive {
    fn staged_path(&self) -> &Path {
        &self.path
    }
    fn staged_size(&self) -> u64 {
        self.size
    }
    fn staged_sha(&self) -> &str {
        &self.sha256
    }
}

pub(crate) fn rollback_db(db: &Db, pre_backup: &Path, session: &Path) -> AppResult<()> {
    // 只解析/校验，不落盘资产与归档：回滚数据库不需要第二份文件副本。
    // 表行写入会话内的临时目录（随会话清理删除），内存占用与行数解耦。
    let read = backup::read_bundle_data_only(pre_backup, &session.join("rollback-rows"))?;
    let mut parsed = data::validate_bundle(db, &read.data, &read.rows_dir)?;
    let device = backup::device_tables::open_rollback_snapshot(session)?;
    let device_snapshot = device
        .as_ref()
        .map(|db| db.unchecked_transaction())
        .transpose()?;
    // The local sidecar belongs to this same pre-backup. Put the original
    // label into its provenance INSERT, before the merge immutability guard
    // can reject a later UPDATE of that frozen row. No portable input can do this.
    parsed.rehydrate_novel_rollback_labels(device_snapshot.as_deref())?;
    data::import_parsed_with_local_index(
        db,
        parsed,
        &ImportOptions {
            allow_extended: true,
            commit_marker: None,
        },
        true, // validated local pre-backup is the authoritative original annotation snapshot
        |conn| {
            capabilities::restore_rollback_index_in_conn(conn, session, device_snapshot.as_deref())
        },
    )?;
    clear_marker(db)
}

/// 回滚到恢复前状态。成功返回 Ok（日志置为 `rolled_back`），失败置为
/// `failed_unrecovered` 并保留 pre-backup、vault 与日志供重启重试。
pub(crate) fn do_rollback(
    data_dir: &Path,
    db: &Db,
    journal: &mut RestoreJournal,
    cause: &str,
) -> AppResult<()> {
    validate_journal_paths(data_dir, journal)?;
    journal.state = RestoreState::RollbackRequired;
    journal.phase = "rollback_required".into();
    journal.error = Some(cause.to_string());
    write_journal(data_dir, journal).map_err(|e| {
        AppError::Agent(format!(
            "{}；无法写入回滚日志（{}），重启后将尝试完成恢复提交",
            cause, e
        ))
    })?;
    journal.state = RestoreState::RollingBack;
    journal.phase = "rollback_db".into();
    let _ = write_journal(data_dir, journal);

    let mut errors: Vec<String> = Vec::new();
    match journal.pre_backup.as_deref() {
        Some(pre) => {
            if let Err(e) = checked_session_dir(data_dir, &journal.session_id)
                .and_then(|session| rollback_db(db, Path::new(pre), &session))
            {
                errors.push(format!("恢复数据库失败: {}", e));
            }
        }
        None => errors.push("缺少恢复前完整备份，无法回滚数据库".into()),
    }

    journal.phase = "rollback_files".into();
    let _ = write_journal(data_dir, journal);
    match trusted_plan(data_dir, journal) {
        Ok(trusted) => {
            for file in journal.plan.iter().rev() {
                if let Err(e) = rollback_file(&trusted, file) {
                    errors.push(format!("还原 {} 失败: {}", file.rel, e));
                }
            }
        }
        Err(e) => errors.push(format!("恢复日志路径校验失败，已跳过文件回滚: {}", e)),
    }
    if let Err(e) = clear_marker(db) {
        errors.push(format!("清理恢复标记失败: {}", e));
    }

    if errors.is_empty() {
        journal.state = RestoreState::RolledBack;
        journal.phase = "rollback_done".into();
        journal.error = Some(cause.to_string());
        let _ = write_journal(data_dir, journal);
        cleanup_session(data_dir, &journal.session_id);
        Ok(())
    } else {
        journal.state = RestoreState::FailedUnrecovered;
        journal.phase = "rollback_failed".into();
        let detail = format!("{}；{}", cause, errors.join("；"));
        journal.error = Some(detail.clone());
        let _ = write_journal(data_dir, journal);
        Err(AppError::Agent(format!(
            "恢复失败且自动回滚未完成：{}。恢复前完整备份与回滚副本已保留（{}），请重启应用重试回滚。",
            detail,
            journal
                .pre_backup
                .clone()
                .unwrap_or_else(|| "未生成".into())
        )))
    }
}

pub(crate) fn pre_backup_path(data_dir: &Path, session_id: &str) -> PathBuf {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    data_dir.join("backups").join(format!(
        "restore-pre-{}-{}.json",
        stamp,
        &session_id[..8.min(session_id.len())]
    ))
}

pub(crate) fn write_pre_backup(
    data_dir: &Path,
    db: &Db,
    session_id: &str,
    faults: &RestoreFaults,
) -> AppResult<PathBuf> {
    if faults.fail_pre_backup {
        return Err(AppError::Agent(
            "模拟故障：恢复前完整备份写入失败（已中止，原数据未改动）".into(),
        ));
    }
    trusted_session_plan(data_dir, session_id)?;
    let path = pre_backup_path(data_dir, session_id);
    ensure_managed_file(data_dir, &path)?;
    let archive = crate::agents::retention::archive_dir(data_dir);
    let clipboard = data_dir.join("clipboard");
    let shelf = data_dir.join("shelf");
    let sources = BackupSources {
        archive_dir: Some(archive.as_path()),
        clipboard_dir: Some(clipboard.as_path()),
        shelf_dir: Some(shelf.as_path()),
        // 恢复点也包含当前用户配置：配置恢复失败/回滚时可用它找回原快捷键/偏好。
        data_dir: Some(data_dir),
    };
    backup::write_bundle_without_voice_gate(
        db,
        sources,
        &path,
        BackupKind::Full,
        &checked_session_dir(data_dir, session_id)?,
    )?;
    Ok(path)
}

pub(crate) fn cleanup_after_success(data_dir: &Path, journal: &RestoreJournal) {
    cleanup_session(data_dir, &journal.session_id);
    remove_journal(data_dir);
}

/// 应用备份中的用户配置（语言/微件/快捷键）。
///
/// 调用时机：数据库与资产/归档全部提交成功之后。配置属于次要数据：
/// - 偏好文件写入失败 → 只产生警告，不回滚数据库，也不会清空本机原配置；
/// - 快捷键无法重新注册 → 降级默认或禁用并写 warning，原配置另存为待解决项；
/// - 该函数永不返回 Err，避免把「配置失败」伪装成数据恢复失败或反之。
pub(crate) fn apply_restored_config(
    data_dir: &Path,
    config: &crate::user_preferences::BundleConfig,
    restore_id: &str,
) -> (Vec<String>, RestoreConfigSummary) {
    let mut warnings = Vec::new();
    let mut summary = RestoreConfigSummary {
        included: true,
        locale: None,
        widgets: 0,
        hotkeys_applied: 0,
        hotkeys_disabled: 0,
        hotkeys_pending: false,
    };

    if config.locale.is_some() || config.widgets.is_some() || config.app_grid_order.is_some() {
        // 旧备份可能只带部分字段：缺省字段保留本机值，避免恢复语言/微件时
        // 把已有的应用网格排序（或反之）从 preferences.json 里整段抹掉。
        let existing = crate::user_preferences::load_preferences(data_dir);
        let next_locale = config.locale.clone().or(existing.locale);
        let next_widgets = config.widgets.clone().or(existing.widgets);
        let next_order = config.app_grid_order.clone().or(existing.app_grid_order);
        match crate::user_preferences::write_preferences(
            data_dir,
            next_locale.as_deref(),
            next_widgets.as_deref(),
            next_order.as_deref(),
        ) {
            Ok(()) => {
                summary.locale = config.locale.clone();
                summary.widgets = config.widgets.as_ref().map(|w| w.len()).unwrap_or(0);
                // 让前端在下一次启动/收到事件时以文件为准覆盖旧 localStorage，
                // 否则「localStorage 优先」的对账规则会把刚恢复的偏好顶掉。
                if let Err(error) =
                    crate::user_preferences::mark_restore_pending(data_dir, restore_id)
                {
                    warnings.push(format!(
                        "用户偏好已写入，但恢复标记保存失败（{error}）；重启后可能仍显示本机旧偏好"
                    ));
                }
            }
            Err(error) => warnings.push(format!(
                "用户偏好写入失败（{error}），语言与微件保持本机当前设置"
            )),
        }
    }

    if let Some(hotkeys) = config.hotkeys.as_ref() {
        let report = crate::hotkeys::restore_from_bundle(data_dir, hotkeys);
        summary.hotkeys_applied = report.applied;
        summary.hotkeys_disabled = report.disabled;
        summary.hotkeys_pending = report.pending_saved;
        warnings.extend(report.warnings);
    }

    (warnings, summary)
}

/// 恢复流程与崩溃续跑的统一切入点：每个恢复会话只应用一次配置。
/// 应用后立即写日志；日志写失败只会导致下次启动重复应用（幂等），不会丢数据。
pub(crate) fn apply_config_if_needed(
    data_dir: &Path,
    journal: &mut RestoreJournal,
) -> (Vec<String>, Option<RestoreConfigSummary>) {
    if journal.config_applied {
        return (Vec::new(), None);
    }
    let Some(config) = journal.config.clone() else {
        journal.config_applied = true;
        if let Err(error) = write_journal(data_dir, journal) {
            tracing::warn!("写入恢复日志（无配置）失败: {}", error);
        }
        return (Vec::new(), None);
    };
    let (warnings, summary) = apply_restored_config(data_dir, &config, &journal.session_id);
    journal.config_applied = true;
    if let Err(error) = write_journal(data_dir, journal) {
        tracing::warn!("写入恢复日志（配置已应用）失败: {}", error);
    }
    (warnings, Some(summary))
}

pub(crate) fn success_outcome(
    journal: &RestoreJournal,
    assets: usize,
    archives: usize,
    extended_preserved: bool,
    recovered: bool,
    config: Option<RestoreConfigSummary>,
    warnings: Vec<String>,
) -> RestoreOutcome {
    RestoreOutcome {
        session_id: journal.session_id.clone(),
        state: journal.state,
        source_kind: journal.source_kind.clone(),
        backup_kind: journal.backup_kind.clone(),
        partial: journal.partial,
        assets,
        archives,
        pre_backup: journal.pre_backup.clone(),
        extended_preserved,
        recovered,
        message: if recovered {
            "上次中断的恢复已自动续跑完成".into()
        } else {
            "恢复完成".into()
        },
        config,
        warnings,
    }
}

pub(crate) fn rollback_outcome(
    data_dir: &Path,
    db: &Db,
    mut journal: RestoreJournal,
    cause: &AppError,
) -> AppResult<RestoreOutcome> {
    let message = cause.to_string();
    match do_rollback(data_dir, db, &mut journal, &message) {
        Ok(()) => Err(AppError::Agent(format!(
            "{}（已自动回滚到恢复前状态，原数据库与磁盘文件均未改变；恢复点：{}）",
            message,
            journal
                .pre_backup
                .clone()
                .unwrap_or_else(|| "未生成".into())
        ))),
        Err(e) => Err(e),
    }
}

pub(crate) fn rollback_recovery(
    data_dir: &Path,
    db: &Db,
    mut journal: RestoreJournal,
    cause: &AppError,
) -> AppResult<Option<RecoveryOutcome>> {
    let message = cause.to_string();
    do_rollback(data_dir, db, &mut journal, &message)?;
    cleanup_session(data_dir, &journal.session_id);
    remove_journal(data_dir);
    Ok(Some(RecoveryOutcome {
        session_id: journal.session_id,
        state: RestoreState::RolledBack,
        action: "rolled_back".into(),
        message: "续跑校验失败，已回滚到恢复前状态".into(),
    }))
}
