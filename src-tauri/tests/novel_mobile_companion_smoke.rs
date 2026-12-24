//! 第二批 E–H：手机草稿基线/审校关联、合并套用、退回理由、
//! novel_companion 只读同步与审校意见手机复核的跨层冒烟。
//!
//! 走真实迁移（含 v172）、`apply_push` 协议入口、pull 分发与命令实现。

use serde_json::{json, Map, Value};
use task_dock_lib::commands::novel_draft_inbox::{
    apply_merged_impl, detail_impl, list_impl,
};
use task_dock_lib::commands::novel_mobile_companion::{
    get_impl, mobile_drafts_impl, push_impl, review_resolve_impl,
};
use task_dock_lib::db::Db;
use task_dock_lib::mobile_sync::sync::{
    apply_push, pull_with_entities, SyncOp,
};

const CHAPTER_CONTENT: &str = "第一段是开篇文字。\n\n第二段包含关键证据文字，需要定位段落。\n\n第三段收尾。";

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
             VALUES ('c1', 'p1', 'v1', '雾里的灯塔', ?1, 12, 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [CHAPTER_CONTENT],
        )?;
        // 一个人物 + 一个地点（世界观条目）+ 章节引用。
        conn.execute(
            "INSERT INTO novel_characters
               (id, project_id, name, aliases, faction, intro, appearance, sort_order, created_at, updated_at)
             VALUES ('char-1', 'p1', '老周', '周伯,守塔人', '灯塔守夜人',
                     '守塔三十年的老人。', '花白短发，背微驼', 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_worldview_entries
               (id, project_id, name, kind, description, sort_order, created_at, updated_at)
             VALUES ('loc-1', 'p1', '旧码头', '地点', '退潮后露出的木栈桥。', 0,
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_entity_refs
               (id, project_id, chapter_id, entity_type, entity_id, created_at)
             VALUES ('ref-1', 'p1', 'c1', 'character', 'char-1',
                     '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_entity_refs
               (id, project_id, chapter_id, entity_type, entity_id, created_at)
             VALUES ('ref-2', 'p1', 'c1', 'worldview', 'loc-1',
                     '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        // 审校轮次 + 两条意见（i1 能定位段落，i2 定位不到）。
        conn.execute(
            "INSERT INTO novel_review_rounds
               (id, project_id, round_no, name, created_at, updated_at)
             VALUES ('r1', 'p1', 1, '第一轮审校',
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_review_issues
               (id, project_id, round_id, chapter_id, issue_type, severity,
                title, description, evidence, status, source, created_at, updated_at)
             VALUES ('i1', 'p1', 'r1', 'c1', 'continuity', 'high',
                     '年龄前后不一致', '第一章与本章年龄冲突。',
                     '第二段包含关键证据文字，需要定位段落。', 'open', 'rule',
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_review_issues
               (id, project_id, round_id, chapter_id, issue_type, severity,
                title, description, evidence, status, source, created_at, updated_at)
             VALUES ('i2', 'p1', 'r1', 'c1', 'language', 'low',
                     '错别字', '某句用词错误。',
                     '一段在正文中完全不存在的证据句子。', 'open', 'human',
                     '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    db
}

fn draft_op(
    op_id: &str,
    title: &str,
    content: &str,
    base_content: Option<&str>,
    review_issue_ids: Option<Vec<&str>>,
) -> SyncOp {
    let mut patch = Map::new();
    patch.insert("projectId".into(), json!("p1"));
    patch.insert("chapterId".into(), json!("c1"));
    patch.insert("title".into(), json!(title));
    patch.insert("content".into(), json!(content));
    patch.insert("draftSavedAt".into(), json!(1000));
    patch.insert("sentAt".into(), json!(1000));
    if let Some(base) = base_content {
        patch.insert("baseContent".into(), json!(base));
    }
    if let Some(ids) = review_issue_ids {
        patch.insert(
            "reviewIssueIds".into(),
            json!(ids.into_iter().collect::<Vec<_>>()),
        );
    }
    SyncOp {
        op_id: op_id.into(),
        entity: "novel_draft".into(),
        id: "p1:c1".into(),
        base_rev: 0,
        patch,
        deleted: false,
        base_fields: Map::new(),
    }
}

#[test]
fn push_persists_base_content_and_review_issue_ids_and_detail_exposes_them() {
    let db = test_db();
    let base = "旧的基线正文";
    let result = apply_push(
        &db,
        "device-1",
        &[draft_op(
            "op-base",
            "手机标题",
            "手机正文",
            Some(base),
            Some(vec!["i1", "i2"]),
        )],
    )
    .unwrap();
    assert_eq!(result.ack, vec!["op-base".to_string()]);
    assert!(result.conflicts.is_empty());

    let list = list_impl(&db, Some("p1".into()), true).unwrap();
    let item = &list.items[0];
    assert!(item.has_baseline);
    assert_eq!(item.review_issue_ids, vec!["i1", "i2"]);
    assert_eq!(item.resolution_reason, None);
    assert_eq!(item.resolution_note, None);
    assert!(!item.merged);

    let detail = detail_impl(&db, "op-base").unwrap();
    assert_eq!(detail.base_content, base);
    // 未单独存基线标题：原章节仍在，回退当前章节标题。
    assert_eq!(detail.base_title, "雾里的灯塔");
    assert_eq!(detail.item.review_issue_ids, vec!["i1", "i2"]);

    // 原始列确实落库（含默认值列）。
    db.with_conn(|conn| {
        let (base_content, ids, reason, note, merged): (
            String,
            String,
            String,
            String,
            i64,
        ) = conn.query_row(
            "SELECT base_content, review_issue_ids, resolution_reason,
                    resolution_note, merged
               FROM novel_draft_inbox WHERE id = 'op-base'",
            [],
            |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))
            },
        )?;
        assert_eq!(base_content, base);
        assert_eq!(ids, r#"["i1","i2"]"#);
        assert_eq!(reason, "");
        assert_eq!(note, "");
        assert_eq!(merged, 0);
        Ok(())
    })
    .unwrap();

    // 无基线草稿：hasBaseline=false、baseContent 为空串。
    apply_push(
        &db,
        "device-1",
        &[draft_op("op-nobase", "新标题", "新正文", None, None)],
    )
    .unwrap();
    let detail = detail_impl(&db, "op-nobase").unwrap();
    assert!(!detail.item.has_baseline);
    assert_eq!(detail.base_content, "");
    assert!(detail.item.review_issue_ids.is_empty());
}

#[test]
fn apply_merged_writes_chapter_and_marks_merged() {
    let db = test_db();
    apply_push(
        &db,
        "device-1",
        &[draft_op("op-m", "待合并标题", "待合并正文", Some("旧基线"), None)],
    )
    .unwrap();

    // 无冲突基线时普通 apply 仍可用；这里走合并确认入口。
    let result = apply_merged_impl(&db, "op-m", "合并后的标题", "合并后的正文").unwrap();
    assert_eq!(result.chapter_id, "c1");

    db.with_conn(|conn| {
        let (title, content): (String, String) = conn.query_row(
            "SELECT title, content FROM novel_chapters WHERE id = 'c1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(title, "合并后的标题");
        assert_eq!(content, "合并后的正文");

        let (status, merged, reason): (String, i64, String) = conn.query_row(
            "SELECT status, merged, resolution_reason
               FROM novel_draft_inbox WHERE id = 'op-m'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        assert_eq!(status, "applied");
        assert_eq!(merged, 1);
        assert_eq!(reason, "merged");
        Ok(())
    })
    .unwrap();

    let detail = detail_impl(&db, "op-m").unwrap();
    assert!(detail.item.merged);
    assert_eq!(detail.item.resolution_reason.as_deref(), Some("merged"));

    // 已处理记录不能重复合并。
    assert!(apply_merged_impl(&db, "op-m", "x", "y").is_err());
}

#[test]
fn companion_push_writes_change_and_pull_delivers_payload() {
    let db = test_db();

    let pushed = push_impl(&db, "p1").unwrap();
    assert_eq!(pushed["counts"]["characters"], 1);
    assert_eq!(pushed["counts"]["locations"], 1);
    assert_eq!(pushed["counts"]["reviewIssues"], 2);
    let changes = pushed["changes"].as_array().unwrap();
    assert!(changes
        .iter()
        .any(|c| c.as_str().unwrap().starts_with("新增人物：老周")));
    assert!(changes
        .iter()
        .any(|c| c.as_str().unwrap().starts_with("新增审校意见：")));

    // sync_changes 有一条 novel_companion 日志。
    let change_count: i64 = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM sync_changes
                  WHERE entity = 'novel_companion' AND id = 'p1' AND deleted = 0",
                [],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .unwrap();
    assert_eq!(change_count, 1);

    // pull 声明 novel_companion 能力后能拿到整包 payload。
    let page = pull_with_entities(
        &db,
        0,
        100,
        None,
        &["novel_companion".to_string()],
    )
    .unwrap();
    let companion = page
        .changes
        .iter()
        .find(|change| change.entity == "novel_companion" && change.id == "p1")
        .expect("pull 应包含 novel_companion 变更");
    let payload_text = companion.fields["payload"]
        .as_str()
        .expect("payload 为 JSON 字符串");
    let payload: Value = serde_json::from_str(payload_text).unwrap();
    assert_eq!(payload["version"], 1);
    assert_eq!(payload["projectId"], "p1");
    assert!(payload["generatedAt"].as_i64().unwrap() > 0);

    // 手机解析器要求 aliases 为数组、chapterCast 在顶层（同时 settings 内也有）。
    let character = &payload["settings"]["characters"][0];
    assert_eq!(character["aliases"], json!(["周伯", "守塔人"]));
    assert_eq!(character["chapterIds"], json!(["c1"]));
    assert_eq!(
        character["relations"].as_array().unwrap().len(),
        0
    );
    assert_eq!(payload["settings"]["chapterCast"]["c1"]["characterIds"], json!(["char-1"]));
    assert_eq!(payload["chapterCast"]["c1"]["locationIds"], json!(["loc-1"]));
    assert_eq!(payload["settings"]["chapterCast"]["c1"]["locationIds"], json!(["loc-1"]));

    // 段落定位：i1 命中第 2 段（下标 1），i2 找不到为 null。
    let issues = payload["reviewIssues"].as_array().unwrap();
    let i1 = issues.iter().find(|i| i["id"] == "i1").unwrap();
    let i2 = issues.iter().find(|i| i["id"] == "i2").unwrap();
    assert_eq!(i1["paragraphIndex"], json!(1));
    assert_eq!(i2["paragraphIndex"], Value::Null);
    assert_eq!(i1["type"], "continuity");
    assert_eq!(i1["chapterTitle"], "雾里的灯塔");
    assert!(i1["updatedAt"].as_i64().is_some());

    // GET 实时状态：已推送、changes 为已推送内容、syncedDevices=0。
    let state = get_impl(&db, "p1").unwrap();
    assert_eq!(state["projectName"], "雾港纪事");
    assert!(state["pushedAt"].as_i64().is_some());
    assert!(state["generatedAt"].as_i64().is_some());
    assert_eq!(state["syncedDevices"], 0);
    assert!(!state["changes"].as_array().unwrap().is_empty());
    // 实时数据与已推送一致，changedSincePushed 为空。
    assert!(state["changedSincePushed"].as_array().unwrap().is_empty());
    // 桌面 GET 的 aliases 沿用字符串形态（TS 契约）。
    assert_eq!(
        state["settings"]["characters"][0]["aliases"],
        Value::String("周伯,守塔人".to_string())
    );

    // 无内容变化的再次推送：变化说明为“无内容变化”。
    let second = push_impl(&db, "p1").unwrap();
    let second_changes = second["changes"].as_array().unwrap();
    assert!(
        second_changes
            .iter()
            .any(|c| c.as_str().unwrap() == "已更新手机快照（无内容变化）"),
        "二次推送变化应为无内容变化：{second_changes:?}"
    );
}

#[test]
fn review_resolve_sets_fixed_writes_history_and_repushes() {
    let db = test_db();
    // 先关联一条手机草稿。
    apply_push(
        &db,
        "device-1",
        &[draft_op(
            "op-i1",
            "针对意见的修改",
            "正文调整",
            Some("基线"),
            Some(vec!["i1"]),
        )],
    )
    .unwrap();
    push_impl(&db, "p1").unwrap();

    // 手机草稿查询：按 issue 过滤。
    let drafts = mobile_drafts_impl(&db, "p1", "i1").unwrap();
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0]["id"], "op-i1");
    assert_eq!(drafts[0]["reviewIssueIds"], json!(["i1"]));
    assert!(mobile_drafts_impl(&db, "p1", "i2").unwrap().is_empty());

    // 复核通过（不传 note，使用默认理由）。
    let result = review_resolve_impl(&db, "p1", "i1", None).unwrap();
    assert_eq!(result["status"], "fixed");
    assert!(result["pushedAt"].as_i64().is_some());
    assert!(result["changes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c.as_str().unwrap().contains("审校意见已解决")));

    let (status, reason): (String, String) = db
        .with_conn(|conn| {
            let status = conn.query_row(
                "SELECT status FROM novel_review_issues WHERE id = 'i1'",
                [],
                |row| row.get(0),
            )?;
            let reason = conn.query_row(
                "SELECT reason FROM novel_review_issue_history
                  WHERE issue_id = 'i1' AND to_status = 'fixed'
                  ORDER BY changed_at DESC, id DESC LIMIT 1",
                [],
                |row| row.get(0),
            )?;
            Ok((status, reason))
        })
        .unwrap();
    assert_eq!(status, "fixed");
    assert_eq!(reason, "手机修改草稿复核通过并关闭");

    // 重推快照中的状态已更新。
    let state = get_impl(&db, "p1").unwrap();
    let i1 = state["reviewIssues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "i1")
        .unwrap();
    assert_eq!(i1["status"], "fixed");
}

#[test]
fn companion_push_is_denied_from_phone() {
    let db = test_db();
    let op = SyncOp {
        op_id: "op-companion-write".into(),
        entity: "novel_companion".into(),
        id: "p1".into(),
        base_rev: 0,
        patch: Map::new(),
        deleted: false,
        base_fields: Map::new(),
    };
    let response = apply_push(&db, "device-1", &[op]).unwrap();
    assert!(response.ack.is_empty());
    assert_eq!(response.conflicts.len(), 1);
    assert_eq!(response.conflicts[0].reason, "permission_denied");
}
