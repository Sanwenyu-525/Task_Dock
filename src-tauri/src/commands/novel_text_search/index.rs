//! Disposable, contentless FTS database tied to the actual Db path.
use super::{source::Source, tokens, SearchScope};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

pub(super) fn open(db: &Db) -> AppResult<(Connection, String)> {
    let (conn, identity) = if let Some(path) = db.path() {
        let canonical = std::fs::canonicalize(path)?;
        let parent = canonical
            .parent()
            .ok_or_else(|| AppError::Unavailable("无法确定全文索引的数据目录".into()))?;
        let identity =
            crate::commands::project_workspace::content_sha256(&canonical.to_string_lossy());
        (Connection::open(parent.join("novel_index.db"))?, identity)
    } else {
        (Connection::open_in_memory()?, "memory".into())
    };
    conn.busy_timeout(Duration::from_secs(2))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version > 1 {
        return Err(AppError::Unavailable("全文索引版本较新，请更新应用".into()));
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS documents(
           rowid INTEGER PRIMARY KEY, project_id TEXT NOT NULL,
           source_key TEXT NOT NULL, source_stamp TEXT NOT NULL, content_hash TEXT NOT NULL,
           UNIQUE(project_id,source_key));
         CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY,value TEXT NOT NULL);",
    )?;
    for table in tokens::TABLES {
        let tokenizer = if table == "fts_tri" {
            "trigram"
        } else {
            "unicode61"
        };
        conn.execute_batch(&format!(
            "CREATE VIRTUAL TABLE IF NOT EXISTS {table} USING fts5(
             body,content='',contentless_delete=1,tokenize='{tokenizer}');"
        ))?;
    }
    conn.pragma_update(None, "user_version", 1)?;
    Ok((conn, identity))
}

pub(super) fn bind_source(conn: &Connection, identity: &str) -> AppResult<()> {
    let old: Option<String> = conn
        .query_row("SELECT value FROM state WHERE key='source'", [], |r| {
            r.get(0)
        })
        .optional()?;
    if old.as_deref() != Some(identity) {
        for table in tokens::TABLES {
            conn.execute(&format!("DELETE FROM {table}"), [])?;
        }
        conn.execute("DELETE FROM documents", [])?;
        conn.execute(
            "INSERT OR REPLACE INTO state(key,value) VALUES('source',?1)",
            [identity],
        )?;
    }
    Ok(())
}

pub(super) fn remove(conn: &Connection, rowid: i64) -> AppResult<()> {
    for table in tokens::TABLES {
        conn.execute(&format!("DELETE FROM {table} WHERE rowid=?1"), [rowid])?;
    }
    conn.execute("DELETE FROM documents WHERE rowid=?1", [rowid])?;
    Ok(())
}

pub(super) fn reconcile(
    conn: &Connection,
    project: &str,
    scope: SearchScope,
    sources: &[Source],
    complete_scope: bool,
) -> AppResult<HashMap<String, String>> {
    let expected: HashSet<&str> = sources.iter().map(|s| s.key.as_str()).collect();
    let mut stmt =
        conn.prepare("SELECT rowid,source_key,source_stamp FROM documents WHERE project_id=?1")?;
    let rows = stmt.query_map([project], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let rows = rows.collect::<Result<Vec<_>, _>>()?;
    let mut stamps = HashMap::new();
    for (rowid, key, stamp) in rows {
        let chapter = key.starts_with("chapter:");
        let external = key.starts_with("external:");
        if (scope == SearchScope::External && !external)
            || (scope != SearchScope::External && external)
            || (scope == SearchScope::Manuscript && !chapter)
            || (scope == SearchScope::Materials && chapter)
        {
            continue;
        }
        if expected.contains(key.as_str()) {
            stamps.insert(key, stamp);
        } else if complete_scope {
            // A volume/chapter scan cannot establish whether other sources were removed.
            remove(conn, rowid)?;
        }
    }
    Ok(stamps)
}

pub(super) fn put(
    conn: &Connection,
    project: &str,
    source: &Source,
    content: &str,
    hash: &str,
) -> AppResult<()> {
    if let Some(rowid) = conn
        .query_row(
            "SELECT rowid FROM documents WHERE project_id=?1 AND source_key=?2",
            params![project, source.key],
            |r| r.get(0),
        )
        .optional()?
    {
        remove(conn, rowid)?;
    }
    conn.execute(
        "INSERT INTO documents(project_id,source_key,source_stamp,content_hash)
         VALUES(?1,?2,?3,?4)",
        params![project, source.key, source.stamp, hash],
    )?;
    let rowid = conn.last_insert_rowid();
    for (table, body) in tokens::TABLES.into_iter().zip(tokens::bodies(content)) {
        conn.execute(
            &format!("INSERT INTO {table}(rowid,body) VALUES(?1,?2)"),
            params![rowid, body],
        )?;
    }
    Ok(())
}

pub(super) fn candidates(
    conn: &Connection,
    project: &str,
    query: &str,
    scope: SearchScope,
    filtered_sources: Option<&[Source]>,
) -> AppResult<HashMap<String, String>> {
    let selected_join = if let Some(sources) = filtered_sources {
        conn.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS search_sources(source_key TEXT PRIMARY KEY);
             DELETE FROM search_sources;",
        )?;
        let mut insert = conn.prepare("INSERT INTO search_sources(source_key) VALUES(?1)")?;
        for source in sources {
            insert.execute([&source.key])?;
        }
        "JOIN search_sources s ON s.source_key=d.source_key"
    } else {
        ""
    };
    let (table, phrase, _) = tokens::route(query);
    let mut stmt = conn.prepare(&format!(
        "SELECT d.source_key,d.content_hash FROM {table} f
         JOIN documents d ON d.rowid=f.rowid
         {selected_join}
         WHERE {table} MATCH ?1 AND d.project_id=?2
         AND ((?4='all' AND d.source_key NOT LIKE 'external:%')
              OR (?4='manuscript' AND d.source_key LIKE 'chapter:%')
              OR (?4='materials' AND (d.source_key LIKE 'note:%' OR d.source_key LIKE 'document:%'))
              OR (?4='external' AND d.source_key LIKE 'external:%')) LIMIT ?3"
    ))?;
    let scope = match scope {
        SearchScope::All => "all",
        SearchScope::Manuscript => "manuscript",
        SearchScope::Materials => "materials",
        SearchScope::External => "external",
    };
    let rows = stmt.query_map(
        params![phrase, project, super::MAX_DOCUMENTS + 1, scope],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
}
