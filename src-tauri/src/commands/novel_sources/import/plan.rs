//! 基于同一连接生成导入计划，CLI 确认时可在写事务中再次核对。
use super::*;

pub(super) fn build_import_plan_in_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
    request: NovelImportPreviewRequest,
) -> AppResult<CachedPlan> {
    let mode = request
        .mode
        .clone()
        .unwrap_or_else(|| "new_chapters".into());
    if mode != "new_chapters" {
        return Err(AppError::Validation(
            "import_mode_unsupported: Phase 1 仅支持按来源分节新建/安全更新".into(),
        ));
    }
    if request.selections.is_empty() {
        return Err(AppError::Validation("请选择至少一个来源文件".into()));
    }
    if request.selections.len() > MAX_IMPORT_FILES {
        return Err(AppError::Validation(format!(
            "一次最多导入 {MAX_IMPORT_FILES} 个文件"
        )));
    }
    let mut seen_files = HashSet::new();
    for selection in &request.selections {
        if !seen_files.insert(selection.file_id.clone()) {
            return Err(AppError::Validation("同一文件不能重复选择".into()));
        }
    }

    let target_volume_id = request
        .target_volume_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    let (records, chapters, provenance) = {
        super::super::gate::ensure_project_readable(conn, project_id)?;
        if let Some(volume_id) = target_volume_id.as_deref() {
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM novel_volumes WHERE id = ?1 AND project_id = ?2",
                    params![volume_id, project_id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(AppError::NotFound("目标卷不存在或不属于当前项目".into()));
            }
        }
        let mut records = Vec::new();
        for selection in &request.selections {
            ensure_root_exists_for_file(conn, project_id, &selection.file_id)?;
            records.push((
                selection.clone(),
                read_file_record(conn, project_id, &selection.file_id)?,
            ));
        }
        let chapters = load_chapters(conn, project_id)?;
        let provenance = load_provenance(conn, project_id)?;
        (records, chapters, provenance)
    };

    let mut title_index: HashMap<String, Vec<ChapterRow>> = HashMap::new();
    for chapter in &chapters {
        title_index
            .entry(normalize_title(&chapter.title))
            .or_default()
            .push(chapter.clone());
    }
    let provenance_index: HashMap<(String, String), ProvenanceRow> = provenance
        .into_iter()
        .map(|(key, row)| (key, row))
        .collect();

    let mut cached_files = HashMap::new();
    let mut items = Vec::new();
    let mut plan_files = Vec::new();
    let mut claimed_chapters: HashSet<String> = HashSet::new();
    let mut claimed_titles: HashSet<String> = HashSet::new();
    let mut total_selected_sections = 0usize;

    let total_bytes: u64 = records
        .iter()
        .map(|(_, record)| record.file.size_bytes as u64)
        .sum();
    if total_bytes > MAX_IMPORT_TOTAL_BYTES {
        return Err(AppError::Validation(format!(
            "import_size_limit: 一次最多导入 {} MiB，请减少文件",
            MAX_IMPORT_TOTAL_BYTES / 1024 / 1024
        )));
    }

    for (selection, record) in records {
        let file = record.file.clone();
        if matches!(
            file.parse_status.as_str(),
            "missing" | "too_large" | "unreadable" | "unsupported"
        ) {
            return Err(AppError::Validation(format!(
                "source_file_unavailable: {} 的状态为 {}，请重新扫描或换一个文件",
                file.relative_path, file.parse_status
            )));
        }
        let content = read_file_content(&record.absolute_path, file.content_hash.as_deref())?;
        let parsed = parse_source(&content.text)?;
        let selected_keys: Option<HashSet<&str>> = selection
            .section_keys
            .as_ref()
            .map(|keys| keys.iter().map(String::as_str).collect());
        if let Some(keys) = &selected_keys {
            for key in keys {
                if !parsed.sections.iter().any(|section| section.key == *key) {
                    return Err(AppError::Validation(format!(
                        "section_not_found: {} 中不存在分节 {key}，请重新预览",
                        file.relative_path
                    )));
                }
            }
        }

        let root_label = file_root_label(conn, project_id, &file.root_id)?;
        let cached = CachedFile {
            file_id: file.id.clone(),
            relative_path: file.relative_path.clone(),
            file_name: file.file_name.clone(),
            source_label: root_label,
            content_hash: content.hash.clone(),
            encoding: content.encoding.clone(),
            sections: parsed
                .sections
                .iter()
                .map(|section| CachedSection {
                    key: section.key.clone(),
                    title: section.title.clone(),
                    ordinal: section.ordinal,
                    start_scalar: section.start_scalar,
                    end_scalar: section.end_scalar,
                    content_hash: section.content_hash.clone(),
                    char_count: section.char_count as i64,
                })
                .collect(),
        };

        for section in &parsed.sections {
            if selected_keys
                .as_ref()
                .map(|keys| !keys.contains(section.key.as_str()))
                .unwrap_or(false)
            {
                continue;
            }
            total_selected_sections += 1;
            if total_selected_sections > MAX_IMPORT_SECTIONS {
                return Err(AppError::Validation(format!(
                    "import_section_limit: 一次最多导入 {MAX_IMPORT_SECTIONS} 个分节，请减少文件"
                )));
            }
            let prov_key = (file.relative_path.to_lowercase(), section.key.clone());
            let provenance = provenance_index.get(&prov_key);
            let matched = match_section(
                section,
                provenance,
                &chapters,
                &title_index,
                &claimed_chapters,
                &claimed_titles,
            );
            let (action, match_kind, chapter, reason, base_source, base_local) = (
                matched.action.to_string(),
                matched.match_kind.to_string(),
                matched.chapter,
                matched.reason,
                matched.base_source,
                matched.base_local,
            );

            if let Some(chapter) = chapter.as_ref() {
                claimed_chapters.insert(chapter.id.clone());
            }
            if action == "create" {
                claimed_titles.insert(normalize_title(&section.title));
            }
            let key = format!("{}::{}", file.id, section.key);
            items.push(NovelImportPlanItem {
                key,
                file_id: file.id.clone(),
                relative_path: file.relative_path.clone(),
                section_key: section.key.clone(),
                title: section.title.clone(),
                ordinal: section.ordinal,
                action,
                match_kind,
                chapter_id: chapter.as_ref().map(|row| row.id.clone()),
                chapter_title: chapter.as_ref().map(|row| row.title.clone()),
                source_hash: section.content_hash.clone(),
                local_hash: chapter.as_ref().map(|row| row.content_hash.clone()),
                base_source_hash: base_source,
                base_local_hash: base_local,
                char_count: section.char_count as i64,
                reason,
            });
        }

        plan_files.push(NovelImportPlanFile {
            file_id: file.id.clone(),
            relative_path: file.relative_path.clone(),
            file_name: file.file_name.clone(),
            content_hash: content.hash.clone(),
            encoding: content.encoding.clone(),
            section_count: parsed.sections.len() as i64,
        });
        cached_files.insert(file.id.clone(), cached);
    }

    let summary = summarize(&items);
    let plan_id = uuid::Uuid::new_v4().to_string();
    let created_at = now_iso();
    let expires_at = created_at_add(PLAN_TTL);
    let plan_hash = plan_hash(
        project_id,
        &mode,
        target_volume_id.as_deref(),
        &plan_files,
        &items,
        &cached_files,
    );
    let plan = NovelImportPlan {
        plan_id: plan_id.clone(),
        plan_hash,
        project_id: project_id.to_string(),
        mode,
        target_volume_id,
        created_at,
        expires_at: expires_at.clone(),
        files: plan_files,
        items,
        summary,
    };

    Ok(CachedPlan {
        project_id: project_id.to_string(),
        expires_at: Instant::now() + PLAN_TTL,
        request,
        plan,
        files: cached_files,
        applied: None,
    })
}
