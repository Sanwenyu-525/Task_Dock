//! 复制与移动的路径核心。

use super::*;

/// 复制单个路径到目标目录（流式 + 校验 + 临时副本原子提交）。
///
/// `journal_item` 只用于操作日志归属：暂存条目传条目 id，投递批次传 `drop:<batch>`。
pub(crate) fn copy_path_core(
    db: &Db,
    journal_item: &str,
    src: &Path,
    name: &OsString,
    target_dir: &Path,
    strategy: ConflictStrategy,
) -> PathOutcome {
    let is_dir = src.is_dir();
    if let Err(e) = ensure_copy_dest_safe(src, target_dir) {
        return PathOutcome::failed_at(DROP_CODE_VALIDATION, "prepare", e.to_string());
    }
    let (target, skipped) = match resolve_target(target_dir, name, is_dir, strategy) {
        Ok(v) => v,
        Err(e) => {
            return PathOutcome::failed_at(app_error_code(&e), "resolve", e.to_string());
        }
    };
    if skipped {
        return PathOutcome::skipped("目标目录已存在同名文件（同名策略：跳过）", Some(target));
    }
    // 最终写入目标独占：两个批次同时解析出同一个目标路径时，后到者拿到可重试冲突，
    // 不会各自写临时副本再互相覆盖（提交本身也已有原子无覆盖语义兜底）。
    let _target_claim = match claim_paths(&[(target.clone(), ClaimMode::Exclusive)]) {
        Ok(c) => c,
        Err(e) => return PathOutcome::failed_at(app_error_code(&e), "prepare", e.to_string()),
    };
    let part = match part_path(&target) {
        Ok(p) => p,
        Err(e) => return PathOutcome::failed_at(app_error_code(&e), "prepare", e.to_string()),
    };
    let journal = match journal_insert(db, journal_item, "copy", src, &part) {
        Ok(id) => id,
        Err(e) => return journal_failed(&e, "写入复制日志失败，未执行复制"),
    };
    match copy_with_verify(src, &part, &target, is_dir) {
        Ok(()) => {
            if let Err(e) = journal_done(db, &journal) {
                tracing::warn!("复制已完成但清理操作日志失败（不影响结果）: {e}");
            }
            PathOutcome::ok(target)
        }
        Err(e) => {
            remove_best_effort(&part);
            if let Err(e2) = journal_done(db, &journal) {
                tracing::warn!("复制失败后清理操作日志失败: {e2}");
            }
            let mut out = PathOutcome::failed_at(app_error_code(&e), "copy", e.to_string());
            out.target = Some(target);
            out
        }
    }
}

/// 移动单个路径到目标目录：同卷原子改名，跨卷「复制 → 校验 → 删源」。
///
/// `rewrite` 在磁盘移动之后调用，用于把数据库里的引用切到新位置；投递批次没有
/// 引用可改，传恒 `Ok` 的空实现。**rewrite 失败绝不删除源或目标**。
pub(crate) fn move_path_core(
    db: &Db,
    journal_item: &str,
    src: &Path,
    name: &OsString,
    target_dir: &Path,
    strategy: ConflictStrategy,
    rewrite: &dyn Fn(&Path, &Path) -> AppResult<()>,
) -> PathOutcome {
    let is_dir = src.is_dir();
    if parent_eq_ci(src, target_dir) {
        return PathOutcome::skipped("文件已经在目标目录内，未移动", None);
    }
    if is_dir {
        if let Ok(c) = std::fs::canonicalize(src) {
            if let Ok(t) = std::fs::canonicalize(target_dir) {
                if t.starts_with(&c) {
                    return PathOutcome::failed_at(
                        DROP_CODE_VALIDATION,
                        "prepare",
                        "不能把文件夹移动到它自身或子目录中",
                    );
                }
            }
        }
    }
    if let Ok(m) = entry_meta(src) {
        if is_reparse_point(&m) {
            return PathOutcome::failed_at(
                DROP_CODE_UNSUPPORTED,
                "prepare",
                "路径是符号链接/联接点/重解析点，暂不支持移动",
            );
        }
    }
    let (target, skipped) = match resolve_target(target_dir, name, is_dir, strategy) {
        Ok(v) => v,
        Err(e) => {
            return PathOutcome::failed_at(app_error_code(&e), "resolve", e.to_string());
        }
    };
    if skipped {
        return PathOutcome::skipped("目标目录已存在同名文件（同名策略：跳过）", Some(target));
    }
    // 最终目标独占：同路径的另一个移动/复制批次会拿到可重试冲突，
    // 而不是在同一目标上互相 rename（提交本身也保证不覆盖）。
    let _target_claim = match claim_paths(&[(target.clone(), ClaimMode::Exclusive)]) {
        Ok(c) => c,
        Err(e) => return PathOutcome::failed_at(app_error_code(&e), "prepare", e.to_string()),
    };
    // 目标目录可能在解析之后被外部程序移除：在真正移动前给出可读原因。
    if let Some(parent) = target.parent() {
        if !parent.is_dir() {
            return PathOutcome::failed_at(
                DROP_CODE_TARGET_UNAVAILABLE,
                "prepare",
                format!("目标目录在移动前已不存在或不可访问: {}", parent.display()),
            );
        }
    }
    let journal = match journal_insert(db, journal_item, "move", src, &target) {
        Ok(id) => id,
        Err(e) => return journal_failed(&e, "写入移动日志失败，未执行移动"),
    };

    #[cfg(test)]
    let same_volume = {
        if test_support::enabled("force_cross_volume") {
            false
        } else {
            same_volume(src, target_dir)
        }
    };
    #[cfg(not(test))]
    let same_volume = same_volume(src, target_dir);

    if same_volume {
        // 不用 std::fs::rename：Windows 上它会带 REPLACE_EXISTING，
        // 与 resolve_target 的检查之间存在覆盖竞态。
        match rename_no_replace(src, &target) {
            Ok(()) => {
                if let Err(e) = journal_phase(db, &journal, "moved") {
                    tracing::warn!("同卷移动阶段日志写入失败，继续按目标存在恢复: {e}");
                }
                return match rewrite(src, &target) {
                    Ok(()) => {
                        if let Err(e) = journal_done(db, &journal) {
                            tracing::warn!("移动完成但清理操作日志失败（不影响结果）: {e}");
                        }
                        PathOutcome::ok(target)
                    }
                    Err(e) => {
                        // 尝试回滚，避免库与磁盘不一致；回滚失败则由启动恢复补写引用。
                        match rename_no_replace(&target, src) {
                            Ok(()) => {
                                if let Err(e2) = journal_done(db, &journal) {
                                    tracing::warn!("回滚后清理操作日志失败: {e2}");
                                }
                                PathOutcome::failed_at(
                                    DROP_CODE_DB,
                                    "rewrite",
                                    format!("更新暂存架路径失败，已回滚移动: {e}"),
                                )
                            }
                            Err(rollback_err) => PathOutcome {
                                status: "partial",
                                target: Some(target),
                                reason: Some(format!(
                                    "文件已移动到目标但暂存架路径更新失败，回滚也失败（{rollback_err}）；重启后将自动补写引用，请勿手动移动目标"
                                )),
                                recovery: Some(
                                    "保持目标文件在原位，重启应用以自动恢复引用".into(),
                                ),
                                residual_source: None,
                                code: Some(DROP_CODE_PARTIAL),
                                stage: Some("rewrite"),
                            },
                        }
                    }
                };
            }
            Err(e) if is_already_exists(&e) => {
                // 检查后目标被并发创建：绝不覆盖，交给用户重试（可重新选择冲突策略）。
                if let Err(e2) = journal_done(db, &journal) {
                    tracing::warn!("目标被占用后清理操作日志失败: {e2}");
                }
                return PathOutcome::failed_at(
                    DROP_CODE_CONFLICT,
                    "commit",
                    "目标位置在移动过程中出现同名文件，未覆盖任何文件；请确认后重试",
                );
            }
            Err(e) if e.raw_os_error() == Some(17) => {
                // EXDEV：同卷判定失效（如映射盘），降级到复制 + 校验 + 删除源。
            }
            Err(e) => {
                if let Err(e2) = journal_done(db, &journal) {
                    tracing::warn!("移动失败后清理操作日志失败: {e2}");
                }
                return PathOutcome::failed_at(
                    io_error_code(&e),
                    "commit",
                    format!("移动失败: {e}"),
                );
            }
        }
    }

    // 跨卷：复制 → 内容校验 → 原子建立目标 → 删除源 → 更新数据库。
    let part = match part_path(&target) {
        Ok(p) => p,
        Err(e) => {
            if let Err(e2) = journal_done(db, &journal) {
                tracing::warn!("准备临时副本失败后清理操作日志失败: {e2}");
            }
            return PathOutcome::failed_at(app_error_code(&e), "prepare", e.to_string());
        }
    };
    // 日志先指向临时副本：中途退出时恢复逻辑可精确清理本次创建的 part。
    if let Err(e) = journal_set_target(db, &journal, &part) {
        if let Err(e2) = journal_done(db, &journal) {
            tracing::warn!("记录临时副本路径失败后清理操作日志失败: {e2}");
        }
        return journal_failed(&e, "记录临时副本路径失败，未执行移动");
    }
    if let Err(e) = copy_with_verify(src, &part, &target, is_dir) {
        remove_best_effort(&part);
        if let Err(e2) = journal_done(db, &journal) {
            tracing::warn!("跨盘复制失败后清理操作日志失败: {e2}");
        }
        return PathOutcome::failed_at(
            app_error_code(&e),
            "copy",
            format!("跨盘复制或校验失败，源文件未删除: {e}"),
        );
    }
    // 至此目标已完整校验。关键阶段日志失败时绝不继续删除源。
    if let Err(e) = journal_mark_copied(db, &journal, &target) {
        return PathOutcome {
            status: "partial",
            target: Some(target),
            reason: Some(format!(
                "目标副本已校验完整，但记录复制完成阶段失败，已保留源与目标未删除: {e}"
            )),
            recovery: Some("检查源与目标两份副本，确认后手动删除多余的一份".into()),
            residual_source: None,
            code: Some(app_error_code(&e)),
            stage: Some("journal"),
        };
    }

    match remove_source_path(src, is_dir) {
        Ok(()) => {
            if let Err(e) = journal_phase(db, &journal, "moved") {
                tracing::warn!("跨盘移动阶段日志写入失败，继续按目标存在恢复: {e}");
            }
            match rewrite(src, &target) {
                Ok(()) => {
                    if let Err(e) = journal_done(db, &journal) {
                        tracing::warn!("移动完成但清理操作日志失败（不影响结果）: {e}");
                    }
                    PathOutcome::ok(target)
                }
                Err(e) => {
                    // 文件系统已完成、数据库未更新：保留目标，交由启动恢复补写。
                    PathOutcome {
                        status: "partial",
                        target: Some(target),
                        reason: Some(format!(
                            "文件已完整移动到目标，但暂存架路径更新失败，重启后将自动恢复: {e}"
                        )),
                        recovery: Some("保持目标文件在原位，重启应用以自动恢复引用".into()),
                        residual_source: None,
                        code: Some(DROP_CODE_DB),
                        stage: Some("rewrite"),
                    }
                }
            }
        }
        Err(e) => {
            // 源清理失败：源可能已部分删除，目标可能是唯一完整副本。绝不删除目标。
            let src_still_there = path_lexists(src);
            match rewrite(src, &target) {
                Ok(()) => {
                    if let Err(e2) = journal_done(db, &journal) {
                        tracing::warn!("部分完成后清理操作日志失败: {e2}");
                    }
                    if src_still_there {
                        PathOutcome {
                            status: "partial",
                            target: Some(target),
                            reason: Some(format!(
                                "目标副本已校验完整，但源清理未完成（源可能残留部分文件，{e}）；暂存引用已切到目标位置"
                            )),
                            recovery: Some(
                                "目标副本完整可用；请手动检查并删除残留源目录".into(),
                            ),
                            residual_source: Some(src.to_path_buf()),
                            code: Some(DROP_CODE_PARTIAL),
                            stage: Some("cleanup"),
                        }
                    } else {
                        let mut out = PathOutcome::ok(target);
                        out.reason = Some(format!(
                            "目标副本已校验完整，源清理返回错误但源已不存在: {e}"
                        ));
                        out
                    }
                }
                Err(err) => {
                    // 目标完整、源可能残留；不删除任何一方，保留日志供恢复重试。
                    PathOutcome {
                        status: "partial",
                        target: Some(target),
                        reason: Some(format!(
                            "目标副本已校验完整，但源清理未完成且暂存路径更新失败: 清理错误 {e}；更新错误 {err}"
                        )),
                        recovery: Some(
                            "保留源与目标，重启应用后检查恢复日志并手动确认".into(),
                        ),
                        residual_source: if src_still_there {
                            Some(src.to_path_buf())
                        } else {
                            None
                        },
                        code: Some(DROP_CODE_PARTIAL),
                        stage: Some("cleanup"),
                    }
                }
            }
        }
    }
}

pub(crate) fn copy_one(
    db: &Db,
    root: &Path,
    item: &ShelfItem,
    target_dir: &Path,
    strategy: ConflictStrategy,
    seen_sources: &mut HashSet<String>,
) -> ShelfOpEntry {
    let mut entry = ShelfOpEntry {
        id: item.id.clone(),
        display_name: item.display_name.clone(),
        source: None,
        target: None,
        status: "failed".into(),
        reason: None,
        recovery: None,
        residual_source: None,
    };
    let src = match op_source(root, item) {
        Ok(p) => p,
        Err(e) => {
            entry.reason = Some(e.to_string());
            return entry;
        }
    };
    entry.source = Some(src.to_string_lossy().into_owned());
    if !seen_sources.insert(src.to_string_lossy().to_lowercase()) {
        entry.status = "skipped".into();
        entry.reason = Some("同批次存在指向同一文件的重复记录，已跳过".into());
        return entry;
    }
    // 托管副本在架内使用 uuid 文件名，导出时还原用户可见的原文件名。
    let name = if item.storage_mode == MODE_MANAGED {
        let mut name = item.display_name.clone();
        if let Some(ext) = item.file_ext.as_deref() {
            if Path::new(&name).extension().is_none() {
                name.push('.');
                name.push_str(ext);
            }
        }
        OsString::from(name)
    } else {
        match source_name(&src) {
            Ok(n) => n,
            Err(e) => {
                entry.reason = Some(e.to_string());
                return entry;
            }
        }
    };
    let outcome = copy_path_core(db, &item.id, &src, &name, target_dir, strategy);
    entry.status = outcome.status.into();
    entry.target = outcome.target.map(|p| p.to_string_lossy().into_owned());
    entry.reason = outcome.reason;
    entry.recovery = outcome.recovery;
    entry.residual_source = outcome
        .residual_source
        .map(|p| p.to_string_lossy().into_owned());
    entry
}

// ── 移动 ────────────────────────────────────────────────────

pub(crate) fn rewrite_after_move(db: &Db, src: &Path, dst: &Path) -> AppResult<()> {
    #[cfg(test)]
    if test_support::take("db_rewrite_fail") {
        return Err(AppError::Conflict("注入故障：更新暂存架路径失败".into()));
    }
    rewrite_reference_paths(db, src, dst)?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn test_remove_partial(root: &Path, remove_subdir: bool) -> std::io::Result<()> {
    if remove_subdir {
        let mut child_dirs = Vec::new();
        for entry in std::fs::read_dir(root)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                child_dirs.push(entry.path());
            }
        }
        if let Some(dir) = child_dirs.first() {
            std::fs::remove_dir_all(dir)?;
        }
    } else {
        let manifest = walk_tree(root)
            .map_err(|e| std::io::Error::other(format!("构造部分删除故障失败: {e}")))?;
        if let Some((_, rel, _)) = manifest.files.first() {
            std::fs::remove_file(root.join(rel))?;
        }
    }
    Err(std::io::Error::other("注入故障：源清理部分失败"))
}

/// 删除源：失败时绝不推断源完整，也绝不连带删除目标副本。
pub(crate) fn remove_source_path(src: &Path, is_dir: bool) -> std::io::Result<()> {
    #[cfg(test)]
    {
        if test_support::enabled("source_remove_partial_first") {
            return test_remove_partial(src, false);
        }
        if test_support::enabled("source_remove_partial_subdir") {
            return test_remove_partial(src, true);
        }
    }
    if is_dir {
        std::fs::remove_dir_all(src)
    } else {
        std::fs::remove_file(src)
    }
}
