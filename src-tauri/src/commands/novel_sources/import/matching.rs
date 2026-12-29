use std::collections::{HashMap, HashSet};
use std::time::Duration;

use sha2::{Digest, Sha256};

use super::super::types::{NovelImportPlanFile, NovelImportPlanItem, NovelImportPlanSummary};
use super::{CachedFile, CachedSection, ChapterRow, ProvenanceRow};
pub(super) struct MatchResult {
    pub(super) action: &'static str,
    pub(super) match_kind: &'static str,
    pub(super) chapter: Option<ChapterRow>,
    pub(super) reason: Option<String>,
    pub(super) base_source: Option<String>,
    pub(super) base_local: Option<String>,
}

pub(super) fn match_section(
    section: &CachedSection,
    provenance: Option<&ProvenanceRow>,
    chapters: &[ChapterRow],
    title_index: &HashMap<String, Vec<ChapterRow>>,
    claimed_chapters: &HashSet<String>,
    claimed_titles: &HashSet<String>,
) -> MatchResult {
    if let Some(provenance) = provenance {
        let Some(chapter) = chapters.iter().find(|row| row.id == provenance.chapter_id) else {
            return MatchResult {
                action: "skip",
                match_kind: "missing",
                chapter: None,
                reason: Some("溯源章节已不存在，等待重新导入".into()),
                base_source: Some(provenance.base_source_hash.clone()),
                base_local: Some(provenance.base_chapter_hash.clone()),
            };
        };
        let source_changed = section.content_hash != provenance.base_source_hash;
        let local_changed = chapter.content_hash != provenance.base_chapter_hash;
        let base_source = Some(provenance.base_source_hash.clone());
        let base_local = Some(provenance.base_chapter_hash.clone());
        if !source_changed {
            return MatchResult {
                action: "skip",
                match_kind: "unchanged",
                chapter: Some(chapter.clone()),
                reason: Some(if local_changed {
                    "章节有本地修改，源未变，保留本地".into()
                } else {
                    "源与章节均未变化".into()
                }),
                base_source,
                base_local,
            };
        }
        if !local_changed && !claimed_chapters.contains(&chapter.id) {
            return MatchResult {
                action: "update",
                match_kind: "existing_same",
                chapter: Some(chapter.clone()),
                reason: None,
                base_source,
                base_local,
            };
        }
        if local_changed {
            return MatchResult {
                action: "conflict",
                match_kind: "both_changed",
                chapter: Some(chapter.clone()),
                reason: Some("源与章节都已被修改，需人工决定保留哪边".into()),
                base_source,
                base_local,
            };
        }
        return MatchResult {
            action: "skip",
            match_kind: "existing_same",
            chapter: Some(chapter.clone()),
            reason: Some("该章节已被同一批次的其他分节占用".into()),
            base_source,
            base_local,
        };
    }

    if let Some(rows) = title_index.get(&normalize_title(&section.title)) {
        if rows.len() > 1 {
            return MatchResult {
                action: "skip",
                match_kind: "duplicate_title",
                chapter: None,
                reason: Some("项目内存在多个同名章节，未自动匹配".into()),
                base_source: None,
                base_local: None,
            };
        }
        let chapter = &rows[0];
        if claimed_chapters.contains(&chapter.id) {
            return MatchResult {
                action: "skip",
                match_kind: "existing_same",
                chapter: Some(chapter.clone()),
                reason: Some("同名章节已被本批次其他分节匹配".into()),
                base_source: None,
                base_local: None,
            };
        }
        if chapter.content_hash == section.content_hash {
            return MatchResult {
                action: "link",
                match_kind: "existing_same",
                chapter: Some(chapter.clone()),
                reason: Some("同名且内容一致，只建立来源溯源".into()),
                base_source: None,
                base_local: None,
            };
        }
        return MatchResult {
            action: "skip",
            match_kind: "existing_diff",
            chapter: Some(chapter.clone()),
            reason: Some("同名章节内容不同，Phase 1 不自动覆盖".into()),
            base_source: None,
            base_local: None,
        };
    }

    if claimed_titles.contains(&normalize_title(&section.title)) {
        return MatchResult {
            action: "skip",
            match_kind: "duplicate_source_title",
            chapter: None,
            reason: Some("同一批导入中存在同名分节，已跳过重复项".into()),
            base_source: None,
            base_local: None,
        };
    }
    MatchResult {
        action: "create",
        match_kind: "new",
        chapter: None,
        reason: None,
        base_source: None,
        base_local: None,
    }
}

pub(super) fn prioritize_source_updates(items: &mut [NovelImportPlanItem]) {
    // 完整计划生成后再看更新项，防止先出现的副本抢先建出同文新章。
    let mut updates = HashMap::new();
    for item in items.iter().filter(|item| item.action == "update") {
        updates
            .entry(item.source_hash.clone())
            .or_insert_with(|| item.clone());
    }
    for item in items {
        if item.char_count == 0
            || (item.action != "create" && item.match_kind != "duplicate_source_content")
        {
            continue;
        }
        let Some(update) = updates.get(&item.source_hash) else {
            continue;
        };
        let title = update.chapter_title.as_ref().unwrap_or(&update.title);
        item.action = "skip".into();
        item.match_kind = "duplicate_content".into();
        item.chapter_id = update.chapter_id.clone();
        item.chapter_title = Some(title.clone());
        item.local_hash = update.local_hash.clone();
        item.reason = Some(format!(
            "与本批次原来源更新章节「{title}」的新正文一致，保留原来源并跳过重复导入"
        ));
    }
}

pub(super) fn summarize(items: &[NovelImportPlanItem]) -> NovelImportPlanSummary {
    let mut summary = NovelImportPlanSummary {
        total: items.len() as i64,
        create: 0,
        update: 0,
        link: 0,
        skip: 0,
        conflict: 0,
    };
    for item in items {
        match item.action.as_str() {
            "create" => summary.create += 1,
            "update" => summary.update += 1,
            "link" => summary.link += 1,
            "conflict" => summary.conflict += 1,
            _ => summary.skip += 1,
        }
    }
    summary
}

pub(super) fn plan_hash(
    project_id: &str,
    mode: &str,
    target_volume_id: Option<&str>,
    files: &[NovelImportPlanFile],
    items: &[NovelImportPlanItem],
    sources: &HashMap<String, CachedFile>,
    restore_epoch: Option<&str>,
) -> String {
    let source_labels: std::collections::BTreeMap<_, _> = sources
        .iter()
        .map(|(id, file)| (id, &file.source_label))
        .collect();
    let canonical = serde_json::json!({
        "projectId": project_id,
        "restoreEpoch": restore_epoch,
        "mode": mode,
        "targetVolumeId": target_volume_id,
        "files": files,
        "items": items,
        "sourceLabels": source_labels,
    });
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string().as_bytes());
    format!("{:x}", hasher.finalize())
}

pub(super) fn normalize_title(title: &str) -> String {
    title.trim().to_string()
}

pub(super) fn truncate_title(title: &str) -> String {
    let trimmed = title.trim();
    if trimmed.chars().count() <= 200 {
        trimmed.to_string()
    } else {
        trimmed.chars().take(200).collect()
    }
}

pub(super) fn created_at_add(duration: Duration) -> String {
    // DTO 只需要可读的过期提示；真实过期判定用 Instant，避免依赖本地时区解析。
    let now = chrono::Local::now() + chrono::Duration::from_std(duration).unwrap_or_default();
    now.to_rfc3339()
}
