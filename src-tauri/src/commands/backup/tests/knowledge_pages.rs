//! Wiki 页面的真实 Full/Quick 分块备份、文件库恢复与旧包兼容。

use super::*;
use serde_json::Value;

const TABLE: &str = "knowledge_pages";
const WHEN: &str = "2026-12-08T01:02:03Z";

fn seed_pages(db: &Db) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_bases(id,name,created_at,updated_at)
             VALUES ('wiki-kb','Wiki 备份',?1,?1)",
            [WHEN],
        )?;
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,content,created_at,updated_at)
             VALUES ('raw-doc','wiki-kb','原始文档','text','imported','保留原始资料',?1,?1)",
            [WHEN],
        )?;
        for (index, page_type) in ["source", "entity", "concept", "topic", "query"].iter().enumerate() {
            let content = format!("# {page_type}\n\n中文正文与原始缩进 🌊\n  第二行\n");
            let mut hasher = Sha256::new();
            hasher.update(content.as_bytes());
            conn.execute(
                "INSERT INTO knowledge_pages
                   (id,kb_id,page_type,slug,title,summary,content,status,revision,content_hash,created_at,updated_at)
                 VALUES (?1,'wiki-kb',?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![
                    format!("page-{index}"),page_type,format!("wiki-{page_type}"),
                    format!("Wiki {page_type}"),format!("摘要 {index}"),content,
                    ["draft","published","archived"][index % 3],index as i64 + 1,
                    sha_hex(hasher),WHEN,"2026-12-08T03:04:05Z",
                ],
            )?;
        }
        Ok(())
    }).unwrap();
}

fn page_rows(db: &Db) -> Vec<Value> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id,kb_id,page_type,slug,title,summary,content,status,revision,content_hash,created_at,updated_at
             FROM knowledge_pages ORDER BY id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(json!({
                "id":row.get::<_,String>(0)?,"kb_id":row.get::<_,String>(1)?,
                "page_type":row.get::<_,String>(2)?,"slug":row.get::<_,String>(3)?,
                "title":row.get::<_,String>(4)?,"summary":row.get::<_,String>(5)?,
                "content":row.get::<_,String>(6)?,"status":row.get::<_,String>(7)?,
                "revision":row.get::<_,i64>(8)?,"content_hash":row.get::<_,String>(9)?,
                "created_at":row.get::<_,String>(10)?,"updated_at":row.get::<_,String>(11)?,
            }))
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }).unwrap()
}

fn assert_raw_and_fk(db: &Db) {
    db.with_conn(|conn| {
        assert_eq!(
            conn.query_row(
                "SELECT content FROM knowledge_documents WHERE id='raw-doc'",
                [],
                |r| r.get::<_, String>(0)
            )?,
            "保留原始资料"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))?,
            0
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn knowledge_pages_roundtrip_every_field_in_full_and_quick_restore() {
    let source = memdb();
    seed_pages(&source);
    let expected = page_rows(&source);
    assert_eq!(expected.len(), 5);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, read, root) = write_then_read(&source, kind);
        assert_eq!(read.counts[TABLE], 5);
        let mut exported = spilled_rows(&read, TABLE);
        exported.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        assert_eq!(exported, expected);
        let target_root = root.join("target");
        std::fs::create_dir(&target_root).unwrap();
        let target = Db::open(&target_root.join("target.db")).unwrap();
        seed_pages(&target);
        target
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE knowledge_pages SET content='待替换旧页',revision=99",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let outcome = restore_bundle(
            &target_root,
            &target,
            &path,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_eq!(page_rows(&target), expected, "{kind:?}");
        assert_raw_and_fk(&target);
        drop(target);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn knowledge_pages_absent_from_older_full_and_quick_backup_restore_as_empty() {
    let source = memdb();
    seed_pages(&source);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, _, root) = write_then_read(&source, kind);
        let legacy = root.join("pre-v157.jsonl");
        common::rewrite_lines(&path, &legacy, |lines| {
            let header = lines.first_mut().unwrap();
            header["registry"]
                .as_array_mut()
                .unwrap()
                .retain(|rule| rule["table"].as_str() != Some(TABLE));
            assert!(header["totals"]
                .as_object_mut()
                .unwrap()
                .remove(TABLE)
                .is_some());
            assert!(lines.last_mut().unwrap()["counts"]
                .as_object_mut()
                .unwrap()
                .remove(TABLE)
                .is_some());
            lines.retain(|record| record["table"].as_str() != Some(TABLE));
        });
        let target_root = root.join("target");
        std::fs::create_dir(&target_root).unwrap();
        let target = Db::open(&target_root.join("target.db")).unwrap();
        seed_pages(&target);
        let outcome = restore_bundle(
            &target_root,
            &target,
            &legacy,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert!(
            page_rows(&target).is_empty(),
            "旧 {kind:?} 不得混入目标库的 Wiki 页"
        );
        assert_raw_and_fk(&target);
        drop(target);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn knowledge_pages_declared_but_missing_section_rejects_restore_before_writing() {
    let source = memdb();
    seed_pages(&source);
    let (path, _, root) = write_then_read(&source, BackupKind::Full);
    let incomplete = root.join("missing-wiki-section.jsonl");
    common::rewrite_lines(&path, &incomplete, |lines| {
        // registry 仍声明 knowledge_pages，去掉实际 section 并重算计数和完整性。
        lines.first_mut().unwrap()["totals"]
            .as_object_mut()
            .unwrap()
            .remove(TABLE);
        lines.last_mut().unwrap()["counts"]
            .as_object_mut()
            .unwrap()
            .remove(TABLE);
        lines.retain(|record| record["table"].as_str() != Some(TABLE));
    });
    let target_root = root.join("target");
    std::fs::create_dir(&target_root).unwrap();
    let target = Db::open(&target_root.join("target.db")).unwrap();
    seed_pages(&target);
    let expected = page_rows(&target);
    assert!(restore_bundle(
        &target_root,
        &target,
        &incomplete,
        &RestoreOptions::default()
    )
    .is_err());
    assert_eq!(page_rows(&target), expected);
    assert_raw_and_fk(&target);
    drop(target);
    std::fs::remove_dir_all(root).unwrap();
}
