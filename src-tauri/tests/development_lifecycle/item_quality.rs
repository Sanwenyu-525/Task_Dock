//! 开发事项逐条人工验收（v168）：记录只追加、范围变化待复验、归档只读。

use super::*;
use task_dock_lib::development_lifecycle::item_quality::{
    accept_item, read_item, ItemAcceptanceInput, ItemCriterionResult,
};
use task_dock_lib::development_lifecycle::quality_queue;

fn seed_item(db: &Db, id: &str, project: &str, status: &str) {
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO workspace_items(id,project_id,title,stage,status,sort_order,metadata_json,created_at,updated_at)
             VALUES (?1,?2,?3,'联调',?4,0,'{}','2026-12-05T00:00:00Z','2026-12-05T00:00:00Z')",
            rusqlite::params![id, project, format!("事项 {id}"), status],
        )?;
        Ok(())
    })
    .unwrap();
}

fn input(revision: &str, scope: &str, note: &str) -> ItemAcceptanceInput {
    ItemAcceptanceInput {
        operation_id: "op-item-review-1".into(),
        expected_revision: revision.into(),
        expected_scope_version: scope.into(),
        code_snapshot: "commit-abc123".into(),
        results: vec![ItemCriterionResult {
            criterion: "接口联调完成".into(),
            verdict: "pass".into(),
            note: note.into(),
        }],
    }
}

#[test]
fn item_review_round_trip_replay_and_stale_scope() {
    let db = setup();
    seed_item(&db, "it1", "a", "doing");
    let empty = read_item(&db, "a", "it1").unwrap();
    assert!(empty.history.is_empty());
    assert!(!empty.read_only);
    assert_eq!(empty.status_label, "进行中");
    assert!(!empty.revision.is_empty());
    assert!(!empty.scope_version.is_empty());

    let first = input(&empty.revision, &empty.scope_version, "");
    let id = accept_item(&db, "a", "it1", &first).unwrap();
    // 相同请求编号与内容重放返回原记录，不追加第二条。
    let replay = accept_item(&db, "a", "it1", &first).unwrap();
    assert_eq!(replay, id);

    let saved = read_item(&db, "a", "it1").unwrap();
    assert_eq!(saved.history.len(), 1);
    assert!(saved.history[0].current);
    assert!(saved.history[0].stale_reason.is_none());
    assert_eq!(saved.history[0].results[0].criterion, "接口联调完成");
    assert_eq!(saved.code_snapshot.as_deref(), Some("commit-abc123"));

    // 事项修订变化后，旧结论标为待复验；旧范围不能继续提交。
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_items SET title='改名后的联调事项', updated_at='2026-12-06T00:00:00Z' WHERE id='it1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let stale = read_item(&db, "a", "it1").unwrap();
    assert!(!stale.history[0].current);
    assert!(stale.history[0].stale_reason.is_some());
    // 已成功请求的原样重试只返回回执。新的操作必须按当前范围重新核验。
    assert_eq!(accept_item(&db, "a", "it1", &first).unwrap(), id);
    let mut stale_request = input(&empty.revision, &empty.scope_version, "");
    stale_request.operation_id = "op-stale-scope".into();
    let rejected = accept_item(&db, "a", "it1", &stale_request).unwrap_err();
    assert!(matches!(rejected, AppError::Conflict(_)), "{rejected:?}");

    let next = accept_item(
        &db,
        "a",
        "it1",
        &ItemAcceptanceInput {
            operation_id: "op-item-review-2".into(),
            expected_revision: stale.revision.clone(),
            expected_scope_version: stale.scope_version.clone(),
            code_snapshot: "commit-def456".into(),
            results: vec![ItemCriterionResult {
                criterion: "接口联调完成".into(),
                verdict: "fail".into(),
                note: "发现回归".into(),
            }],
        },
    )
    .unwrap();
    assert_ne!(next, id);
    let history = read_item(&db, "a", "it1").unwrap().history;
    assert_eq!(history.len(), 2);
    assert!(history[0].current);
    assert!(!history[1].current);
}

#[test]
fn item_review_validates_results_and_rejects_non_development_or_foreign_items() {
    let db = setup();
    seed_item(&db, "it1", "a", "todo");
    let base = read_item(&db, "a", "it1").unwrap();

    let missing_note = ItemAcceptanceInput {
        operation_id: "op-bad-1".into(),
        expected_revision: base.revision.clone(),
        expected_scope_version: base.scope_version.clone(),
        code_snapshot: "commit-abc".into(),
        results: vec![ItemCriterionResult {
            criterion: "联调完成".into(),
            verdict: "fail".into(),
            note: "  ".into(),
        }],
    };
    assert!(matches!(accept_item(&db, "a", "it1", &missing_note).unwrap_err(), AppError::Validation(_)));

    let duplicate = ItemAcceptanceInput {
        operation_id: "op-bad-2".into(),
        expected_revision: base.revision.clone(),
        expected_scope_version: base.scope_version.clone(),
        code_snapshot: "commit-abc".into(),
        results: vec![
            ItemCriterionResult { criterion: "同名条目".into(), verdict: "pass".into(), note: "".into() },
            ItemCriterionResult { criterion: "同名条目".into(), verdict: "waived".into(), note: "豁免".into() },
        ],
    };
    assert!(matches!(accept_item(&db, "a", "it1", &duplicate).unwrap_err(), AppError::Validation(_)));

    let empty_snapshot = ItemAcceptanceInput {
        operation_id: "op-bad-3".into(),
        expected_revision: base.revision.clone(),
        expected_scope_version: base.scope_version.clone(),
        code_snapshot: " ".into(),
        results: vec![ItemCriterionResult { criterion: "联调完成".into(), verdict: "pass".into(), note: "".into() }],
    };
    assert!(matches!(accept_item(&db, "a", "it1", &empty_snapshot).unwrap_err(), AppError::Validation(_)));

    seed_item(&db, "it-b", "b", "todo");
    assert!(matches!(read_item(&db, "a", "it-b").err().unwrap(), AppError::NotFound(_)));
    let foreign = read_item(&db, "b", "it-b").unwrap();
    let foreign_input = ItemAcceptanceInput {
        operation_id: "op-foreign".into(),
        expected_revision: foreign.revision.clone(),
        expected_scope_version: foreign.scope_version.clone(),
        code_snapshot: "commit-abc".into(),
        results: vec![ItemCriterionResult { criterion: "联调完成".into(), verdict: "pass".into(), note: "".into() }],
    };
    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_projects SET kind='novel' WHERE id='b'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(read_item(&db, "b", "it-b").err().unwrap(), AppError::Validation(_)));
    assert!(matches!(accept_item(&db, "b", "it-b", &foreign_input).err().unwrap(), AppError::Validation(_)));
}

#[test]
fn archived_item_or_project_is_read_only_for_reviews() {
    let db = setup();
    seed_item(&db, "it1", "a", "archived");
    let archived_item = read_item(&db, "a", "it1").unwrap();
    assert!(archived_item.read_only);
    let rejected = accept_item(
        &db,
        "a",
        "it1",
        &input(&archived_item.revision, &archived_item.scope_version, ""),
    )
    .unwrap_err();
    assert!(matches!(rejected, AppError::Forbidden(_)), "{rejected:?}");

    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='a'", [])?;
        Ok(())
    })
    .unwrap();
    seed_item(&db, "it2", "a", "todo");
    let archived_project = read_item(&db, "a", "it2").unwrap();
    assert!(archived_project.read_only);
    let rejected = accept_item(
        &db,
        "a",
        "it2",
        &input(&archived_project.revision, &archived_project.scope_version, ""),
    )
    .unwrap_err();
    assert!(matches!(rejected, AppError::Forbidden(_)), "{rejected:?}");
}

#[test]
fn quality_queue_lists_project_level_item_reviews() {
    let db = setup();
    seed_item(&db, "it1", "a", "doing");
    seed_item(&db, "it-archived", "a", "archived");
    seed_item(&db, "it-b", "b", "todo");
    let request = LifecycleRequest { workspace_project_id: "a".into(), ..Default::default() };

    let before = quality_queue::read(&db, &request).unwrap();
    assert_eq!(before.items_total, 1);
    assert!(!before.items_truncated);
    assert_eq!(before.items.len(), 1);
    assert_eq!(before.items[0].title, "事项 it1");
    assert_eq!(before.items[0].quality_state, "unrecorded");
    assert_eq!(before.items[0].r#ref.kind, "item");

    let current = read_item(&db, "a", "it1").unwrap();
    accept_item(&db, "a", "it1", &input(&current.revision, &current.scope_version, "")).unwrap();
    let after_accept = quality_queue::read(&db, &request).unwrap();
    assert_eq!(after_accept.items[0].quality_state, "current");
    assert!(after_accept.items[0].reviewed_revision.is_some());

    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_items SET status='done', updated_at='2026-12-07T00:00:00Z' WHERE id='it1'", [])?;
        Ok(())
    })
    .unwrap();
    let stale = quality_queue::read(&db, &request).unwrap();
    assert_eq!(stale.items[0].quality_state, "stale");
    assert!(stale.items[0].stale_reason.is_some());
}
