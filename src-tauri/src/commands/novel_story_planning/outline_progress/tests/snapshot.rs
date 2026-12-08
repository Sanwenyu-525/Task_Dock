use super::*;

#[test]
fn outline_progress_connection_core_observes_one_wal_snapshot_during_concurrent_write() {
    let path = std::env::temp_dir().join(format!(
        "taskdock-outline-progress-{}.db",
        uuid::Uuid::new_v4()
    ));
    {
        let db = Db::open(&path).unwrap();
        let own = project(&db, "novel");
        db.with_transaction(|conn| {
            volume(conn, &own, "volume", 0, "2026-12-01");
            chapter(
                conn,
                &own,
                "chapter",
                Some("volume"),
                0,
                "2026-12-01",
                "旧稿",
            );
            node(
                conn,
                &own,
                "node",
                None,
                "chapter_ref",
                "planned",
                Some("chapter"),
            );
            Ok(())
        })
        .unwrap();
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let before = outline_progress_read_in_conn(&tx, &own)?;
            db.with_transaction(|writer| {
                writer.execute(
                    "UPDATE novel_volumes SET title='新卷名' WHERE id='volume'",
                    [],
                )?;
                writer.execute(
                    "UPDATE novel_chapters SET content='新稿更多',word_count=4 WHERE id='chapter'",
                    [],
                )?;
                writer.execute(
                    "UPDATE novel_outline_nodes SET status='written' WHERE id='node'",
                    [],
                )?;
                touch_outline(
                    writer,
                    &own,
                    &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
                )?;
                Ok(())
            })?;
            let same_snapshot = outline_progress_read_in_conn(&tx, &own)?;
            assert_eq!(
                serde_json::to_value(&same_snapshot).unwrap(),
                serde_json::to_value(&before).unwrap()
            );
            tx.commit()?;
            Ok(())
        })
        .unwrap();
        let fresh = outline_progress_read_impl(&db, &own).unwrap();
        assert_eq!(fresh.volumes[0].title, "新卷名");
        assert_eq!(fresh.chapters[0].volume_title.as_deref(), Some("新卷名"));
        assert_eq!(fresh.chapters[0].word_count, 4);
        assert_eq!(fresh.nodes[0].status, "written");
        assert!(fresh.outline_revision > 0);
    }
    // 只清理本测试创建的三个唯一文件，不递归删除临时目录。
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
}
