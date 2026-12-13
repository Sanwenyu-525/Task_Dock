//! 发送执行：plan 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn build_plan(
    conn: &Connection,
    root: &Path,
    items: &[TransferItem],
    target_dir: &Path,
    options: &TransferOptions,
) -> AppResult<Plan> {
    let mut plan = Plan::empty();
    plan.revisions = items.iter().map(Into::into).collect();
    let mut names = NameBook::new();
    let conflict = fw::parse_conflict(&options.conflict)?;
    let merge_text = options.text_mode == "merge";
    let text_ext = if options.text_format == "md" {
        "md"
    } else {
        "txt"
    };
    let mut merge_parts: Vec<(Vec<String>, String)> = Vec::new();
    let mut seen_sources: std::collections::HashSet<String> = Default::default();

    for item in items {
        count_type(&mut plan.counts, &item.item_type);
        if !item.available {
            plan.unsupported.push(PreviewUnsupported {
                item_id: item.id.clone(),
                title: item.title.clone(),
                reason: format!(
                    "来源已失效（{}）",
                    if item.unavailable_reason.is_empty() {
                        "TRANSFER_SOURCE_MISSING"
                    } else {
                        item.unavailable_reason.as_str()
                    }
                ),
            });
            continue;
        }
        match item.item_type.as_str() {
            "text" | "richtext" => {
                let text = store::resolve_text(conn, item)?;
                if text.trim().is_empty() {
                    plan.unsupported.push(PreviewUnsupported {
                        item_id: item.id.clone(),
                        title: item.title.clone(),
                        reason: "正文为空".into(),
                    });
                    continue;
                }
                if merge_text {
                    merge_parts.push((vec![item.id.clone()], text));
                } else {
                    let base = format!("{}.{}", clean_stem(&item.title, "工作篮文本"), text_ext);
                    if let Some(note) = conflict_note(conflict, target_dir, &base) {
                        if plan.conflicts.len() < MAX_PREVIEW_CONFLICTS {
                            plan.conflicts.push(PreviewConflict {
                                name: base.clone(),
                                resolution: note.to_string(),
                            });
                        }
                    }
                    match names.claim(target_dir, &base, conflict)? {
                        Some(name) => {
                            plan.estimated_bytes += text.len() as i64;
                            plan.written.push(PlannedWrite {
                                item_ids: vec![item.id.clone()],
                                label: item.title.clone(),
                                name,
                                source: PlannedSource::Text(text),
                            });
                        }
                        None => plan.skipped.push(PlannedSkip {
                            item_ids: vec![item.id.clone()],
                            label: item.title.clone(),
                            name: base,
                            reason: "同名文件已存在，按跳过策略未写入".into(),
                        }),
                    }
                }
            }
            "url" => {
                let url = if item.content.trim().is_empty() {
                    item.payload
                        .get("url")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default()
                        .to_string()
                } else {
                    item.content.clone()
                };
                let url = url.trim().to_string();
                if url.is_empty() {
                    plan.unsupported.push(PreviewUnsupported {
                        item_id: item.id.clone(),
                        title: item.title.clone(),
                        reason: "链接为空".into(),
                    });
                    continue;
                }
                let (base, body) = if options.url_mode == "markdown" {
                    (
                        format!("{}.md", clean_stem(&item.title, "工作篮链接")),
                        format!("[{}]({})\n", item.title, url),
                    )
                } else {
                    (
                        format!("{}.url", clean_stem(&item.title, "工作篮链接")),
                        format!("[InternetShortcut]\r\nURL={url}\r\n"),
                    )
                };
                if let Some(note) = conflict_note(conflict, target_dir, &base) {
                    if plan.conflicts.len() < MAX_PREVIEW_CONFLICTS {
                        plan.conflicts.push(PreviewConflict {
                            name: base.clone(),
                            resolution: note.to_string(),
                        });
                    }
                }
                match names.claim(target_dir, &base, conflict)? {
                    Some(name) => {
                        plan.estimated_bytes += body.len() as i64;
                        plan.written.push(PlannedWrite {
                            item_ids: vec![item.id.clone()],
                            label: item.title.clone(),
                            name,
                            source: PlannedSource::Text(body),
                        });
                    }
                    None => plan.skipped.push(PlannedSkip {
                        item_ids: vec![item.id.clone()],
                        label: item.title.clone(),
                        name: base,
                        reason: "同名文件已存在，按跳过策略未写入".into(),
                    }),
                }
            }
            "image" => {
                let cid = item
                    .payload
                    .get("clipboardItemId")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                match clipboard::store::image_abs_path_by_conn(conn, root, cid) {
                    Some(path) if path.is_file() => {
                        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                        let base = format!("工作篮图片-{}.png", short_id(&item.id));
                        if let Some(note) = conflict_note(conflict, target_dir, &base) {
                            if plan.conflicts.len() < MAX_PREVIEW_CONFLICTS {
                                plan.conflicts.push(PreviewConflict {
                                    name: base.clone(),
                                    resolution: note.to_string(),
                                });
                            }
                        }
                        match names.claim(target_dir, &base, conflict)? {
                            Some(name) => {
                                plan.estimated_bytes += size as i64;
                                plan.written.push(PlannedWrite {
                                    item_ids: vec![item.id.clone()],
                                    label: item.title.clone(),
                                    name,
                                    source: PlannedSource::CopyFrom(
                                        path.to_string_lossy().to_string(),
                                    ),
                                });
                            }
                            None => plan.skipped.push(PlannedSkip {
                                item_ids: vec![item.id.clone()],
                                label: item.title.clone(),
                                name: base,
                                reason: "同名文件已存在，按跳过策略未写入".into(),
                            }),
                        }
                    }
                    _ => plan.unsupported.push(PreviewUnsupported {
                        item_id: item.id.clone(),
                        title: item.title.clone(),
                        reason: "剪贴板图片缓存已失效".into(),
                    }),
                }
            }
            "file" | "directory" => {
                let path = item
                    .payload
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                if !Path::new(&path).exists() {
                    plan.unsupported.push(PreviewUnsupported {
                        item_id: item.id.clone(),
                        title: item.title.clone(),
                        reason: "文件或目录已不存在".into(),
                    });
                    continue;
                }
                // 同一批次里重复选择同一个源路径：只执行一次，避免第二次必然冲突。
                if !seen_sources.insert(path.to_ascii_lowercase()) {
                    continue;
                }
                let size = std::fs::metadata(&path)
                    .map(|m| if m.is_dir() { 0 } else { m.len() })
                    .unwrap_or(0);
                plan.estimated_bytes += size as i64;
                let entry = PlannedPath {
                    item_id: item.id.clone(),
                    label: item.title.clone(),
                    path,
                    is_dir: item.item_type == "directory",
                    size,
                };
                if options.file_operation == "move" {
                    plan.moves.push(entry);
                } else {
                    plan.copies.push(entry);
                }
            }
            "clipboard" => {
                let cid = item
                    .payload
                    .get("clipboardItemId")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let clip = match clipboard::store::get_item_by_conn(conn, cid) {
                    Ok(clip) => clip,
                    Err(_) => {
                        plan.unsupported.push(PreviewUnsupported {
                            item_id: item.id.clone(),
                            title: item.title.clone(),
                            reason: "剪贴板条目已被清理".into(),
                        });
                        continue;
                    }
                };
                match clip.kind.as_str() {
                    "files" => {
                        for path in &clip.file_paths {
                            if !Path::new(path).exists() {
                                plan.unsupported.push(PreviewUnsupported {
                                    item_id: item.id.clone(),
                                    title: item.title.clone(),
                                    reason: format!("文件不存在: {path}"),
                                });
                                continue;
                            }
                            if !seen_sources.insert(path.to_ascii_lowercase()) {
                                continue;
                            }
                            let meta = std::fs::metadata(path).ok();
                            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                            plan.estimated_bytes += size as i64;
                            plan.copies.push(PlannedPath {
                                item_id: item.id.clone(),
                                label: item.title.clone(),
                                path: path.clone(),
                                is_dir: meta.map(|m| m.is_dir()).unwrap_or(false),
                                size,
                            });
                        }
                    }
                    "image" => match clipboard::store::image_abs_path_by_conn(conn, root, cid) {
                        Some(path) if path.is_file() => {
                            let base = format!("工作篮图片-{}.png", short_id(&item.id));
                            if let Some(note) = conflict_note(conflict, target_dir, &base) {
                                if plan.conflicts.len() < MAX_PREVIEW_CONFLICTS {
                                    plan.conflicts.push(PreviewConflict {
                                        name: base.clone(),
                                        resolution: note.to_string(),
                                    });
                                }
                            }
                            match names.claim(target_dir, &base, conflict)? {
                                Some(name) => plan.written.push(PlannedWrite {
                                    item_ids: vec![item.id.clone()],
                                    label: item.title.clone(),
                                    name,
                                    source: PlannedSource::CopyFrom(
                                        path.to_string_lossy().to_string(),
                                    ),
                                }),
                                None => plan.skipped.push(PlannedSkip {
                                    item_ids: vec![item.id.clone()],
                                    label: item.title.clone(),
                                    name: base,
                                    reason: "同名文件已存在，按跳过策略未写入".into(),
                                }),
                            }
                        }
                        _ => plan.unsupported.push(PreviewUnsupported {
                            item_id: item.id.clone(),
                            title: item.title.clone(),
                            reason: "剪贴板图片缓存已失效".into(),
                        }),
                    },
                    _ => {
                        let body = if !clip.text.is_empty() {
                            clip.text.clone()
                        } else {
                            clip.html.clone()
                        };
                        if body.trim().is_empty() {
                            plan.unsupported.push(PreviewUnsupported {
                                item_id: item.id.clone(),
                                title: item.title.clone(),
                                reason: "剪贴板内容为空".into(),
                            });
                        } else {
                            let base =
                                format!("{}.{}", clean_stem(&item.title, "剪贴板内容"), text_ext);
                            if let Some(note) = conflict_note(conflict, target_dir, &base) {
                                if plan.conflicts.len() < MAX_PREVIEW_CONFLICTS {
                                    plan.conflicts.push(PreviewConflict {
                                        name: base.clone(),
                                        resolution: note.to_string(),
                                    });
                                }
                            }
                            match names.claim(target_dir, &base, conflict)? {
                                Some(name) => {
                                    plan.estimated_bytes += body.len() as i64;
                                    plan.written.push(PlannedWrite {
                                        item_ids: vec![item.id.clone()],
                                        label: item.title.clone(),
                                        name,
                                        source: PlannedSource::Text(body),
                                    });
                                }
                                None => plan.skipped.push(PlannedSkip {
                                    item_ids: vec![item.id.clone()],
                                    label: item.title.clone(),
                                    name: base,
                                    reason: "同名文件已存在，按跳过策略未写入".into(),
                                }),
                            }
                        }
                    }
                }
            }
            _ => {
                plan.unsupported.push(PreviewUnsupported {
                    item_id: item.id.clone(),
                    title: item.title.clone(),
                    reason: "该类型暂不支持发送到文件工作区".into(),
                });
            }
        }
    }

    if merge_text && !merge_parts.is_empty() {
        let ids: Vec<String> = merge_parts
            .iter()
            .flat_map(|(ids, _)| ids.clone())
            .collect();
        let body = merge_parts
            .into_iter()
            .map(|(_, text)| text)
            .collect::<Vec<_>>()
            .join("\n\n---\n\n");
        let base = merge_name(text_ext);
        if let Some(note) = conflict_note(conflict, target_dir, &base) {
            if plan.conflicts.len() < MAX_PREVIEW_CONFLICTS {
                plan.conflicts.push(PreviewConflict {
                    name: base.clone(),
                    resolution: note.to_string(),
                });
            }
        }
        match names.claim(target_dir, &base, conflict)? {
            Some(name) => {
                plan.estimated_bytes += body.len() as i64;
                plan.written.push(PlannedWrite {
                    item_ids: ids,
                    label: "合并文本".into(),
                    name,
                    source: PlannedSource::Text(body),
                });
            }
            None => plan.skipped.push(PlannedSkip {
                item_ids: ids,
                label: "合并文本".into(),
                name: base,
                reason: "同名文件已存在，按跳过策略未写入".into(),
            }),
        }
    }

    // 复制/移动的冲突预览：目标目录已有同名项时按策略提示。
    for copy in plan.copies.iter().chain(plan.moves.iter()) {
        let Some(name) = Path::new(&copy.path).file_name() else {
            continue;
        };
        let name = name.to_string_lossy().to_string();
        if target_dir.join(&name).exists()
            && plan.conflicts.len() < MAX_PREVIEW_CONFLICTS
            && !plan.conflicts.iter().any(|c| c.name == name)
        {
            let resolution = match conflict {
                fw::Conflict::Rename => "将自动重命名",
                fw::Conflict::Overwrite => "将覆盖同名项",
                fw::Conflict::Skip => "同名项已存在，默认跳过",
            };
            plan.conflicts.push(PreviewConflict {
                name,
                resolution: resolution.to_string(),
            });
        }
    }
    plan.counts.unsupported = plan.unsupported.len();
    Ok(plan)
}
