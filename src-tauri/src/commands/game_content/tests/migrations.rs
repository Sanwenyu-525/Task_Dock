use super::*;

#[test]
fn migration_v105_creates_tables_and_registers_backup() {
    let db = memdb();
    let version: i64 = db
        .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .unwrap();
    assert!(
        version >= 105,
        "迁移链应至少执行到 v105，当前 user_version={version}"
    );

    for table in [
        "game_content_objects",
        "game_content_edges",
        "game_systems",
        "game_mechanics",
        "game_levels",
        "game_content_item_links",
        "game_content_asset_links",
        "game_mechanic_parameters",
    ] {
        let exists: bool = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?1)",
                    params![table],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(exists, "表 {table} 未创建");
        let registered = BACKUP_TABLES.iter().any(|rule| rule.table == table);
        assert!(registered, "表 {table} 未登记 BACKUP_TABLES");
    }

    let status_columns: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM pragma_table_info('game_content_objects')
                     WHERE name IN ('design_status','implementation_status','verification_status')",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(status_columns, 3);
}

#[test]
fn migration_v108_creates_design_versions_and_registers_backup() {
    let db = memdb();
    let version: i64 = db
        .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .unwrap();
    assert!(
        version >= 108,
        "迁移链应至少执行到 v108，当前 user_version={version}"
    );
    let exists: bool = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master
                     WHERE type='table' AND name='game_design_versions')",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(exists, "game_design_versions 未创建");
    assert!(
        BACKUP_TABLES
            .iter()
            .any(|rule| rule.table == "game_design_versions"),
        "game_design_versions 未登记 BACKUP_TABLES"
    );
}

#[test]
fn migration_v109_creates_playtest_tables_and_registers_backup() {
    let db = memdb();
    let version: i64 = db
        .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .unwrap();
    assert!(
        version >= 109,
        "迁移链应至少执行到 v109，当前 user_version={version}"
    );
    for table in [
        "game_playtest_sessions",
        "game_playtest_session_objects",
        "game_playtest_observations",
    ] {
        let exists: bool = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master
                         WHERE type='table' AND name=?1)",
                    params![table],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(exists, "表 {table} 未创建");
        assert!(
            BACKUP_TABLES.iter().any(|rule| rule.table == table),
            "表 {table} 未登记 BACKUP_TABLES"
        );
    }
}

#[test]
fn migration_v113_creates_test_case_tables_and_registers_backup() {
    let db = memdb();
    let version: i64 = db
        .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .unwrap();
    assert!(
        version >= 113,
        "迁移链应至少执行到 v113，当前 user_version={version}"
    );
    for table in ["game_test_cases", "game_test_runs"] {
        let exists: bool = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master
                         WHERE type='table' AND name=?1)",
                    params![table],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(exists, "表 {table} 未创建");
        assert!(
            BACKUP_TABLES.iter().any(|rule| rule.table == table),
            "表 {table} 未登记 BACKUP_TABLES"
        );
    }
}
