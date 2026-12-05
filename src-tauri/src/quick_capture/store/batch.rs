//! 快速捕获：batch 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn normalize_batch_ids(ids: &[String]) -> AppResult<Vec<String>> {
    if ids.is_empty() {
        return Err(AppError::Validation("至少选择 1 条收集记录".into()));
    }
    if ids.len() > MAX_BATCH {
        return Err(AppError::Validation(format!(
            "批量操作最多 {MAX_BATCH} 条，请分批处理"
        )));
    }
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    let unique: Vec<String> = ids
        .iter()
        .map(|id| id.trim())
        .filter(|id| !id.is_empty() && seen.insert(*id))
        .map(str::to_string)
        .collect();
    if unique.is_empty() {
        return Err(AppError::Validation("收集记录 ID 不能为空".into()));
    }
    Ok(unique)
}

/// 批量标记已处理：converted 条目保持 converted（计入 skipped），不存在逐项报告。
pub fn batch_mark_handled(db: &Db, ids: &[String]) -> AppResult<CaptureBatchReport> {
    let unique = normalize_batch_ids(ids)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut report = CaptureBatchReport {
            requested: unique.len(),
            succeeded: 0,
            skipped: 0,
            succeeded_ids: Vec::new(),
            failed: Vec::new(),
            created: None,
            existing: None,
        };
        let now = now_iso();
        for id in &unique {
            let item = match find_by_id(&tx, id) {
                Ok(Some(item)) => item,
                Ok(None) => {
                    report.failed.push(CaptureBatchFailure {
                        id: id.clone(),
                        error: "收集记录不存在或已删除".into(),
                    });
                    continue;
                }
                Err(err) => {
                    report.failed.push(CaptureBatchFailure {
                        id: id.clone(),
                        error: err.to_string(),
                    });
                    continue;
                }
            };
            if item.status == "converted" {
                report.skipped += 1;
                continue;
            }
            if item.status == "handled" {
                report.skipped += 1;
                continue;
            }
            tx.execute(
                "UPDATE quick_capture_items SET status = 'handled', updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
            report.succeeded += 1;
            report.succeeded_ids.push(id.clone());
        }
        tx.commit()?;
        Ok(report)
    })
}

/// 批量转任务：每条用 SAVEPOINT 隔离，单条失败不回滚其余成功项。
/// 已 converted（命中已有任务）计入 `existing`，本次新建计入 `created`；
/// existing 不算失败。
pub fn batch_convert_to_task(db: &Db, ids: &[String]) -> AppResult<CaptureBatchReport> {
    let unique = normalize_batch_ids(ids)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut report = CaptureBatchReport {
            requested: unique.len(),
            succeeded: 0,
            skipped: 0,
            succeeded_ids: Vec::new(),
            failed: Vec::new(),
            created: Some(0),
            existing: Some(0),
        };
        for (index, id) in unique.iter().enumerate() {
            let savepoint = format!("capture_batch_{index}");
            tx.execute_batch(&format!("SAVEPOINT {savepoint}"))?;
            // 转换前状态：已 converted 的条目没有新建任务，属于幂等命中。
            let prior = find_by_id(&tx, id)?;
            let prior_converted = prior
                .as_ref()
                .map(|p| p.status == "converted")
                .unwrap_or(false);
            match convert_to_task_tx(&tx, id) {
                Ok(_) => {
                    tx.execute_batch(&format!("RELEASE {savepoint}"))?;
                    if prior_converted {
                        report.existing = Some(report.existing.unwrap_or(0) + 1);
                    } else {
                        report.created = Some(report.created.unwrap_or(0) + 1);
                    }
                    report.succeeded += 1;
                    report.succeeded_ids.push(id.clone());
                }
                Err(err) => {
                    tx.execute_batch(&format!("ROLLBACK TO {savepoint}; RELEASE {savepoint}"))?;
                    report.failed.push(CaptureBatchFailure {
                        id: id.clone(),
                        error: err.to_string(),
                    });
                }
            }
        }
        tx.commit()?;
        Ok(report)
    })
}

/// 把收集箱条目投递到暂存分区：同一条目 + 分区只创建一个暂存文本条目，
/// 重复调用返回已有条目并累加 `delivery_count`（幂等但不丢操作次数）。
pub fn deliver_to_shelf(
    db: &Db,
    capture_id: &str,
    group_id: &str,
) -> AppResult<CaptureShelfDelivery> {
    let capture_id = capture_id.trim();
    let group_id = group_id.trim();
    if capture_id.is_empty() || group_id.is_empty() {
        return Err(AppError::Validation("收集记录与目标分区不能为空".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let item = find_by_id(&tx, capture_id)?
            .ok_or_else(|| AppError::NotFound("收集记录不存在或已删除".into()))?;
        let existing: Option<(Option<String>, i64)> = tx
            .query_row(
                "SELECT shelf_item_id, delivery_count FROM capture_shelf_deliveries \
                 WHERE capture_id = ?1 AND group_id = ?2",
                params![capture_id, group_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((Some(shelf_id), count)) = &existing {
            let still_exists: i64 = tx.query_row(
                "SELECT COUNT(*) FROM shelf_items WHERE id = ?1",
                [shelf_id],
                |r| r.get(0),
            )?;
            if still_exists > 0 {
                let now = now_iso();
                tx.execute(
                    "UPDATE capture_shelf_deliveries SET delivery_count = delivery_count + 1, \
                     updated_at = ?1 WHERE capture_id = ?2 AND group_id = ?3",
                    params![now, capture_id, group_id],
                )?;
                tx.commit()?;
                return Ok(CaptureShelfDelivery {
                    capture_id: capture_id.to_string(),
                    group_id: group_id.to_string(),
                    shelf_item_id: shelf_id.clone(),
                    delivery_count: count + 1,
                    duplicate: true,
                });
            }
        }

        let mut body = item.content.trim().to_string();
        if let Some(url) = item.url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if !body.contains(url) {
                body.push('\n');
                body.push_str(url);
            }
        }
        if let Some(note) = item
            .note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            body.push_str("\n备注：");
            body.push_str(note);
        }
        if body.trim().is_empty() {
            return Err(AppError::Validation("收集记录没有可投递的正文".into()));
        }
        let shelf_item = crate::shelf::add_text_in_conn(&tx, &body, "manual", Some(group_id))?;
        let now = now_iso();
        if existing.is_some() {
            tx.execute(
                "UPDATE capture_shelf_deliveries SET shelf_item_id = ?1, \
                 delivery_count = delivery_count + 1, updated_at = ?2 \
                 WHERE capture_id = ?3 AND group_id = ?4",
                params![shelf_item.id, now, capture_id, group_id],
            )?;
        } else {
            tx.execute(
                "INSERT INTO capture_shelf_deliveries \
                 (capture_id, group_id, shelf_item_id, created_at, updated_at, delivery_count) \
                 VALUES (?1, ?2, ?3, ?4, ?4, 1)",
                params![capture_id, group_id, shelf_item.id, now],
            )?;
        }
        let count = existing.map(|(_, n)| n + 1).unwrap_or(1);
        tx.commit()?;
        Ok(CaptureShelfDelivery {
            capture_id: capture_id.to_string(),
            group_id: group_id.to_string(),
            shelf_item_id: shelf_item.id,
            delivery_count: count,
            duplicate: false,
        })
    })
}

/// 批量投递到暂存分区：逐条复用 `deliver_to_shelf` 的幂等投递。
///
/// - 新建成 → `delivered`；同一条目 + 分区已投递过 → `duplicate`；
/// - 单条失败 → `failed` + `reason`，不整体失败，其余条目照常投递；
/// - 空列表 / 超过 `MAX_BATCH`（100）明确报错；
/// - 附件生命周期不变：仍留在原收集箱条目，不随投递迁移。
pub fn batch_deliver_to_shelf(
    db: &Db,
    ids: &[String],
    group_id: &str,
) -> AppResult<CaptureBatchDeliveryReport> {
    let group_id = group_id.trim().to_string();
    if group_id.is_empty() {
        return Err(AppError::Validation("目标分区不能为空".into()));
    }
    let unique = normalize_batch_ids(ids)?;
    let mut report = CaptureBatchDeliveryReport {
        requested: unique.len(),
        ..Default::default()
    };
    for id in &unique {
        match deliver_to_shelf(db, id, &group_id) {
            Ok(delivery) => {
                if delivery.duplicate {
                    report.duplicate += 1;
                    report.items.push(CaptureBatchDeliveryItem {
                        capture_id: id.clone(),
                        status: "duplicate".into(),
                        target_id: group_id.clone(),
                        reason: None,
                        shelf_item_id: Some(delivery.shelf_item_id),
                    });
                } else {
                    report.delivered += 1;
                    report.items.push(CaptureBatchDeliveryItem {
                        capture_id: id.clone(),
                        status: "delivered".into(),
                        target_id: group_id.clone(),
                        reason: None,
                        shelf_item_id: Some(delivery.shelf_item_id),
                    });
                }
            }
            Err(err) => {
                report.failed += 1;
                report.items.push(CaptureBatchDeliveryItem {
                    capture_id: id.clone(),
                    status: "failed".into(),
                    target_id: group_id.clone(),
                    reason: Some(err.to_string()),
                    shelf_item_id: None,
                });
            }
        }
    }
    Ok(report)
}
