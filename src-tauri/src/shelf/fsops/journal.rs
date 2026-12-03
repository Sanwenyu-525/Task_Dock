//! 文件操作日志：崩溃恢复与路径引用改写。

use super::*;

/// 更新引用路径：同一路径的多条记录、父子目录内的记录同步改写。
pub(crate) fn rewrite_reference_paths(
    db: &Db,
    old_root: &Path,
    new_root: &Path,
) -> AppResult<usize> {
    let rows: Vec<(String, String)> = db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, original_path FROM shelf_items \
             WHERE storage_mode = 'reference' AND original_path IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })?;
    let now = now_iso();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut updated = 0usize;
        for (id, raw) in &rows {
            let candidate = Path::new(raw);
            let Some(rest) = strip_under_ci(candidate, old_root) else {
                continue;
            };
            let next = if rest.as_os_str().is_empty() {
                new_root.to_path_buf()
            } else {
                let mut p = new_root.to_path_buf();
                p.push(rest);
                p
            };
            tx.execute(
                "UPDATE shelf_items SET original_path = ?1, exists_state = 'ok', updated_at = ?2 \
                 WHERE id = ?3",
                params![next.to_string_lossy(), now, id],
            )?;
            updated += 1;
        }
        tx.commit()?;
        Ok(updated)
    })
}

// ── 操作日志（最小恢复） ────────────────────────────────────

pub(crate) fn journal_insert(
    db: &Db,
    item_id: &str,
    op: &str,
    source: &Path,
    target: &Path,
) -> AppResult<String> {
    #[cfg(test)]
    if test_support::take("journal_insert_fail") {
        return Err(AppError::Conflict("注入故障：写入操作日志失败".into()));
    }
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
             VALUES (?1, ?2, ?3, 'intent', ?4, ?5, ?6)",
            params![
                id,
                item_id,
                op,
                source.to_string_lossy(),
                target.to_string_lossy(),
                now_iso()
            ],
        )?;
        Ok(())
    })?;
    Ok(id)
}

/// 阶段推进：失败必须由调用方处理，不能无条件继续危险删除。
pub(crate) fn journal_phase(db: &Db, id: &str, phase: &str) -> AppResult<()> {
    #[cfg(test)]
    if test_support::take("journal_phase_fail") {
        return Err(AppError::Conflict("注入故障：写入操作日志阶段失败".into()));
    }
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_file_ops SET phase = ?1 WHERE id = ?2",
            params![phase, id],
        )?;
        Ok(())
    })
}

/// 复制完成并把临时副本改名为最终目标后，记录最终路径并进入 copied 阶段。
pub(crate) fn journal_mark_copied(db: &Db, id: &str, final_target: &Path) -> AppResult<()> {
    #[cfg(test)]
    if test_support::take("journal_copied_fail") {
        return Err(AppError::Conflict("注入故障：记录复制完成阶段失败".into()));
    }
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_file_ops SET phase = 'copied', target = ?1 WHERE id = ?2",
            params![final_target.to_string_lossy(), id],
        )?;
        Ok(())
    })
}

/// 仅更新临时副本路径，保持 intent 阶段（复制尚未完成）。
pub(crate) fn journal_set_target(db: &Db, id: &str, target: &Path) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_file_ops SET target = ?1 WHERE id = ?2 AND phase = 'intent'",
            params![target.to_string_lossy(), id],
        )?;
        Ok(())
    })
}

pub(crate) fn journal_done(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM shelf_file_ops WHERE id = ?1", params![id])?;
        Ok(())
    })
}

pub(crate) fn path_lexists(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

/// 日志对应的暂存记录是否仍指向本次操作的源/目标（防止旧日志误操作后来创建的文件）。
pub(crate) fn journal_item_still_matches(db: &Db, item_id: &str, src: &Path, dst: &Path) -> bool {
    let Ok(item) = get_item(db, item_id) else {
        return false;
    };
    let Some(raw) = item.original_path.as_deref() else {
        return false;
    };
    let current = Path::new(raw);
    strip_under_ci(current, src).is_some() || strip_under_ci(current, dst).is_some()
}

/// 启动恢复：幂等、只做低风险收敛，绝不在状态不明确时删除可能完整的副本。
///
/// 状态判定（phase + 文件系统现状）：
/// - intent + 临时副本：复制未完成，源仍完整时才清理临时副本；
/// - copied：目标已校验完整，源是否残留不推断为失败；
/// - moved：磁盘已移动/删除源，数据库引用待补写；
/// - 源与目标都在：保留两者，仅把引用切到已校验目标（不删任何一方）；
/// - 源与目标都不在：保留日志作为异常诊断，不判成功、不清理。
pub fn recover_pending_file_ops(db: &Db) {
    let rows: Vec<(String, String, String, String, String, String)> = match db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, item_id, op, phase, source, target FROM shelf_file_ops \
             WHERE op IN ('move','copy')",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    }) {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!("读取暂存架文件操作日志失败（跳过恢复）: {e}");
            return;
        }
    };
    for (id, item_id, op, phase, source, target) in rows {
        let src = Path::new(&source);
        let dst = Path::new(&target);
        // 投递批次没有暂存条目可改写，按独立分支收敛（只清理本次临时副本）。
        if item_id.starts_with(DROP_JOURNAL_PREFIX) {
            recover_drop_journal(db, &id, &op, &phase, src, dst);
            continue;
        }
        if !journal_item_still_matches(db, &item_id, src, dst) {
            // 记录已删除或指向完全无关的新路径：旧日志不得触碰当前文件。
            tracing::warn!("暂存架操作日志 {id} 的条目已失效，丢弃日志但不操作文件");
            if journal_done(db, &id).is_err() {
                tracing::warn!("暂存架操作日志 {id} 清理失败，将在下次启动重试");
            }
            continue;
        }
        if op == "copy" {
            if is_part_name(dst) {
                if path_lexists(src) {
                    remove_part(dst);
                    if journal_done(db, &id).is_err() {
                        tracing::warn!("暂存架复制日志 {id} 清理失败，将在下次启动重试");
                    }
                } else {
                    // 源已不在，临时副本可能是唯一完整副本：保留并记录诊断。
                    tracing::warn!(
                        "暂存架复制中断且源已不存在，保留临时副本待人工确认: {}",
                        dst.display()
                    );
                }
            } else if journal_done(db, &id).is_err() {
                tracing::warn!("暂存架复制日志 {id} 清理失败，将在下次启动重试");
            }
            continue;
        }
        // 移动：临时副本阶段。
        if is_part_name(dst) {
            if path_lexists(src) {
                remove_part(dst);
                if journal_done(db, &id).is_err() {
                    tracing::warn!("暂存架移动日志 {id} 清理失败，将在下次启动重试");
                }
            } else {
                tracing::warn!(
                    "暂存架移动中断且源已不存在，保留临时副本待人工确认: {}",
                    dst.display()
                );
            }
            continue;
        }
        let src_exists = path_lexists(src);
        let dst_exists = path_lexists(dst);
        if !src_exists && !dst_exists {
            // 不静默判成功：保留日志供诊断，下次启动仍会看到同一条记录。
            tracing::error!(
                "暂存架移动日志 {id} 的源与目标都不存在，无法判定结果，保留日志待人工处理"
            );
            continue;
        }
        if dst_exists && src_exists && phase == "intent" {
            // 同卷重命名尚未推进日志时两者同时存在：无法判定，保留两者。
            tracing::warn!("暂存架移动日志 {id} 状态不明确（源与目标都存在），保留两者不做处理");
            if journal_done(db, &id).is_err() {
                tracing::warn!("暂存架移动日志 {id} 清理失败，将在下次启动重试");
            }
            continue;
        }
        if dst_exists {
            match rewrite_reference_paths(db, src, dst) {
                Ok(_) => {
                    if src_exists {
                        tracing::warn!(
                            "暂存架移动恢复：目标已完整建立但源仍残留（{}），未删除源",
                            src.display()
                        );
                    }
                    if journal_done(db, &id).is_err() {
                        tracing::warn!("暂存架移动日志 {id} 清理失败，将在下次启动重试");
                    }
                }
                Err(e) => {
                    tracing::warn!("暂存架移动恢复写入引用失败，保留日志重试: {e}");
                }
            }
            continue;
        }
        // 目标不存在、源存在：操作未完成或目标被外部删除；源可能仍完整。
        tracing::warn!("暂存架移动日志 {id} 目标不存在但源仍存在，保留源不动并丢弃日志");
        if journal_done(db, &id).is_err() {
            tracing::warn!("暂存架移动日志 {id} 清理失败，将在下次启动重试");
        }
    }
}

/// 投递批次的启动收敛：没有数据库引用需要补写，只处理「本次操作自己创建的临时副本」。
///
/// 与条目操作的关键区别：**任何分支都不删除源或用户目标文件**。目标已存在即视为磁盘
/// 动作完成（投递不登记记录）；源与目标都在时保留两者并记录残留；两者都不在时保留日志
/// 供人工诊断，不判成功。
pub(crate) fn recover_drop_journal(
    db: &Db,
    journal_id: &str,
    op: &str,
    phase: &str,
    src: &Path,
    dst: &Path,
) {
    if is_part_name(dst) {
        if path_lexists(src) {
            remove_part(dst);
            if journal_done(db, journal_id).is_err() {
                tracing::warn!("投递日志 {journal_id} 清理失败，将在下次启动重试");
            }
        } else {
            // 源已不在，临时副本可能是唯一完整副本：保留并记录诊断。
            tracing::warn!(
                "投递中断且源已不存在，保留临时副本待人工确认: {}",
                dst.display()
            );
        }
        return;
    }
    if op == "copy" {
        // 复制到最终目标后才写 completed；无论成功失败都没有引用要改。
        if journal_done(db, journal_id).is_err() {
            tracing::warn!("投递复制日志 {journal_id} 清理失败，将在下次启动重试");
        }
        return;
    }
    // move：目标存在 = 磁盘移动已完成（阶段字段仅供诊断）。
    if path_lexists(dst) {
        if path_lexists(src) {
            tracing::warn!(
                "投递移动（阶段 {phase}）目标已建立但源仍残留（{}），未删除源",
                src.display()
            );
        }
        if journal_done(db, journal_id).is_err() {
            tracing::warn!("投递移动日志 {journal_id} 清理失败，将在下次启动重试");
        }
        return;
    }
    if path_lexists(src) {
        tracing::warn!("投递移动（阶段 {phase}）目标不存在但源仍存在，保留源不动并丢弃日志");
        if journal_done(db, journal_id).is_err() {
            tracing::warn!("投递移动日志 {journal_id} 清理失败，将在下次启动重试");
        }
        return;
    }
    tracing::error!("投递移动日志 {journal_id} 的源与目标都不存在，保留日志待人工处理");
}

// ── 复制 ────────────────────────────────────────────────────

#[cfg(test)]
pub(crate) fn test_mutate_path(path: &Path, is_dir: bool) {
    let victim = if is_dir {
        walk_tree(path)
            .ok()
            .and_then(|m| m.files.first().map(|(_, rel, _)| path.join(rel)))
    } else {
        Some(path.to_path_buf())
    };
    if let Some(victim) = victim {
        let _ = std::fs::OpenOptions::new()
            .append(true)
            .open(victim)
            .and_then(|mut f| f.write_all(b"x"));
    }
}

pub(crate) fn copy_with_verify(
    src: &Path,
    part: &Path,
    target: &Path,
    is_dir: bool,
) -> AppResult<()> {
    if path_lexists(part) {
        return Err(AppError::Conflict(format!(
            "临时副本已存在，拒绝覆盖: {}",
            part.display()
        )));
    }
    if path_lexists(target) {
        return Err(AppError::Conflict(format!(
            "目标已存在: {}",
            target.display()
        )));
    }
    let meta = entry_meta(src)?;
    if is_reparse_point(&meta) {
        return Err(AppError::Validation(
            "源路径是符号链接/联接点/重解析点，暂不支持复制".into(),
        ));
    }
    let before = snapshot_source(src)?;
    let result = (|| -> AppResult<()> {
        if is_dir {
            // 文件夹逐项流式复制；空间不足由写入错误兜底，失败时整块清理临时目录。
            copy_tree(src, &part)?;
        } else {
            let need = meta.len();
            if let Some(free) = disk_free_bytes(target) {
                if need + DISK_FREE_MARGIN > free {
                    return Err(AppError::Unavailable("目标磁盘空间不足".into()));
                }
            }
            copy_file_stream(src, &part)?;
        }
        #[cfg(test)]
        {
            if test_support::take("copy_corrupt") {
                test_mutate_path(part, is_dir);
            }
            if test_support::take("source_mutate") {
                test_mutate_path(src, is_dir);
            }
        }
        if is_dir {
            verify_tree(src, &part)?;
        } else {
            verify_files_equal(src, &part)?;
        }
        // 复制/校验期间源发生变化（增删改、大小或时间戳变化）不得判成功。
        if snapshot_source(src)? != before {
            return Err(AppError::Conflict(
                "源在复制或校验期间发生变化，已中止且未删除源".into(),
            ));
        }
        if path_lexists(target) {
            return Err(AppError::Conflict(format!(
                "目标已存在: {}",
                target.display()
            )));
        }
        #[cfg(test)]
        if test_support::take("target_race") {
            let _ = std::fs::write(target, b"racer");
        }
        if path_lexists(target) {
            return Err(AppError::Conflict(format!(
                "目标在写入前已存在，拒绝覆盖: {}",
                target.display()
            )));
        }
        // 故障注入：在最后一次检查之后、真正提交之前创建目标，模拟并发方的写入。
        // 提交本身必须依赖系统级「不覆盖」语义，而不能依赖上面的检查。
        #[cfg(test)]
        if test_support::take("target_appears_before_commit") {
            let _ = std::fs::write(target, b"racer");
        }
        #[cfg(test)]
        if test_support::take("target_dir_removed_before_commit") {
            if let Some(parent) = target.parent() {
                let _ = std::fs::remove_dir_all(parent);
            }
        }
        // 目标目录在复制/校验期间可能被外部程序移除（盘符重挂载、用户清空目录）。
        // 提交前重新确认父目录仍是目录：给出可读原因，而不是把 rename 的
        // 「系统找不到路径」直接抛给用户；真正的无覆盖仍由下面的原子提交保证。
        if let Some(parent) = target.parent() {
            if !parent.is_dir() {
                return Err(AppError::Unavailable(format!(
                    "目标目录在提交前已不存在或不可访问: {}",
                    parent.display()
                )));
            }
        }
        if is_dir {
            // 目录也用「不覆盖」改名提交：`std::fs::rename` 在 Windows 上等价于
            // MoveFileExW(REPLACE_EXISTING)，上面两次 exists 检查与提交之间仍有窗口，
            // 目录同样不能靠「先检查再改名」保证无覆盖。
            match rename_no_replace(&part, target) {
                Ok(()) => {}
                Err(e) if is_already_exists(&e) => {
                    return Err(AppError::Conflict(format!(
                        "目标在提交时已存在，拒绝覆盖: {}",
                        target.display()
                    )));
                }
                Err(e) => return Err(e.into()),
            }
        } else {
            // 同目录内优先用硬链接建立最终目标：目标已存在时必然失败，避免 rename 覆盖。
            match std::fs::hard_link(&part, target) {
                Ok(()) => {
                    if let Err(e) = std::fs::remove_file(&part) {
                        tracing::warn!("临时副本链接清理失败（最终目标已完整）: {e}");
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    return Err(AppError::Conflict(format!(
                        "目标已存在: {}",
                        target.display()
                    )));
                }
                Err(_) => {
                    // 硬链接不可用（FAT32/exFAT、网络盘等）：回退仍必须无覆盖。
                    match rename_no_replace(&part, target) {
                        Ok(()) => {}
                        Err(e) if is_already_exists(&e) => {
                            return Err(AppError::Conflict(format!(
                                "目标在提交时已存在，拒绝覆盖: {}",
                                target.display()
                            )));
                        }
                        Err(e) => return Err(e.into()),
                    }
                }
            }
        }
        Ok(())
    })();
    if result.is_err() {
        remove_best_effort(&part);
    }
    result
}
