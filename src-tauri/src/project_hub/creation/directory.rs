//! 目录准备、补偿与恢复。

use super::*;

#[derive(Debug)]
pub(crate) struct DirectoryPlan {
    pub(crate) path: String,
    pub(crate) created: bool,
    pub(crate) status: &'static str,
    /// 本次目录操作身份；恢复日志按它定位（空 = 本模式不写日志）。
    pub(crate) op_id: String,
    /// 保持「在途」标记存活到事务结束/补偿完成。
    pub(crate) _active: Option<ActiveOp>,
}

impl DirectoryPlan {
    pub(crate) fn none() -> Self {
        Self {
            path: String::new(),
            created: false,
            status: "metadata_only",
            op_id: String::new(),
            _active: None,
        }
    }
}

/// 目录是否被任何项目引用（归一化后按**相等**比较，不做前缀归属判断）。
pub(crate) fn path_referenced(conn: &Connection, path: &str) -> AppResult<bool> {
    let mut stmt =
        conn.prepare("SELECT root_path FROM workspace_projects WHERE TRIM(root_path) <> ''")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    for row in rows {
        if same_path(&row?, path) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 目录是否为空；读不到时返回 `None`（调用方必须按「非空」处理，绝不当作可删）。
pub(crate) fn dir_is_empty(path: &str) -> Option<bool> {
    match std::fs::read_dir(path) {
        Ok(mut iter) => Some(iter.next().is_none()),
        Err(error) => {
            tracing::warn!("读取目录失败，按非空处理（不删除）: {path} {error}");
            None
        }
    }
}

/// 清理「本次创建且仍为空、且没有被任何项目引用」的目录。
///
/// 绝不 `remove_dir_all`：非空目录一律保留（宁可留下空目录，也不删用户数据）。
pub(crate) fn cleanup_created_dir(db: &Db, path: &str) {
    match dir_is_empty(path) {
        Some(true) => {}
        Some(false) => {
            tracing::warn!("目录非空，保留不删: {path}");
            return;
        }
        None => return,
    }
    match db.with_read(|conn| path_referenced(conn, path)) {
        Ok(true) => {
            tracing::warn!("目录已被项目引用，保留不删: {path}");
            return;
        }
        Ok(false) => {}
        Err(error) => {
            tracing::warn!("检查目录引用失败，保留不删: {path} {error}");
            return;
        }
    }
    match std::fs::remove_dir(path) {
        Ok(()) => tracing::info!("已清理本次创建的空目录: {path}"),
        Err(error) => tracing::warn!("清理空目录失败（保留）: {path} {error}"),
    }
}

/// `attach_existing` 的只读校验：允许离线（移动硬盘/网络盘），拒绝文件与不可访问。
///
/// `create_with_conn` 与 [`prepare_directory`] 共用，保证「关联已有目录」只有一套语义。
pub(crate) fn inspect_attached_dir(path: &str) -> AppResult<&'static str> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_dir() => Ok("attached"),
        Ok(_) => Err(AppError::Validation("工作目录不是文件夹".into())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok("attached_offline"),
        Err(error) if error.kind() == ErrorKind::PermissionDenied => {
            Err(AppError::Validation("没有权限访问工作目录".into()))
        }
        Err(_) => Err(AppError::Validation(
            "无法访问工作目录（网络盘可能已断开）".into(),
        )),
    }
}

/// 目录准备。只有 `create_new` 产生文件系统写入，顺序固定为：
/// 父目录校验 → 目标不存在 → 写恢复日志（pending）→ `create_dir` → 状态置 created → 建后校验。
pub(crate) fn prepare_directory(
    db: &Db,
    mode: DirectoryMode,
    raw_path: &str,
    client_request_id: &str,
) -> AppResult<DirectoryPlan> {
    let path = clean_root_path(Some(raw_path.to_string()))?;
    match mode {
        DirectoryMode::MetadataOnly => Ok(DirectoryPlan::none()),
        DirectoryMode::AttachExisting => {
            let status = inspect_attached_dir(&path)?;
            Ok(DirectoryPlan {
                path,
                created: false,
                status,
                op_id: String::new(),
                _active: None,
            })
        }
        DirectoryMode::CreateNew => create_new_directory(db, &path, client_request_id),
    }
}

pub(crate) fn create_new_directory(
    db: &Db,
    path: &str,
    client_request_id: &str,
) -> AppResult<DirectoryPlan> {
    let target = Path::new(path);
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| AppError::Validation("工作目录缺少父目录".into()))?;
    match std::fs::metadata(parent) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Err(AppError::Validation("父路径不是文件夹".into())),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Err(AppError::Validation("父目录不存在".into()));
        }
        Err(error) if error.kind() == ErrorKind::PermissionDenied => {
            return Err(AppError::Validation("没有权限访问父目录".into()));
        }
        Err(_) => {
            return Err(AppError::Validation(
                "无法访问父目录（网络盘可能已断开）".into(),
            ));
        }
    }
    // 目标必须不存在：目录、文件、符号链接/junction 一律拒绝，避免把「新建」做成「覆盖」。
    match std::fs::symlink_metadata(target) {
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Ok(meta) => {
            let kind = if meta.file_type().is_symlink() {
                "符号链接"
            } else if meta.is_dir() {
                "目录"
            } else {
                "文件"
            };
            return Err(AppError::Conflict(format!(
                "目标路径已存在{kind}：{path}；如需复用请选择「关联已有目录」"
            )));
        }
        Err(error) if error.kind() == ErrorKind::PermissionDenied => {
            return Err(AppError::Validation("没有权限检查目标路径".into()));
        }
        Err(_) => {
            return Err(AppError::Validation(
                "无法检查目标路径（网络盘可能已断开）".into(),
            ));
        }
    }

    // 记录建目录前的真实父目录，建目录后核对，防止父目录在窗口期被替换成符号链接/junction。
    let canonical_parent = std::fs::canonicalize(parent).ok();
    let op_id = uuid::Uuid::new_v4().to_string();
    let active = ActiveOp::begin(&op_id);
    let entry = JournalEntry {
        op_id: op_id.clone(),
        path: path.to_string(),
        state: JOURNAL_PENDING.to_string(),
        pid: std::process::id(),
        lease_until_ms: now_ms() + JOURNAL_LEASE_MS,
        client_request_id: client_request_id.to_string(),
        created_at: now_iso(),
    };
    // 日志必须先落库再建目录：否则「建目录后崩溃」没有任何线索。
    if let Err(error) = journal_add(db, &entry) {
        tracing::error!("写入项目目录恢复日志失败，已阻止创建目录: {error}");
        return Err(error);
    }

    if let Err(error) = std::fs::create_dir(target) {
        let _ = journal_remove_op(db, &op_id);
        return Err(match error.kind() {
            ErrorKind::AlreadyExists => AppError::Conflict(format!(
                "目标目录已存在：{path}；如需复用请选择「关联已有目录」"
            )),
            ErrorKind::PermissionDenied => AppError::Validation("没有权限创建目录".into()),
            ErrorKind::NotFound => AppError::Validation("父目录不存在".into()),
            _ => AppError::Validation(format!("创建目录失败：{error}")),
        });
    }

    if let Err(error) = journal_set_state(db, &op_id, JOURNAL_CREATED) {
        // 状态没写成功不影响安全性：条目仍在，恢复会按「可能已建目录」核对。
        tracing::warn!("更新项目目录恢复日志状态失败（条目仍可清理）: {error}");
    }

    let parent_unchanged = match (&canonical_parent, std::fs::canonicalize(target)) {
        (Some(expected), Ok(actual)) => actual.parent() == Some(expected.as_path()),
        // 无法核实（权限/网络异常）时按失败处理：不能把项目指向无法确认的位置。
        _ => false,
    };
    if !target.is_dir() || !parent_unchanged {
        tracing::error!("项目目录创建后校验失败（父目录可能被替换）: {path}");
        cleanup_created_dir(db, path);
        let _ = journal_remove_op(db, &op_id);
        return Err(AppError::Validation(
            "创建目录后校验失败（父目录可能在创建期间被替换）".into(),
        ));
    }

    Ok(DirectoryPlan {
        path: path.to_string(),
        created: true,
        status: "created",
        op_id,
        _active: Some(active),
    })
}

/// 事务成功后出清恢复日志。
pub(crate) fn finish_directory(db: &Db, plan: &DirectoryPlan) {
    if plan.op_id.is_empty() {
        return;
    }
    if let Err(error) = journal_remove_op(db, &plan.op_id) {
        tracing::error!("出清项目目录恢复日志失败（下次恢复会按日志核对）: {error}");
    }
}

/// 事务失败后的补偿：只删除本次创建的空目录，然后出清本条日志。
pub(crate) fn rollback_directory(db: &Db, plan: &DirectoryPlan) {
    if plan.created {
        cleanup_created_dir(db, &plan.path);
    }
    finish_directory(db, plan);
}

/// 清理「建目录后崩溃」留下的孤儿目录。
///
/// 判定顺序（任一不满足就保留，宁可留下空目录也不删用户数据）：
/// 1. 本进程在途操作 → 跳过（这是旧实现「恢复线程清掉创建线程日志」的根因）；
/// 2. 其他进程且租约未到期 → 跳过；
/// 3. 目录不存在 → 丢弃条目（无需清理）；目录不可访问 → 保留条目；
/// 4. 已被任一项目引用 → 只出清日志，绝不删除目录；
/// 5. 目录非空 → 保留目录、丢弃条目；
/// 6. 空目录且无引用 → `remove_dir`（失败则保留条目，下次重试）。
///
/// 返回实际清理的目录数量。
pub fn recover_pending(db: &Db) -> AppResult<u32> {
    let entries = db.with_read(journal_read)?;
    if entries.is_empty() {
        return Ok(0);
    }
    let now = now_ms();
    let mut disposed: Vec<JournalKey> = Vec::new();
    let mut kept = 0usize;
    let mut removed = 0u32;
    for entry in entries {
        if entry.path.trim().is_empty() {
            disposed.push(JournalKey::of(&entry));
            continue;
        }
        if op_in_flight(&entry.op_id) {
            tracing::debug!("跳过本进程在途目录操作: {}", entry.path);
            kept += 1;
            continue;
        }
        if entry.pid != std::process::id() && entry.lease_until_ms > now {
            kept += 1;
            continue;
        }
        let target = Path::new(&entry.path);
        match std::fs::symlink_metadata(target) {
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {
                // pending 条目对应的目录从没建出来（或已被用户删除）：无需清理。
                disposed.push(JournalKey::of(&entry));
                continue;
            }
            Err(error) => {
                tracing::warn!("恢复检查目录失败（保留条目）: {} {error}", entry.path);
                kept += 1;
                continue;
            }
        }
        match db.with_read(|conn| path_referenced(conn, &entry.path)) {
            Ok(true) => {
                // 事务已提交，只是日志没来得及出清。
                disposed.push(JournalKey::of(&entry));
                continue;
            }
            Ok(false) => {}
            Err(error) => {
                tracing::warn!("恢复检查目录引用失败（保留条目）: {} {error}", entry.path);
                kept += 1;
                continue;
            }
        }
        match dir_is_empty(&entry.path) {
            Some(true) => {}
            Some(false) => {
                // 有内容：可能是用户后来放进去的文件，永不删除，也不再反复核对。
                tracing::info!("恢复跳过非空目录（保留目录，出清日志）: {}", entry.path);
                disposed.push(JournalKey::of(&entry));
                continue;
            }
            None => {
                kept += 1;
                continue;
            }
        }
        match std::fs::remove_dir(target) {
            Ok(()) => {
                tracing::info!("恢复清理孤儿空目录: {}", entry.path);
                removed += 1;
                disposed.push(JournalKey::of(&entry));
            }
            Err(error) => {
                tracing::warn!("恢复清理空目录失败（保留条目）: {} {error}", entry.path);
                kept += 1;
            }
        }
    }
    journal_prune(db, &disposed)?;
    if removed > 0 || kept > 0 {
        tracing::info!("项目目录恢复完成：清理 {removed} 个空目录，保留 {kept} 条待核对日志");
    }
    Ok(removed)
}
