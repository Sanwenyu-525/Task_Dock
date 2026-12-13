//! 受管副本删除、持久化清理与原件边界回归。

use super::super::managed_file::remove_managed_copy;
use super::*;

struct ImportedCopy {
    doc_id: String,
    rel: String,
    original: PathBuf,
    copy: PathBuf,
}

fn imported_copy(db: &Db, data: &Path, kb_id: &str, name: &str) -> ImportedCopy {
    let original = data.join(format!("{name}.txt"));
    std::fs::write(&original, format!("{name} 的独立知识正文")).unwrap();
    let (_, doc_id) = import_file_impl(
        db,
        data,
        kb_id,
        original.to_str().unwrap(),
        "imported",
        None,
    )
    .unwrap();
    let doc_id = doc_id.unwrap();
    let rel: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT managed_rel_path FROM knowledge_documents WHERE id=?1",
                [&doc_id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    let copy = knowledge_root(data).join(&rel);
    ImportedCopy {
        doc_id,
        rel,
        original,
        copy,
    }
}

fn imported_folder_copy(db: &Db, data: &Path, kb_id: &str, name: &str) -> ImportedCopy {
    // Keep the importer-generated copy and reproduce the persisted shape of a
    // historical folder row; today's import wizard may label each child as file.
    let imported = imported_copy(db, data, kb_id, name);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE knowledge_documents SET source_kind='folder' WHERE id=?1",
            [&imported.doc_id],
        )?;
        Ok(())
    })
    .unwrap();
    imported
}

#[test]
fn deleting_imported_folder_document_cleans_copy_without_touching_original() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("cleanup-folder-document");
    let kb_id = kb(&db, "历史文件夹导入");
    let imported = imported_folder_copy(&db, &data, &kb_id, "folder-doc");
    let original = std::fs::read(&imported.original).unwrap();
    assert!(imported.copy.is_file());

    let report = delete_document_impl(&db, &data, &imported.doc_id).unwrap();

    assert!(report.deleted_copy);
    assert!(!imported.copy.exists());
    assert_eq!(std::fs::read(&imported.original).unwrap(), original);
    assert_eq!(
        cleanup_job(&db, &imported.doc_id),
        ("done".into(), 1, String::new())
    );
    assert_eq!(rows(&db, "knowledge_documents", "id", &imported.doc_id), 0);
    std::fs::remove_dir_all(data).unwrap();
}

#[test]
fn imported_folder_without_nonempty_managed_path_never_queues() {
    for path in [None, Some(""), Some(" ")] {
        for delete_base in [false, true] {
            let db = Db::open_in_memory().unwrap();
            let data = temp_dir("cleanup-no-path");
            let kb_id = kb(&db, "没有受管路径");
            let imported = imported_folder_copy(&db, &data, &kb_id, "missing-path");
            db.with_conn(|conn| {
                conn.execute(
                    "UPDATE knowledge_documents SET managed_rel_path=?2 WHERE id=?1",
                    params![imported.doc_id, path],
                )?;
                Ok(())
            })
            .unwrap();
            if delete_base {
                assert_eq!(
                    delete_base_impl(&db, &data, &kb_id).unwrap().deleted_copies,
                    0
                );
            } else {
                assert!(
                    !delete_document_impl(&db, &data, &imported.doc_id)
                        .unwrap()
                        .deleted_copy
                );
            }

            assert_eq!(
                rows(&db, "knowledge_managed_delete_jobs", "doc_id", &imported.doc_id),
                0
            );
            assert!(imported.copy.is_file(), "不可扫描目录或从原件路径猜测副本");
            assert!(imported.original.is_file());
            std::fs::remove_dir_all(data).unwrap();
        }
    }
}

fn execute(db: &Db, sql: &str) {
    db.with_conn(|conn| {
        conn.execute_batch(sql)?;
        Ok(())
    })
    .unwrap();
}

fn rows(db: &Db, table: &str, key: &str, id: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table} WHERE {key}=?1");
    db.with_read(|conn| Ok(conn.query_row(&sql, [id], |row| row.get(0))?))
        .unwrap()
}

fn block_copy_deletion(copy: &Path) -> PathBuf {
    std::fs::remove_file(copy).unwrap();
    std::fs::create_dir(copy).unwrap();
    let retained = copy.join("must-stay.txt");
    std::fs::write(&retained, "不得递归删除未知内容").unwrap();
    retained
}

fn cleanup_job(db: &Db, doc_id: &str) -> (String, i64, String) {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT status,attempts,last_error FROM knowledge_managed_delete_jobs WHERE doc_id=?1",
            [doc_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?)
    })
    .unwrap()
}

fn assert_failed_job(db: &Db, doc_id: &str, expected_attempts: i64) {
    let (status, attempts, error) = cleanup_job(db, doc_id);
    assert_eq!(status, "failed");
    assert_eq!(attempts, expected_attempts);
    assert!(!error.trim().is_empty(), "失败原因必须可诊断");
}

fn queue_cleanup(db: &Db, kb_id: &str, doc_id: &str, rel: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path,status) \
             VALUES (?1,?2,?3,'pending')",
            params![kb_id, doc_id, rel],
        )?;
        Ok(())
    })
    .unwrap();
}

fn add_file_link(db: &Db, doc_id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,created_at) \
             VALUES (?1,?2,'file','retained-original',?3)",
            params![uuid::Uuid::new_v4().to_string(), doc_id, now_iso()],
        )?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn document_and_base_cleanup_enqueue_and_delete_roll_back_together() {
    for (delete_base, reject_enqueue) in
        [(false, true), (false, false), (true, true), (true, false)]
    {
        let db = Db::open_in_memory().unwrap();
        let data = temp_dir("cleanup-rollback");
        let kb_id = kb(&db, "删除事务");
        let first = imported_copy(&db, &data, &kb_id, "first");
        let second = imported_copy(&db, &data, &kb_id, "second");
        add_file_link(&db, &first.doc_id);
        execute(
            &db,
            match (delete_base, reject_enqueue) {
                (false, true) => {
                    "CREATE TRIGGER reject_cleanup BEFORE INSERT ON knowledge_managed_delete_jobs \
                    BEGIN SELECT RAISE(ABORT,'reject cleanup enqueue'); END;"
                }
                (true, true) => {
                    "CREATE TRIGGER reject_cleanup BEFORE INSERT ON knowledge_managed_delete_jobs \
                    WHEN (SELECT COUNT(*) FROM knowledge_managed_delete_jobs) > 0 \
                    BEGIN SELECT RAISE(ABORT,'reject second enqueue'); END;"
                }
                (false, false) => {
                    "CREATE TRIGGER reject_cleanup BEFORE DELETE ON knowledge_documents \
                 BEGIN SELECT RAISE(ABORT,'reject document deletion'); END;"
                }
                (true, false) => {
                    "CREATE TRIGGER reject_cleanup AFTER DELETE ON knowledge_bases \
                    BEGIN SELECT RAISE(ABORT,'reject base deletion'); END;"
                }
            },
        );
        let result = if delete_base {
            delete_base_impl(&db, &data, &kb_id).map(|_| ())
        } else {
            delete_document_impl(&db, &data, &first.doc_id).map(|_| ())
        };
        assert!(result.is_err());
        assert!(db.with_read(|conn| read_base(conn, &kb_id)).is_ok());
        assert_eq!(rows(&db, "knowledge_documents", "kb_id", &kb_id), 2);
        assert_eq!(
            rows(&db, "knowledge_managed_delete_jobs", "kb_id", &kb_id),
            0
        );
        assert!(rows(&db, "knowledge_chunks", "kb_id", &kb_id) >= 2);
        assert_eq!(rows(&db, "knowledge_links", "doc_id", &first.doc_id), 1);
        for imported in [first, second] {
            assert!(imported.copy.is_file());
            assert!(imported.original.is_file());
        }
        std::fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn document_delete_commits_job_before_cascade_and_preserves_io_failure() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("cleanup-document-failure");
    let kb_id = kb(&db, "可重试清理");
    let imported = imported_copy(&db, &data, &kb_id, "blocked");
    add_file_link(&db, &imported.doc_id);
    let retained = block_copy_deletion(&imported.copy);
    execute(
        &db,
        "CREATE TRIGGER require_cleanup AFTER DELETE ON knowledge_documents \
        WHEN OLD.source_mode='imported' BEGIN \
        SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM knowledge_managed_delete_jobs \
        WHERE doc_id=OLD.id AND status='pending' AND attempts=0) \
        THEN RAISE(ABORT,'delete without pending cleanup') END; END;",
    );

    let report = delete_document_impl(&db, &data, &imported.doc_id).unwrap();
    assert!(!report.deleted_copy);
    assert!(db
        .with_read(|conn| read_doc(conn, &imported.doc_id))
        .is_err());
    assert_eq!(rows(&db, "knowledge_chunks", "doc_id", &imported.doc_id), 0);
    assert_eq!(rows(&db, "knowledge_links", "doc_id", &imported.doc_id), 0);
    assert_failed_job(&db, &imported.doc_id, 1);
    assert!(retained.is_file(), "清理不得递归删除未知目录");
    assert!(imported.original.is_file());
    std::fs::remove_dir_all(data).unwrap();
}

#[test]
fn base_delete_tracks_each_copy_and_continues_after_a_failed_item() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("cleanup-base-results");
    let kb_id = kb(&db, "逐项清理");
    let blocked = imported_folder_copy(&db, &data, &kb_id, "blocked");
    let healthy = imported_folder_copy(&db, &data, &kb_id, "healthy");
    let retained = block_copy_deletion(&blocked.copy);
    create_text_impl(&db, &kb_id, "数据库正文", "仅存在数据库的资料").unwrap();
    execute(
        &db,
        "CREATE TRIGGER require_cleanup AFTER DELETE ON knowledge_bases BEGIN \
        SELECT CASE WHEN (SELECT COUNT(*) FROM knowledge_managed_delete_jobs \
        WHERE kb_id=OLD.id AND status='pending' AND attempts=0) <> 2 \
        THEN RAISE(ABORT,'base delete without all jobs') END; END;",
    );

    let report = delete_base_impl(&db, &data, &kb_id).unwrap();
    assert_eq!(report.deleted_docs, 3, "返回实际删除的文档数");
    assert_eq!(report.deleted_copies, 1);
    assert_eq!(rows(&db, "knowledge_documents", "kb_id", &kb_id), 0);
    assert_eq!(
        rows(&db, "knowledge_managed_delete_jobs", "kb_id", &kb_id),
        2
    );
    assert_eq!(cleanup_job(&db, &blocked.doc_id).0, "failed");
    assert_eq!(
        cleanup_job(&db, &healthy.doc_id),
        ("done".into(), 1, String::new())
    );
    assert!(!healthy.copy.exists());
    assert!(retained.is_file());
    assert!(blocked.original.is_file());
    assert!(healthy.original.is_file());

    retry_managed_deletes(&db, &data).unwrap();
    assert_eq!(cleanup_job(&db, &blocked.doc_id).1, 2);
    assert_eq!(
        cleanup_job(&db, &healthy.doc_id).1,
        1,
        "已完成项不得重复执行"
    );
    std::fs::remove_dir_all(data).unwrap();
}

#[test]
fn failed_cleanup_survives_reopen_and_retry_is_idempotent() {
    let data = temp_dir("cleanup-reopen");
    let db_path = data.join("knowledge.sqlite");
    let db = Db::open(&db_path).unwrap();
    let kb_id = kb(&db, "重启恢复");
    let imported = imported_copy(&db, &data, &kb_id, "reopen");
    let retained = block_copy_deletion(&imported.copy);
    delete_document_impl(&db, &data, &imported.doc_id).unwrap();
    assert_eq!(cleanup_job(&db, &imported.doc_id).0, "failed");
    drop(db);

    std::fs::remove_file(retained).unwrap();
    std::fs::remove_dir(&imported.copy).unwrap();
    std::fs::write(&imported.copy, "现在可以删除的副本").unwrap();
    let db = Db::open(&db_path).unwrap();
    assert_eq!(cleanup_job(&db, &imported.doc_id).0, "failed");
    retry_managed_deletes(&db, &data).unwrap();
    assert_eq!(
        cleanup_job(&db, &imported.doc_id),
        ("done".into(), 2, String::new())
    );
    assert!(!imported.copy.exists());
    retry_managed_deletes(&db, &data).unwrap();
    assert_eq!(cleanup_job(&db, &imported.doc_id).1, 2);
    assert!(imported.original.is_file());
    drop(db);
    std::fs::remove_dir_all(data).unwrap();
}

#[test]
fn invalid_cleanup_jobs_retain_failures_without_touching_other_files() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("cleanup-invalid-jobs");
    let kb_id = kb(&db, "拒绝越界");
    let original = data.join("original.txt");
    std::fs::write(&original, "用户原件").unwrap();
    let other_kb = uuid::Uuid::new_v4().to_string();
    let foreign_rel = format!("{other_kb}/{}.txt", uuid::Uuid::new_v4());
    let foreign_copy = knowledge_root(&data).join(&foreign_rel);
    std::fs::create_dir_all(foreign_copy.parent().unwrap()).unwrap();
    std::fs::write(&foreign_copy, "其他知识库副本").unwrap();
    let invalid = [
        "../original.txt".to_string(),
        original.to_string_lossy().into_owned(),
        format!("{kb_id}/../original.txt"),
        format!("{kb_id}/{}.txt:stream", uuid::Uuid::new_v4()),
        foreign_rel,
    ];
    let mut doc_ids = Vec::new();
    for rel in invalid {
        let doc_id = uuid::Uuid::new_v4().to_string();
        queue_cleanup(&db, &kb_id, &doc_id, &rel);
        doc_ids.push(doc_id);
    }
    let healthy = uuid::Uuid::new_v4().to_string();
    queue_cleanup(
        &db,
        &kb_id,
        &healthy,
        &format!("{kb_id}/{}.txt", uuid::Uuid::new_v4()),
    );

    retry_managed_deletes(&db, &data).unwrap();
    for doc_id in doc_ids {
        assert_failed_job(&db, &doc_id, 1);
    }
    assert_eq!(
        cleanup_job(&db, &healthy),
        ("done".into(), 1, String::new()),
        "拒绝项不得阻断已不存在副本的幂等完成"
    );
    retry_managed_deletes(&db, &data).unwrap();
    assert_eq!(cleanup_job(&db, &healthy).1, 1, "完成项不得重复尝试");
    assert_eq!(std::fs::read_to_string(&original).unwrap(), "用户原件");
    assert_eq!(
        std::fs::read_to_string(&foreign_copy).unwrap(),
        "其他知识库副本"
    );
    std::fs::remove_dir_all(data).unwrap();
}

#[test]
fn retry_keeps_a_managed_path_reclaimed_by_an_active_document() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("cleanup-active-owner");
    let kb_id = kb(&db, "恢复文档所有权");
    let imported = imported_copy(&db, &data, &kb_id, "restored");
    let old_doc_id = uuid::Uuid::new_v4().to_string();
    queue_cleanup(&db, &kb_id, &old_doc_id, &imported.rel);

    retry_managed_deletes(&db, &data).unwrap();
    assert_failed_job(&db, &old_doc_id, 1);
    assert!(imported.copy.is_file());
    assert!(db
        .with_read(|conn| read_doc(conn, &imported.doc_id))
        .is_ok());
    assert!(imported.original.is_file());
    std::fs::remove_dir_all(data).unwrap();
}

#[test]
fn reference_rows_never_schedule_even_a_dirty_managed_path() {
    for delete_base in [false, true] {
        let db = Db::open_in_memory().unwrap();
        let data = temp_dir("cleanup-reference");
        let kb_id = kb(&db, "引用保留");
        let original = data.join("original.txt");
        std::fs::write(&original, "引用正文").unwrap();
        let (_, doc_id) = import_file_impl(
            &db,
            &data,
            &kb_id,
            original.to_str().unwrap(),
            "reference",
            None,
        )
        .unwrap();
        let doc_id = doc_id.unwrap();
        let rel = format!("{kb_id}/{}.txt", uuid::Uuid::new_v4());
        let unrelated = knowledge_root(&data).join(&rel);
        std::fs::create_dir_all(unrelated.parent().unwrap()).unwrap();
        std::fs::write(&unrelated, "引用行不拥有此文件").unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE knowledge_documents SET source_kind='folder',managed_rel_path=?2 WHERE id=?1",
                params![doc_id, rel],
            )?;
            Ok(())
        })
        .unwrap();

        if delete_base {
            let report = delete_base_impl(&db, &data, &kb_id).unwrap();
            assert_eq!(report.deleted_docs, 1);
            assert_eq!(report.deleted_copies, 0);
        } else {
            assert!(
                !delete_document_impl(&db, &data, &doc_id)
                    .unwrap()
                    .deleted_copy
            );
        }

        assert_eq!(
            rows(&db, "knowledge_managed_delete_jobs", "doc_id", &doc_id),
            0
        );
        assert_eq!(std::fs::read_to_string(&original).unwrap(), "引用正文");
        assert_eq!(
            std::fs::read_to_string(&unrelated).unwrap(),
            "引用行不拥有此文件"
        );
        std::fs::remove_dir_all(data).unwrap();
    }
}

#[test]
fn managed_delete_rejects_absolute_traversal_aliases_and_streams() {
    let data = temp_dir("cleanup-paths");
    let root = knowledge_root(&data);
    let kb_id = uuid::Uuid::new_v4().to_string();
    let name = format!("{}.txt", uuid::Uuid::new_v4());
    let valid_rel = format!("{kb_id}/{name}");
    assert!(!remove_managed_copy(&data, &kb_id, &valid_rel).unwrap());
    let valid_path = root.join(&kb_id).join(&name);
    std::fs::create_dir_all(valid_path.parent().unwrap()).unwrap();
    std::fs::write(&valid_path, "真正的受管副本").unwrap();
    assert!(remove_managed_copy(&data, &kb_id, &valid_rel).unwrap());
    assert!(!valid_path.exists());
    assert!(!remove_managed_copy(&data, &kb_id, &valid_rel).unwrap());
    for rel in [
        String::new(),
        ".".into(),
        "..".into(),
        format!("../{name}"),
        format!("{kb_id}/../{name}"),
        format!("{kb_id}/./{name}"),
        format!("{kb_id}//{name}"),
        format!("{kb_id}/{name}/"),
        format!("{kb_id}/nested/{name}"),
        format!("{kb_id}/{name}:stream"),
        format!("{kb_id}/{name}."),
        format!("{kb_id}/{name} "),
        format!(r"C:{kb_id}\{name}"),
        format!(r"C:\{kb_id}\{name}"),
        format!(r"\\server\share\{name}"),
        data.join(&name).to_string_lossy().into_owned(),
    ] {
        assert!(
            remove_managed_copy(&data, &kb_id, &rel).is_err(),
            "必须拒绝 {rel:?}"
        );
    }
    std::fs::remove_dir_all(data).unwrap();
}

#[cfg(any(windows, unix))]
fn directory_link(link: &Path, target: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let result = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .creation_flags(0x08000000)
            .output()
            .expect("启动无需管理员权限的 junction 夹具");
        assert!(
            result.status.success(),
            "创建 junction 夹具失败: {result:?}"
        );
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).expect("创建目录符号链接夹具");
}

#[cfg(any(windows, unix))]
#[test]
fn managed_delete_rejects_linked_root_and_base_directories() {
    for link_root in [true, false] {
        let data = temp_dir("cleanup-linked-root");
        let outside = temp_dir("cleanup-outside");
        let kb_id = uuid::Uuid::new_v4().to_string();
        let name = format!("{}.txt", uuid::Uuid::new_v4());
        let root = knowledge_root(&data);
        let target_directory = outside.join(&kb_id);
        std::fs::create_dir_all(&target_directory).unwrap();
        let original = target_directory.join(&name);
        std::fs::write(&original, "外部原件必须保留").unwrap();
        let (link, target) = if link_root {
            (root, outside.clone())
        } else {
            std::fs::create_dir_all(&root).unwrap();
            (root.join(&kb_id), target_directory)
        };
        directory_link(&link, &target);
        let rel = format!("{kb_id}/{name}");
        assert!(
            knowledge_root(&data).join(&rel).is_file(),
            "夹具须实际指向外部有效文件"
        );

        let result = remove_managed_copy(&data, &kb_id, &rel);
        assert_eq!(
            std::fs::read_to_string(&original).unwrap(),
            "外部原件必须保留"
        );
        #[cfg(windows)]
        std::fs::remove_dir(&link).unwrap();
        #[cfg(unix)]
        std::fs::remove_file(&link).unwrap();
        std::fs::remove_dir_all(data).unwrap();
        std::fs::remove_dir_all(outside).unwrap();
        assert!(result.is_err(), "知识根或库目录链接必须拒绝删除");
    }
}
