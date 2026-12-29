//! 基于同一连接生成导入计划，CLI 确认时可在写事务中再次核对。
use super::*;

pub(super) fn build_import_plan_in_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
    request: NovelImportPreviewRequest,
) -> AppResult<CachedPlan> {
    let restore_epoch = source_restore_epoch(conn)?;
    let mode = request
        .mode
        .clone()
        .unwrap_or_else(|| "new_chapters".into());
    let whole_files = mode == chapter_files::MODE;
    if mode != "new_chapters" && !whole_files {
        return Err(AppError::Validation(
            "import_mode_unsupported: 不支持的章节导入方式".into(),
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
        if whole_files && selection.section_keys.is_some() {
            return Err(AppError::Validation(
                "按文件名建章时请直接选择文件，无需选择分节".into(),
            ));
        }
    }

    let target_volume_id = request
        .target_volume_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    let (mut records, chapters, provenance) = {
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
    if whole_files {
        records.sort_by_cached_key(|(_, record)| {
            (
                chapter_files::order(&record.file.file_name),
                record.file.relative_path.to_lowercase(),
            )
        });
    }

    let mut title_index: HashMap<String, Vec<ChapterRow>> = HashMap::new();
    for chapter in &chapters {
        if whole_files && chapter.volume_id != target_volume_id {
            continue;
        }
        title_index
            .entry(normalize_title(&chapter.title))
            .or_default()
            .push(chapter.clone());
    }
    let provenance_index: HashMap<(String, String), ProvenanceRow> = provenance
        .into_iter()
        .map(|(key, row)| (key, row))
        .collect();
    let stale_provenance = store::load_stale_provenance(conn, project_id)?;
    let content_matches = store::load_content_matches(conn, project_id)?;

    let mut cached_files = HashMap::new();
    let mut items = Vec::new();
    let mut plan_files = Vec::new();
    let mut claimed_chapters: HashSet<String> = HashSet::new();
    let mut claimed_titles: HashSet<String> = HashSet::new();
    let mut claimed_content: HashMap<String, String> = HashMap::new();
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
        let sections = if whole_files {
            let scalar_count = content.text.chars().count();
            vec![CachedSection {
                key: chapter_files::key(&file.root_id),
                title: matching::truncate_title(chapter_files::title(&file.file_name)),
                ordinal: 0,
                start_scalar: 0,
                end_scalar: scalar_count,
                content_hash: content.hash.clone(),
                char_count: scalar_count as i64,
            }]
        } else {
            parse_source(&content.text)?
                .sections
                .into_iter()
                .map(|section| CachedSection {
                    key: section.key,
                    title: section.title,
                    ordinal: section.ordinal,
                    start_scalar: section.start_scalar,
                    end_scalar: section.end_scalar,
                    content_hash: section.content_hash,
                    char_count: section.char_count as i64,
                })
                .collect()
        };
        let selected_keys: Option<HashSet<&str>> = selection
            .section_keys
            .as_ref()
            .map(|keys| keys.iter().map(String::as_str).collect());
        if let Some(keys) = &selected_keys {
            for key in keys {
                if !sections.iter().any(|section| section.key == *key) {
                    return Err(AppError::Validation(format!(
                        "section_not_found: {} 中不存在分节 {key}，请重新预览",
                        file.relative_path
                    )));
                }
            }
        }

        let root_label = file_root_label(conn, project_id, &file.root_id)?;
        let merged_sections =
            store::merged_source_sections(conn, project_id, &file.id, &file.relative_path)?;
        let whole_file_merged = merged_sections.iter().any(|key| chapter_files::is_key(key));
        let cached = CachedFile {
            file_id: file.id.clone(),
            relative_path: file.relative_path.clone(),
            file_name: file.file_name.clone(),
            source_label: root_label,
            content_hash: content.hash.clone(),
            encoding: content.encoding.clone(),
            sections,
        };

        for section in &cached.sections {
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
            // 相同相对路径可属于不同来源根；恢复后失效的文件身份只走同内容关联。
            let prov_key = (file.id.clone(), section.key.clone());
            let provenance = provenance_index.get(&prov_key);
            let stale =
                stale_provenance.get(&(file.relative_path.to_lowercase(), section.key.clone()));
            let mut matched = if whole_file_merged
                || (whole_files && !merged_sections.is_empty())
                || merged_sections.contains(&section.key)
            {
                matching::MatchResult {
                    action: "skip",
                    match_kind: "existing_diff",
                    chapter: None,
                    reason: Some("原分节已用于合章，保留现稿与历史来源".into()),
                    base_source: None,
                    base_local: None,
                }
            } else if let (None, Some(candidates)) = (provenance, stale) {
                let chapter = if candidates.len() == 1 {
                    chapters
                        .iter()
                        .find(|row| row.id == candidates[0].chapter_id)
                } else {
                    None
                };
                let same_content = chapter.is_some_and(|row| {
                    row.content_hash == section.content_hash && !claimed_chapters.contains(&row.id)
                });
                matching::MatchResult {
                    action: if same_content { "link" } else { "skip" },
                    match_kind: if same_content {
                        "existing_same"
                    } else {
                        "existing_diff"
                    },
                    chapter: chapter.cloned(),
                    reason: Some(if same_content {
                        "原来源身份已失效，唯一旧溯源与当前正文同内容，只重新关联".into()
                    } else {
                        "原来源身份已失效，旧溯源不唯一、内容不同或章节已被本批次占用，未自动匹配"
                            .into()
                    }),
                    base_source: None,
                    base_local: None,
                }
            } else {
                match_section(
                    section,
                    provenance,
                    &chapters,
                    &title_index,
                    &claimed_chapters,
                    &claimed_titles,
                )
            };
            let mut duplicate_title = None;
            if (matched.action == "create" || matched.match_kind == "duplicate_source_title")
                && section.char_count > 0
            {
                if let Some((chapter, origin)) = content_matches.get(&section.content_hash) {
                    matched.action = "skip";
                    matched.match_kind = "duplicate_content";
                    matched.reason = Some(format!(
                        "内容与章节「{}」的{origin}一致，保留现稿与原来源，跳过重复导入",
                        chapter.title
                    ));
                    matched.chapter = Some(chapter.clone());
                } else if let Some(title) = claimed_content.get(&section.content_hash) {
                    matched.action = "skip";
                    matched.match_kind = "duplicate_source_content";
                    matched.reason =
                        Some(format!("与本批次已选章节「{title}」内容一致，跳过重复导入"));
                    duplicate_title = Some(title.clone());
                }
            }
            if matched.action == "link" {
                if let Some(chapter) = matched.chapter.as_ref() {
                    if !source_sync_allowed(conn, project_id, &chapter.id)? {
                        matched.action = "skip";
                        matched.reason = Some("合章已暂停原文件同步，保留现稿".into());
                    } else if store::has_other_current_source(
                        conn,
                        project_id,
                        &chapter.id,
                        &file.id,
                        &section.key,
                    )? {
                        matched.action = "skip";
                        matched.reason =
                            Some("章节已绑定其他有效来源，不能用相同内容替换来源关联".into());
                    }
                }
            }
            let (action, match_kind, chapter, reason, base_source, base_local) = (
                matched.action.to_string(),
                matched.match_kind.to_string(),
                matched.chapter,
                matched.reason,
                matched.base_source,
                matched.base_local,
            );

            if match_kind != "duplicate_content" {
                if let Some(chapter) = chapter.as_ref() {
                    claimed_chapters.insert(chapter.id.clone());
                }
            }
            if action == "create" {
                claimed_titles.insert(normalize_title(&section.title));
            }
            if section.char_count > 0 && matches!(action.as_str(), "create" | "update" | "link") {
                claimed_content
                    .entry(section.content_hash.clone())
                    .or_insert_with(|| section.title.clone());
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
                chapter_title: chapter
                    .as_ref()
                    .map(|row| row.title.clone())
                    .or(duplicate_title),
                source_hash: section.content_hash.clone(),
                local_hash: chapter.as_ref().map(|row| row.content_hash.clone()),
                base_source_hash: base_source,
                base_local_hash: base_local,
                char_count: section.char_count,
                reason,
            });
        }

        plan_files.push(NovelImportPlanFile {
            file_id: file.id.clone(),
            relative_path: file.relative_path.clone(),
            file_name: file.file_name.clone(),
            content_hash: content.hash.clone(),
            encoding: content.encoding.clone(),
            section_count: cached.sections.len() as i64,
        });
        cached_files.insert(file.id.clone(), cached);
    }

    matching::prioritize_source_updates(&mut items);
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
        restore_epoch.as_deref(),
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
        restore_epoch,
        expires_at: Instant::now() + PLAN_TTL,
        request,
        plan,
        files: cached_files,
    })
}
