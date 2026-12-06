//! 删除任务只在当前设备执行，跨设备恢复必须令旧意图失效。

use super::*;

const TABLE: &str = "knowledge_managed_delete_jobs";

fn seed_job(db: &Db) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path,status,last_error)
             VALUES ('removed-kb','removed-doc','removed-kb/local-copy.txt','failed','local-error')",
            [],
        )?;
        Ok(())
    }).unwrap();
}

fn job_count(db: &Db) -> i64 {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM knowledge_managed_delete_jobs",
            [],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}

#[test]
fn knowledge_delete_jobs_are_empty_in_full_and_quick_backup_and_ignored_on_import() {
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let source = memdb();
        seed_job(&source);
        let (path, read, dir) = write_then_read(&source, kind);
        assert_eq!(read.counts[TABLE], 0);
        assert!(spilled_rows(&read, TABLE).is_empty());
        let text = std::fs::read_to_string(path).unwrap();
        assert!(!text.contains("removed-kb/local-copy.txt"));
        assert!(!text.contains("local-error"));
        // 即使旧程序或外部包携带删除任务，也不能在目标设备重新激活。
        std::fs::write(read.rows_dir.join(format!("{TABLE}.jsonl")),
            "{\"id\":99,\"kb_id\":\"other-kb\",\"doc_id\":\"other-doc\",\"managed_rel_path\":\"other-kb/copy.txt\",\"status\":\"pending\"}\n"
        ).unwrap();
        let target = memdb();
        seed_job(&target);
        import_read(&target, &read).unwrap();
        assert_eq!(job_count(&target), 0);
        assert_eq!(job_count(&source), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn knowledge_delete_jobs_are_cleared_when_restoring_an_older_extended_backup() {
    let source = memdb();
    let (path, _, dir) = write_then_read(&source, BackupKind::Full);
    let legacy = dir.join("before-v140.jsonl");
    common::rewrite_lines(&path, &legacy, |lines| {
        let header = lines.first_mut().unwrap();
        header["registry"]
            .as_array_mut()
            .unwrap()
            .retain(|rule| rule["table"].as_str() != Some(TABLE));
        header["totals"].as_object_mut().unwrap().remove(TABLE);
        lines.last_mut().unwrap()["counts"]
            .as_object_mut()
            .unwrap()
            .remove(TABLE);
        lines.retain(|record| record["table"].as_str() != Some(TABLE));
    });
    let read = read_bundle(&legacy, &dir.join("legacy-staging")).unwrap();
    let target = memdb();
    seed_job(&target);
    import_read(&target, &read).unwrap();
    assert_eq!(job_count(&target), 0);
    std::fs::remove_dir_all(dir).unwrap();
}
