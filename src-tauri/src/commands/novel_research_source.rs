//! 只校验本书原关联与当时笔记版本；作者说明独立于正文，不要求自动写入正文。
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

const MAX_SOURCE_EXCERPTS: usize = 30;
const MAX_SOURCE_CHARS: usize = 20_000;
const MAX_APPLIED_CHARS: usize = 4_000;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResearchSourceDraft {
    pub link_id: String,
    pub note_id: String,
    pub note_revision: i64,
    #[serde(default)]
    pub source_excerpts: Vec<String>,
    pub applied_text: String,
}

pub(crate) fn normalize_newlines(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

pub(crate) fn validate_id(value: &str) -> AppResult<()> {
    if value.trim().is_empty()
        || value.trim() != value
        || value.len() > 128
        || value.chars().any(char::is_control)
    {
        return Err(AppError::Validation("调研记录标识非法".into()));
    }
    Ok(())
}

pub(crate) fn normalize_source(mut source: ResearchSourceDraft) -> AppResult<ResearchSourceDraft> {
    validate_id(&source.link_id)?;
    validate_id(&source.note_id)?;
    if source.note_revision < 1 || source.source_excerpts.len() > MAX_SOURCE_EXCERPTS {
        return Err(AppError::Validation(
            "来源笔记版本非法或原文选区超过 30 段".into(),
        ));
    }
    source.applied_text = normalize_newlines(&source.applied_text);
    if source.applied_text.trim().is_empty()
        || source.applied_text.contains('\0')
        || source.applied_text.chars().count() > MAX_APPLIED_CHARS
    {
        return Err(AppError::Validation("作者说明为空或超过 4000 字符".into()));
    }
    let mut total = 0;
    for excerpt in &mut source.source_excerpts {
        *excerpt = normalize_newlines(excerpt);
        total += excerpt.chars().count();
        if excerpt.trim().is_empty() || excerpt.contains('\0') {
            return Err(AppError::Validation(
                "来源原文选区不能为空或含空字符".into(),
            ));
        }
    }
    if total > MAX_SOURCE_CHARS {
        return Err(AppError::Validation(
            "来源原文选区合计最多 20000 字符".into(),
        ));
    }
    Ok(source)
}

pub(crate) fn read_source_title(
    conn: &Connection,
    project_id: &str,
    source: &ResearchSourceDraft,
) -> AppResult<String> {
    let (title, content, revision): (String, String, i64) = conn
        .query_row(
            "SELECT n.title,n.content,n.revision FROM workspace_resource_links l
         JOIN notes n ON n.id=l.target
         WHERE l.id=?1 AND l.project_id=?2 AND l.kind='note' AND n.id=?3",
            params![source.link_id, project_id, source.note_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::Conflict("来源已解除本书关联或笔记已删除，请重新选择".into()))?;
    if revision != source.note_revision {
        return Err(AppError::Conflict(
            "来源笔记已更新，请重新读取并核对".into(),
        ));
    }
    let content = normalize_newlines(&content);
    if source
        .source_excerpts
        .iter()
        .any(|part| !content.contains(part))
    {
        return Err(AppError::Conflict(
            "原文选区与当前笔记不一致，请重新选择".into(),
        ));
    }
    Ok(title)
}
