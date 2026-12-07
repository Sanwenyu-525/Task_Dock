//! db 测试分片 07/07。

use super::*;

#[test]
fn v142_novel_export_scope_preserves_existing_book_and_manifest() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let next = MIGRATIONS.iter().position(|(v, _)| *v == 142).unwrap();
    apply_migrations(&conn, 0, &MIGRATIONS[..next]).unwrap();
    conn.execute_batch(
        "INSERT INTO workspace_projects (id,name,kind,created_at,updated_at)
         VALUES ('novel','旧稿','novel','2026-12-06','2026-12-06');
         INSERT INTO novel_exports (id,project_id,project_name,relative_path,file_name,format,
            encoding,content_sha256,byte_count,word_count,chapter_count,created_by,created_at)
         VALUES ('old-export','novel','旧稿','old.txt','old.txt','txt','utf-8','hash',20,2,1,'author','2026-12-06');
         INSERT INTO novel_export_chapters (export_id,project_id,position,chapter_id,chapter_title,
            revision_id,revision_no,content_sha256,word_count,char_count)
         VALUES ('old-export','novel',0,'chapter','旧章节','revision',3,'chapter-hash',2,2);",
    )
    .unwrap();

    apply_migrations(&conn, 141, &MIGRATIONS[next..=next]).unwrap();
    let historical: (String, String, i64) = conn
        .query_row(
            "SELECT scope_kind, revision_id, revision_no
         FROM novel_exports JOIN novel_export_chapters ON novel_exports.id = export_id
         WHERE novel_exports.id = 'old-export'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(historical, ("book".into(), "revision".into(), 3));
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(version, 142);
    assert!(conn
        .execute(
            "UPDATE novel_exports SET scope_kind='selection' WHERE id='old-export'",
            [],
        )
        .is_err());
}

#[test]
fn v50_agent_links_migration_adds_columns_and_preserves_v49_rows() {
    let dir = std::env::temp_dir().join(format!("td-mig50-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    let now = "2026-11-14T10:00:00+00:00";
    {
        let conn = Connection::open(&path).unwrap();
        // 只应用到 v49（v50 之前最后一条），模拟真实用户库
        let idx49 = MIGRATIONS.iter().position(|(v, _)| *v == 49).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx49 + 1]).unwrap();
        conn.execute(
            "INSERT INTO dev_handoff_packs
                 (id, task_id, title, version, content_md, source_summary, secret_scan, created_at)
                 VALUES ('pack-old', 'task-a', '旧交接包', 1, '# 内容', '{}', '{}', ?1)",
            [now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO dev_acceptance_records
                 (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                 VALUES ('acc-old', 'task', 'task-a', 'pass', '旧结论', '[]', ?1)",
            [now],
        )
        .unwrap();
    }

    let db = Db::open(&path).unwrap();
    db.with_conn(|c| {
        let version: i64 = c
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(AppError::from)?;
        assert_eq!(
            version,
            MIGRATIONS[MIGRATIONS.len() - 1].0,
            "升级后必须到最新版"
        );
        let pack_cols: Vec<String> = c
            .prepare("PRAGMA table_info(dev_handoff_packs)")
            .map_err(AppError::from)?
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(AppError::from)?
            .collect::<Result<_, _>>()
            .map_err(AppError::from)?;
        assert!(pack_cols.contains(&"agent_source_id".to_string()));
        assert!(pack_cols.contains(&"agent_session_external_id".to_string()));
        let acc_cols: Vec<String> = c
            .prepare("PRAGMA table_info(dev_acceptance_records)")
            .map_err(AppError::from)?
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(AppError::from)?
            .collect::<Result<_, _>>()
            .map_err(AppError::from)?;
        for col in [
            "agent_source_id",
            "agent_session_external_id",
            "agent_run_external_id",
        ] {
            assert!(acc_cols.contains(&col.to_string()), "缺少列 {col}");
        }
        let indexes: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_dev_handoff_packs_agent','idx_dev_acceptance_records_agent')",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(indexes, 2, "两个反向查询索引必须存在");

        // 旧行保留，新列 NULL（不是空串，不伪造「已关联」）
        let pack = c
            .query_row(
                "SELECT title, version, content_md, agent_source_id, agent_session_external_id
                     FROM dev_handoff_packs WHERE id = 'pack-old'",
                [],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .map_err(AppError::from)?;
        assert_eq!(pack, ("旧交接包".into(), 1, "# 内容".into(), None, None));
        let acc = c
            .query_row(
                "SELECT verdict, summary, agent_source_id, agent_session_external_id,
                            agent_run_external_id
                     FROM dev_acceptance_records WHERE id = 'acc-old'",
                [],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .map_err(AppError::from)?;
        assert_eq!(acc, ("pass".into(), "旧结论".into(), None, None, None));
        Ok::<_, AppError>(())
    })
    .unwrap();
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}
#[test]
fn v121_collection_notes_v2_migration_is_additive_and_tolerates_legacy_duplicates() {
    let dir = std::env::temp_dir().join(format!("td-mig121-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let idx121 = MIGRATIONS.iter().position(|(v, _)| *v == 121).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx121]).unwrap();
        // 历史库可能已有重名分区：v121 不建唯一索引，升级不能整库失败。
        conn.execute(
            "INSERT INTO shelf_groups (id, name, builtin, sort_order, created_at) \
                 VALUES ('legacy-a', '重名分区', 0, 90, '2026-01-01T00:00:00Z'), \
                        ('legacy-b', '重名分区', 0, 91, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }

    let db = Db::open(&path).unwrap();
    db.with_conn(|c| {
        let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0);
        let shelf_cols: Vec<String> = c
            .prepare("PRAGMA table_info(shelf_groups)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<_, _>>()?;
        assert!(shelf_cols.contains(&"icon_key".to_string()));
        assert!(shelf_cols.contains(&"color_token".to_string()));

        let note_cols: Vec<String> = c
            .prepare("PRAGMA table_info(notes)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<_, _>>()?;
        assert!(note_cols.contains(&"category_id".to_string()));

        let tables: Vec<String> = c
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN \
                     ('note_categories', 'note_tags', 'note_capture_sources', \
                      'note_shelf_links', 'capture_shelf_deliveries')",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<_, _>>()?;
        assert_eq!(tables.len(), 5, "五张 V2 关系/分类表都应存在: {:?}", tables);

        let duplicate_groups: i64 = c.query_row(
            "SELECT COUNT(*) FROM shelf_groups WHERE name = '重名分区' COLLATE NOCASE",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(duplicate_groups, 2, "历史重名分区必须原样保留");
        Ok::<_, AppError>(())
    })
    .unwrap();
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}
