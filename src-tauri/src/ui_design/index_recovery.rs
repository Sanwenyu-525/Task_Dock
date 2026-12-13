//! Recover interrupted SQLite transactions without turning read callers into writers.
use rusqlite::{Connection, OpenFlags};
use std::{path::Path, time::Duration};

use super::{is_redirected, metadata, unavailable, AppResult};

fn connect(path: &Path, flags: OpenFlags) -> rusqlite::Result<(Connection, i64)> {
    let conn = Connection::open_with_flags(path, flags)?;
    conn.busy_timeout(Duration::from_secs(3))?;
    conn.pragma_update(None, "foreign_keys", true)?;
    let version = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    Ok((conn, version))
}

pub(super) fn open(index: &Path, flags: OpenFlags) -> AppResult<(Connection, i64)> {
    match connect(index, flags) {
        Err(error)
            if flags == OpenFlags::SQLITE_OPEN_READ_ONLY
                && error.sqlite_error().is_some_and(|e| {
                    e.extended_code == rusqlite::ffi::SQLITE_READONLY_ROLLBACK
                }) => {}
        result => return Ok(result?),
    }

    // Recheck the managed directory and siblings before SQLite performs rollback.
    // Neither create nor migrate here; another process may already have recovered.
    let directory = index.parent().ok_or_else(unavailable)?;
    let root = metadata(directory)?.ok_or_else(unavailable)?;
    let db = metadata(index)?.ok_or_else(unavailable)?;
    if !root.is_dir() || is_redirected(&root) || !db.is_file() || is_redirected(&db) {
        return Err(unavailable());
    }
    if let Some(journal) = metadata(&directory.join("index.sqlite3-journal"))? {
        if !journal.is_file() || is_redirected(&journal) {
            return Err(unavailable());
        }
        drop(connect(index, OpenFlags::SQLITE_OPEN_READ_WRITE)?);
    }
    Ok(connect(index, OpenFlags::SQLITE_OPEN_READ_ONLY)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui_design::{tests::Fixture, SCHEMA};
    use std::fs;

    #[test]
    fn read_recovers_interrupted_legacy_write_without_upgrading_or_granting_writes() {
        let source = Fixture::new();
        let source_dir = source.store().directory;
        fs::create_dir_all(&source_dir).unwrap();
        let db = Connection::open(source_dir.join("index.sqlite3")).unwrap();
        db.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;")
            .unwrap();
        db.execute_batch(SCHEMA).unwrap();
        db.execute_batch("PRAGMA user_version=1;
            INSERT INTO specimens VALUES ('old','','committed','','a.png','image/png',1,1,'earlier',4);
            BEGIN IMMEDIATE; UPDATE specimens SET title='uncommitted';").unwrap();
        db.cache_flush().unwrap();

        // Capture real, uncommitted on-disk pages and their synchronized journal,
        // without crashing the test process or exposing any user database.
        let interrupted = Fixture::new();
        let store = interrupted.store();
        fs::create_dir_all(&store.directory).unwrap();
        for name in ["index.sqlite3", "index.sqlite3-journal"] {
            let bytes = fs::read(source_dir.join(name)).unwrap();
            fs::write(store.directory.join(name), bytes).unwrap();
        }
        db.execute_batch("ROLLBACK").unwrap();
        let index = store.directory.join("index.sqlite3");
        let error = connect(&index, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap_err();
        assert_eq!(
            error.sqlite_error().unwrap().extended_code,
            rusqlite::ffi::SQLITE_READONLY_ROLLBACK
        );
        let reader = store.open(false).unwrap().unwrap();
        assert!(reader.is_readonly(rusqlite::DatabaseName::Main).unwrap());
        assert_eq!(
            crate::ui_design::preview_lifecycle::version(&reader).unwrap(),
            1
        );
        assert_eq!(store.list(None, None, None).unwrap()[0].title, "committed");
    }
}
