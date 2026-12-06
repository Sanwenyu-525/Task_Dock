//! 受管删除队列的追加迁移、弱引用与事务边界。

use super::*;

#[test]
fn v140_knowledge_delete_jobs_preserves_existing_documents_and_outlives_them() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let cut = MIGRATIONS.iter().position(|(v, _)| *v == 140).unwrap();
    assert_eq!(MIGRATIONS[cut - 1].0, 139);
    apply_migrations(&conn, 0, &MIGRATIONS[..cut]).unwrap();
    conn.execute_batch(
        "INSERT INTO knowledge_bases(id,name,created_at,updated_at) VALUES ('kb','保留正文','1','1');
         INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,managed_rel_path,
             content,created_at,updated_at)
         VALUES ('doc','kb','文档','file','imported','kb/copy.txt','原有正文','1','1');",
    )
    .unwrap();
    apply_migrations(&conn, 139, &MIGRATIONS[cut..]).unwrap();
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, MIGRATIONS.last().unwrap().0);
    let content: String = conn
        .query_row(
            "SELECT content FROM knowledge_documents WHERE id='doc'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(content, "原有正文");
    conn.execute_batch(
        "BEGIN IMMEDIATE;
         INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path)
         SELECT kb_id,id,managed_rel_path FROM knowledge_documents WHERE id='doc';
         DELETE FROM knowledge_bases WHERE id='kb';
         COMMIT;",
    )
    .unwrap();
    let job: (String, String, String, String, i64, String, String) = conn
        .query_row(
            "SELECT kb_id,doc_id,managed_rel_path,status,attempts,last_error,created_at
             FROM knowledge_managed_delete_jobs",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(
        (job.0.as_str(), job.1.as_str(), job.2.as_str()),
        ("kb", "doc", "kb/copy.txt")
    );
    assert_eq!((job.3.as_str(), job.4, job.5.as_str()), ("pending", 0, ""));
    assert!(job.6.ends_with('Z'));
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM knowledge_documents", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let violations: i64 = conn
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(violations, 0);
}

#[test]
fn v140_knowledge_delete_jobs_rejects_invalid_state_and_keeps_each_intent() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(crate::capability::knowledge::MIGRATION_140)
        .unwrap();
    conn.execute_batch(
        "INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path)
         VALUES ('kb','doc','kb/copy.txt'),('kb','doc','kb/copy.txt');
         UPDATE knowledge_managed_delete_jobs SET status='done' WHERE id=1;",
    )
    .unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM knowledge_managed_delete_jobs",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
    assert!(conn
        .execute(
            "UPDATE knowledge_managed_delete_jobs SET status='unknown'",
            []
        )
        .is_err());
    assert!(conn
        .execute("UPDATE knowledge_managed_delete_jobs SET attempts=-1", [])
        .is_err());
    conn.execute_batch(
        "BEGIN IMMEDIATE;
         INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path)
         VALUES ('kb','rollback','kb/rollback.txt');
         ROLLBACK;",
    )
    .unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM knowledge_managed_delete_jobs WHERE doc_id='rollback'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    let plan: String = conn
        .query_row(
            "EXPLAIN QUERY PLAN SELECT id FROM knowledge_managed_delete_jobs
         WHERE status IN ('pending','failed') ORDER BY attempts,id LIMIT 50",
            [],
            |r| r.get(3),
        )
        .unwrap();
    assert!(
        plan.contains("idx_knowledge_managed_delete_jobs_retry"),
        "{plan}"
    );
}
