//! 恢复入口与崩溃续跑。

use super::*;

/// 恢复分块备份（含资产/归档的原子提交）。
pub fn restore_bundle(
    data_dir: &Path,
    db: &Db,
    source: &Path,
    options: &RestoreOptions,
) -> AppResult<RestoreOutcome> {
    let checked = checked_data_dir(data_dir)?;
    let data_dir = checked.as_path();
    let _asset_gate = crate::audio::voice_packs::asset_gate_write();
    if let Some(previous) = recover_pending_inner(data_dir, db)? {
        if previous.state == RestoreState::FailedUnrecovered {
            return Err(AppError::Conflict(
                "上一次恢复尚未回滚完成，请先处理恢复日志后重试".into(),
            ));
        }
    }

    let session_id = uuid::Uuid::new_v4().to_string();
    let session = checked_session_dir(data_dir, &session_id)?;
    trusted_session_plan(data_dir, &session_id)?;
    let staging = session.join("staging");
    let vault_root = session.join("vault");
    std::fs::create_dir_all(&staging)?;
    std::fs::create_dir_all(&vault_root)?;

    let mut journal = RestoreJournal {
        version: JOURNAL_VERSION,
        session_id: session_id.clone(),
        state: RestoreState::Preparing,
        phase: "staging".into(),
        source: source.to_string_lossy().to_string(),
        source_kind: "bundle".into(),
        backup_kind: "unknown".into(),
        partial: true,
        created_at: now_iso(),
        updated_at: now_iso(),
        pre_backup: None,
        plan: Vec::new(),
        error: None,
        config: None,
        config_applied: false,
    };
    write_journal(data_dir, &mut journal)?;

    let t0 = std::time::Instant::now();
    // 1. 读取并做完整性/结构校验（资产、归档与表行写入会话暂存目录）。
    let mut read = match backup::read_bundle_with_secrets(
        source,
        &staging,
        options.clipboard_secret.as_deref(),
        options.clipboard_recovery.as_deref(),
    ) {
        Ok(read) => read,
        Err(e) => return abort(data_dir, journal, e),
    };
    tracing::info!(
        phase = "read_bundle",
        ms = t0.elapsed().as_millis(),
        "恢复阶段完成"
    );
    if read.partial && !options.allow_partial {
        return abort(
            data_dir,
            journal,
            AppError::Validation(
                "该文件是部分备份。请核对备份记录中的缺件和截断项目，确认后再恢复部分数据。"
                    .into(),
            ),
        );
    }
    // 预检直接读暂存的行文件：事件表全程不整体进内存。
    // 若本机开启剪贴板历史加密，先把备份额里还原成明文再按本机 CEK 重加密，
    // 保证跨机恢复后库内不出现明文、也不残留原机不可解的密文。
    let clipboard_migration = match backup::normalize_clipboard_for_restore(db, &mut read) {
        Ok(report) => report,
        Err(e) => return abort(data_dir, journal, e),
    };
    if !read.clipboard_sealed && (clipboard_migration.rows > 0 || clipboard_migration.assets > 0) {
        if clipboard_migration.encrypted {
            read.warnings.push(format!(
                "旧格式剪贴板备份（未随包加密）：{} 条记录、{} 个图片资产已按本机 CEK 重新加密后写入；原备份文件未改动。",
                clipboard_migration.rows, clipboard_migration.assets
            ));
        } else {
            read.warnings.push(
                "旧格式剪贴板备份（未随包加密）：本机未开启剪贴板历史加密，导入后剪贴板正文与图片仍为明文；建议先在设置中开启加密。"
                    .into(),
            );
        }
    }
    if let Err(error) = capabilities::prepare_rows(&read, data_dir) {
        return abort(data_dir, journal, error);
    }
    let parsed = match data::validate_bundle(db, &read.data, &read.rows_dir) {
        Ok(parsed) => parsed,
        Err(e) => return abort(data_dir, journal, e),
    };
    tracing::info!(
        phase = "validate_bundle",
        ms = t0.elapsed().as_millis(),
        "恢复阶段完成"
    );
    journal.backup_kind = read.kind.clone();
    journal.partial = read.partial;
    // 用户配置随日志持久化：崩溃续跑时无需重新读取备份，也能继续应用。
    journal.config = read.config.clone();
    journal.phase = "validated".into();
    journal.state = RestoreState::Validated;
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return abort(data_dir, journal, e);
    }

    // 2. 恢复点：完整备份当前库 + 当前资产/归档。
    let pre = match write_pre_backup(data_dir, db, &session_id, &options.faults) {
        Ok(path) => path,
        Err(e) => return abort(data_dir, journal, e),
    };
    tracing::info!(
        phase = "pre_backup",
        ms = t0.elapsed().as_millis(),
        "恢复阶段完成"
    );
    journal.pre_backup = Some(pre.to_string_lossy().to_string());

    // 3. 计划 + 原文件留底。
    let clipboard_dir = data_dir.join("clipboard");
    let shelf_dir = data_dir.join("shelf");
    let voice_pack_dir = data_dir.join("audio").join("voice-packs");
    let archive_dir = crate::agents::retention::archive_dir(data_dir);
    let plan = match trusted_plan(data_dir, &journal).and_then(|trusted| {
        build_plan(
            &trusted,
            &read,
            data_dir,
            &clipboard_dir,
            &shelf_dir,
            &voice_pack_dir,
            &archive_dir,
            &vault_root,
        )
    }) {
        Ok(plan) => plan,
        Err(e) => return abort(data_dir, journal, e),
    };
    journal.plan = plan;
    if let Err(error) = validate_journal_paths(data_dir, &journal) {
        return abort(data_dir, journal, error);
    }
    journal.phase = "ready".into();
    journal.state = RestoreState::ReadyToCommit;
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return abort(data_dir, journal, e);
    }

    if options.faults.fail_before_db_commit {
        return abort(
            data_dir,
            journal,
            AppError::Agent("模拟故障：SQLite 导入前中止（原数据未改动）".into()),
        );
    }

    // 4. 数据库替换：标记与数据同事务提交。
    journal.state = RestoreState::Committing;
    journal.phase = "db".into();
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return abort(data_dir, journal, e);
    }
    let import = data::import_parsed_with(
        db,
        parsed,
        &ImportOptions {
            allow_extended: true,
            commit_marker: Some(session_id.clone()),
        },
    );
    if let Err(e) = import {
        // 单事务失败，数据库未改动；文件尚未提交。
        return abort(data_dir, journal, e);
    }
    tracing::info!(
        phase = "import",
        ms = t0.elapsed().as_millis(),
        "恢复阶段完成"
    );
    journal.phase = "db_committed".into();
    let _ = write_journal(data_dir, &mut journal);
    if options.faults.crash_after_db_commit {
        return Err(simulated_crash());
    }
    if options.faults.fail_after_db_commit {
        let cause = AppError::Agent("模拟故障：数据库已提交，磁盘文件提交前失败".into());
        return rollback_outcome(data_dir, db, journal, &cause);
    }

    // 5. 文件提交（逐个原子替换；每步都可幂等重跑）。
    journal.phase = "files".into();
    let _ = write_journal(data_dir, &mut journal);
    // 提交前先证明日志路径可信：越界路径在这里被拒绝，走回滚而不是写出去。
    let trusted = match trusted_plan(data_dir, &journal) {
        Ok(trusted) => trusted,
        Err(e) => return rollback_outcome(data_dir, db, journal, &e),
    };
    let mut file_index = 0usize;
    for (index, asset) in read.assets.iter().enumerate() {
        let planned = &journal.plan[index];
        debug_assert_eq!(planned.rel, asset.rel);
        if options.faults.fail_asset_at == Some(index) {
            let cause = match options.faults.io_error {
                Some(kind) => AppError::Agent(format!(
                    "模拟故障：剪贴板资产提交时{}（{}）",
                    kind.label(),
                    asset.rel
                )),
                None => AppError::Agent(format!("模拟故障：第 {} 个剪贴板资产提交失败", index)),
            };
            return rollback_outcome(data_dir, db, journal, &cause);
        }
        if let Err(e) = commit_planned(&trusted, planned) {
            return rollback_outcome(data_dir, db, journal, &e);
        }
        if options.faults.crash_after_file == Some(file_index) {
            return Err(simulated_crash());
        }
        file_index += 1;
    }
    let archive_offset = journal.plan.len() - read.archives.len();
    for (index, archive) in read.archives.iter().enumerate() {
        let planned = &journal.plan[archive_offset + index];
        debug_assert_eq!(planned.rel, archive.name);
        if options.faults.fail_archive_at == Some(index) {
            let cause = match options.faults.io_error {
                Some(kind) => AppError::Agent(format!(
                    "模拟故障：事件归档提交时{}（{}）",
                    kind.label(),
                    archive.name
                )),
                None => AppError::Agent(format!("模拟故障：第 {} 个事件归档提交失败", index)),
            };
            return rollback_outcome(data_dir, db, journal, &cause);
        }
        if let Err(e) = commit_planned(&trusted, planned) {
            return rollback_outcome(data_dir, db, journal, &e);
        }
        if options.faults.crash_after_file == Some(file_index) {
            return Err(simulated_crash());
        }
        file_index += 1;
    }

    // 6. 用户配置在数据与文件全部提交后应用：配置失败只产生 warning，
    //    不回滚已成功恢复的任务数据（回滚点里也包含恢复前配置，可按需找回）。
    journal.phase = "files_committed".into();
    let _ = write_journal(data_dir, &mut journal);
    let mut warnings = read.warnings.clone();
    if let Err(error) = capabilities::index_restored_skills(db, data_dir, &journal) {
        return rollback_outcome(data_dir, db, journal, &error);
    }
    // 协作资产行内的 path 是上一台设备的绝对路径：文件已提交，这里改写为当前数据目录，
    // 文件缺失/校验不符的行会被标记 missing，保证数据库中不留指向不存在文件的路径。
    match remap_collab_asset_paths(db, data_dir) {
        Ok((remapped, missing, mut asset_warnings)) => {
            warnings.append(&mut asset_warnings);
            if remapped > 0 || missing > 0 {
                tracing::info!(remapped, missing, "协作资产路径已按当前数据目录回写");
            }
        }
        Err(e) => {
            warnings.push(format!("协作资产路径回写失败：{e}"));
        }
    }
    let (config_warnings, config_summary) = apply_config_if_needed(data_dir, &mut journal);
    warnings.extend(config_warnings);

    // 7. 先落盘完成状态，再清理提交标记：任一时刻崩溃都能判断“数据库已提交”。
    journal.state = RestoreState::Completed;
    journal.phase = "marker_pending".into();
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return Err(AppError::Agent(format!(
            "恢复已完成，但完成状态写入失败（{}）；重启后将自动收尾",
            e
        )));
    }
    if options.faults.fail_marker_clear {
        return Err(AppError::Agent(
            "模拟故障：恢复已完成但提交标记清理失败（重启后自动收尾）".into(),
        ));
    }
    if let Err(e) = clear_marker(db) {
        return Err(AppError::Agent(format!(
            "恢复已完成，但提交标记清理失败（{}）；重启后将自动收尾",
            e
        )));
    }
    if let Err(error) = crate::audio::voice_packs::cleanup_orphaned_files(
        db,
        &data_dir.join("audio").join("voice-packs"),
    ) {
        tracing::warn!("恢复后清理未引用语音资源失败: {}", error);
    }
    journal.phase = "done".into();
    let _ = write_journal(data_dir, &mut journal);
    cleanup_after_success(data_dir, &journal);
    Ok(success_outcome(
        &journal,
        read.assets.len(),
        read.archives.len(),
        !read.extended,
        false,
        config_summary,
        warnings,
    ))
}

/// 旧版 JSON 导出文件恢复：无磁盘资产，但同样生成完整恢复点并写入提交标记。
pub fn restore_legacy_json(
    data_dir: &Path,
    db: &Db,
    source: &Path,
    data: &serde_json::Value,
) -> AppResult<RestoreOutcome> {
    let checked = checked_data_dir(data_dir)?;
    let data_dir = checked.as_path();
    let _asset_gate = crate::audio::voice_packs::asset_gate_write();
    if let Some(previous) = recover_pending_inner(data_dir, db)? {
        if previous.state == RestoreState::FailedUnrecovered {
            return Err(AppError::Conflict(
                "上一次恢复尚未回滚完成，请先处理恢复日志后重试".into(),
            ));
        }
    }
    let session_id = uuid::Uuid::new_v4().to_string();
    trusted_session_plan(data_dir, &session_id)?;
    std::fs::create_dir_all(checked_session_dir(data_dir, &session_id)?)?;
    let mut journal = RestoreJournal {
        version: JOURNAL_VERSION,
        session_id: session_id.clone(),
        state: RestoreState::Preparing,
        phase: "validate".into(),
        source: source.to_string_lossy().to_string(),
        source_kind: "legacy-json".into(),
        backup_kind: "legacy-json".into(),
        partial: false,
        created_at: now_iso(),
        updated_at: now_iso(),
        pre_backup: None,
        plan: Vec::new(),
        error: None,
        config: None,
        config_applied: false,
    };
    write_journal(data_dir, &mut journal)?;
    let parsed = match data::validate_import(db, data) {
        Ok(parsed) => parsed,
        Err(e) => return abort(data_dir, journal, e),
    };
    journal.state = RestoreState::Validated;
    journal.phase = "validated".into();
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return abort(data_dir, journal, e);
    }
    let pre = match write_pre_backup(data_dir, db, &session_id, &RestoreFaults::default()) {
        Ok(path) => path,
        Err(e) => return abort(data_dir, journal, e),
    };
    journal.pre_backup = Some(pre.to_string_lossy().to_string());
    if let Err(error) = validate_journal_paths(data_dir, &journal) {
        return abort(data_dir, journal, error);
    }
    journal.state = RestoreState::ReadyToCommit;
    journal.phase = "ready".into();
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return abort(data_dir, journal, e);
    }

    journal.state = RestoreState::Committing;
    journal.phase = "db".into();
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return abort(data_dir, journal, e);
    }
    // 旧 JSON 不含扩展模块：allow_extended=false，库内剪贴板/工作现场/行动中心保留。
    let import = data::import_parsed_with(
        db,
        parsed,
        &ImportOptions {
            allow_extended: false,
            commit_marker: Some(session_id.clone()),
        },
    );
    if let Err(e) = import {
        return abort(data_dir, journal, e);
    }
    journal.phase = "db_committed".into();
    let _ = write_journal(data_dir, &mut journal);

    journal.state = RestoreState::Completed;
    journal.phase = "marker_pending".into();
    if let Err(e) = write_journal(data_dir, &mut journal) {
        return Err(AppError::Agent(format!(
            "导入已完成，但完成状态写入失败（{}）；重启后将自动收尾",
            e
        )));
    }
    if let Err(e) = clear_marker(db) {
        return Err(AppError::Agent(format!(
            "导入已完成，但提交标记清理失败（{}）；重启后将自动收尾",
            e
        )));
    }
    journal.phase = "done".into();
    let _ = write_journal(data_dir, &mut journal);
    cleanup_after_success(data_dir, &journal);
    Ok(success_outcome(
        &journal,
        0,
        0,
        true,
        false,
        None,
        Vec::new(),
    ))
}

/// 启动时/恢复前调用：处理上次中断的恢复。
/// - 数据库已提交（标记匹配）→ 幂等续跑文件提交并收尾；
/// - 数据库未提交 → 丢弃暂存并清理；
/// - 处于回滚中 → 继续回滚（失败保留证据并返回错误）。
pub fn recover_pending(data_dir: &Path, db: &Db) -> AppResult<Option<RecoveryOutcome>> {
    let _asset_gate = crate::audio::voice_packs::asset_gate_write();
    recover_pending_inner(data_dir, db)
}

pub(crate) fn recover_pending_inner(
    data_dir: &Path,
    db: &Db,
) -> AppResult<Option<RecoveryOutcome>> {
    let checked = checked_data_dir(data_dir)?;
    let data_dir = checked.as_path();
    let Some(mut journal) = read_journal(data_dir)? else {
        if let Some(marker) = read_marker(db)? {
            clear_marker(db)?;
            return Ok(Some(RecoveryOutcome {
                session_id: marker,
                state: RestoreState::Completed,
                action: "orphan_marker_cleared".into(),
                message:
                    "数据库恢复已完成但恢复日志缺失，已清理提交标记；请检查剪贴板图片与归档完整性"
                        .into(),
            }));
        }
        return Ok(None);
    };
    let marker = read_marker(db)?;
    let marker_matches = marker.as_deref() == Some(journal.session_id.as_str());
    // 日志可信性校验：任何越界路径都在改动数据库/磁盘之前拒绝（fail-closed）。
    validate_journal_paths(data_dir, &journal)?;

    match journal.state {
        RestoreState::Aborted | RestoreState::RolledBack => {
            if marker_matches {
                clear_marker(db)?;
            }
            cleanup_session(data_dir, &journal.session_id);
            remove_journal(data_dir);
            Ok(Some(RecoveryOutcome {
                session_id: journal.session_id,
                state: journal.state,
                action: "cleaned".into(),
                message: "已清理上次中止/已回滚的恢复记录".into(),
            }))
        }
        RestoreState::Completed => {
            if marker_matches {
                if let Err(e) = complete_planned_files(data_dir, &journal) {
                    let cause = AppError::Agent(format!("恢复完成收尾时文件校验失败: {}", e));
                    return rollback_recovery(data_dir, db, journal, &cause);
                }
                let (warnings, _) = apply_config_if_needed(data_dir, &mut journal);
                for warning in warnings {
                    tracing::warn!("恢复完成收尾时应用用户配置: {}", warning);
                }
                // 崩溃发生在路径回写之前时，收尾阶段必须补做，否则协作资产行仍指向旧设备目录。
                if let Err(error) = remap_collab_asset_paths(db, data_dir) {
                    tracing::warn!("恢复收尾时回写协作资产路径失败: {}", error);
                }
                clear_marker(db)?;
            }
            if let Err(error) = crate::audio::voice_packs::cleanup_orphaned_files(
                db,
                &data_dir.join("audio").join("voice-packs"),
            ) {
                tracing::warn!("恢复收尾时清理未引用语音资源失败: {}", error);
            }
            cleanup_session(data_dir, &journal.session_id);
            remove_journal(data_dir);
            Ok(Some(RecoveryOutcome {
                session_id: journal.session_id,
                state: RestoreState::Completed,
                action: "completed_cleanup".into(),
                message: "上次恢复已完成，已清理恢复标记与临时文件".into(),
            }))
        }
        RestoreState::Preparing
        | RestoreState::Validated
        | RestoreState::ReadyToCommit
        | RestoreState::Committing => {
            if marker_matches {
                journal.state = RestoreState::Committing;
                journal.phase = "recovery_files".into();
                let _ = write_journal(data_dir, &mut journal);
                if let Err(e) = complete_planned_files(data_dir, &journal) {
                    let cause = AppError::Agent(format!("恢复续跑失败: {}", e));
                    return rollback_recovery(data_dir, db, journal, &cause);
                }
                if let Err(error) = capabilities::index_restored_skills(db, data_dir, &journal) {
                    return rollback_recovery(data_dir, db, journal, &error);
                }
                let (warnings, _) = apply_config_if_needed(data_dir, &mut journal);
                for warning in warnings {
                    tracing::warn!("恢复续跑时应用用户配置: {}", warning);
                }
                if let Err(error) = remap_collab_asset_paths(db, data_dir) {
                    tracing::warn!("恢复续跑时回写协作资产路径失败: {}", error);
                }
                journal.state = RestoreState::Completed;
                journal.phase = "recovery_done".into();
                let _ = write_journal(data_dir, &mut journal);
                clear_marker(db)?;
                cleanup_session(data_dir, &journal.session_id);
                remove_journal(data_dir);
                Ok(Some(RecoveryOutcome {
                    session_id: journal.session_id,
                    state: RestoreState::Completed,
                    action: "forward_completed".into(),
                    message: "检测到数据库已提交的中断恢复，已续跑完成磁盘文件提交".into(),
                }))
            } else {
                // 数据库未提交（标记与数据同事务），文件提交尚未开始。
                journal.state = RestoreState::RolledBack;
                journal.phase = "no_db_commit".into();
                journal.error = Some("上次恢复在数据库提交前中断".into());
                let _ = write_journal(data_dir, &mut journal);
                cleanup_session(data_dir, &journal.session_id);
                remove_journal(data_dir);
                Ok(Some(RecoveryOutcome {
                    session_id: journal.session_id,
                    state: RestoreState::RolledBack,
                    action: "discarded_before_commit".into(),
                    message: "上次恢复未提交数据库，已丢弃暂存文件（原数据未改动）".into(),
                }))
            }
        }
        RestoreState::RollbackRequired
        | RestoreState::RollingBack
        | RestoreState::FailedUnrecovered => {
            let cause = journal
                .error
                .clone()
                .unwrap_or_else(|| "上次恢复中断，需要回滚".into());
            do_rollback(data_dir, db, &mut journal, &cause)?;
            cleanup_session(data_dir, &journal.session_id);
            remove_journal(data_dir);
            Ok(Some(RecoveryOutcome {
                session_id: journal.session_id,
                state: RestoreState::RolledBack,
                action: "rolled_back".into(),
                message: "上次中断的恢复已回滚到恢复前状态".into(),
            }))
        }
    }
}
