//! 文件、文件夹、笔记与文本导入。

use super::*;

/// 导入单个文件。返回 (report, imported document id)。
///
/// 落盘顺序（P0-04）：先校验知识库身份/作用域 → 源路径安全检查 → 读文件 →
/// 建目录 → 临时文件落盘 → 校验 → 提交；任何失败都补偿删除本次新建的目录与临时文件。
pub fn import_file_impl(
    db: &Db,
    data_dir: &Path,
    kb_id: &str,
    raw_path: &str,
    mode: &str,
    title: Option<&str>,
) -> AppResult<(ImportReport, Option<String>)> {
    import_file(db, data_dir, kb_id, raw_path, mode, title, false)
}

/// 工作台选择单个文件时，允许按同库同内容恢复一条缺少原件的绑定。
pub fn import_selected_file(
    db: &Db,
    data_dir: &Path,
    kb_id: &str,
    raw_path: &str,
    mode: &str,
    title: Option<&str>,
) -> AppResult<(ImportReport, Option<String>)> {
    import_file(db, data_dir, kb_id, raw_path, mode, title, true)
}

fn import_file(
    db: &Db,
    data_dir: &Path,
    kb_id: &str,
    raw_path: &str,
    mode: &str,
    title: Option<&str>,
    allow_rebind: bool,
) -> AppResult<(ImportReport, Option<String>)> {
    let mode = normalize_mode(mode)?;

    // 1) 先校验知识库身份：非法/不存在的 KB 在创建任何目录或副本之前直接失败。
    validate_kb_id_lexical(kb_id)?;
    db.with_read(|conn| ensure_kb(conn, kb_id))?;

    // 2) 源路径安全检查：拒绝设备路径、相对路径、`..` 穿越与根外符号链接。
    let path = crate::file_workspace::validate_abs_path(raw_path)?;
    if path.is_symlink() {
        return Err(AppError::Validation("不支持导入符号链接指向的文件".into()));
    }

    let mut report = ImportReport::new();
    let display = path.to_string_lossy().to_string();

    let (content, mime) = match read_text_file(&path) {
        Ok(v) => v,
        Err(e) => {
            report.push(&display, "failed", &e.to_string());
            return Ok((report, None));
        }
    };
    let hash = content_hash(content.as_bytes());
    let file_name = path
        .file_name()
        .map(|v| v.to_string_lossy().to_string())
        .unwrap_or_else(|| display.clone());
    let title = match title.map(str::trim).filter(|v| !v.is_empty()) {
        Some(t) => check_text(t, "文档标题", 200)?,
        None => truncate_chars(&file_name, 200),
    };

    let mut managed_rel = None;
    if mode == "imported" {
        let root = knowledge_root(data_dir);
        let dir = root.join(kb_id);
        // 防御性词法包含校验：拼出的受管目录必须仍在受管根内。
        if !dir.starts_with(&root) {
            return Err(AppError::Validation("知识库受管目录越界".into()));
        }
        std::fs::create_dir_all(&dir).map_err(|e| {
            AppError::Validation(format!("创建知识库目录失败: {}（{e}）", dir.display()))
        })?;
        let name = managed_file_name(&path);
        let target = dir.join(&name);
        // 先写临时文件，校验大小一致后再提交为正式受管副本。
        let staging = dir.join(format!(".tmp-{name}"));
        let copy_result = (|| -> AppResult<()> {
            std::fs::copy(&path, &staging).map_err(|e| {
                AppError::Validation(format!(
                    "复制文件到知识库失败: {}（{e}）",
                    staging.display()
                ))
            })?;
            let staged_meta = std::fs::metadata(&staging)
                .map_err(|e| AppError::Validation(format!("校验临时副本失败: {e}")))?;
            let source_meta = std::fs::metadata(&path)
                .map_err(|e| AppError::Validation(format!("读取源文件失败: {e}")))?;
            if staged_meta.len() != source_meta.len() {
                return Err(AppError::Validation("临时副本校验不一致，已回滚".into()));
            }
            std::fs::rename(&staging, &target)
                .map_err(|e| AppError::Validation(format!("提交受管副本失败: {e}")))?;
            Ok(())
        })();
        if let Err(e) = copy_result {
            let _ = std::fs::remove_file(&staging);
            cleanup_managed_dir(data_dir, kb_id, None);
            return Err(e);
        }
        managed_rel = Some(format!("{kb_id}/{name}"));
    }

    // 两种模式都记录来源路径：引用模式指向原文件，导入模式保留来源以便追溯。
    let source_path = Some(display.clone());

    let result = db.with_transaction(|conn| {
        ensure_kb(conn, kb_id)?;
        let mut existing: Option<String> = conn
            .query_row(
                "SELECT id FROM knowledge_documents WHERE kb_id=?1 AND source_path=?2",
                params![kb_id, source_path],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(duplicate) = find_duplicate(conn, kb_id, &hash, existing.as_deref())? {
            let detached: bool = allow_rebind && existing.is_none() && conn.query_row(
                "SELECT source_kind='file' AND source_mode=?2 AND source_path IS NULL AND managed_rel_path IS NULL FROM knowledge_documents WHERE id=?1",
                params![duplicate,mode], |row| row.get(0),
            )?;
            if !detached {
                return Ok::<_, AppError>((None, true));
            }
            existing = Some(duplicate);
        }
        if existing.is_none() && count_docs(conn, kb_id)? >= MAX_DOCUMENTS_PER_KB {
            return Err(AppError::Validation(format!(
                "知识库文档数已达上限 {MAX_DOCUMENTS_PER_KB}"
            )));
        }
        let doc_id = existing
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let now = now_iso();
        upsert_and_index(
            conn,
            &doc_id,
            kb_id,
            &title,
            "file",
            mode,
            source_path.as_deref(),
            managed_rel.as_deref(),
            &mime,
            &content,
            &hash,
            &now,
            existing.as_deref(),
        )?;
        Ok((Some(doc_id), false))
    });

    match result {
        Ok((Some(doc_id), false)) => {
            report.push(&display, "imported", "");
            let doc = db.with_read(|conn| read_doc(conn, &doc_id))?;
            report.documents.push(doc);
            Ok((report, Some(doc_id)))
        }
        Ok((_, true)) => {
            report.push(&display, "duplicate", "库内已存在相同内容");
            // 重复时删除刚复制的副本与空目录，避免孤儿文件。
            cleanup_managed_dir(data_dir, kb_id, managed_rel.as_deref());
            Ok((report, None))
        }
        Ok(_) => Ok((report, None)),
        Err(AppError::Conflict(message)) => {
            cleanup_managed_dir(data_dir, kb_id, managed_rel.as_deref());
            report.push(&display, "skipped", &message);
            report
                .documents
                .push(existing_source_document(db, kb_id, "file", &display)?);
            Ok((report, None))
        }
        Err(e) => {
            cleanup_managed_dir(data_dir, kb_id, managed_rel.as_deref());
            report.push(&display, "failed", &e.to_string());
            Ok((report, None))
        }
    }
}

pub fn cleanup_managed(data_dir: &Path, rel: Option<&str>) {
    let Some(rel) = rel else { return };
    if let Some(path) = safe_managed_path(&knowledge_root(data_dir), rel) {
        let _ = std::fs::remove_file(path);
    }
}

/// 失败补偿：删除本次复制的受管副本；若 KB 目录为空则一并删除（保留既有其他文档）。
pub fn cleanup_managed_dir(data_dir: &Path, kb_id: &str, rel: Option<&str>) {
    cleanup_managed(data_dir, rel);
    let root = knowledge_root(data_dir);
    let dir = root.join(kb_id);
    // 仅删除空目录；目录内仍有其他受管副本时保留。
    let _ = std::fs::remove_dir(dir);
}

/// 递归收集受支持文本文件（有界；跳过隐藏项与符号链接）。
pub fn collect_files(dir: &Path, depth: usize, files: &mut Vec<PathBuf>, too_many: &mut bool) {
    if *too_many {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if *too_many {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            if depth >= MAX_FOLDER_DEPTH {
                continue;
            }
            collect_files(&path, depth + 1, files, too_many);
        } else if ft.is_file() {
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if supported_extension(&ext) {
                files.push(path);
                if files.len() >= MAX_FOLDER_FILES {
                    *too_many = true;
                    return;
                }
            }
        }
    }
}

/// 文件夹导入（递归、有界）。符号链接与隐藏项跳过。
pub fn import_folder_impl(
    db: &Db,
    data_dir: &Path,
    kb_id: &str,
    raw_path: &str,
    mode: &str,
) -> AppResult<ImportReport> {
    let mode = normalize_mode(mode)?;
    let root =
        crate::file_workspace::validate_dir(&crate::file_workspace::validate_abs_path(raw_path)?)?;
    let mut files: Vec<PathBuf> = Vec::new();
    let mut too_many = false;
    collect_files(&root, 0, &mut files, &mut too_many);

    let mut report = ImportReport::new();
    let mut total_bytes = 0usize;
    for path in files {
        let size = std::fs::metadata(&path)
            .map(|m| m.len() as usize)
            .unwrap_or(0);
        if total_bytes.saturating_add(size) > MAX_FOLDER_BYTES {
            report.push(
                &path.to_string_lossy(),
                "skipped",
                &format!(
                    "超过文件夹导入总量上限 {} MiB",
                    MAX_FOLDER_BYTES / 1024 / 1024
                ),
            );
            continue;
        }
        total_bytes = total_bytes.saturating_add(size);
        let (mut item_report, _) =
            import_file_impl(db, data_dir, kb_id, &path.to_string_lossy(), mode, None)?;
        report.imported += item_report.imported;
        report.skipped += item_report.skipped;
        report.duplicates += item_report.duplicates;
        report.failed += item_report.failed;
        report.documents.append(&mut item_report.documents);
        for item in item_report.items {
            if report.items.len() < MAX_REPORT_ITEMS {
                report.items.push(item);
            }
        }
    }
    if too_many {
        report.push(
            &root.to_string_lossy(),
            "skipped",
            &format!("文件数超过上限 {MAX_FOLDER_FILES}，只处理了前 {MAX_FOLDER_FILES} 个"),
        );
    }
    Ok(report)
}

pub fn import_note_impl(
    db: &Db,
    kb_id: &str,
    note_id: &str,
) -> AppResult<(ImportReport, Option<String>)> {
    let mut report = ImportReport::new();
    let (title, content) = db.with_read(|conn| read_note(conn, note_id))?;
    if content.trim().is_empty() {
        report.push(note_id, "skipped", "笔记正文为空");
        return Ok((report, None));
    }
    let hash = content_hash(content.as_bytes());
    let result = db.with_transaction(|conn| {
        ensure_kb(conn, kb_id)?;
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM knowledge_documents WHERE kb_id=?1 AND source_kind='note' AND source_path=?2",
                params![kb_id, note_id],
                |r| r.get(0),
            )
            .optional()?;
        if find_duplicate(conn, kb_id, &hash, existing.as_deref())?.is_some() {
            return Ok::<_, AppError>(None);
        }
        let id = existing.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let now = now_iso();
        let title = if title.trim().is_empty() {
            format!("笔记 {note_id}")
        } else {
            truncate_chars(title.trim(), 200)
        };
        upsert_and_index(
            conn,
            &id,
            kb_id,
            &title,
            "note",
            "reference",
            Some(note_id),
            None,
            "text/markdown",
            &content,
            &hash,
            &now,
            existing.as_deref(),
        )?;
        Ok(Some(id))
    });
    finish_record_import(db, kb_id, "note", note_id, result)
}

pub fn import_capture_impl(
    db: &Db,
    kb_id: &str,
    capture_id: &str,
) -> AppResult<(ImportReport, Option<String>)> {
    let mut report = ImportReport::new();
    let (kind, content) = db.with_read(|conn| read_capture(conn, capture_id))?;
    if content.trim().is_empty() {
        report.push(capture_id, "skipped", "收集箱条目正文为空");
        return Ok((report, None));
    }
    let hash = content_hash(content.as_bytes());
    let result = db.with_transaction(|conn| {
        ensure_kb(conn, kb_id)?;
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM knowledge_documents WHERE kb_id=?1 AND source_kind='capture' AND source_path=?2",
                params![kb_id, capture_id],
                |r| r.get(0),
            )
            .optional()?;
        if find_duplicate(conn, kb_id, &hash, existing.as_deref())?.is_some() {
            return Ok::<_, AppError>(None);
        }
        let id = existing.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let now = now_iso();
        let title = truncate_chars(&format!("收集箱 {kind}: {}", content.lines().next().unwrap_or("")), 200);
        upsert_and_index(
            conn,
            &id,
            kb_id,
            &title,
            "capture",
            "reference",
            Some(capture_id),
            None,
            "text/plain",
            &content,
            &hash,
            &now,
            existing.as_deref(),
        )?;
        Ok(Some(id))
    });
    finish_record_import(db, kb_id, "capture", capture_id, result)
}

/// 笔记与收集箱导入共用报告语义；文件的托管副本补偿保持在文件入口处理。
fn finish_record_import(
    db: &Db,
    kb_id: &str,
    source_kind: &str,
    source_id: &str,
    result: AppResult<Option<String>>,
) -> AppResult<(ImportReport, Option<String>)> {
    let mut report = ImportReport::new();
    match result {
        Ok(Some(id)) => {
            report.push(source_id, "imported", "");
            let doc = db.with_read(|conn| read_doc(conn, &id))?;
            report.documents.push(doc);
            Ok((report, Some(id)))
        }
        Ok(None) => {
            report.push(source_id, "duplicate", "库内已存在相同内容");
            Ok((report, None))
        }
        Err(AppError::Conflict(message)) => {
            report.push(source_id, "skipped", &message);
            report
                .documents
                .push(existing_source_document(db, kb_id, source_kind, source_id)?);
            Ok((report, None))
        }
        Err(error) => Err(error),
    }
}

pub fn create_text_impl(
    db: &Db,
    kb_id: &str,
    title: &str,
    content: &str,
) -> AppResult<(ImportReport, Option<String>)> {
    db.with_transaction(|conn| create_text_impl_in_conn(conn, kb_id, title, content))
}

/// 连接级写入（v82）：供文件导入在**带守卫的写事务**内复用。
///
/// 与 [`create_text_impl`] 语义一致，唯一区别是复用调用方提供的连接，
/// 从而让「知识写入」与「导入租约校验」落在同一个事务边界内：
/// 租约失效时整体回滚，不会留下「文档已写入但租约未完成」的重复导入窗口。
pub fn create_text_impl_in_conn(
    conn: &rusqlite::Connection,
    kb_id: &str,
    title: &str,
    content: &str,
) -> AppResult<(ImportReport, Option<String>)> {
    let (report, id) = create_or_match_text(conn, kb_id, title, content)?;
    let created = (report.imported > 0).then_some(id);
    Ok((report, created))
}

/// 返回创建或按同库正文哈希实际命中的文档 ID。调用方持有写事务。
pub(crate) fn create_or_match_text(
    conn: &Connection,
    kb_id: &str,
    title: &str,
    content: &str,
) -> AppResult<(ImportReport, String)> {
    let title = check_text(title, "文档标题", 200)?;
    let content = validate_text_content(content)?;
    let hash = content_hash(content.as_bytes());
    ensure_kb(conn, kb_id)?;
    let mut report = ImportReport::new();
    if let Some(id) = find_duplicate(conn, kb_id, &hash, None)? {
        report.push(&title, "duplicate", "库内已存在相同内容");
        return Ok((report, id));
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    upsert_and_index(
        conn,
        &id,
        kb_id,
        &title,
        "text",
        "imported",
        None,
        None,
        "text/markdown",
        content,
        &hash,
        &now,
        None,
    )?;
    report.push(&title, "imported", "");
    report.documents.push(read_doc(conn, &id)?);
    Ok((report, id))
}
