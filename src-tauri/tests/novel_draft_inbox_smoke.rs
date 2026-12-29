//! 手机草稿自动同步 → 桌面端收件箱 → 套用 / 退回 的跨层冒烟测试。
//!
//! 走真实的 `apply_push` 协议入口与 `novel_draft_inbox` 命令实现，不依赖
//! `#[cfg(test)]` 模块，避免被仓库里无关测试文件的编译错误阻塞。

use serde_json::{json, Map, Value};
use task_dock_lib::commands::novel_draft_inbox::{apply_impl, detail_impl, list_impl, reject_impl};
use task_dock_lib::db::Db;
use task_dock_lib::mobile_sync::sync::{apply_push, SyncOp};

fn test_db() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
             VALUES ('p1', '雾港纪事', 'novel', 'active', '', NULL, '',
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at)
             VALUES ('v1', 'p1', '第一卷', 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES ('c1', 'p1', 'v1', '雾里的灯塔', '初稿正文', 4, 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    db
}

fn draft_op(op_id: &str, project_id: &str, chapter_id: &str, title: &str, content: &str, base: Option<i64>) -> SyncOp {
    let patch: Map<String, Value> = json!({
        "projectId": project_id,
        "chapterId": chapter_id,
        "title": title,
        "content": content,
        "draftSavedAt": 1000,
        "baseUpdatedAt": base,
        "sentAt": 1000
    })
    .as_object()
    .cloned()
    .unwrap();
    SyncOp {
        op_id: op_id.into(),
        entity: "novel_draft".into(),
        id: format!("{project_id}:{chapter_id}"),
        base_rev: 0,
        patch,
        deleted: false,
        base_fields: Map::new(),
    }
}

fn original(db: &Db) -> (String, String, i64) {
    db.with_conn(|conn| {
        Ok(conn.query_row(
            "SELECT title, content, word_count FROM novel_chapters WHERE id = 'c1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?)
    })
    .unwrap()
}

#[test]
fn push_lands_in_inbox_and_same_chapter_keeps_only_latest_snapshot() {
    let db = test_db();
    let first = apply_push(&db, "device-1", &[draft_op("op-1", "p1", "c1", "第一章 手机改", "手机第一版", None)]).unwrap();
    assert_eq!(first.ack, vec!["op-1".to_string()]);
    assert!(first.conflicts.is_empty());

    let listed = list_impl(&db, Some("p1".into()), true).unwrap();
    assert_eq!(listed.items.len(), 1);
    let item = &listed.items[0];
    assert_eq!(item.status, "pending");
    assert_eq!(item.proposed_title, "第一章 手机改");
    assert_eq!(item.chapter_title, "雾里的灯塔");
    assert!(item.original_exists);
    assert!(!item.has_conflict);
    assert_eq!(original(&db), ("雾里的灯塔".into(), "初稿正文".into(), 4), "未套用前不得改原稿");

    // 同章第二次自动同步：只保留最新 pending，旧快照置 superseded 不再展示。
    let second = apply_push(&db, "device-1", &[draft_op("op-2", "p1", "c1", "第一章 手机改", "手机第二版正文", None)]).unwrap();
    assert_eq!(second.ack, vec!["op-2".to_string()]);
    let listed = list_impl(&db, Some("p1".into()), true).unwrap();
    assert_eq!(listed.items.len(), 1);
    assert_eq!(listed.items[0].id, "op-2");
    assert_eq!(detail_impl(&db, "op-2").unwrap().content, "手机第二版正文");
    assert!(detail_impl(&db, "op-1").is_err(), "被新快照替换的旧记录不再可选");
    let superseded: String = db
        .with_conn(|conn| {
            Ok(conn.query_row("SELECT status FROM novel_draft_inbox WHERE id = 'op-1'", [], |row| row.get(0))?)
        })
        .unwrap();
    assert_eq!(superseded, "superseded");
    assert_eq!(original(&db), ("雾里的灯塔".into(), "初稿正文".into(), 4));
}

#[test]
fn invalid_patch_is_rejected_without_landing_or_acking() {
    let db = test_db();
    let mut bad = draft_op("op-bad", "p1", "c1", "   ", "正文", None);
    bad.patch.insert("title".into(), json!("   "));
    let result = apply_push(&db, "device-1", &[bad]).unwrap();
    assert!(result.ack.is_empty());
    assert_eq!(result.conflicts.len(), 1);
    assert_eq!(result.conflicts[0].reason, "invalid_patch");

    let deleted = {
        let mut op = draft_op("op-del", "p1", "c1", "标题", "正文", None);
        op.deleted = true;
        op
    };
    let result = apply_push(&db, "device-1", &[deleted]).unwrap();
    assert!(result.ack.is_empty());
    assert_eq!(result.conflicts[0].reason, "invalid_patch");
    assert!(list_impl(&db, None, true).unwrap().items.is_empty());
}

#[test]
fn conflict_requires_explicit_confirmation_then_apply_updates_original() {
    let db = test_db();
    // 手机编辑时的原稿基线（1ms）与桌面端原稿更新时间不一致 → 冲突。
    apply_push(&db, "device-1", &[draft_op("op-c", "p1", "c1", "雾里的灯塔（修订）", "手机改写后的正文", Some(1))]).unwrap();
    let listed = list_impl(&db, None, true).unwrap();
    assert!(listed.items[0].has_conflict);

    let revision = detail_impl(&db, "op-c")
        .unwrap()
        .original_revision
        .expect("存在原章节时应提供准确预览令牌");
    let rejected = apply_impl(&db, "op-c", false, Some(&revision)).unwrap_err();
    assert!(format!("{rejected:?}").contains("draft_conflict"), "未确认冲突不得覆盖：{rejected:?}");
    assert_eq!(original(&db), ("雾里的灯塔".into(), "初稿正文".into(), 4));

    assert!(apply_impl(&db, "op-c", true, None).is_err());
    assert_eq!(original(&db), ("雾里的灯塔".into(), "初稿正文".into(), 4));
    let applied = apply_impl(&db, "op-c", true, Some(&revision)).unwrap();
    assert_eq!(applied.chapter_id, "c1");
    assert_eq!(applied.content_sha256.len(), 64);
    assert_eq!(original(&db).0, "雾里的灯塔（修订）");
    assert_eq!(original(&db).1, "手机改写后的正文");

    let listed = list_impl(&db, None, true).unwrap();
    assert_eq!(listed.items[0].status, "applied");
    assert!(listed.items[0].resolved_at.is_some());
    let applied_detail = detail_impl(&db, "op-c").unwrap();
    assert!(apply_impl(&db, "op-c", true, applied_detail.original_revision.as_deref()).is_err(), "已套用记录不得重复套用");
}

#[test]
fn reject_keeps_original_and_deleted_chapter_still_kept_in_inbox() {
    let db = test_db();
    apply_push(&db, "device-1", &[draft_op("op-r", "p1", "c1", "手机标题", "手机正文", None)]).unwrap();
    reject_impl(&db, "op-r", None, None).unwrap();
    assert_eq!(original(&db), ("雾里的灯塔".into(), "初稿正文".into(), 4));
    let listed = list_impl(&db, None, true).unwrap();
    assert_eq!(listed.items[0].status, "rejected");
    assert!(reject_impl(&db, "op-r", None, None).is_err(), "已退回记录不得重复退回");

    // 原章节被删除后：草稿仍保留在收件箱，但不能套用，可退回。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id = 'c1'", [])?;
        Ok(())
    })
    .unwrap();
    apply_push(&db, "device-1", &[draft_op("op-d", "p1", "c1", "新标题", "新正文", None)]).unwrap();
    let detail = detail_impl(&db, "op-d").unwrap();
    assert!(!detail.item.original_exists);
    assert_eq!(detail.original_content, "");
    assert!(detail.original_revision.is_none());
    let missing = apply_impl(&db, "op-d", true, detail.original_revision.as_deref()).unwrap_err();
    assert!(format!("{missing:?}").contains("原章节不存在或已被删除"));
    reject_impl(&db, "op-d", Some("章节已删除"), Some("请重新生成")).unwrap();
    let detail = detail_impl(&db, "op-d").unwrap();
    assert_eq!(detail.item.resolution_reason.as_deref(), Some("章节已删除"));
    assert_eq!(detail.item.resolution_note.as_deref(), Some("请重新生成"));
}