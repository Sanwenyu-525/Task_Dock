//! 文件工作空间测试分片 02/03。

use super::*;

#[test]
fn db_committed_but_archive_commit_fails_rolls_back_db_and_files() {
    let (_, source) = make_source_bundle("archive-fail", false);
    let root = temp_dir("archive-fail-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let archive_dir = crate::agents::retention::archive_dir(&root);
    std::fs::create_dir_all(&archive_dir).unwrap();
    // 目标已有同名归档，回滚必须还原原内容
    std::fs::write(archive_dir.join("a1.jsonl"), b"OLD-A1\n").unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_archive_at: Some(0),
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("归档"), "{}", err);
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(task_title(&db, "src-task").is_none());
    assert_eq!(
        std::fs::read(archive_dir.join("a1.jsonl")).unwrap(),
        b"OLD-A1\n",
        "被覆盖的归档必须回滚"
    );
    assert!(!archive_dir.join("a2.jsonl").exists(), "新建归档必须删除");
    assert!(marker(&db).is_none());
    assert_eq!(read_journal_state(&root), Some(RestoreState::RolledBack));
    // 回滚后可以立即重试
    let outcome = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert_eq!(task_title(&db, "src-task").as_deref(), Some("来源任务"));
    assert_eq!(
        std::fs::read(archive_dir.join("a1.jsonl")).unwrap(),
        b"{\"event\":1}\n"
    );
}

#[test]
fn mid_copy_archive_failure_restores_first_archive() {
    let (_, source) = make_source_bundle("mid-archive", false);
    let root = temp_dir("mid-archive-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let archive_dir = crate::agents::retention::archive_dir(&root);
    std::fs::create_dir_all(&archive_dir).unwrap();
    std::fs::write(archive_dir.join("a1.jsonl"), b"OLD-A1\n").unwrap();
    std::fs::write(archive_dir.join("a2.jsonl"), b"OLD-A2\n").unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_archive_at: Some(1),
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("归档"), "{}", err);
    assert_eq!(
        std::fs::read(archive_dir.join("a1.jsonl")).unwrap(),
        b"OLD-A1\n"
    );
    assert_eq!(
        std::fs::read(archive_dir.join("a2.jsonl")).unwrap(),
        b"OLD-A2\n"
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
}

#[test]
fn missing_asset_is_rejected() {
    let (_, source) = make_source_bundle("missing-asset", false);
    rewrite_bundle(&source.bundle, |values| {
        values.retain(|v| v.get("record").and_then(|r| r.as_str()) != Some("asset"));
    });
    let root = temp_dir("missing-asset-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap_err();
    assert!(err.to_string().contains("缺少剪贴板资产"), "{}", err);
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(marker(&db).is_none());
}

#[test]
fn wrong_asset_hash_is_rejected() {
    let (_, source) = make_source_bundle("wrong-asset", false);
    rewrite_bundle(&source.bundle, |values| {
        for value in values.iter_mut() {
            if value.get("record").and_then(|r| r.as_str()) == Some("asset") {
                value["data"] = Value::String("AAAA".into());
                value["size"] = Value::from(3);
                break;
            }
        }
    });
    let root = temp_dir("wrong-asset-target");
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("校验失败") || err.to_string().contains("大小"),
        "{}",
        err
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
}

#[test]
fn permission_denied_during_asset_commit_rolls_back() {
    let (_, source) = make_source_bundle("permission", false);
    let root = temp_dir("permission-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_asset_at: Some(0),
            io_error: Some(IoFault::PermissionDenied),
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("权限不足") || err.to_string().contains("回滚"),
        "{}",
        err
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(marker(&db).is_none());
    assert!(!root.join("clipboard/images/i1.png").exists());
}

#[test]
fn disk_full_during_archive_commit_rolls_back() {
    let (_, source) = make_source_bundle("diskfull", false);
    let root = temp_dir("diskfull-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_archive_at: Some(0),
            io_error: Some(IoFault::StorageFull),
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("磁盘空间不足") || err.to_string().contains("回滚"),
        "{}",
        err
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(!crate::agents::retention::archive_dir(&root)
        .join("a1.jsonl")
        .exists());
}

#[test]
fn file_locked_during_asset_commit_rolls_back() {
    let (_, source) = make_source_bundle("locked", false);
    let root = temp_dir("locked-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_asset_at: Some(1),
            io_error: Some(IoFault::FileLocked),
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("占用") || err.to_string().contains("回滚"),
        "{}",
        err
    );
    assert_eq!(task_title(&db, "orig-task").as_deref(), Some("原任务"));
    assert!(!root.join("clipboard/images/i1.png").exists());
}

#[test]
fn crash_after_db_commit_is_completed_on_restart() {
    let (_, source) = make_source_bundle("crash-db", false);
    let root = temp_dir("crash-db-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            crash_after_db_commit: true,
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("模拟进程中断"), "{}", err);
    // 数据库已提交、标记存在、文件尚未提交
    assert_eq!(task_title(&db, "src-task").as_deref(), Some("来源任务"));
    assert!(marker(&db).is_some());
    assert!(!root.join("clipboard/images/i1.png").exists());

    let recovered = recover_pending(&root, &db).unwrap().expect("应恢复");
    assert_eq!(recovered.action, "forward_completed");
    assert_eq!(task_title(&db, "src-task").as_deref(), Some("来源任务"));
    assert_eq!(
        std::fs::read(root.join("clipboard/images/i1.png")).unwrap(),
        b"PNG-IMAGE-1"
    );
    assert!(marker(&db).is_none());
    assert!(read_journal_state(&root).is_none());
}

#[test]
fn crash_mid_file_commit_resumes_without_duplicates() {
    let (_, source) = make_source_bundle("crash-file", false);
    let root = temp_dir("crash-file-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            crash_after_file: Some(0),
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("模拟进程中断"), "{}", err);
    assert!(root.join("clipboard/images/i1.png").exists());
    assert!(marker(&db).is_some());
    let recovered = recover_pending(&root, &db).unwrap().expect("应恢复");
    assert_eq!(recovered.action, "forward_completed");
    assert_eq!(
        std::fs::read(root.join("clipboard/thumbs/i1.png")).unwrap(),
        b"PNG-THUMB-1"
    );
    assert_eq!(
        std::fs::read(crate::agents::retention::archive_dir(&root).join("a2.jsonl")).unwrap(),
        b"{\"event\":2}\n"
    );
    let links: i64 = db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*) FROM clipboard_task_links WHERE id='ctl1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(links, 1);
    assert!(marker(&db).is_none());
}

#[test]
fn first_start_after_completed_restore_clears_marker() {
    let (_, source) = make_source_bundle("marker-pending", false);
    let root = temp_dir("marker-pending-target");
    std::fs::create_dir_all(root.join("clipboard")).unwrap();
    let db = make_target_db();
    let err = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(RestoreFaults {
            fail_marker_clear: true,
            ..Default::default()
        }),
    )
    .unwrap_err();
    assert!(err.to_string().contains("提交标记清理失败"), "{}", err);
    assert_eq!(task_title(&db, "src-task").as_deref(), Some("来源任务"));
    assert!(marker(&db).is_some());
    assert_eq!(read_journal_state(&root), Some(RestoreState::Completed));

    let recovered = recover_pending(&root, &db).unwrap().expect("应恢复");
    assert_eq!(recovered.action, "completed_cleanup");
    assert!(marker(&db).is_none());
    assert!(read_journal_state(&root).is_none());
    assert_eq!(
        std::fs::read(root.join("clipboard/images/i1.png")).unwrap(),
        b"PNG-IMAGE-1"
    );
}

#[test]
fn old_bundle_preserves_clipboard_and_links() {
    let (_, source) = make_source_bundle("legacy-bundle", false);
    // 构造旧格式：去掉扩展表 section 与资产，头标记 extended_modules=false
    rewrite_bundle(&source.bundle, |values| {
        for value in values.iter_mut() {
            if value.get("record").and_then(|r| r.as_str()) == Some("header") {
                value["extended_modules"] = Value::Bool(false);
                value["manifest_version"] = Value::from(1);
            }
        }
        values.retain(|v| {
            let record = v.get("record").and_then(|r| r.as_str()).unwrap_or("");
            if record == "asset" {
                return false;
            }
            if record == "section" {
                let table = v.get("table").and_then(|t| t.as_str()).unwrap_or("");
                if backup::is_extended_table(table) {
                    return false;
                }
            }
            true
        });
    });
    let root = temp_dir("legacy-bundle-target");
    let db = make_target_db();
    let now = now_iso();
    db.with_conn(|c| {
            c.execute(
                "INSERT INTO workspace_snapshots (id,task_id,name,note,source,item_count,created_at,updated_at)
                 VALUES ('ws1','orig-task','现场','','manual',0,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    let outcome = restore_bundle(
        &root,
        &db,
        &source.bundle,
        &restore_opts(Default::default()),
    )
    .unwrap();
    assert!(outcome.extended_preserved, "旧备份必须标记为保留扩展模块");
    assert_eq!(task_title(&db, "src-task").as_deref(), Some("来源任务"));
    let keep: i64 = db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id='keep-item'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(keep, 1, "旧备份不得删除剪贴板历史");
    let ws: Option<String> = db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT task_id FROM workspace_snapshots WHERE id='ws1'",
                [],
                |r| r.get(0),
            )
            .ok())
        })
        .unwrap();
    assert!(ws.is_none(), "被删除任务的现场关联按原语义置空");
    // 旧备份没有资产，不应因缺少 clipboard 目录而失败
    assert!(!root.join("clipboard/images/i1.png").exists());
}

#[test]
fn novel_inbox_preview_revision_cannot_cross_restore_epoch_even_for_identical_rows() {
    use crate::commands::{novel_draft_inbox as inbox, project_workspace as workspace};
    let root = temp_dir("novel-preview-epoch-target");
    let db = make_target_db();
    let project = workspace::workspace_project_save_impl(
        &db,
        None,
        "恢复后旧确认".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let chapter =
        workspace::novel_chapter_save_impl(&db, None, project.clone(), None, "章".into(), None)
            .unwrap()
            .id;
    workspace::novel_chapter_save_content_impl(&db, &chapter, "原稿".into()).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_draft_inbox
             (id,project_id,chapter_id,title,content,draft_saved_at,sent_at,created_at)
             VALUES ('draft-epoch',?1,?2,'手机标题','手机稿',100,100,100)",
            rusqlite::params![project, chapter],
        )?;
        Ok(())
    })
    .unwrap();
    let old = inbox::detail_impl(&db, "draft-epoch").unwrap();
    let bundle = root.join("same-data.json");
    backup::write_bundle(
        &db,
        BackupSources {
            archive_dir: None,
            clipboard_dir: None,
            shelf_dir: None,
            data_dir: None,
        },
        &bundle,
        BackupKind::Full,
    )
    .unwrap();

    // Successful restore of exactly the same original must not revive a pre-restore UI token.
    restore_bundle(&root, &db, &bundle, &restore_opts(Default::default())).unwrap();
    let fresh = inbox::detail_impl(&db, "draft-epoch").unwrap();
    assert_ne!(old.original_revision, fresh.original_revision);
    assert_eq!(old.original_content, fresh.original_content);
    assert!(inbox::apply_impl(&db, "draft-epoch", true, old.original_revision.as_deref()).is_err());

    // DB committed then a simulated I/O failure: rollback itself is another data epoch.
    let failed = restore_bundle(
        &root,
        &db,
        &bundle,
        &restore_opts(RestoreFaults {
            fail_after_db_commit: true,
            ..Default::default()
        }),
    );
    assert!(failed.is_err());
    assert_eq!(read_journal_state(&root), Some(RestoreState::RolledBack));
    let after = inbox::detail_impl(&db, "draft-epoch").unwrap();
    assert_ne!(fresh.original_revision, after.original_revision);
    assert_eq!(after.original_content, "原稿");
    assert_eq!(after.item.status, "pending");
    assert!(inbox::apply_merged_impl(
        &db,
        "draft-epoch",
        "旧预览",
        "旧正文",
        fresh.original_revision.as_deref()
    )
    .is_err());
    inbox::apply_impl(&db, "draft-epoch", true, after.original_revision.as_deref()).unwrap();
    assert_eq!(
        inbox::detail_impl(&db, "draft-epoch").unwrap().item.status,
        "applied"
    );
}
