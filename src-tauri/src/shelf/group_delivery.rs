//! 分区级投递：把一个分区（或其子集条目）整体投递到某个已配置的投递目标目录。
//!
//! 安全边界（与 `docs/shelf/GROUP_DELIVERY.md` 契约一致）：
//! - 目标只按 `target_id` 从库里解析，前端不传目录字符串、不传冲突策略、不传
//!   `remove_after`；操作模式与冲突策略一律来自目标配置；
//! - 投递前在后端重新校验分区存在、目标存在且为可用目录、不在暂存根内；
//! - 单批上限 [`MAX_DELIVER_BATCH`]：超限整批拒绝，不做静默截断；
//! - 链接 / 文本 / 失效引用 / 移动模式下的托管副本逐项标记不可投递，不阻塞其余条目；
//! - 复制保留暂存记录；移动只改外部文件位置，条目 id 与分区归属不变。

use std::collections::HashMap;

use super::*;
use crate::shelf::drop_targets::{self, OP_COPY, OP_MOVE};
use crate::shelf::fsops::{self, ConflictStrategy};

/// 单次分区投递条目上限（与批量添加 / 落架批次量级一致）。
pub const MAX_DELIVER_BATCH: usize = 200;

#[derive(Debug, Serialize)]
pub struct GroupDeliveryPreviewEntry {
    pub id: String,
    pub display_name: String,
    pub kind: String,
    /// reference / managed / link
    pub storage_mode: String,
    pub eligible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GroupDeliveryPreview {
    pub group_id: String,
    pub group_name: String,
    pub target_id: String,
    pub target_name: String,
    /// 仅用于界面展示「目标目录」；执行时后端会重新解析。
    pub target_path: String,
    pub available: bool,
    pub operation: String,
    pub conflict_strategy: String,
    pub total: i64,
    pub eligible: i64,
    pub unsupported: i64,
    pub missing: i64,
    pub managed_move_blocked: i64,
    pub over_batch_limit: bool,
    pub max_batch: usize,
    pub entries: Vec<GroupDeliveryPreviewEntry>,
}

/// 逐项判定分桶。
enum Bucket {
    Eligible,
    Unsupported,
    Missing,
    ManagedMoveBlocked,
}

fn group_row(db: &Db, group_id: &str) -> AppResult<(String, String)> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT id, name FROM shelf_groups WHERE id = ?1",
            params![group_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::NotFound(format!("分区不存在: {group_id}")))
    })
}

fn list_group_items(db: &Db, group_id: &str) -> AppResult<Vec<ShelfItem>> {
    db.with_read(|conn| {
        let sql = format!(
            "SELECT {ITEM_COLS} FROM shelf_items WHERE group_id = ?1 \
             ORDER BY pinned DESC, created_at DESC, id DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![group_id], item_from_row)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

/// 解析条目当前可操作的物理路径；只用于预览存在性判定，不复制 `fsops` 的错误文案。
fn source_path(root: &Path, item: &ShelfItem) -> AppResult<PathBuf> {
    match (item.kind.as_str(), item.storage_mode.as_str()) {
        (KIND_LINK, _) => Err(AppError::Validation("链接条目没有可操作的文件".into())),
        (KIND_TEXT, _) => Err(AppError::Validation("文本条目没有可操作的文件".into())),
        (_, MODE_MANAGED) => {
            let rel = item
                .managed_path
                .as_deref()
                .ok_or_else(|| AppError::Validation("托管条目缺少文件路径".into()))?;
            let p = root.join(safe_managed_rel(rel)?);
            if !p.exists() {
                return Err(AppError::NotFound("托管副本已丢失".into()));
            }
            Ok(p)
        }
        _ => {
            let raw = item
                .original_path
                .as_deref()
                .ok_or_else(|| AppError::Validation("条目缺少原路径".into()))?;
            let p = normalize_original_path(raw)?;
            if !p.exists() {
                return Err(AppError::NotFound("原文件已失效".into()));
            }
            Ok(p)
        }
    }
}

fn classify(root: &Path, move_mode: bool, item: &ShelfItem) -> (Bucket, Option<String>) {
    match item.kind.as_str() {
        KIND_LINK => return (Bucket::Unsupported, Some("链接条目不支持投递".into())),
        KIND_TEXT => return (Bucket::Unsupported, Some("文本片段不支持投递".into())),
        _ => {}
    }
    if item.storage_mode == MODE_MANAGED {
        if move_mode {
            return (
                Bucket::ManagedMoveBlocked,
                Some("托管副本不能在移动模式目标上移动；请改用复制模式目标，或先导出副本".into()),
            );
        }
        return match source_path(root, item) {
            Ok(_) => (Bucket::Eligible, None),
            Err(_) => (
                Bucket::Missing,
                Some("托管副本已丢失（可能被外部删除），请通过备份恢复".into()),
            ),
        };
    }
    match source_path(root, item) {
        Ok(_) => (Bucket::Eligible, None),
        Err(_) => (
            Bucket::Missing,
            Some("原文件已失效，请先重新定位后再投递".into()),
        ),
    }
}

/// `candidate` 是否严格位于 `ancestor` 之内（Windows 大小写不敏感，按路径分量比较）。
fn is_strict_descendant_ci(candidate: &Path, ancestor: &Path) -> bool {
    let mut a = ancestor.components();
    let mut b = candidate.components();
    loop {
        match (a.next(), b.next()) {
            (None, None) => return false,
            (Some(_), None) => return false,
            (None, Some(_)) => return true,
            (Some(x), Some(y)) => {
                let eq = match (x, y) {
                    (Component::Prefix(px), Component::Prefix(py)) => {
                        format!("{px:?}").eq_ignore_ascii_case(&format!("{py:?}"))
                    }
                    (Component::Normal(px), Component::Normal(py)) => px.eq_ignore_ascii_case(py),
                    (Component::RootDir, Component::RootDir) => true,
                    (Component::CurDir, Component::CurDir) => true,
                    (Component::ParentDir, Component::ParentDir) => true,
                    _ => false,
                };
                if !eq {
                    return false;
                }
            }
        }
    }
}

/// 预览时解析目标：可用性作为 `available` 字段返回；目录规范化失败不阻断预览出清单。
fn resolve_preview_target(
    db: &Db,
    root: &Path,
    target_id: &str,
) -> AppResult<(drop_targets::DropTarget, Option<PathBuf>, bool)> {
    let target = drop_targets::get(db, target_id)?;
    match fsops::normalize_target_dir(&target.path, root) {
        Ok(dir) => Ok((target, Some(dir), true)),
        Err(_) => Ok((target, None, false)),
    }
}

fn normalized_conflict(raw: &str) -> String {
    match fsops::parse_conflict_strategy(raw) {
        Ok(ConflictStrategy::Skip) => "skip".into(),
        Ok(ConflictStrategy::Rename) => "rename".into(),
        Err(_) => "skip".into(),
    }
}

/// 分区投递预览：逐项判定可处理 / 不支持 / 失效 / 移动不兼容，并汇总批次上限状态。
pub fn preview(
    db: &Db,
    root: &Path,
    group_id: &str,
    target_id: &str,
) -> AppResult<GroupDeliveryPreview> {
    let (group_id, group_name) = group_row(db, group_id)?;
    let (target, dir, available) = resolve_preview_target(db, root, target_id)?;
    let move_mode = target.op_mode == OP_MOVE;
    let items = list_group_items(db, &group_id)?;

    let mut entries: Vec<GroupDeliveryPreviewEntry> = Vec::with_capacity(items.len());
    let mut eligible = 0i64;
    let mut unsupported = 0i64;
    let mut missing = 0i64;
    let mut managed_move_blocked = 0i64;

    // 同批次父子目录：父目录已在可投递清单时，子项随父目录处理，不重复操作。
    let mut eligible_dirs: Vec<PathBuf> = Vec::new();

    for item in &items {
        let (bucket, reason) = classify(root, move_mode, item);
        let mut bucket = bucket;
        let mut reason = reason;
        if matches!(bucket, Bucket::Eligible) && item.kind == KIND_FOLDER {
            if let Ok(src) = source_path(root, item) {
                let under = eligible_dirs
                    .iter()
                    .any(|parent| is_strict_descendant_ci(&src, parent));
                if under {
                    bucket = Bucket::Unsupported;
                    reason = Some("同分区内父目录已在本批次中，子项随父目录投递".into());
                } else {
                    eligible_dirs.push(src);
                }
            }
        }
        match bucket {
            Bucket::Eligible => eligible += 1,
            Bucket::Unsupported => unsupported += 1,
            Bucket::Missing => missing += 1,
            Bucket::ManagedMoveBlocked => managed_move_blocked += 1,
        }
        entries.push(GroupDeliveryPreviewEntry {
            id: item.id.clone(),
            display_name: item.display_name.clone(),
            kind: item.kind.clone(),
            storage_mode: item.storage_mode.clone(),
            eligible: matches!(bucket, Bucket::Eligible),
            reason,
        });
    }

    let total = entries.len() as i64;
    Ok(GroupDeliveryPreview {
        group_id,
        group_name,
        target_id: target.id.clone(),
        target_name: target.name.clone(),
        target_path: dir
            .map(|d| d.to_string_lossy().into_owned())
            .unwrap_or(target.path.clone()),
        available,
        operation: if move_mode { OP_MOVE } else { OP_COPY }.into(),
        conflict_strategy: normalized_conflict(&target.conflict),
        total,
        eligible,
        unsupported,
        missing,
        managed_move_blocked,
        over_batch_limit: entries.len() > MAX_DELIVER_BATCH,
        max_batch: MAX_DELIVER_BATCH,
        entries,
    })
}

/// 执行分区投递。`ids = None` 投递整区；传子集时逐条复核仍属于该分区。
pub fn deliver(
    db: &Db,
    root: &Path,
    group_id: &str,
    target_id: &str,
    ids: Option<Vec<String>>,
) -> AppResult<fsops::ShelfOpReport> {
    let (group_id, _group_name) = group_row(db, group_id)?;
    // 执行前重新解析目标：存在性、目录类型、可用、不在暂存根内，不信任预览期快照。
    let (target, dir) = drop_targets::resolve_dir(db, root, target_id)?;
    let move_mode = target.op_mode == OP_MOVE;
    let strategy = fsops::parse_conflict_strategy(&target.conflict)?;

    let selected: Vec<String> = match ids {
        None => list_group_items(db, &group_id)?
            .into_iter()
            .map(|i| i.id)
            .collect(),
        Some(raw) => {
            let mut seen = HashSet::with_capacity(raw.len());
            let mut out = Vec::new();
            for id in raw.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                if seen.insert(id.to_string()) {
                    out.push(id.to_string());
                }
            }
            if out.is_empty() {
                return Err(AppError::Validation("未选择要投递的条目".into()));
            }
            for id in &out {
                let item = get_item(db, id)?;
                if item.group_id.as_deref() != Some(group_id.as_str()) {
                    return Err(AppError::Validation(format!(
                        "条目 {} 不属于该分区，不能作为分区投递子集",
                        item.id
                    )));
                }
            }
            out
        }
    };

    if selected.is_empty() {
        return Err(AppError::Validation("该分区没有可投递的条目".into()));
    }
    if selected.len() > MAX_DELIVER_BATCH {
        return Err(AppError::Validation(format!(
            "单批最多投递 {MAX_DELIVER_BATCH} 个条目，请分批处理"
        )));
    }

    // 复算分类：eligible 条目交给落架链路；不支持 / 失效 / 移动不兼容 / 随父目录的
    // 条目不占用批次，但会在执行报告里逐项记为 skipped 并给出原因，不静默丢弃。
    let items = list_group_items(db, &group_id)?;
    let by_id: HashMap<String, ShelfItem> = items
        .into_iter()
        .filter(|i| selected.iter().any(|sid| sid == &i.id))
        .map(|i| (i.id.clone(), i))
        .collect();

    struct Plan {
        id: String,
        item: Option<ShelfItem>,
        eligible: bool,
        reason: Option<String>,
    }
    let mut plan: Vec<Plan> = Vec::with_capacity(selected.len());
    let mut eligible_ids: Vec<String> = Vec::new();
    // 同批次父子目录：父目录已在可投递清单时，子项随父目录处理，不重复操作。
    let mut eligible_dirs: Vec<PathBuf> = Vec::new();
    for id in &selected {
        let Some(item) = by_id.get(id) else {
            // 子集复核已保证存在；防御性兜底：缺失项记 skipped，不交给落架链路。
            plan.push(Plan {
                id: id.clone(),
                item: None,
                eligible: false,
                reason: Some("条目不存在或已被删除".into()),
            });
            continue;
        };
        let (mut bucket, mut reason) = classify(root, move_mode, item);
        if matches!(bucket, Bucket::Eligible) && item.kind == KIND_FOLDER {
            if let Ok(src) = source_path(root, item) {
                let under = eligible_dirs
                    .iter()
                    .any(|parent| is_strict_descendant_ci(&src, parent));
                if under {
                    bucket = Bucket::Unsupported;
                    reason = Some("同分区内父目录已在本批次中，子项随父目录投递".into());
                } else {
                    eligible_dirs.push(src);
                }
            }
        }
        let eligible = matches!(bucket, Bucket::Eligible);
        if eligible {
            eligible_ids.push(id.clone());
        }
        plan.push(Plan {
            id: id.clone(),
            item: Some(item.clone()),
            eligible,
            reason,
        });
    }
    if eligible_ids.is_empty() {
        return Err(AppError::Validation(
            "所选条目没有可投递的内容（不支持 / 已失效 / 移动不兼容）".into(),
        ));
    }

    let dir_str = dir.to_string_lossy().into_owned();
    let mut report = if move_mode {
        fsops::move_items(db, root, &eligible_ids, &dir_str, strategy, false)
    } else {
        fsops::copy_items(db, root, &eligible_ids, &dir_str, strategy, false)
    }?;

    // 合并落架结果：entries 按 selected 顺序重排；未进入 eligible 的条目补 skipped 明细。
    let mut fsops_by_id: HashMap<String, fsops::ShelfOpEntry> = report
        .entries
        .into_iter()
        .map(|entry| (entry.id.clone(), entry))
        .collect();
    let mut merged: Vec<fsops::ShelfOpEntry> = Vec::with_capacity(plan.len());
    for p in plan {
        if p.eligible {
            let entry = fsops_by_id.remove(&p.id).unwrap_or_else(|| fsops::ShelfOpEntry {
                id: p.id.clone(),
                display_name: p
                    .item
                    .as_ref()
                    .map(|i| i.display_name.clone())
                    .unwrap_or_default(),
                source: None,
                target: None,
                status: "failed".into(),
                reason: Some("落架链路未返回该条目结果".into()),
                recovery: None,
                residual_source: None,
            });
            merged.push(entry);
        } else {
            merged.push(fsops::ShelfOpEntry {
                id: p.id.clone(),
                display_name: p
                    .item
                    .as_ref()
                    .map(|i| i.display_name.clone())
                    .unwrap_or_default(),
                source: None,
                target: None,
                status: "skipped".into(),
                reason: p.reason,
                recovery: None,
                residual_source: None,
            });
        }
    }
    // 落架链路多返回的条目（理论上不会出现）追加到末尾，避免丢失。
    for (_, entry) in fsops_by_id {
        merged.push(entry);
    }

    // 以合并后的 entries 重新汇总 success / skipped / failed / partial，保证计数与明细自洽；
    // removed / remove_failed_files / record_cleanup_* 仍沿用落架链路的真实文件操作结果。
    report.success = merged.iter().filter(|e| e.status == "ok").count() as i64;
    report.skipped = merged.iter().filter(|e| e.status == "skipped").count() as i64;
    report.failed = merged.iter().filter(|e| e.status == "failed").count() as i64;
    report.partial = merged.iter().filter(|e| e.status == "partial").count() as i64;
    report.entries = merged;

    if report.success > 0 {
        // 只在有真实成功条目时更新「最近使用」；失败 / 跳过不改动排序。
        drop_targets::touch_used(db, &target.id);
    }
    Ok(report)
}
