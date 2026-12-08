use super::*;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelChapterMergeInput {
    pub target_chapter_id: String,
    pub source_chapter_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMergeChapter {
    pub id: String,
    pub title: String,
    pub volume_title: String,
    pub word_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMergeImpact {
    pub scenes: usize,
    pub outline_nodes: usize,
    pub review_issues: usize,
    pub historical_exports: usize,
    pub source_files: usize,
    pub entity_refs: usize,
    pub thread_links: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMergePreview {
    pub preview_hash: String,
    pub target: NovelChapterMergeChapter,
    pub source: NovelChapterMergeChapter,
    pub result_word_count: i64,
    pub impact: NovelChapterMergeImpact,
    pub separator: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMergeResult {
    pub target_chapter_id: String,
    pub source_chapter_id: String,
    pub merge_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMergeRecord {
    pub id: String,
    pub project_id: String,
    pub target_chapter_id: String,
    pub source_chapter_id: String,
    pub target_title: String,
    pub source_title: String,
    pub target_volume_title: String,
    pub source_volume_title: String,
    pub target_before_revision_id: String,
    pub source_before_revision_id: String,
    pub target_after_revision_id: String,
    pub separator: String,
    pub join_offset_scalar: i64,
    pub join_offset_utf16: i64,
    pub created_at: String,
}

pub(super) fn map_merge_record(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<NovelChapterMergeRecord> {
    Ok(NovelChapterMergeRecord {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        target_chapter_id: row.get("target_chapter_id")?,
        source_chapter_id: row.get("source_chapter_id")?,
        target_title: row.get("target_title")?,
        source_title: row.get("source_title")?,
        target_volume_title: row.get("target_volume_title")?,
        source_volume_title: row.get("source_volume_title")?,
        target_before_revision_id: row.get("target_before_revision_id")?,
        source_before_revision_id: row.get("source_before_revision_id")?,
        target_after_revision_id: row.get("target_after_revision_id")?,
        separator: row.get("separator")?,
        join_offset_scalar: row.get("join_offset_scalar")?,
        join_offset_utf16: row.get("join_offset_utf16")?,
        created_at: row.get("created_at")?,
    })
}
