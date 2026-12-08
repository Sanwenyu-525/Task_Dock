//! 外部原件单独准入；慢文件读取不持有正文搜索的索引门禁。
use std::sync::Mutex;
use std::time::Instant;

use rusqlite::{params, Connection};

use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{
    content_sha256, evidence, index, source, types::Cursor, SearchPage, SearchScope, INDEX_GATE,
    MAX_DOCUMENTS,
};

static EXTERNAL_GATE: Mutex<()> = Mutex::new(());

fn with_index<T>(
    conn: &mut Connection,
    f: impl FnOnce(&Connection) -> AppResult<T>,
) -> AppResult<T> {
    let _gate = INDEX_GATE
        .try_lock()
        .map_err(|_| AppError::Overloaded("正文或资料索引正在处理，请稍后重试外部搜索".into()))?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let value = f(&tx)?;
    tx.commit()?;
    Ok(value)
}

fn list(
    conn: &Connection,
    project: &str,
    root: Option<&str>,
) -> AppResult<(Vec<source::Source>, bool)> {
    ensure_novel_project(conn, project, false)?;
    if let Some(root) = root {
        let allowed: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_source_root_settings
             WHERE id=?1 AND project_id=?2 AND enabled=1)",
            params![root, project],
            |r| r.get(0),
        )?;
        if !allowed {
            return Err(AppError::NotFound(
                "来源目录不属于本书、已移除或已停用".into(),
            ));
        }
    }
    let incomplete: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_source_root_settings r
         LEFT JOIN novel_source_scan_runs s ON s.id=r.last_scan_id AND s.root_id=r.id
         WHERE r.project_id=?1 AND r.enabled=1 AND (?2 IS NULL OR r.id=?2)
           AND (s.status IS NULL OR s.status<>'succeeded' OR s.files_failed>0
             OR s.budget_exceeded=1 OR r.status<>'ready'
             OR EXISTS(SELECT 1 FROM novel_source_scan_runs current
               WHERE current.root_id=r.id AND current.status IN ('queued','running'))))",
        params![project, root],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT f.id,f.file_name,f.content_hash,f.size_bytes,f.relative_path,r.folder_path,r.id
         FROM novel_source_files f JOIN novel_source_root_settings r
           ON r.id=f.root_id AND r.project_id=f.project_id
         WHERE f.project_id=?1 AND r.enabled=1 AND (?2 IS NULL OR r.id=?2)
           AND f.parse_status IN ('pending','parsed','duplicate')
           AND f.content_hash IS NOT NULL AND f.last_scan_id IS NOT NULL
         ORDER BY r.id,f.relative_path COLLATE NOCASE,f.id LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![project, root, MAX_DOCUMENTS + 1], |r| {
        let id: String = r.get(0)?;
        let folder: String = r.get(5)?;
        Ok(source::Source {
            key: format!("external:{id}"),
            kind: "external".into(),
            id,
            title: r.get(1)?,
            stamp: r.get(2)?,
            bytes: r.get(3)?,
            volume_id: None,
            volume_title: None,
            link_id: None,
            source_path: Some(r.get(4)?),
            source_root_name: std::path::Path::new(&folder)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned()),
            source_root_id: Some(r.get(6)?),
        })
    })?;
    let mut sources = rows.collect::<Result<Vec<_>, _>>()?;
    let incomplete = incomplete || sources.len() > MAX_DOCUMENTS;
    sources.truncate(MAX_DOCUMENTS);
    Ok((sources, incomplete))
}

pub(super) fn search(
    db: &Db,
    project: &str,
    query: &str,
    cursor: Option<Cursor>,
    limit: Option<u32>,
    root: Option<&str>,
) -> AppResult<SearchPage> {
    let _external = EXTERNAL_GATE
        .try_lock()
        .map_err(|_| AppError::Overloaded("另一项外部原件搜索正在处理，请稍后重试".into()))?;
    let started = Instant::now();
    let (sources, mut incomplete) = db.with_read(|conn| list(conn, project, root))?;
    let (mut index, identity) = {
        let _gate = INDEX_GATE
            .try_lock()
            .map_err(|_| AppError::Overloaded("全文索引正在处理，请稍后重试外部搜索".into()))?;
        index::open(db)?
    };
    let stamps = with_index(&mut index, |conn| {
        index::bind_source(conn, &identity)?;
        index::reconcile(conn, project, SearchScope::External, &sources, false)
    })?;
    let mut valid = Vec::new();
    let mut skipped = 0usize;
    let mut read_bytes = 0usize;
    let mut budget_exceeded = false;
    for source in sources {
        if super::budget(started, read_bytes.saturating_add(source.bytes)).is_err() {
            budget_exceeded = true;
            break;
        }
        read_bytes += source.bytes;
        let document = db.with_read(|conn| source::read(conn, project, "external", &source.id));
        let document = match document {
            Ok(document) if document.content_hash == source.stamp => document,
            _ => {
                skipped += 1;
                continue;
            }
        };
        if stamps.get(&source.key) != Some(&source.stamp) {
            with_index(&mut index, |conn| {
                index::put(
                    conn,
                    project,
                    &source,
                    &document.content,
                    &document.content_hash,
                )
            })?;
        }
        valid.push(source);
    }
    incomplete |= budget_exceeded || skipped > 0;
    // A selected root or incomplete scan cannot establish removal in other roots.
    let candidates = with_index(&mut index, |conn| {
        index::reconcile(
            conn,
            project,
            SearchScope::External,
            &valid,
            root.is_none() && !incomplete,
        )?;
        index::candidates(conn, project, query, SearchScope::External, Some(&valid))
    })?;
    let manifest: Vec<_> = valid
        .iter()
        .map(|s| {
            (
                &s.key,
                &s.stamp,
                s.bytes,
                &s.title,
                &s.source_path,
                &s.source_root_name,
                &s.source_root_id,
            )
        })
        .collect();
    let fingerprint = content_sha256(&serde_json::to_string(&(project, query, root, manifest))?);
    if cursor
        .as_ref()
        .is_some_and(|c| c.fingerprint != fingerprint)
    {
        return Err(AppError::Conflict(
            "外部原件或来源授权已变化，请重新搜索".into(),
        ));
    }
    if cursor
        .as_ref()
        .is_some_and(|c| !valid.iter().any(|s| s.key == c.key))
    {
        return Err(AppError::Validation(
            "外部原件分页标记已失效，请重新搜索".into(),
        ));
    }
    let page_limit = limit.unwrap_or(50).clamp(1, 200) as usize;
    let mut hits = Vec::new();
    let mut clipped = false;
    let mut after_cursor = cursor.is_none();
    for source in &valid {
        if !after_cursor {
            after_cursor = cursor.as_ref().is_some_and(|c| c.key == source.key);
            if !after_cursor {
                continue;
            }
        }
        let Some(expected_hash) = candidates.get(&source.key) else {
            continue;
        };
        if super::budget(started, read_bytes.saturating_add(source.bytes)).is_err() {
            budget_exceeded = true;
            break;
        }
        read_bytes += source.bytes;
        let document = db.with_read(|conn| source::read(conn, project, "external", &source.id));
        let document = match document {
            Ok(document) if &document.content_hash == expected_hash => document,
            _ => {
                skipped += 1;
                continue;
            }
        };
        let (matches, truncated) = evidence::find(&document.content, query);
        clipped |= truncated;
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
            .map(|hit| {
                serde_json::to_string(&Cursor {
                    fingerprint,
                    key: format!("external:{}", hit.id),
                    offset: hit.start_scalar,
                })
            })
            .transpose()?
    } else {
        None
    };
    let mut warnings: Vec<String> = Vec::new();
    if incomplete || skipped > 0 {
        warnings.push("部分外部原件尚未检索（未完成扫描、已变化、不可访问或授权范围已变），请重新扫描来源后重试".into());
    }
    if budget_exceeded {
        warnings.push(
            "本次外部原件搜索达到 20 秒或 128 MiB 读取预算，未检索完整，请选择单个来源目录后重试"
                .into(),
        );
    }
    if clipped {
        warnings.push("单份原件最多显示 200 处命中，请细化搜索词".into());
    }
    Ok(SearchPage {
        project_id: project.into(),
        query: query.into(),
        scope: SearchScope::External,
        hits,
        has_more,
        next_cursor,
        truncated: !warnings.is_empty(),
        indexed_documents: valid.len(),
        warning: (!warnings.is_empty()).then(|| warnings.join("；")),
    })
}
