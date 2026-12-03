//! 存在性、预览与任务关联。

use super::*;

// ── 存在性检查 / 打开 / 预览 ────────────────────────────────

/// 批量刷新存在性：引用模式查原路径，托管模式查托管文件；link/text 恒 ok。
/// 元数据探测对失效网络路径可能阻塞数秒（异步命令内执行，不阻塞 UI）。
pub fn check_exists(db: &Db, root: &Path, ids: &[String]) -> AppResult<Vec<ShelfExistsReport>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let ph = placeholders(ids.len());
    let sql = format!(
        "SELECT id, kind, storage_mode, original_path, managed_path FROM shelf_items WHERE id IN ({ph})"
    );
    let mut reports = Vec::new();
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(ids.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })?;
        for r in rows {
            let (id, kind, mode, original, managed) = r?;
            let state = match kind.as_str() {
                KIND_LINK | KIND_TEXT => "ok",
                _ => {
                    let exists = match mode.as_str() {
                        MODE_MANAGED => managed
                            .as_deref()
                            .and_then(|rel| safe_managed_rel(rel).ok())
                            .map(|p| root.join(p).exists())
                            .unwrap_or(false),
                        _ => original
                            .as_deref()
                            .map(|p| std::path::Path::new(p).exists())
                            .unwrap_or(false),
                    };
                    if exists {
                        "ok"
                    } else {
                        "missing"
                    }
                }
            };
            conn.execute(
                "UPDATE shelf_items SET exists_state = ?1 WHERE id = ?2",
                params![state, &id],
            )?;
            reports.push(ShelfExistsReport {
                id,
                exists_state: state.into(),
            });
        }
        Ok(())
    })?;
    Ok(reports)
}

/// 解析条目对应的外部文件路径（打开/定位用）。
/// 返回 (条目, 文件路径)；link/text 无文件语义报错。
pub fn resolve_item_file(db: &Db, root: &Path, id: &str) -> AppResult<(ShelfItem, PathBuf)> {
    let item = get_item(db, id)?;
    match (item.kind.as_str(), item.storage_mode.as_str()) {
        (KIND_LINK, _) => Err(AppError::Validation("链接条目请在应用内打开".into())),
        (KIND_TEXT, _) => Err(AppError::Validation("文本条目请在应用内查看".into())),
        (KIND_FOLDER, MODE_REFERENCE) => {
            let raw = item
                .original_path
                .as_deref()
                .ok_or_else(|| AppError::Validation("条目缺少原路径".into()))?;
            let p = require_existing_path(raw)?;
            Ok((item, p))
        }
        (_, MODE_MANAGED) => {
            let rel = item
                .managed_path
                .as_deref()
                .ok_or_else(|| AppError::Validation("托管条目缺少文件路径".into()))?;
            let path = root.join(safe_managed_rel(rel)?);
            if !path.exists() {
                return Err(AppError::NotFound(
                    "托管文件已丢失（可能被外部删除）".into(),
                ));
            }
            Ok((item, path))
        }
        _ => {
            let raw = item
                .original_path
                .as_deref()
                .ok_or_else(|| AppError::Validation("条目缺少原路径".into()))?;
            let p = require_existing_path(raw)?;
            Ok((item, p))
        }
    }
}

/// 文本内容读取：text 条目读库内 content；文件条目按扩展名白名单读
/// 托管/原文件，超限截断。HTML 文件走同一通道，由前端净化后只读渲染。
pub fn read_text(db: &Db, root: &Path, id: &str) -> AppResult<(String, bool)> {
    let item = get_item(db, id)?;
    if item.kind == KIND_TEXT {
        return Ok((item.content.unwrap_or_default(), false));
    }
    let ext = item.file_ext.clone().unwrap_or_default();
    if !is_text_ext(&ext) {
        return Err(AppError::Validation("该文件类型不支持文本预览".into()));
    }
    let (_, path) = resolve_item_file(db, root, id)?;
    let meta = std::fs::metadata(&path)?;
    if meta.len() > MAX_TEXT_BYTES as u64 {
        let mut file = std::fs::File::open(&path)?;
        let mut buf = vec![0u8; MAX_TEXT_BYTES];
        file.read_exact(&mut buf)?;
        let s = String::from_utf8_lossy(&buf).to_string();
        return Ok((s, true));
    }
    let bytes = std::fs::read(&path)?;
    Ok((String::from_utf8_lossy(&bytes).to_string(), false))
}

/// 图片数据 URL：thumb=true 读缩略图（≤8MB 原图开销），full=true 读原图（≤40MB）。
/// 引用模式原文件可能已失效 → None，UI 显示失效态。
pub fn read_image_data_url(
    db: &Db,
    root: &Path,
    id: &str,
    full: bool,
) -> AppResult<Option<String>> {
    let item = get_item(db, id)?;
    if item.kind != KIND_IMAGE {
        return Err(AppError::Validation("该条目不是图片".into()));
    }
    let (rel, limit): (Option<String>, u64) = if full {
        (None, 40 * 1024 * 1024)
    } else {
        (Some(format!("thumbs/{}.png", item.id)), 8 * 1024 * 1024)
    };
    let path: PathBuf = if let Some(rel) = rel {
        root.join(rel)
    } else {
        match item.storage_mode.as_str() {
            MODE_MANAGED => root.join(safe_managed_rel(
                item.managed_path.as_deref().unwrap_or_default(),
            )?),
            _ => {
                let raw = item
                    .original_path
                    .as_deref()
                    .ok_or_else(|| AppError::Validation("条目缺少原路径".into()))?;
                let p = PathBuf::from(raw);
                if !p.exists() {
                    return Ok(None);
                }
                p
            }
        }
    };
    if !path.exists() {
        return Ok(None);
    }
    let meta = std::fs::metadata(&path)?;
    if meta.len() > limit {
        return Ok(None);
    }
    let bytes = std::fs::read(&path)?;
    let mime = match item.file_ext.as_deref() {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        _ => "application/octet-stream",
    };
    use base64::Engine as _;
    Ok(Some(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    )))
}

// ── 任务关联 ────────────────────────────────────────────────

pub fn task_links(db: &Db, item_id: &str) -> AppResult<Vec<ShelfTaskLink>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT l.task_id, l.item_id, COALESCE(t.title, ''), l.created_at \
             FROM shelf_task_links l LEFT JOIN tasks t ON t.id = l.task_id \
             WHERE l.item_id = ?1 ORDER BY l.created_at DESC",
        )?;
        let rows = stmt.query_map(params![item_id], |r| {
            Ok(ShelfTaskLink {
                task_id: r.get(0)?,
                item_id: r.get(1)?,
                task_title: r.get(2)?,
                created_at: r.get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

/// 关联任务：主键约束天然幂等，重复关联静默成功。
/// 任务必须存在（外键校验失败翻译为可读错误）。
pub fn link_task(db: &Db, item_id: &str, task_id: &str) -> AppResult<()> {
    let task_exists: i64 = db.with_read(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE id = ?1",
            params![task_id],
            |r| r.get(0),
        )
        .map_err(AppError::from)
    })?;
    if task_exists == 0 {
        return Err(AppError::NotFound(format!("任务不存在: {task_id}")));
    }
    get_item(db, item_id)?;
    let r = db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO shelf_task_links (task_id, item_id, created_at) \
             VALUES (?1, ?2, ?3)",
            params![task_id, item_id, now_iso()],
        )
        .map_err(AppError::from)
    })?;
    if r == 0 {
        tracing::debug!("任务关联已存在（幂等忽略）: item={item_id} task={task_id}");
    }
    Ok(())
}

pub fn unlink_task(db: &Db, item_id: &str, task_id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM shelf_task_links WHERE item_id = ?1 AND task_id = ?2",
            params![item_id, task_id],
        )?;
        Ok(())
    })
}

// ── 项目关联（v51）─────────────────────────────────────────

pub fn project_links(db: &Db, item_id: &str) -> AppResult<Vec<ShelfProjectLink>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT l.project_id, l.item_id, COALESCE(p.name, ''), l.created_at \
             FROM shelf_project_links l LEFT JOIN workspace_projects p ON p.id = l.project_id \
             WHERE l.item_id = ?1 ORDER BY l.created_at DESC",
        )?;
        let rows = stmt.query_map(params![item_id], |r| {
            Ok(ShelfProjectLink {
                project_id: r.get(0)?,
                item_id: r.get(1)?,
                project_name: r.get(2)?,
                created_at: r.get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

/// 关联项目：项目与条目都必须存在；重复关联幂等。
pub fn link_project(db: &Db, item_id: &str, project_id: &str) -> AppResult<()> {
    let exists: i64 = db.with_read(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| r.get(0),
        )
        .map_err(AppError::from)
    })?;
    if exists == 0 {
        return Err(AppError::NotFound(format!("项目不存在: {project_id}")));
    }
    get_item(db, item_id)?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT OR IGNORE INTO shelf_project_links (project_id, item_id, created_at) \
             VALUES (?1, ?2, ?3)",
            params![project_id, item_id, now_iso()],
        )?;
        Ok(())
    })
}

pub fn unlink_project(db: &Db, item_id: &str, project_id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM shelf_project_links WHERE item_id = ?1 AND project_id = ?2",
            params![item_id, project_id],
        )?;
        Ok(())
    })
}
