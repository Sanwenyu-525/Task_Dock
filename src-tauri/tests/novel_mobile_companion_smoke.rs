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
    // 预览确认当前原稿的完整身份令牌，不能将缺失令牌当作无冲突。
    let original = detail_impl(&db, "op-m")
        .unwrap()
        .original_revision
        .expect("待接收草稿应具有原稿版本令牌");
    assert!(apply_merged_impl(&db, "op-m", "合并后的标题", "合并后的正文", None).is_err());
    let result = apply_merged_impl(
        &db, "op-m", "合并后的标题", "合并后的正文", Some(&original),
    ).unwrap();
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
    assert!(apply_merged_impl(
        &db, "op-m", "x", "y", detail.original_revision.as_deref(),
    ).is_err());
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
fn legacy_review_resolve_is_read_only_even_after_draft_receipt_or_adoption() {
    use task_dock_lib::error::AppError;

    let db = test_db();
    push_impl(&db, "p1").unwrap();
    // The v1 receipt is only a link to an issue id, never evidence of which
    // version was reviewed or whether the author has accepted the manuscript.
    let state = || {
        db.with_read(|conn| {
            let mut result = Vec::new();
            for sql in [
                "SELECT json_array(id,status,updated_at,title,evidence) FROM novel_review_issues ORDER BY id",
                "SELECT json_array(id,issue_id,from_status,to_status,reason,changed_at,workflow_kind,workflow_context_json) FROM novel_review_issue_history ORDER BY id",
                "SELECT json_array(id,status,resolved_at,review_issue_ids) FROM novel_draft_inbox ORDER BY id",
                "SELECT json_array(id,content,updated_at) FROM novel_chapters ORDER BY id",
                "SELECT json_array(project_id,payload,generated_at,updated_at) FROM novel_mobile_snapshots ORDER BY project_id",
                "SELECT json_array(entity,id,deleted,changed_at) FROM sync_changes ORDER BY seq",
                "SELECT json_array(resource_kind,resource_id,revision,updated_at) FROM agent_resource_revisions ORDER BY resource_kind,resource_id",
            ] {
                let mut stmt = conn.prepare(sql)?;
                let rows = stmt.query_map([], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                result.push(rows);
            }
            Ok(result)
        }).unwrap()
    };
    let assert_rejected = |issue: &str| {
        let before = state();
        assert!(matches!(review_resolve_impl(&db, "p1", issue, Some("已经复核")),
                         Err(AppError::Conflict(message)) if message.contains("修订与人工复核")));
        assert_eq!(state(), before, "旧入口不能写正文、状态、历史、版本或同步快照");
    };
    // No draft at all was previously sufficient to mark a problem fixed.
    assert_rejected("i2");
    apply_push(
        &db, "device-1", &[draft_op("op-i1", "针对意见的修改", "正文调整", Some(CHAPTER_CONTENT), Some(vec!["i1"]))],
    ).unwrap();
    let drafts = mobile_drafts_impl(&db, "p1", "i1").unwrap();
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0]["id"], "op-i1");
    assert_eq!(drafts[0]["status"], "pending");
    assert_eq!(drafts[0]["reviewIssueIds"], json!(["i1"]));
    assert!(mobile_drafts_impl(&db, "p1", "i2").unwrap().is_empty());
    assert_rejected("i1");

    // Even a real author-confirmed adoption does not prove the current issue
    // version has been reviewed. Keep its legitimate applied receipt readable.
    let detail = detail_impl(&db, "op-i1").unwrap();
    apply_merged_impl(&db, "op-i1", "采用稿", "正文调整", detail.original_revision.as_deref()).unwrap();
    assert_eq!(mobile_drafts_impl(&db, "p1", "i1").unwrap()[0]["status"], "applied");
    assert_rejected("i1");
    for terminal in ["wont_fix", "false_positive", "fixed"] {
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_review_issues SET status=?1 WHERE id='i1'", [terminal])?;
            Ok(())
        }).unwrap();
        assert_rejected("i1");
    }
    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='p1'", [])?;
        Ok(())
    }).unwrap();
    assert_rejected("i1");
    let before = state();
    assert!(matches!(review_resolve_impl(&db, "p1", "missing", None), Err(AppError::NotFound(_))));
    assert_eq!(state(), before);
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

fn workflow_start_input(db: &Db, issue: &str, request: &str) -> task_dock_lib::commands::novel_revisions::ReviewWorkflowStartInput {
    use task_dock_lib::commands::novel_revisions as review;
    let snapshot = review::review_workflow_snapshot_impl(db, "p1", issue).unwrap();
    let current = snapshot.current_evidence.unwrap();
    review::ReviewWorkflowStartInput {
        issue_id: issue.into(), expected_issue_revision: snapshot.issue_revision,
        chapter_id: current.chapter_id, expected_chapter_revision: current.chapter_revision,
        expected_content_sha256: current.content_sha256, assignee_label: None,
        reason: "作者开始审校修订".into(), request_id: request.into(), confirm: true,
    }
}

fn authorize_fixture_mobile(db: &Db) {
    db.set_setting("mobile_sync_enabled", json!(true)).unwrap();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO mobile_devices(id,name,platform,token_hash,created_at)
                      VALUES('fixture-paired','测试终端','android',?1,'t')", ["a".repeat(64)])?;
        Ok(())
    }).unwrap();
}

fn snapshot_payload(db: &Db, project: &str) -> Option<(String, i64, String)> {
    use rusqlite::OptionalExtension;
    db.with_read(|conn| {
        Ok(conn.query_row("SELECT payload,generated_at,updated_at FROM novel_mobile_snapshots WHERE project_id=?1", [project],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional()?)
    }).unwrap()
}

fn publication_count(db: &Db) -> i64 {
    db.with_read(|conn| Ok(conn.query_row("SELECT COUNT(*) FROM sync_changes WHERE entity='novel_companion' AND id='p1'", [], |r| r.get(0))?)).unwrap()
}

#[test]
fn canonical_author_review_after_real_adoption_publishes_only_previously_shared_issue_state() {
    use task_dock_lib::{agent_access::{Principal, Source}, commands::novel_revisions as review};
    let db = test_db();
    let author = Principal::local(Source::Ui);
    authorize_fixture_mobile(&db);
    push_impl(&db, "p1").unwrap();
    let initial = snapshot_payload(&db, "p1").unwrap();
    let initial_json: Value = serde_json::from_str(&initial.0).unwrap();
    let start = workflow_start_input(&db, "i1", "review-start-mobile");
    let started = review::review_workflow_start_impl(&db, "p1", start.clone(), &author).unwrap();
    assert_eq!(started.to_status, "in_progress");
    assert_eq!(review::review_workflow_snapshot_impl(&db, "p1", "i1").unwrap().snapshot_publication, "published");
    let count = publication_count(&db);
    assert_eq!(count, 2);
    assert_eq!(review::review_workflow_start_impl(&db, "p1", start, &author).unwrap(), started);
    assert_eq!(publication_count(&db), count, "old workflow receipt is not a new publication");

    // A real mobile draft is accepted via the existing author confirmation
    // contract, but its status alone cannot close the review issue.
    let edited = "作者采用的修订正文，旧证据已处理";
    let ack = apply_push(&db, "device-1", &[draft_op("accepted-review-draft", "雾里的灯塔", edited, Some(CHAPTER_CONTENT), Some(vec!["i1"]))]).unwrap();
    assert_eq!(ack.ack, vec!["accepted-review-draft"]);
    let draft = detail_impl(&db, "accepted-review-draft").unwrap();
    apply_merged_impl(&db, "accepted-review-draft", "雾里的灯塔", edited, draft.original_revision.as_deref()).unwrap();
    assert_eq!(mobile_drafts_impl(&db, "p1", "i1").unwrap()[0]["status"], "applied");
    assert!(review_resolve_impl(&db, "p1", "i1", None).is_err());

    // Unpublished edits elsewhere in the same project must not be included in
    // a status-only automatic refresh of this already visible issue.
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_characters SET intro='后来未发布的人物资料' WHERE id='char-1'", [])?;
        conn.execute("UPDATE novel_review_issues SET title='另一条未发布问题修改' WHERE id='i2'", [])?;
        Ok(())
    }).unwrap();
    let current = review::review_workflow_snapshot_impl(&db, "p1", "i1").unwrap();
    assert_eq!(current.issue_status, "in_progress");
    let evidence = current.current_evidence.unwrap();
    let input = review::ReviewWorkflowReviewInput {
        issue_id: "i1".into(), cycle_no: current.active_cycle_no.unwrap(),
        expected_issue_revision: current.issue_revision,
        chapter_id: evidence.chapter_id, expected_chapter_revision: evidence.chapter_revision,
        expected_content_sha256: evidence.content_sha256, outcome: "passed".into(),
        conclusion: "作者核对实际采用稿及修改前后证据".into(), observation_id: None,
        request_id: "review-confirm-mobile".into(), confirm: true,
    };
    let reviewed = review::review_workflow_review_impl(&db, "p1", input.clone(), &author).unwrap();
    let verified = review::review_workflow_snapshot_impl(&db, "p1", "i1").unwrap();
    assert_eq!(verified.verification_state, "passed");
    assert_eq!(verified.snapshot_publication, "published");
    assert_eq!(verified.issue_status, "fixed");
    let before = reviewed.context.before.as_ref().unwrap();
    let after = reviewed.context.after.as_ref().unwrap();
    assert_eq!(review::revision_get_impl(&db, "p1", &before.revision_id).unwrap().content, CHAPTER_CONTENT);
    assert_eq!(review::revision_get_impl(&db, "p1", &after.revision_id).unwrap().content, edited);
    let stored = snapshot_payload(&db, "p1").unwrap();
    let current_json: Value = serde_json::from_str(&stored.0).unwrap();
    let previous_i1_index = initial_json["reviewIssues"].as_array().unwrap().iter().position(|row| row["id"]=="i1").unwrap();
    assert_eq!(current_json["reviewIssues"][previous_i1_index]["status"], "fixed");
    assert_eq!(current_json["reviewIssues"][previous_i1_index]["paragraphIndex"], Value::Null);
    let mut normalized = current_json.clone();
    for key in ["generatedAt", "changes"] { normalized[key] = initial_json[key].clone(); }
    for key in ["status", "updatedAt", "paragraphIndex"] {
        normalized["reviewIssues"][previous_i1_index][key] = initial_json["reviewIssues"][previous_i1_index][key].clone();
    }
    assert_eq!(normalized, initial_json, "publication only changes approved issue state; no new private content");
    let count_after = publication_count(&db);
    assert_eq!(count_after, count + 1);
    let replay = review::review_workflow_review_impl(&db, "p1", input, &author).unwrap();
    assert_eq!(replay, reviewed);
    assert_eq!(publication_count(&db), count_after);
    assert_eq!(snapshot_payload(&db,"p1").unwrap(), stored);
    let pull = pull_with_entities(&db, 0, 100, None, &["novel_companion".into()]).unwrap();
    let published = pull.changes.iter().find(|row| row.entity == "novel_companion" && row.id == "p1").unwrap();
    assert_eq!(published.fields["payload"].as_str().unwrap(), stored.0);
}

#[test]
fn canonical_review_never_first_publishes_or_expands_unpublished_review_scope() {
    use task_dock_lib::{agent_access::{Principal, Source}, commands::novel_revisions as review};
    let db = test_db();
    let author = Principal::local(Source::Ui);
    authorize_fixture_mobile(&db);
    // Publishing a different book never authorizes p1.
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                      VALUES('other','另一本作品','novel','active','t','t')", [])?;
        Ok(())
    }).unwrap();
    push_impl(&db, "other").unwrap();
    let other = snapshot_payload(&db, "other").unwrap();
    review::review_workflow_start_impl(&db, "p1", workflow_start_input(&db, "i1", "no-publish"), &author).unwrap();
    assert_eq!(publication_count(&db), 0);
    assert!(snapshot_payload(&db, "p1").is_none());
    assert_eq!(snapshot_payload(&db, "other").unwrap(), other);
    assert_eq!(review::review_workflow_snapshot_impl(&db, "p1", "i1").unwrap().snapshot_publication, "not_published");
    push_impl(&db, "p1").unwrap();
    let published = snapshot_payload(&db, "p1").unwrap();
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_review_issues SET description='后来新增的作者私有说明' WHERE id='i2'", [])?;
        Ok(())
    }).unwrap();
    review::review_workflow_start_impl(&db, "p1", workflow_start_input(&db, "i2", "changed-issue"), &author).unwrap();
    let state = review::review_workflow_snapshot_impl(&db, "p1", "i2").unwrap();
    assert_eq!(state.issue_status, "in_progress");
    assert_eq!(state.snapshot_publication, "pending");
    assert_eq!(snapshot_payload(&db, "p1").unwrap(), published);
    assert_eq!(snapshot_payload(&db, "other").unwrap(), other);
    assert_eq!(publication_count(&db), 1);
    // A newly created issue is also outside the previous explicit snapshot,
    // despite having a valid chapter and author revision workflow.
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,chapter_id,issue_type,severity,
             title,description,evidence,status,source,created_at,updated_at)
             VALUES('i-new-private','p1','r1','c1','language','low',
                    '新问题暂未发布','保留本机','证据','open','human','2026-12-01T08:00:00.000Z','2026-12-01T08:00:00.000Z')", [])?;
        Ok(())
    }).unwrap();
    review::review_workflow_start_impl(&db, "p1", workflow_start_input(&db, "i-new-private", "new-issue"), &author).unwrap();
    assert_eq!(review::review_workflow_snapshot_impl(&db, "p1", "i-new-private").unwrap().snapshot_publication, "pending");
    assert_eq!(snapshot_payload(&db, "p1").unwrap(), published);
    assert_eq!(publication_count(&db), 1);
}

#[test]
fn canonical_review_publication_failures_and_paused_authorization_preserve_real_result() {
    use task_dock_lib::{agent_access::{Principal, Source}, commands::novel_revisions as review};
    let author = Principal::local(Source::Ui);
    for mode in ["disabled", "revoked", "restore_pending", "corrupt", "withdrawn", "insert_failure", "archived"] {
        let db = test_db();
        authorize_fixture_mobile(&db);
        push_impl(&db, "p1").unwrap();
        match mode {
            "disabled" => db.set_setting("mobile_sync_enabled", json!(false)).unwrap(),
            "revoked" => db.with_transaction(|conn| { conn.execute("UPDATE mobile_devices SET revoked_at='t' WHERE id='fixture-paired'", [])?; Ok(()) }).unwrap(),
            "restore_pending" => db.set_setting(task_dock_lib::commands::backup::RESTORE_COMMIT_KEY, json!("fixture")).unwrap(),
            "corrupt" => db.with_transaction(|conn| { conn.execute("UPDATE novel_mobile_snapshots SET payload='not-json' WHERE project_id='p1'", [])?; Ok(()) }).unwrap(),
            "withdrawn" => db.with_transaction(|conn| {
                conn.execute("INSERT INTO sync_changes(entity,id,deleted,changed_at) VALUES('novel_companion','p1',1,'t')", [])?;
                Ok(())
            }).unwrap(),
            "insert_failure" => db.with_transaction(|conn| {
                conn.execute_batch("CREATE TRIGGER fail_review_publication BEFORE INSERT ON sync_changes
                    WHEN NEW.entity='novel_companion' AND NEW.id='p1'
                    BEGIN SELECT RAISE(ABORT,'fixture publication failure'); END;")?;
                Ok(())
            }).unwrap(),
            "archived" => db.with_transaction(|conn| { conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='p1'", [])?; Ok(()) }).unwrap(),
            _ => unreachable!(),
        }
        let before = snapshot_payload(&db, "p1").unwrap();
        let count = publication_count(&db);
        let input = workflow_start_input(&db, "i1", "guarded-publish");
        let result = review::review_workflow_start_impl(&db, "p1", input.clone(), &author);
        let state = review::review_workflow_snapshot_impl(&db, "p1", "i1").unwrap();
        if mode == "archived" {
            assert!(result.is_err());
            assert_eq!(state.issue_status, "open");
            assert!(state.entries.is_empty());
        } else {
            let committed = result.unwrap();
            assert_eq!(state.issue_status, "in_progress");
            assert_eq!(state.entries.len(), 1);
            assert_eq!(state.entries[0].id, committed.history_id);
            assert_eq!(review::review_workflow_start_impl(&db, "p1", input, &author).unwrap(), committed);
        }
        let expected = match mode { "corrupt" | "withdrawn" => "unavailable", "insert_failure" => "pending", _ => "paused" };
        assert_eq!(state.snapshot_publication, expected, "{mode}");
        assert_eq!(snapshot_payload(&db, "p1").unwrap(), before, "{mode} publication must not change or partially overwrite original payload");
        assert_eq!(publication_count(&db), count, "{mode} must not enqueue another message");
        if mode == "insert_failure" {
            db.with_transaction(|conn| { conn.execute_batch("DROP TRIGGER fail_review_publication")?; Ok(()) }).unwrap();
            // Existing explicit push retries publication, not the already
            // committed author action or its evidence/history record.
            push_impl(&db, "p1").unwrap();
            let recovered = review::review_workflow_snapshot_impl(&db, "p1", "i1").unwrap();
            assert_eq!(recovered.snapshot_publication, "published");
            assert_eq!(recovered.entries.len(), 1);
            assert_eq!(publication_count(&db), count + 1);
        }
    }
}

fn ordinary_manual_draft(db: &Db, status: &str) -> (task_dock_lib::commands::novel_revisions::NovelReviewIssueDraft, i64) {
    use task_dock_lib::commands::novel_revisions as review;
    let issue = db.with_read(|conn| review::read_review_issue_in_conn(conn, "p1", "i2", false)).unwrap();
    (review::NovelReviewIssueDraft {
        round_id: issue.round_id, issue_type: issue.issue_type, severity: issue.severity,
        title: issue.title, description: issue.description, status: status.into(),
        chapter_id: issue.chapter_id, scene_id: issue.scene_id, revision_id: issue.revision_id,
        evidence: issue.evidence, suggested_action: issue.suggested_action,
        source: issue.source, source_detail: issue.source_detail, status_reason: "作者手工核对状态".into(),
    }, issue.revision)
}

#[test]
fn ordinary_checked_status_save_updates_only_prior_shared_issue_and_never_claims_manual_review_evidence() {
    use task_dock_lib::commands::novel_revisions as review;
    let db = test_db();
    authorize_fixture_mobile(&db);
    push_impl(&db, "p1").unwrap();
    let initial = snapshot_payload(&db, "p1").unwrap();
    let original_payload: Value = serde_json::from_str(&initial.0).unwrap();
    let index = original_payload["reviewIssues"].as_array().unwrap().iter().position(|row| row["id"]=="i2").unwrap();
    let (accepted, before) = ordinary_manual_draft(&db, "accepted");
    let accepted = review::review_issue_save_checked_impl(&db, "p1", Some("i2".into()), accepted, Some(before)).unwrap();
    assert_eq!(accepted.status, "accepted");
    assert_eq!(accepted.revision, before+1);
    assert_eq!(review::review_workflow_snapshot_impl(&db, "p1", "i2").unwrap().snapshot_publication, "published");
    assert_eq!(publication_count(&db), 2);
    let (fixed, before_fixed) = ordinary_manual_draft(&db, "fixed");
    let snapshot_before_fixed = snapshot_payload(&db, "p1").unwrap();
    assert!(review::review_issue_save_checked_impl(&db, "p1", Some("i2".into()), fixed.clone(), Some(before)).is_err());
    assert_eq!(snapshot_payload(&db, "p1").unwrap(), snapshot_before_fixed);
    assert_eq!(publication_count(&db), 2);
    let saved = review::review_issue_save_checked_impl(&db, "p1", Some("i2".into()), fixed, Some(before_fixed)).unwrap();
    assert_eq!(saved.status, "fixed");
    assert_eq!(saved.revision, before_fixed+1);
    let state = review::review_workflow_snapshot_impl(&db, "p1", "i2").unwrap();
    assert_eq!(state.verification_state, "manual_fixed");
    assert!(state.entries.is_empty(), "普通状态变更不能捏造人工复核记录");
    assert_eq!(state.snapshot_publication, "published");
    assert_eq!(publication_count(&db), 3);
    let snapshot = snapshot_payload(&db, "p1").unwrap();
    let mut payload: Value = serde_json::from_str(&snapshot.0).unwrap();
    assert_eq!(payload["reviewIssues"][index]["status"], "fixed");
    for key in ["status", "updatedAt", "paragraphIndex"] { payload["reviewIssues"][index][key]=original_payload["reviewIssues"][index][key].clone(); }
    for key in ["generatedAt", "changes"] { payload[key]=original_payload[key].clone(); }
    assert_eq!(payload, original_payload);
    db.with_read(|conn| {
        let kinds: Vec<(String, String, Option<String>)> = conn.prepare("SELECT from_status,to_status,workflow_kind FROM novel_review_issue_history WHERE issue_id='i2' ORDER BY rowid")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_,_>>()?;
        assert_eq!(kinds, vec![("open".to_string(),"accepted".to_string(),None::<String>),("accepted".to_string(),"fixed".to_string(),None::<String>)]);
        let revisions: i64=conn.query_row("SELECT COUNT(*) FROM novel_manuscript_revisions", [], |r|r.get(0))?;
        assert_eq!(revisions,0,"普通状态不制造前后正文快照");
        Ok(())
    }).unwrap();

    // A same-state edit (even in a published project) cannot publish new
    // metadata; a later status transition cannot mislabel the stale wording.
    let (mut edit, revision) = ordinary_manual_draft(&db, "fixed");
    edit.description = "尚未发布的作者补充".into();
    review::review_issue_save_checked_impl(&db, "p1", Some("i2".into()), edit, Some(revision)).unwrap();
    assert_eq!(snapshot_payload(&db, "p1").unwrap(), snapshot);
    let (reopened, revision) = ordinary_manual_draft(&db, "open");
    let reopened = review::review_issue_save_checked_impl(&db, "p1", Some("i2".into()), reopened, Some(revision)).unwrap();
    assert_eq!(reopened.status, "open");
    assert_eq!(snapshot_payload(&db, "p1").unwrap(), snapshot);
    assert_eq!(publication_count(&db), 3);
    assert_eq!(review::review_workflow_snapshot_impl(&db, "p1", "i2").unwrap().snapshot_publication, "pending");
}

#[test]
fn ordinary_status_save_never_first_publishes_and_publication_failure_keeps_real_manual_state() {
    use task_dock_lib::commands::novel_revisions as review;
    let db = test_db();
    authorize_fixture_mobile(&db);
    let (accepted, rev) = ordinary_manual_draft(&db, "accepted");
    review::review_issue_save_checked_impl(&db, "p1", Some("i2".into()), accepted, Some(rev)).unwrap();
    assert!(snapshot_payload(&db, "p1").is_none());
    assert_eq!(publication_count(&db), 0);
    assert_eq!(review::review_workflow_snapshot_impl(&db, "p1", "i2").unwrap().snapshot_publication, "not_published");
    push_impl(&db, "p1").unwrap();
    let published = snapshot_payload(&db, "p1").unwrap();
    db.with_transaction(|conn| {
        conn.execute_batch("CREATE TRIGGER fail_manual_status_publish BEFORE INSERT ON sync_changes
            WHEN NEW.entity='novel_companion' AND NEW.id='p1'
            BEGIN SELECT RAISE(ABORT,'fixture publication failure'); END;")?;
        Ok(())
    }).unwrap();
    let (fixed, rev) = ordinary_manual_draft(&db, "fixed");
    let saved = review::review_issue_save_checked_impl(&db, "p1", Some("i2".into()), fixed, Some(rev)).unwrap();
    assert_eq!(saved.status, "fixed");
    assert_eq!(saved.revision, rev+1);
    let state = review::review_workflow_snapshot_impl(&db, "p1", "i2").unwrap();
    assert_eq!(state.verification_state, "manual_fixed");
    assert_eq!(state.snapshot_publication, "pending");
    assert!(state.entries.is_empty());
    assert_eq!(snapshot_payload(&db, "p1").unwrap(), published);
    assert_eq!(publication_count(&db), 1);
    db.with_transaction(|conn| { conn.execute_batch("DROP TRIGGER fail_manual_status_publish")?; Ok(()) }).unwrap();
    push_impl(&db, "p1").unwrap();
    assert_eq!(review::review_workflow_snapshot_impl(&db, "p1", "i2").unwrap().snapshot_publication, "published");
    assert_eq!(publication_count(&db), 2);
}
