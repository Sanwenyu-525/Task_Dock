//! 外部资料接入 DTO（camelCase，与前端 `bridge.ts` 既有调用约定一致）。

use serde::{Deserialize, Serialize};

pub const MAX_SOURCE_FILE_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_SOURCE_FILES: usize = 50_000;
pub const MAX_WALK_ENTRIES: usize = 100_000;
pub const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_SOURCE_SECTIONS: usize = 5_000;
pub const MAX_IMPORT_FILES: usize = 200;
pub const MAX_IMPORT_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_IMPORT_SECTIONS: usize = 20_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceLimits {
    pub max_file_bytes: u64,
    pub max_files: usize,
    pub max_sections: usize,
    pub max_import_files: usize,
    pub max_import_total_bytes: u64,
    pub max_import_sections: usize,
    pub max_depth: i64,
}

impl Default for NovelSourceLimits {
    fn default() -> Self {
        Self {
            max_file_bytes: MAX_SOURCE_FILE_BYTES,
            max_files: MAX_SOURCE_FILES,
            max_sections: MAX_SOURCE_SECTIONS,
            max_import_files: MAX_IMPORT_FILES,
            max_import_total_bytes: MAX_IMPORT_TOTAL_BYTES,
            max_import_sections: MAX_IMPORT_SECTIONS,
            max_depth: 32,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceRoot {
    pub id: String,
    pub project_id: String,
    pub folder_path: String,
    pub source_kind: String,
    pub role: String,
    pub enabled: bool,
    pub recursive: bool,
    pub max_depth: i64,
    pub include_hidden: bool,
    pub include_extensions: Vec<String>,
    pub exclude_patterns: Vec<String>,
    pub status: String,
    pub last_scan_at: Option<String>,
    pub last_scan_id: Option<String>,
    pub file_count: i64,
    pub ready_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceRootList {
    pub items: Vec<NovelSourceRoot>,
    pub total: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceRootDraft {
    pub root_id: Option<String>,
    pub folder_path: String,
    pub role: Option<String>,
    pub enabled: Option<bool>,
    pub recursive: Option<bool>,
    pub max_depth: Option<i64>,
    pub include_hidden: Option<bool>,
    pub include_extensions: Option<Vec<String>>,
    pub exclude_patterns: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceScanRun {
    pub id: String,
    pub project_id: String,
    pub root_id: String,
    pub mode: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub files_seen: i64,
    pub files_parsed: i64,
    pub files_skipped: i64,
    pub files_failed: i64,
    pub files_new: i64,
    pub files_changed: i64,
    pub files_unchanged: i64,
    pub files_missing: i64,
    pub files_duplicate: i64,
    pub bytes_read: i64,
    pub budget_exceeded: bool,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceScanStart {
    pub scan: NovelSourceScanRun,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceScanList {
    pub items: Vec<NovelSourceScanRun>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceFile {
    pub id: String,
    pub project_id: String,
    pub root_id: String,
    pub relative_path: String,
    pub file_name: String,
    pub ext: String,
    pub size_bytes: i64,
    pub modified_ms: Option<i64>,
    pub content_hash: Option<String>,
    pub parse_status: String,
    pub section_count: i64,
    pub imported_chapter_count: i64,
    pub last_scan_id: Option<String>,
    pub last_seen_at: String,
    pub error_code: Option<String>,
    /// 生效资料类型：manual_kind 优先，否则候选类型，再否则 unknown。
    pub material_kind: String,
    /// manual | auto | unknown
    pub material_source: String,
    /// 本地结构规则的候选类型：chapter/setting/outline/other/unknown。
    pub candidate_kind: String,
    pub candidate_reason: String,
    /// 用户手动改判类型；None 表示沿用候选。
    pub manual_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceFileList {
    pub items: Vec<NovelSourceFile>,
    pub total: i64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceSection {
    pub key: String,
    pub title: String,
    pub level: i64,
    pub ordinal: i64,
    pub start_scalar: i64,
    pub end_scalar: i64,
    pub start_utf16: i64,
    pub end_utf16: i64,
    pub start_line: i64,
    pub end_line: i64,
    pub char_count: i64,
    pub content_hash: String,
    pub excerpt: String,
    pub confidence: f64,
    pub material_kind: String,
    pub material_source: String,
    pub candidate_kind: String,
    pub candidate_reason: String,
    pub manual_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceSectionKindResult {
    pub file_id: String,
    pub section_key: String,
    pub manual_kind: Option<String>,
    pub material_kind: String,
    pub material_source: String,
}

/// 未手工改判分节时，按「分节手动类型 > 文件手动类型 > 分节候选」推导出的正文候选节。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceDefaultSections {
    pub file_id: String,
    pub keys: Vec<String>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceFilePreview {
    pub file: NovelSourceFile,
    pub encoding: String,
    pub has_bom: bool,
    pub char_count: i64,
    pub line_count: i64,
    pub split_method: String,
    pub sections: Vec<NovelSourceSection>,
    pub text_preview: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportSelection {
    pub file_id: String,
    /// 为空 = 该文件全部分节；非空时只导入列出的 sectionKey。
    pub section_keys: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportPreviewRequest {
    pub selections: Vec<NovelImportSelection>,
    pub target_volume_id: Option<String>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportPlanFile {
    pub file_id: String,
    pub relative_path: String,
    pub file_name: String,
    pub content_hash: String,
    pub encoding: String,
    pub section_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportPlanItem {
    pub key: String,
    pub file_id: String,
    pub relative_path: String,
    pub section_key: String,
    pub title: String,
    pub ordinal: i64,
    /// create | update | link | skip | conflict
    pub action: String,
    /// new | existing_same | existing_diff | unchanged | both_changed | missing | invalid
    /// duplicate_title | duplicate_source_title | duplicate_content | duplicate_source_content
    pub match_kind: String,
    pub chapter_id: Option<String>,
    pub chapter_title: Option<String>,
    pub source_hash: String,
    pub local_hash: Option<String>,
    pub base_source_hash: Option<String>,
    pub base_local_hash: Option<String>,
    pub char_count: i64,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportPlanSummary {
    pub total: i64,
    pub create: i64,
    pub update: i64,
    pub link: i64,
    pub skip: i64,
    pub conflict: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportPlan {
    pub plan_id: String,
    pub plan_hash: String,
    pub project_id: String,
    pub mode: String,
    pub target_volume_id: Option<String>,
    pub created_at: String,
    pub expires_at: String,
    pub files: Vec<NovelImportPlanFile>,
    pub items: Vec<NovelImportPlanItem>,
    pub summary: NovelImportPlanSummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportAppliedChapter {
    pub chapter_id: String,
    pub title: String,
    pub action: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportResult {
    pub plan_id: String,
    pub applied_at: String,
    pub created: i64,
    pub updated: i64,
    pub linked: i64,
    pub skipped: i64,
    pub conflicts: i64,
    pub chapters: Vec<NovelImportAppliedChapter>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportConflict {
    pub id: String,
    pub project_id: String,
    pub chapter_id: Option<String>,
    pub chapter_title: Option<String>,
    pub provenance_id: Option<String>,
    pub relative_path: Option<String>,
    pub section_key: Option<String>,
    pub kind: String,
    pub status: String,
    pub resolution: Option<String>,
    pub source_hash: Option<String>,
    pub local_hash: Option<String>,
    pub base_source_hash: Option<String>,
    pub base_local_hash: Option<String>,
    pub detail: String,
    pub detected_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportConflictList {
    pub items: Vec<NovelImportConflict>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportConflictResolveResult {
    pub conflict: NovelImportConflict,
    pub chapter_id: Option<String>,
    pub action: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceAutoScanState {
    pub active: bool,
    pub project_id: Option<String>,
    pub root_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelSourceScanChangedEvent {
    pub project_id: String,
    pub root_id: String,
    pub scan_id: String,
    pub trigger: String,
    pub phase: String,
}
