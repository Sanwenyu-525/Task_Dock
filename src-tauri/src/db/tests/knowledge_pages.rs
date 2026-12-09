//! Wiki 页面追加迁移、知识文档隔离和数据库完整性约束。

use super::*;

const WHEN: &str = "2026-12-08T01:02:03Z";
const EMPTY_CONTENT_HASH: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

#[test]
fn v157_knowledge_pages_preserves_v156_documents_and_cascades_only_with_its_kb() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let cut = MIGRATIONS.iter().position(|(v, _)| *v == 157).unwrap();
    assert_eq!(MIGRATIONS[cut - 1].0, 156);
    apply_migrations(&conn, 0, &MIGRATIONS[..cut]).unwrap();
    conn.execute_batch(
        "INSERT INTO knowledge_bases(id,name,created_at,updated_at)
           VALUES ('kb','原始资料','1','1');
         INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,content,created_at,updated_at)
           VALUES ('doc','kb','原始文档','text','imported','既有正文','1','1');
         INSERT INTO knowledge_chunks(doc_id,kb_id,ordinal,start_offset,content)
           VALUES ('doc','kb',0,0,'既有分块');
         INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,created_at)
           VALUES ('link','doc','note','original-note','1');",
    )
    .unwrap();
    let original_schema: String = conn
        .query_row(
            "SELECT group_concat(sql, '\n') FROM sqlite_master
             WHERE name IN ('knowledge_bases','knowledge_documents','knowledge_chunks','knowledge_links')",
            [],
            |r| r.get(0),
        )
        .unwrap();

    apply_migrations(&conn, 156, &MIGRATIONS[cut..]).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        MIGRATIONS.last().unwrap().0
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM knowledge_pages", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let migrated_schema: String = conn
        .query_row(
            "SELECT group_concat(sql, '\n') FROM sqlite_master
             WHERE name IN ('knowledge_bases','knowledge_documents','knowledge_chunks','knowledge_links')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(migrated_schema, original_schema);
    conn.execute(
        "INSERT INTO knowledge_pages(id,kb_id,page_type,slug,title,content_hash,created_at,updated_at)
         VALUES ('page','kb','source','original-source','整理页',?2,?1,?1)",
        rusqlite::params![WHEN,EMPTY_CONTENT_HASH],
    )
    .unwrap();
    conn.execute("DELETE FROM knowledge_pages WHERE id='page'", [])
        .unwrap();
    let original: (String, String, String) = conn
        .query_row(
            "SELECT d.content,c.content,l.target_id FROM knowledge_documents d
             JOIN knowledge_chunks c ON c.doc_id=d.id
             JOIN knowledge_links l ON l.doc_id=d.id WHERE d.id='doc'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        original,
        ("既有正文".into(), "既有分块".into(), "original-note".into())
    );
    conn.execute(
        "INSERT INTO knowledge_pages(id,kb_id,page_type,slug,title,content_hash,created_at,updated_at)
         VALUES ('page','kb','source','original-source','整理页',?2,?1,?1)",
        rusqlite::params![WHEN,EMPTY_CONTENT_HASH],
    )
    .unwrap();
    conn.execute("DELETE FROM knowledge_bases WHERE id='kb'", [])
        .unwrap();
    for table in [
        "knowledge_pages",
        "knowledge_documents",
        "knowledge_chunks",
        "knowledge_links",
    ] {
        assert_eq!(
            conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0,
            "{table} 应随知识库删除"
        );
    }
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
}

#[test]
fn v157_knowledge_pages_enforces_kb_slug_enums_revision_and_foreign_key() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "INSERT INTO knowledge_bases(id,name,created_at,updated_at)
               VALUES ('kb-a','A','1','1'),('kb-b','B','1','1');",
        )?;
        let insert =
            |id: &str, kb: &str, slug: &str, page_type: &str, status: &str, revision: i64| {
                conn.execute(
                    "INSERT INTO knowledge_pages
                   (id,kb_id,page_type,slug,title,status,revision,content_hash,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,'同名页',?5,?6,?8,?7,?7)",
                    rusqlite::params![id, kb, page_type, slug, status, revision, WHEN,EMPTY_CONTENT_HASH],
                )
            };
        insert("page-a", "kb-a", "same-slug", "source", "draft", 1).unwrap();
        assert!(insert("duplicate", "kb-a", "same-slug", "topic", "published", 1).is_err());
        insert("page-b", "kb-b", "same-slug", "topic", "published", 2).unwrap();
        for (id, kb, page_type, status, revision) in [
            ("bad-type", "kb-a", "unknown", "draft", 1),
            ("bad-status", "kb-a", "entity", "unknown", 1),
            ("zero-revision", "kb-a", "concept", "draft", 0),
            ("negative-revision", "kb-a", "query", "draft", -1),
            ("orphan", "absent-kb", "source", "draft", 1),
        ] {
            assert!(
                insert(id, kb, id, page_type, status, revision).is_err(),
                "{id}"
            );
        }
        assert!(conn.execute(
            "INSERT INTO knowledge_pages(id,kb_id,page_type,slug,title,created_at,updated_at)
             VALUES ('missing-hash','kb-a','source','missing-hash','缺少摘要',?1,?1)",
            [WHEN],
        ).is_err());
        conn.execute(
            "UPDATE knowledge_pages SET status='archived' WHERE id='page-b'",
            [],
        )?;
        let defaults: (String, String, String, String, i64, String) = conn.query_row(
            "SELECT summary,content,content_hash,typeof(created_at),revision,status
             FROM knowledge_pages WHERE id='page-a'",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )?;
        assert_eq!(
            defaults,
            (
                "".into(),
                "".into(),
                EMPTY_CONTENT_HASH.into(),
                "text".into(),
                1,
                "draft".into()
            )
        );
        Ok(())
    })
    .unwrap();
}
