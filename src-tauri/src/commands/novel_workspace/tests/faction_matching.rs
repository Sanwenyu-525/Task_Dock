use super::*;
use crate::commands::novel_workspace::faction_membership::{
    normalize_faction_name, LEGACY_FACTION_LOOKUP_SQL,
};

const MIGRATION: &str = include_str!("../../../db/migrations/novel_faction_membership.sql");

fn legacy_connection() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE novel_characters(id TEXT PRIMARY KEY,project_id TEXT,faction TEXT,sort_order INTEGER,created_at TEXT);
        CREATE TABLE novel_worldview_entries(id TEXT PRIMARY KEY,project_id TEXT,kind TEXT,name TEXT);").unwrap();
    conn
}

#[test]
fn sql_and_rust_share_the_full_unicode_whitespace_set() {
    let expected = (0..=0x10ffff)
        .filter_map(char::from_u32)
        .filter(|character| character.is_whitespace())
        .map(u32::from)
        .collect::<Vec<_>>();
    for sql in [MIGRATION, LEGACY_FACTION_LOOKUP_SQL] {
        for expression in sql.split("char(").skip(1) {
            let codes = expression
                .split(')')
                .next()
                .unwrap()
                .split(',')
                .map(|code| code.parse::<u32>().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(codes, expected, "所有 SQL 名称归一表达式必须使用同一集合");
        }
    }
    for code in expected {
        let whitespace = char::from_u32(code).unwrap();
        assert_eq!(
            normalize_faction_name(&format!("{whitespace}青山盟{whitespace}")),
            "青山盟"
        );
    }
    assert_eq!(
        normalize_faction_name("\u{200b}青山盟\u{200b}"),
        "\u{200b}青山盟\u{200b}"
    );
    assert_eq!(normalize_faction_name("青 山盟"), "青 山盟");
}

#[test]
fn migration_and_legacy_restore_lookup_agree_on_tabs_newlines_and_fullwidth_spaces() {
    let conn = legacy_connection();
    let names = [
        ("single", "\t\u{3000}青山盟\n"),
        ("d1", "白水盟"),
        ("d2", "\u{00a0}白水盟\r\n"),
    ];
    for (id, name) in names {
        conn.execute(
            "INSERT INTO novel_worldview_entries VALUES (?1,'p','faction',?2)",
            params![id, name],
        )
        .unwrap();
    }
    let cases = [
        ("single", "\u{3000}\t青山盟\n", Some("single")),
        ("duplicate", "\r白水盟\t", None),
        ("free", "青山盟\n盟主", None),
        ("empty", "\u{3000}\t\r\n", None),
        ("zero-width", "\u{200b}青山盟", None),
    ];
    for (id, text, _) in cases {
        conn.execute(
            "INSERT INTO novel_characters VALUES (?1,'p',?2,0,'old')",
            params![id, text],
        )
        .unwrap();
    }
    conn.execute_batch(MIGRATION).unwrap();
    for (id, text, expected) in cases {
        let migrated = conn
            .query_row(
                "SELECT faction_entry_id FROM novel_characters WHERE id=?1",
                [id],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap();
        let restored = unique_legacy_faction_entry(&conn, "p", text).unwrap();
        assert_eq!(migrated.as_deref(), expected, "迁移场景 {id}");
        assert_eq!(restored, migrated, "旧备份恢复场景 {id}");
    }
    let db = memdb();
    let project = novel_project(&db, "旧调用");
    let entry = save_worldview(&db, &project.id, "faction", "青山盟");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_worldview_entries SET name=?2 WHERE id=?1",
            params![entry.id, names[0].1],
        )?;
        Ok(())
    })
    .unwrap();
    let saved = novel_character_save_impl(
        &db,
        None,
        project.id,
        "人物".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        cases[0].1.into(),
        "active".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    assert_eq!(saved.faction_entry_id.as_deref(), Some(entry.id.as_str()));
}

#[test]
fn legacy_lookup_migration_and_foreign_key_delete_use_indexes() {
    let conn = legacy_connection();
    conn.execute_batch(MIGRATION).unwrap();
    let plan = |sql: &str, values: &[&dyn rusqlite::ToSql]| {
        conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap()
            .query_map(values, |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
            .join("\n")
    };
    let lookup = plan(LEGACY_FACTION_LOOKUP_SQL, &[&"p", &"青山盟"]);
    assert!(
        lookup.contains("idx_novel_worldview_faction_name_key"),
        "{lookup}"
    );
    assert!(!lookup.contains("SCAN novel_worldview_entries"), "{lookup}");
    let backfill = format!(
        "UPDATE novel_characters AS character{}",
        MIGRATION
            .split("UPDATE novel_characters AS character")
            .nth(1)
            .unwrap()
    );
    let upgrade = plan(&backfill, &[]);
    assert!(
        upgrade.contains("SEARCH entry USING INDEX idx_novel_worldview_faction_name_key"),
        "{upgrade}"
    );
    assert!(!upgrade.contains("SCAN entry"), "{upgrade}");
    let deletion = plan(
        "DELETE FROM novel_worldview_entries WHERE id='faction'",
        &[],
    );
    assert!(
        deletion.contains("idx_novel_characters_faction_entry"),
        "{deletion}"
    );
    assert!(!deletion.contains("SCAN novel_characters"), "{deletion}");
}

#[test]
fn migration_only_backfills_unique_legacy_names() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE novel_characters(id TEXT PRIMARY KEY,project_id TEXT,faction TEXT,sort_order INTEGER,created_at TEXT);
        CREATE TABLE novel_worldview_entries(id TEXT PRIMARY KEY,project_id TEXT,kind TEXT,name TEXT);
        INSERT INTO novel_worldview_entries VALUES ('unique','p','faction',' 青山盟 '),('cross','q','faction','青山盟'),('loc','p','location','青山盟'),('d1','p','faction','同名'),('d2','p','faction',' 同名 ');
        INSERT INTO novel_characters VALUES ('member','p',' 青山盟 ',0,'old'),('ambiguous','p','同名',1,'old'),('free','p','青山盟盟主',2,'old'),('empty','p',' ',3,'old');").unwrap();
    conn.execute_batch(include_str!(
        "../../../db/migrations/novel_faction_membership.sql"
    ))
    .unwrap();
    let rows = conn
        .prepare("SELECT id,faction,faction_entry_id FROM novel_characters ORDER BY sort_order")
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(rows[0].2.as_deref(), Some("unique"));
    assert_eq!(rows[0].1, " 青山盟 ");
    assert!(rows[1..].iter().all(|row| row.2.is_none()));
    conn.execute("DELETE FROM novel_worldview_entries WHERE id='unique'", [])
        .unwrap();
    assert!(conn
        .query_row(
            "SELECT faction_entry_id FROM novel_characters WHERE id='member'",
            [],
            |row| row.get::<_, Option<String>>(0)
        )
        .unwrap()
        .is_none());
}
