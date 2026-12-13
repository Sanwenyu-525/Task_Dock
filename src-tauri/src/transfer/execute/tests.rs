//! 发送执行：预览、写入、终态回写、重试与撤销测试。

use super::*;
use crate::transfer::{store, TransferItemInput};

fn db() -> Db {
    Db::open_in_memory().expect("内存库应可用")
}

fn text_input(title: &str, body: &str) -> TransferItemInput {
    TransferItemInput {
        id: None,
        item_type: "text".into(),
        source_module: "clipboard".into(),
        source_id: String::new(),
        title: title.into(),
        description: String::new(),
        content: body.into(),
        payload: serde_json::json!({}),
        pinned: false,
    }
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("taskdock-plan-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("临时目录应可创建");
    dir
}

fn plan_of(db: &Db, ids: &[String], dir: &Path, options: &TransferOptions) -> Plan {
    db.with_conn(|conn| {
        let items = store::load_items_in_conn(conn, ids)?;
        build_plan(conn, Path::new("."), &items, dir, options)
    })
    .expect("规划应成功")
}

#[test]
fn rename_policy_keeps_both_files() {
    let dir = temp_dir("rename");
    std::fs::write(dir.join("说明.txt"), "旧内容").unwrap();
    let db = db();
    let id = store::add_items(&db, vec![text_input("说明", "新内容")])
        .unwrap()
        .items[0]
        .id
        .clone();
    let plan = plan_of(&db, &[id], &dir, &TransferOptions::default());
    assert_eq!(plan.written.len(), 1);
    assert_eq!(
        plan.written[0].name, "说明 (2).txt",
        "rename 必须让路到新文件名"
    );
    assert!(plan.skipped.is_empty());
    assert_eq!(plan.conflicts.len(), 1, "预览要提示同名冲突");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn skip_policy_reports_skipped_without_renaming() {
    let dir = temp_dir("skip");
    std::fs::write(dir.join("说明.txt"), "旧内容").unwrap();
    let db = db();
    let id = store::add_items(&db, vec![text_input("说明", "新内容")])
        .unwrap()
        .items[0]
        .id
        .clone();
    let options = TransferOptions {
        conflict: "skip".into(),
        ..TransferOptions::default()
    };
    let plan = plan_of(&db, &[id.clone()], &dir, &options);
    assert!(plan.written.is_empty(), "skip 不能提前改名再写入");
    assert_eq!(plan.skipped.len(), 1);
    assert_eq!(plan.skipped[0].name, "说明.txt");
    assert_eq!(plan.units(), 1);
    assert_eq!(
        std::fs::read_to_string(dir.join("说明.txt")).unwrap(),
        "旧内容"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn overwrite_policy_keeps_original_name() {
    let dir = temp_dir("overwrite");
    std::fs::write(dir.join("说明.txt"), "旧内容").unwrap();
    let db = db();
    let id = store::add_items(&db, vec![text_input("说明", "新内容")])
        .unwrap()
        .items[0]
        .id
        .clone();
    let options = TransferOptions {
        conflict: "overwrite".into(),
        ..TransferOptions::default()
    };
    let plan = plan_of(&db, &[id], &dir, &options);
    assert_eq!(plan.written.len(), 1);
    assert_eq!(
        plan.written[0].name, "说明.txt",
        "overwrite 必须覆盖原文件而不是改名"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn batch_internal_names_never_collide() {
    let dir = temp_dir("batch");
    let db = db();
    let first = store::add_items(&db, vec![text_input("同名", "内容 A")])
        .unwrap()
        .items[0]
        .id
        .clone();
    let second = store::add_items(&db, vec![text_input("同名", "内容 B")])
        .unwrap()
        .items[0]
        .id
        .clone();
    let ids = vec![first, second];

    let renamed = plan_of(&db, &ids, &dir, &TransferOptions::default());
    assert_eq!(renamed.written.len(), 2);
    assert_ne!(
        renamed.written[0].name, renamed.written[1].name,
        "批次内也要去重"
    );

    let skipped_options = TransferOptions {
        conflict: "skip".into(),
        ..TransferOptions::default()
    };
    let skipped = plan_of(&db, &ids, &dir, &skipped_options);
    assert_eq!(skipped.written.len(), 1);
    assert_eq!(skipped.skipped.len(), 1, "skip 策略下第二条如实跳过");

    let overwrite_options = TransferOptions {
        conflict: "overwrite".into(),
        ..TransferOptions::default()
    };
    let overwritten = plan_of(&db, &ids, &dir, &overwrite_options);
    assert_eq!(overwritten.written.len(), 2);
    assert_ne!(
        overwritten.written[0].name, overwritten.written[1].name,
        "overwrite 只针对磁盘已有文件，批次内两条不同内容不能互相覆盖"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn merged_text_counts_units_by_item() {
    let dir = temp_dir("merge");
    let db = db();
    let mut ids = Vec::new();
    for index in 0..3 {
        ids.push(
            store::add_items(
                &db,
                vec![text_input(&format!("片段{index}"), &format!("段落{index}"))],
            )
            .unwrap()
            .items[0]
                .id
                .clone(),
        );
    }
    let options = TransferOptions {
        text_mode: "merge".into(),
        ..TransferOptions::default()
    };
    let plan = plan_of(&db, &ids, &dir, &options);
    assert_eq!(plan.written.len(), 1, "三段文本合并成一个文件");
    assert_eq!(plan.written[0].item_ids.len(), 3);
    assert_eq!(plan.units(), 3, "进度单位按条目计，不是按文件数");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn directory_item_is_planned_as_directory_copy() {
    let dir = temp_dir("dircopy");
    let source = temp_dir("dirsrc");
    let db = db();
    let input = TransferItemInput {
        id: None,
        item_type: "directory".into(),
        source_module: "files".into(),
        source_id: source.to_string_lossy().to_string(),
        title: "子目录".into(),
        description: String::new(),
        content: String::new(),
        payload: serde_json::json!({ "path": source.to_string_lossy() }),
        pinned: false,
    };
    let id = store::add_items(&db, vec![input]).unwrap().items[0]
        .id
        .clone();
    let plan = plan_of(&db, &[id], &dir, &TransferOptions::default());
    assert_eq!(plan.copies.len(), 1);
    assert!(plan.copies[0].is_dir, "目录必须按目录复制");
    std::fs::remove_dir_all(&dir).ok();
    std::fs::remove_dir_all(&source).ok();
}

#[test]
fn missing_source_is_reported_not_silently_dropped() {
    let dir = temp_dir("missing");
    let db = db();
    // 加入时路径存在，规划前删除：必须出现在 unsupported，而不是被静默跳过。
    let source = temp_dir("vanish");
    let input = TransferItemInput {
        id: None,
        item_type: "file".into(),
        source_module: "files".into(),
        source_id: source.join("a.txt").to_string_lossy().to_string(),
        title: "a.txt".into(),
        description: String::new(),
        content: String::new(),
        payload: serde_json::json!({ "path": source.join("a.txt").to_string_lossy() }),
        pinned: false,
    };
    std::fs::write(source.join("a.txt"), "x").unwrap();
    let id = store::add_items(&db, vec![input]).unwrap().items[0]
        .id
        .clone();
    std::fs::remove_dir_all(&source).ok();

    let plan = plan_of(&db, &[id], &dir, &TransferOptions::default());
    assert_eq!(plan.copies.len(), 0);
    assert_eq!(plan.unsupported.len(), 1);
    let reason = &plan.unsupported[0].reason;
    assert!(
        reason.contains("失效") || reason.contains("不存在"),
        "失效来源必须给出原因，实际：{reason}"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn reserved_windows_name_falls_back_to_safe_name() {
    let dir = temp_dir("reserved");
    let mut names = NameBook::new();
    let name = names
        .claim(&dir, "CON.txt", fw::Conflict::Rename)
        .expect("保留名不能导致规划失败")
        .expect("应得到安全文件名");
    assert_ne!(name, "CON.txt");
    std::fs::remove_dir_all(&dir).ok();
}

#[path = "receipt_tests.rs"]
mod receipt_tests;
#[path = "reconciliation_tests.rs"]
mod reconciliation_tests;
