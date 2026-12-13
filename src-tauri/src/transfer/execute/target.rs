//! 发送执行：target 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn target_dir_of(target: &TransferTarget) -> AppResult<PathBuf> {
    if target.module != "files" {
        return Err(AppError::Validation(format!(
            "目标模块 {} 尚未接入发送能力",
            target.module
        )));
    }
    let raw = target.target_ref.trim();
    if raw.is_empty() {
        return Err(AppError::Validation(
            "没有选择目标目录，请先在工作篮中选择一个文件夹".into(),
        ));
    }
    fw::validate_abs_path(raw)
}

pub fn validate_target(target: &TransferTarget) -> TargetValidation {
    match target_dir_of(target).and_then(|dir| fw::validate_dir(&dir)) {
        Ok(dir) => TargetValidation {
            valid: true,
            message: String::new(),
            display_name: dir.to_string_lossy().to_string(),
        },
        Err(e) => TargetValidation {
            valid: false,
            message: e.to_string(),
            display_name: String::new(),
        },
    }
}

pub fn preview(
    db: &Db,
    root: &Path,
    ids: &[String],
    target: &TransferTarget,
    options: &TransferOptions,
) -> AppResult<TransferPreview> {
    if ids.is_empty() {
        return Err(AppError::Validation("请先选择要发送的内容".into()));
    }
    if ids.len() > MAX_ADD_BATCH {
        return Err(AppError::Validation(format!("单批最多 {MAX_ADD_BATCH} 条")));
    }
    options.validate()?;
    let validation = validate_target(target);
    db.with_conn(|conn| {
        let items = store::load_items_in_conn(conn, ids)?;
        if items.len() != ids.len() {
            return Err(AppError::Validation(
                "部分条目已不存在，请刷新工作篮后重试".into(),
            ));
        }
        let plan = match target_dir_of(target).ok() {
            Some(dir) if validation.valid => build_plan(conn, root, &items, &dir, options)?,
            _ => Plan {
                unsupported: items
                    .iter()
                    .map(|item| PreviewUnsupported {
                        item_id: item.id.clone(),
                        title: item.title.clone(),
                        reason: validation.message.clone(),
                    })
                    .collect(),
                counts: PreviewCounts {
                    unsupported: items.len(),
                    ..Default::default()
                },
                ..Plan::empty()
            },
        };
        let planned_files = plan.written.len() + plan.copies.len() + plan.moves.len();
        Ok(TransferPreview {
            preview_key: crate::transfer::review::key(&plan.revisions, target, options)?,
            review_items: crate::transfer::review::required(conn, &items)?,
            target_module: target.module.clone(),
            target_ref: target.target_ref.clone(),
            target_valid: validation.valid,
            target_message: validation.message.clone(),
            counts: plan.counts,
            planned_files,
            conflicts: plan.conflicts,
            unsupported: plan.unsupported,
            warnings: if plan.moves.is_empty() {
                Vec::new()
            } else {
                vec!["将移动源文件：原位置文件会消失，撤销只覆盖新建/复制的文件".into()]
            },
            move_removes_sources: plan.moves.len(),
            estimated_bytes: plan.estimated_bytes,
        })
    })
}

pub(crate) fn clipboard_root(app: &AppHandle) -> PathBuf {
    app.try_state::<Arc<clipboard::ClipboardRuntime>>()
        .map(|state| state.inner().root.clone())
        .unwrap_or_else(|| PathBuf::from("."))
}
