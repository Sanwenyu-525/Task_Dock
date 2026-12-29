use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SearchScope {
    All,
    Manuscript,
    Materials,
    External,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum ManuscriptFilter {
    Volume {
        #[serde(rename = "volumeId")]
        volume_id: String,
    },
    Unfiled,
    Chapter {
        #[serde(rename = "chapterId")]
        chapter_id: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub quote: String,
    pub match_text: String,
    /// Unicode scalar indices into the current source, never UTF-16 offsets.
    pub start_scalar: usize,
    pub end_scalar: usize,
    pub content_hash: String,
    pub chapter_id: Option<String>,
    pub volume_id: Option<String>,
    pub volume_title: Option<String>,
    pub note_id: Option<String>,
    pub document_id: Option<String>,
    pub link_id: Option<String>,
    pub source_path: Option<String>,
    pub source_root_name: Option<String>,
    pub source_root_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub project_id: String,
    pub query: String,
    pub scope: SearchScope,
    pub hits: Vec<SearchHit>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
    pub truncated: bool,
    pub indexed_documents: usize,
    pub warning: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SearchIndexState {
    NotBuilt,
    Current,
    Stale,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexStatus {
    pub project_id: String,
    pub state: SearchIndexState,
    pub indexed_documents: usize,
    pub current_documents: usize,
    pub up_to_date_documents: usize,
    pub stale_documents: usize,
    pub missing_documents: usize,
    pub removed_documents: usize,
    pub pending_documents: usize,
    pub indexed_chapters: usize,
    pub indexed_notes: usize,
    pub indexed_knowledge_documents: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexRebuildPage {
    pub project_id: String,
    pub processed_documents: usize,
    pub total_documents: usize,
    pub done: bool,
    pub next_cursor: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RebuildCursor {
    pub fingerprint: String,
    pub after: Option<String>,
    pub processed: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchDocument {
    pub project_id: String,
    pub kind: String,
    pub id: String,
    pub title: String,
    pub content: String,
    pub content_hash: String,
    pub volume_id: Option<String>,
    pub source_path: Option<String>,
    pub source_root_name: Option<String>,
    pub source_root_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Cursor {
    pub fingerprint: String,
    pub key: String,
    pub offset: usize,
}
