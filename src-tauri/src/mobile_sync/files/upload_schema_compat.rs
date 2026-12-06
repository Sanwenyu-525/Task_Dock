//! v124 便携版只回移文件上传结构。正式 v132 认领后仍按顺序执行其他迁移。

use rusqlite::{Connection, OptionalExtension, Result};

const UPLOAD_SQL: &str = include_str!("upload_schema.sql");
const RECEIPT: &str = "CREATE VIEW mobile_upload_schema_backport AS SELECT 132 AS version";

fn has_receipt(conn: &Connection) -> Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='mobile_upload_schema_backport')",
        [],
        |row| row.get(0),
    )
}

fn schema_error() -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_SCHEMA),
        Some("v124 文件上传迁移标记与实际数据库结构不符".into()),
    )
}

fn verify(conn: &Connection) -> Result<()> {
    let receipt_matches: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view'
         AND name='mobile_upload_schema_backport' AND sql=?1)",
        [RECEIPT],
        |row| row.get(0),
    )?;
    if !receipt_matches {
        return Err(schema_error());
    }
    let valid: bool = conn.query_row(
        "SELECT count(*)=2 FROM pragma_table_xinfo('mobile_files')
         WHERE name IN ('client_transfer_id','upload_request_name') AND upper(type)='TEXT'
         AND [notnull]=0 AND dflt_value IS NULL AND pk=0 AND hidden=0",
        [],
        |row| row.get(0),
    )?;
    let index: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name='mobile_files'
             AND name='idx_mobile_files_client_transfer'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    // SQLite 保存 CREATE 原文、去掉结尾分号。核对实际迁移内的整个语句（含 WHERE）。
    let expected_index = UPLOAD_SQL
        .split(';')
        .map(str::trim)
        .find(|statement| statement.starts_with("CREATE UNIQUE INDEX"));
    if valid
        && index
            .as_deref()
            .zip(expected_index)
            .is_some_and(|(actual, expected)| {
                actual.split_whitespace().eq(expected.split_whitespace())
            })
    {
        return Ok(());
    }
    Err(schema_error())
}

/// 由 v124 热修启动入口或回归用例在同一写事务里调用，保持 user_version。
#[allow(dead_code)]
pub(super) fn install_backport(conn: &Connection) -> Result<()> {
    if !has_receipt(conn)? {
        conn.execute_batch(UPLOAD_SQL)?;
        conn.execute_batch(RECEIPT)?;
    }
    verify(conn)
}

/// 调用者负责将当前事务与 user_version=132 同时提交。
pub(super) fn migrate(conn: &Connection) -> Result<()> {
    if has_receipt(conn)? {
        verify(conn)?;
        conn.execute_batch("DROP VIEW mobile_upload_schema_backport")
    } else {
        conn.execute_batch(UPLOAD_SQL)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE mobile_files(device_id TEXT); PRAGMA user_version=124;")
            .unwrap();
        conn
    }

    #[test]
    fn hotfix_reopens_at_124_and_v132_keeps_the_same_device_key() {
        let mut conn = fixture();
        let tx = conn.transaction().unwrap();
        install_backport(&tx).unwrap();
        tx.execute(
            "INSERT INTO mobile_files VALUES ('phone','task','hello.txt')",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
        install_backport(&conn).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version, 124);
        let tx = conn.transaction().unwrap();
        migrate(&tx).unwrap();
        tx.pragma_update(None, "user_version", 132).unwrap();
        tx.commit().unwrap();
        assert!(!has_receipt(&conn).unwrap());
        assert_eq!(
            conn.query_row("SELECT upload_request_name FROM mobile_files", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "hello.txt"
        );
        assert!(conn
            .execute(
                "INSERT INTO mobile_files VALUES ('phone','task','other')",
                []
            )
            .is_err());
        conn.execute(
            "INSERT INTO mobile_files VALUES ('another-phone','task','other')",
            [],
        )
        .unwrap();
    }

    #[test]
    fn v132_rejects_a_damaged_receipt_or_index_and_unknown_partial_schema() {
        let mut conn = fixture();
        install_backport(&conn).unwrap();
        conn.execute_batch(
            "DROP VIEW mobile_upload_schema_backport;
                            CREATE VIEW mobile_upload_schema_backport AS SELECT 0 AS version",
        )
        .unwrap();
        assert!(migrate(&conn).is_err());
        conn.execute_batch("DROP VIEW mobile_upload_schema_backport")
            .unwrap();
        conn.execute_batch(RECEIPT).unwrap();
        conn.execute_batch(
            "DROP INDEX idx_mobile_files_client_transfer;
            CREATE INDEX idx_mobile_files_client_transfer ON mobile_files(client_transfer_id)",
        )
        .unwrap();
        assert!(migrate(&conn).is_err());
        assert!(has_receipt(&conn).unwrap());
        conn = fixture();
        conn.execute_batch("ALTER TABLE mobile_files ADD COLUMN upload_request_name TEXT")
            .unwrap();
        let tx = conn.transaction().unwrap();
        assert!(install_backport(&tx).is_err());
        tx.rollback().unwrap();
        assert!(!has_receipt(&conn).unwrap());
        assert!(conn
            .prepare("SELECT client_transfer_id FROM mobile_files")
            .is_err());
    }
}
