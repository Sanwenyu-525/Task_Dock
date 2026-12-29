//! Project-scoped search. External originals have a separate, guarded and bounded read path.
use crate::commands::project_workspace::content_sha256;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use std::sync::Mutex;
use std::time::{Duration, Instant};

mod evidence;
mod external;
mod index;
pub mod ipc;
mod source;
mod tokens;
mod types;
pub use types::{
    ManuscriptFilter, SearchDocument, SearchHit, SearchIndexRebuildPage, SearchIndexState,
    SearchIndexStatus, SearchPage, SearchScope,
};

#[cfg(test)]
mod tests;

const MAX_DOCUMENTS: usize = 20_000;
const MAX_SOURCE_BYTES: usize = 8 * 1024 * 1024;
const MAX_READ_BYTES: usize = 128 * 1024 * 1024;
const MAX_SEARCH_TIME: Duration = Duration::from_secs(20);
// A bounded admission gate, not an accumulating process-global source registry.
static INDEX_GATE: Mutex<()> = Mutex::new(());

fn validate_id(value: &str) -> AppResult<()> {
    if value.is_empty() || value.len() > 128 || value.chars().any(char::is_control) {
        return Err(AppError::Validation("全文搜索标识非法".into()));
    }
    Ok(())
}

fn budget(started: Instant, read_bytes: usize) -> AppResult<()> {
    if started.elapsed() > MAX_SEARCH_TIME || read_bytes > MAX_READ_BYTES {
        return Err(AppError::Unavailable(
            "全文搜索达到本次处理预算，请缩小搜索范围后重试".into(),
        ));
    }
    Ok(())
}

pub fn search_document_impl(
    db: &Db,
    project: &str,
    kind: &str,
    id: &str,
) -> AppResult<SearchDocument> {
    validate_id(project)?;
    validate_id(id)?;
    db.with_read(|conn| {
        let snapshot = conn.unchecked_transaction()?;
        source::read(&snapshot, project, kind, id)
    })
}

/// 显式返回本书正文与资料的索引状态；不创建索引，也不触发补齐。
pub fn index_status_impl(db: &Db, project: &str) -> AppResult<SearchIndexStatus> {
    validate_id(project)?;
    let _gate = INDEX_GATE
        .try_lock()
        .map_err(|_| AppError::Overloaded("另一项全文搜索正在处理，请稍后重试".into()))?;
    let sources = db.with_read(|conn| {
        let snapshot = conn.unchecked_transaction()?;
        source::list(&snapshot, project, SearchScope::All, None)
    })?;
    index::inspect(db, project, &sources)
}

/// 手动分批重建全文索引；每批以正文/资料清单指纹和游标续跑，完成后清理失效条目。
pub fn rebuild_index_impl(
    db: &Db,
    project: &str,
    cursor: Option<&str>,
    batch_size: Option<u32>,
) -> AppResult<SearchIndexRebuildPage> {
    validate_id(project)?;
    if db.path().is_none() {
        return Err(AppError::Unavailable(
            "当前数据库不支持重建全文索引".into(),
        ));
    }
    let cursor = cursor
        .map(|raw| {
            if raw.len() > 2048 {
                return Err(AppError::Validation("索引重建分页标记非法".into()));
            }
            serde_json::from_str::<types::RebuildCursor>(raw)
                .map_err(|_| AppError::Validation("索引重建分页标记非法".into()))
        })
        .transpose()?;
    let batch_size = batch_size.unwrap_or(8).clamp(1, 50) as usize;
    let _gate = INDEX_GATE
        .try_lock()
        .map_err(|_| AppError::Overloaded("另一项全文搜索正在处理，请稍后重试".into()))?;
    let started = Instant::now();
    let (mut index, identity) = index::open(db)?;
    let index_snapshot =
        index.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    index::bind_source(&index_snapshot, &identity)?;
    let page = db.with_read(|conn| {
        let snapshot = conn.unchecked_transaction()?;
        let sources = source::list(&snapshot, project, SearchScope::All, None)?;
        let manifest: Vec<_> = sources
            .iter()
            .map(|source| (&source.key, &source.stamp, source.bytes))
            .collect();
        let fingerprint =
            content_sha256(&serde_json::to_string(&(project, manifest))?);
        let start = match &cursor {
            None => 0,
            Some(cursor) => {
                if cursor.fingerprint != fingerprint {
                    return Err(AppError::Conflict(
                        "正文或资料已经变化，请重新开始重建索引".into(),
                    ));
                }
                let Some(after) = cursor.after.as_deref() else {
                    return Err(AppError::Validation(
                        "索引重建分页标记已失效，请重新开始重建索引".into(),
                    ));
                };
                let Some(position) = sources.iter().position(|source| source.key == after)
                else {
                    return Err(AppError::Validation(
                        "索引重建分页标记已失效，请重新开始重建索引".into(),
                    ));
                };
                if cursor.processed != position + 1 {
                    return Err(AppError::Validation(
                        "索引重建分页标记非法，请重新开始重建索引".into(),
                    ));
                }
                position + 1
            }
        };
        let mut processed = 0usize;
        let mut last_key = None;
        let mut read_bytes = 0usize;
        for source in sources.iter().skip(start) {
            if processed >= batch_size
                || processed > 0 && started.elapsed() > Duration::from_secs(1)
            {
                break;
            }
            if source.bytes > MAX_SOURCE_BYTES {
                return Err(AppError::Unavailable("全文资料超过单份 8 MiB 上限".into()));
            }
            read_bytes += source.bytes;
            budget(started, read_bytes)?;
            let document = source::read(&snapshot, project, &source.kind, &source.id)?;
            index::put(
                &index_snapshot,
                project,
                source,
                &document.content,
                &document.content_hash,
            )?;
            processed += 1;
            last_key = Some(source.key.clone());
        }
        let done = start + processed == sources.len();
        if done {
            index::reconcile(
                &index_snapshot,
                project,
                SearchScope::All,
                &sources,
                true,
            )?;
        }
        let next_cursor = if done {
            None
        } else {
            Some(serde_json::to_string(&types::RebuildCursor {
                fingerprint,
                after: last_key,
                processed: start + processed,
            })?)
        };
        Ok(SearchIndexRebuildPage {
            project_id: project.into(),
            processed_documents: processed,
            total_documents: sources.len(),
            done,
            next_cursor,
        })
    })?;
    index_snapshot.commit()?;
    Ok(page)
}

pub fn search_impl(
    db: &Db,
    project: &str,
    query: &str,
    scope: SearchScope,
    cursor: Option<&str>,
    limit: Option<u32>,
    manuscript_filter: Option<&ManuscriptFilter>,
) -> AppResult<SearchPage> {
    search_with_external_root_impl(
        db,
        project,
        query,
        scope,
        cursor,
        limit,
        manuscript_filter,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn search_with_external_root_impl(
    db: &Db,
    project: &str,
    query: &str,
    scope: SearchScope,
    cursor: Option<&str>,
    limit: Option<u32>,
    manuscript_filter: Option<&ManuscriptFilter>,
    external_root_id: Option<&str>,
) -> AppResult<SearchPage> {
    validate_id(project)?;
    if let Some(root) = external_root_id {
        validate_id(root)?;
        if scope != SearchScope::External {
            return Err(AppError::Validation(
                "来源根限制仅可用于外部原件搜索".into(),
            ));
        }
    }
    if scope == SearchScope::External && manuscript_filter.is_some() {
        return Err(AppError::Validation("卷章限制仅可用于正文搜索".into()));
    }
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 128 || query.contains('\0') {
        return Err(AppError::Validation("搜索词须为 1 至 128 个字符".into()));
    }
    let cursor = cursor
        .map(|raw| {
            if raw.len() > 2048 {
                return Err(AppError::Validation("全文搜索分页标记非法".into()));
            }
            serde_json::from_str::<types::Cursor>(raw)
                .map_err(|_| AppError::Validation("全文搜索分页标记非法".into()))
        })
        .transpose()?;
    if scope == SearchScope::External {
        return external::search(db, project, query, cursor, limit, external_root_id);
    }
    let _gate = INDEX_GATE
        .try_lock()
        .map_err(|_| AppError::Overloaded("另一项全文搜索正在处理，请稍后重试".into()))?;
    let started = Instant::now();
    let (mut index, identity) = index::open(db)?;
    let index_snapshot =
        index.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    index::bind_source(&index_snapshot, &identity)?;
    let page = db.with_read(|conn| {
        let snapshot = conn.unchecked_transaction()?;
        let sources = source::list(&snapshot, project, scope, manuscript_filter)?;
        let manifest: Vec<_> = sources
            .iter()
            .map(|s| {
                (
                    &s.key,
                    &s.stamp,
                    s.bytes,
                    &s.title,
                    &s.volume_id,
                    &s.volume_title,
                )
            })
            .collect();
        let fingerprint = content_sha256(&serde_json::to_string(&(
            project,
            query,
            scope,
            manuscript_filter,
            manifest,
        ))?);
        if cursor
            .as_ref()
            .is_some_and(|c| c.fingerprint != fingerprint)
        {
            return Err(AppError::Conflict(
                "搜索正文或资料已经变化，请重新搜索".into(),
            ));
        }
        if cursor
            .as_ref()
            .is_some_and(|c| !sources.iter().any(|s| s.key == c.key))
        {
            return Err(AppError::Validation(
                "全文搜索分页标记失效，请重新搜索".into(),
            ));
        }
        let stamps = index::reconcile(
            &index_snapshot,
            project,
            scope,
            &sources,
            manuscript_filter.is_none(),
        )?;
        let mut read_bytes = 0;
        for source in &sources {
            budget(started, read_bytes)?;
            if source.bytes > MAX_SOURCE_BYTES {
                return Err(AppError::Unavailable("全文资料超过单份 8 MiB 上限".into()));
            }
            if stamps.get(&source.key) == Some(&source.stamp) {
                continue;
            }
            read_bytes += source.bytes;
            budget(started, read_bytes)?;
            let document = source::read(&snapshot, project, &source.kind, &source.id)?;
            index::put(
                &index_snapshot,
                project,
                source,
                &document.content,
                &document.content_hash,
            )?;
        }
        let candidates = index::candidates(
            &index_snapshot,
            project,
            query,
            scope,
            manuscript_filter.map(|_| sources.as_slice()),
        )?;
        let page_limit = limit.unwrap_or(50).clamp(1, 200) as usize;
        let mut hits = Vec::new();
        let mut truncated = false;
        let mut after_cursor = cursor.is_none();
        for source in &sources {
            budget(started, read_bytes)?;
            if !after_cursor {
                after_cursor = cursor.as_ref().is_some_and(|c| c.key == source.key);
                if !after_cursor {
                    continue;
                }
            }
            let Some(expected_hash) = candidates.get(&source.key) else {
                continue;
            };
            read_bytes += source.bytes;
            budget(started, read_bytes)?;
            let document = source::read(&snapshot, project, &source.kind, &source.id)?;
            if &document.content_hash != expected_hash {
                return Err(AppError::Conflict(
                    "全文索引与当前原文不一致，请重新搜索".into(),
                ));
            }
            let (matches, clipped) = evidence::find(&document.content, query);
            truncated |= clipped;
            for evidence in matches {
                if cursor
                    .as_ref()
                    .is_some_and(|c| c.key == source.key && evidence.start <= c.offset)
                {
                    continue;
                }
                hits.push(evidence::hit(
                    source,
                    &document.content_hash,
                    query,
                    evidence,
                ));
                if hits.len() > page_limit {
                    break;
                }
            }
            if hits.len() > page_limit {
                break;
            }
        }
        let has_more = hits.len() > page_limit;
        hits.truncate(page_limit);
        let next_cursor = if has_more {
            hits.last()
                .map(|h| {
                    serde_json::to_string(&types::Cursor {
                        fingerprint,
                        key: format!("{}:{}", h.kind, h.id),
                        offset: h.start_scalar,
                    })
                })
                .transpose()?
        } else {
            None
        };
        Ok(SearchPage {
            project_id: project.into(),
            query: query.into(),
            scope,
            hits,
            has_more,
            next_cursor,
            truncated,
            indexed_documents: sources.len(),
            warning: truncated.then(|| "单份原文最多显示 200 处命中，请细化搜索词".into()),
        })
    })?;
    index_snapshot.commit()?;
    Ok(page)
}
