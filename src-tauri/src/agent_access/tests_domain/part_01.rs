//! Phase 1 领域测试分片 01/06。

use super::*;

#[test]
fn manifest_requires_project_grant_for_project_rw_agent() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    let (p, _) = agent(&db, "no-grant", "project_rw", &["projects.read"], &[]);
    let err = manifest::build_for_principal(&db, &p, &project).unwrap_err();
    assert!(err.to_string().contains("未授权"), "{err}");
    assert!(!err.to_string().contains("novel"), "错误不得暴露项目类型");
}

#[test]
fn manifest_rejects_other_project_grant() {
    let db = memdb();
    let mine = seed_project(&db, "novel", "active", "");
    let other = seed_project(&db, "novel", "active", "");
    let (p, _) = agent(
        &db,
        "other-grant",
        "project_rw",
        &["projects.read"],
        &[&other],
    );
    assert!(manifest::build_for_principal(&db, &p, &mine).is_err());
    assert!(manifest::build_for_principal(&db, &p, &other).is_ok());
}

#[test]
fn readonly_and_disabled_revoked_scope_rules_hold_for_manifest() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");

    let (readonly, _) = agent(&db, "readonly", "readonly", &["projects.read"], &[]);
    let err = manifest::build_for_principal(&db, &readonly, &project).unwrap_err();
    assert!(
        err.to_string().contains("未授权"),
        "readonly 读取项目私有 manifest 同样需要项目 Grant: {err}"
    );
    assert!(
        manifest::build_for_principal(&db, &readonly, &project).is_err(),
        "全局只读不得越过项目隔离"
    );

    let (disabled, _) = agent(&db, "disabled", "disabled", &["projects.read"], &[&project]);
    assert!(manifest::build_for_principal(&db, &disabled, &project).is_err());

    let (revoked, _) = agent(
        &db,
        "revoked",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    mcp_auth::revoke_agent(&db, revoked.agent_row_id.as_deref().unwrap()).unwrap();
    assert!(manifest::build_for_principal(&db, &revoked, &project).is_err());
}

#[test]
fn manifest_does_not_leak_kind_before_project_authorization() {
    let db = memdb();
    // 未授权 Agent 看两个不同 kind 的项目，错误必须一致（Forbidden），不能出现类型校验错误。
    let novel = seed_project(&db, "novel", "active", "");
    let comic = seed_project(&db, "ai_comic", "active", "");
    let (p, _) = agent(&db, "no-leak", "project_rw", &["projects.read"], &[]);
    let a = manifest::build_for_principal(&db, &p, &novel).unwrap_err();
    let b = manifest::build_for_principal(&db, &p, &comic).unwrap_err();
    assert!(
        !a.to_string().contains("novel"),
        "未授权错误不得暴露 novel 类型: {a}"
    );
    assert!(
        !b.to_string().contains("ai_comic") && !b.to_string().contains("comic"),
        "未授权错误不得暴露 comic 类型: {b}"
    );
}

#[test]
fn manifest_maps_five_kinds_and_separates_comic_kind_from_domain() {
    let db = memdb();
    let p = Principal::local(Source::Cli);
    for (kind, domain) in [
        ("novel", "novel"),
        ("ai_comic", "comic"),
        ("game", "game"),
        ("general", "general"),
        ("development", "development"),
    ] {
        let project = seed_project(&db, kind, "active", "");
        let m = manifest::build_for_principal(&db, &p, &project).unwrap();
        let value = serde_json::to_value(&m).unwrap();
        assert_eq!(value["project"]["kind"], kind);
        assert_eq!(value["domain"], domain);
        if domain == "comic" {
            assert_eq!(value["project"]["kind"], "ai_comic");
        }
        let operations = value["operations"].as_array().unwrap();
        assert!(!operations.is_empty(), "{kind} 有实际开放的操作");
        assert!(operations
            .iter()
            .all(|op| op["id"].as_str().unwrap().split('.').next() == Some(domain)));
    }
}

#[test]
fn manifest_operations_match_the_owning_domain_only() {
    let db = memdb();
    let p = Principal::local(Source::Cli);
    let novel_project = seed_project(&db, "novel", "active", "");
    let comic_project = seed_project(&db, "ai_comic", "active", "");
    let novel_manifest = manifest::build_for_principal(&db, &p, &novel_project).unwrap();
    assert!(novel_manifest
        .operations
        .iter()
        .all(|o| o.id.starts_with("novel.")));
    let comic_manifest = manifest::build_for_principal(&db, &p, &comic_project).unwrap();
    assert!(comic_manifest
        .operations
        .iter()
        .all(|o| o.id.starts_with("comic.")));
    let ids: Vec<&str> = registry::all_operations().iter().map(|o| o.id).collect();
    for op in novel_manifest
        .operations
        .iter()
        .chain(comic_manifest.operations.iter())
    {
        assert!(
            ids.contains(&op.id.as_str()),
            "Manifest 含未注册操作 {}",
            op.id
        );
    }
}

#[test]
fn novel_and_comic_reference_reads_do_not_reenter_the_database_lock() {
    let db = memdb();
    let novel_project = seed_project(&db, "novel", "active", "");
    let comic_project = seed_project(&db, "ai_comic", "active", "");
    let (sender, receiver) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        let principal = Principal::local(Source::Cli);
        novel::list_characters(&db, &principal, &novel_project, None, None, None).unwrap();
        novel::list_worldview(&db, &principal, &novel_project, None, None, None, None).unwrap();
        novel::list_refs(&db, &principal, &novel_project, None, None, None, None).unwrap();
        comic::list_characters(&db, &principal, &comic_project, None, None).unwrap();
        comic::list_scenes(&db, &principal, &comic_project, None, None).unwrap();
        sender.send(()).unwrap();
    });
    receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("领域读取不能嵌套获取同一数据库锁");
    worker.join().unwrap();
}

#[test]
fn reference_lists_page_beyond_desktop_limits_with_filtered_totals() {
    let db = memdb();
    let novel_id = seed_project(&db, "novel", "active", "");
    let comic_id = seed_project(&db, "ai_comic", "active", "");
    seed_chapter(&db, &novel_id, "ref-page-chapter", "");
    db.with_transaction(|conn| {
        for index in 0..203 {
            let character = format!("hero-{index:03}");
            conn.execute(
                "INSERT INTO novel_characters (id, project_id, name, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, '入选_人物', ?3, '2026-11-25', '2026-11-25')",
                rusqlite::params![character, novel_id, index],
            )?;
            conn.execute(
                "INSERT INTO novel_entity_refs (id, project_id, entity_type, entity_id, chapter_id, created_at)
                 VALUES (?1, ?2, 'character', ?1, 'ref-page-chapter', '2026-11-25')",
                rusqlite::params![character, novel_id],
            )?;
            conn.execute(
                "INSERT INTO novel_worldview_entries (id, project_id, kind, name, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, 'location', '入选_设定', ?3, '2026-11-25', '2026-11-25')",
                rusqlite::params![format!("world-{index:03}"), novel_id, index],
            )?;
            let comic_row = format!("comic-{index:03}");
            conn.execute(
                "INSERT INTO comic_characters (id, project_id, name, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, '角色', ?3, '2026-11-25', '2026-11-25')",
                rusqlite::params![comic_row, comic_id, index],
            )?;
            conn.execute(
                "INSERT INTO comic_scenes (id, project_id, name, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, '场景', ?3, '2026-11-25', '2026-11-25')",
                rusqlite::params![comic_row, comic_id, index],
            )?;
        }
        conn.execute(
            "INSERT INTO novel_characters (id, project_id, name, sort_order, created_at, updated_at)
             VALUES ('excluded', ?1, '入选X人物', 0, '2026-11-25', '2026-11-25')",
            [&novel_id],
        )?;
        conn.execute(
            "INSERT INTO novel_worldview_entries (id, project_id, kind, name, sort_order, created_at, updated_at)
             VALUES ('excluded', ?1, 'faction', '入选_设定', 0, '2026-11-25', '2026-11-25')",
            [&novel_id],
        )?;
        Ok(())
    }).unwrap();
    let local = Principal::local(Source::Cli);
    let assert_page = |page: super::Page| {
        assert_eq!(page.total, 203);
        assert_eq!(page.next_offset, Some(202));
    };
    let (rows, page) =
        novel::list_characters(&db, &local, &novel_id, Some("入选_"), Some(2), Some(200)).unwrap();
    assert_eq!(rows[0].id, "hero-200");
    assert_eq!(rows.len(), 2);
    assert_page(page);
    let (rows, page) = novel::list_worldview(
        &db,
        &local,
        &novel_id,
        Some("location"),
        Some("入选_"),
        Some(2),
        Some(200),
    )
    .unwrap();
    assert_eq!(rows[0].id, "world-200");
    assert_page(page);
    let (rows, page) = novel::list_refs(
        &db,
        &local,
        &novel_id,
        Some("character"),
        None,
        Some(2),
        Some(200),
    )
    .unwrap();
    assert_eq!(rows[0].id, "hero-200");
    assert_page(page);
    let (rows, page) = comic::list_characters(&db, &local, &comic_id, Some(2), Some(200)).unwrap();
    assert_eq!(rows[0].id, "comic-200");
    assert_page(page);
    let (rows, page) = comic::list_scenes(&db, &local, &comic_id, Some(2), Some(200)).unwrap();
    assert_eq!(rows[0].id, "comic-200");
    assert_page(page);
    let (rows, page) = comic::list_scenes(&db, &local, &comic_id, Some(2), Some(500)).unwrap();
    assert!(rows.is_empty());
    assert_eq!(page.total, 203);
    assert_eq!(page.next_offset, None);
}

#[test]
fn novel_reference_labels_omit_unowned_and_mismatched_entity_names() {
    let db = memdb();
    let owned = seed_project(&db, "novel", "active", "");
    let other = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &owned, "ref-own-chapter", "");
    seed_chapter(&db, &other, "ref-other-chapter", "");
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_characters (id, project_id, name, created_at, updated_at)
             VALUES ('poly-entity', ?1, '他处角色', '2026-11-25', '2026-11-25')",
            [&other],
        )?;
        conn.execute(
            "INSERT INTO novel_worldview_entries (id, project_id, kind, name, created_at, updated_at)
             VALUES ('poly-entity', ?1, 'location', '本项目设定', '2026-11-25', '2026-11-25')",
            [&owned],
        )?;
        conn.execute(
            "INSERT INTO novel_entity_refs (id, project_id, entity_type, entity_id, chapter_id, created_at) VALUES
             ('foreign-labels', ?1, 'character', 'poly-entity', 'ref-other-chapter', '2026-11-25'),
             ('own-label', ?1, 'worldview', 'poly-entity', 'ref-own-chapter', '2026-11-25')",
            [&owned],
        )?;
        Ok(())
    }).unwrap();
    let (principal, _) = agent(
        &db,
        "reference-ownership",
        "project_rw",
        &["projects.read"],
        &[&owned],
    );
    let (rows, _) = novel::list_refs(&db, &principal, &owned, None, None, None, None).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].id, "foreign-labels");
    assert!(rows[0].entity_name.is_empty());
    assert!(rows[0].chapter_title.is_empty());
    assert_eq!(rows[1].entity_name, "本项目设定");
}

// ── MCP 写事务：死锁、幂等、Operation、失败回滚 ────────────────────

#[test]
fn mcp_domain_write_does_not_deadlock_with_outer_transaction() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "初始正文");
    let (_, token) = agent(
        &db,
        "deadlock",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let (tx, rx) = std::sync::mpsc::channel();
    let db_for_thread = db.clone();
    let project_for_thread = project.clone();
    std::thread::spawn(move || {
        let row = agent_row(&db_for_thread, &token);
        let ctx = ToolCtx {
            db: db_for_thread,
            agent: row,
            emit: collector(),
        };
        let result = call_mcp(
            &ctx,
            "taskdock_novel_update_chapter_content",
            json!({
                "project_id": project_for_thread,
                "chapter_id": "ch1",
                "content": "MCP 写入正文",
                "expected_revision": 0,
                "requestId": "mcp-write-1",
            }),
        );
        let _ = tx.send(result);
    });
    let result = rx
        .recv_timeout(Duration::from_secs(15))
        .unwrap_or_else(|_| panic!("MCP 领域写操作 15 秒未返回：判定为事务自锁死锁"));
    assert_eq!(result["isError"], false, "{result}");

    let stored: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM novel_chapters WHERE id='ch1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(stored, "MCP 写入正文");
}

#[test]
fn mcp_write_has_one_operation_with_true_resource_and_project() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "初始正文");
    let (_, token) = agent(
        &db,
        "one-op",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let value = mcp_ok(
        &ctx,
        "taskdock_novel_update_chapter_content",
        json!({
            "project_id": project,
            "chapter_id": "ch1",
            "content": "新正文",
            "expected_revision": 0,
            "requestId": "mcp-one-op",
        }),
    );
    assert_eq!(value["revision"], 1);
    assert_eq!(value["summary"]["revision"], 1);

    let ops = operations_of(&db, "taskdock_novel_update_chapter_content");
    assert_eq!(ops.len(), 1, "一次外部写请求只能有一条 Operation");
    let (kind, id, project_id, status, revision) = &ops[0];
    assert_eq!(kind, "novel.chapter");
    assert_eq!(id, "ch1", "resource_id 不得是动作名");
    assert_eq!(project_id, &project, "project_id 必须是项目根");
    assert_eq!(status, "committed");
    assert_eq!(revision, &Some(1));
}

#[test]
fn mcp_same_request_id_replays_without_second_operation_or_write() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "初始正文");
    let (_, token) = agent(
        &db,
        "mcp-replay",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let args = json!({
        "project_id": project,
        "chapter_id": "ch1",
        "content": "只写一次",
        "expected_revision": 0,
        "requestId": "mcp-replay-1",
    });
    let first = mcp_ok(&ctx, "taskdock_novel_update_chapter_content", args.clone());
    let replay = mcp_ok(&ctx, "taskdock_novel_update_chapter_content", args);
    assert_eq!(first, replay);
    assert_eq!(
        operations_of(&db, "taskdock_novel_update_chapter_content").len(),
        1
    );
    let stored: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM novel_chapters WHERE id='ch1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(stored, "只写一次");
    let revision: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT revision FROM agent_resource_revisions
                 WHERE resource_kind='novel.chapter' AND resource_id='ch1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(revision, 1, "重放不得推进 revision");
}

#[test]
fn mcp_stale_revision_fails_without_partial_write() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "旧正文");
    let (_, token) = agent(
        &db,
        "stale",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    mcp_ok(
        &ctx,
        "taskdock_novel_update_chapter_content",
        json!({
            "project_id": project,
            "chapter_id": "ch1",
            "content": "新正文",
            "expected_revision": 0,
            "requestId": "stale-1",
        }),
    );
    let err = mcp_err(
        &ctx,
        "taskdock_novel_update_chapter_content",
        json!({
            "project_id": project,
            "chapter_id": "ch1",
            "content": "旧客户端覆盖",
            "expected_revision": 0,
            "requestId": "stale-2",
        }),
    );
    assert!(
        err["message"].as_str().unwrap().contains("版本冲突"),
        "{err}"
    );
    let stored: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM novel_chapters WHERE id='ch1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(stored, "新正文", "失败事务不能留下部分写入");
    let ops = operations_of(&db, "taskdock_novel_update_chapter_content");
    assert_eq!(ops.len(), 2);
    assert_eq!(ops[1].3, "conflict", "冲突必须真实落库为 conflict");
}

#[test]
fn two_agents_concurrent_same_revision_only_one_commits() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "初始");
    let (_, token_a) = agent(
        &db,
        "concurrent-a",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let (_, token_b) = agent(
        &db,
        "concurrent-b",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let mut handles = Vec::new();
    for (suffix, token, content) in [("a", token_a, "并发 A"), ("b", token_b, "并发 B")] {
        let ctx = ToolCtx {
            db: db.clone(),
            agent: agent_row(&db, &token),
            emit: collector(),
        };
        let barrier = barrier.clone();
        let project = project.clone();
        handles.push(std::thread::spawn(move || {
            barrier.wait();
            call_mcp(
                &ctx,
                "taskdock_novel_update_chapter_content",
                json!({
                    "project_id": project,
                    "chapter_id": "ch1",
                    "content": content,
                    "expected_revision": 0,
                    "requestId": format!("concurrent-{suffix}"),
                }),
            )
        }));
    }
    let r1 = handles.remove(0).join().unwrap();
    let r2 = handles.remove(0).join().unwrap();
    let e1 = r1["isError"].as_bool().unwrap();
    let e2 = r2["isError"].as_bool().unwrap();
    assert_ne!(e1, e2, "同一 revision 只能有一个并发写提交: {r1} / {r2}");
    let failed = if e1 { &r1 } else { &r2 };
    assert!(
        failed["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("版本冲突"),
        "{failed}"
    );
    let stored: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM novel_chapters WHERE id='ch1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(matches!(stored.as_str(), "并发 A" | "并发 B"), "{stored}");
    let ops = operations_of(&db, "taskdock_novel_update_chapter_content");
    assert_eq!(ops.len(), 2, "两个并发请求各一条 Operation");
    assert_eq!(
        ops.iter().filter(|op| op.3 == "committed").count(),
        1,
        "{ops:?}"
    );
    assert_eq!(
        ops.iter().filter(|op| op.3 == "conflict").count(),
        1,
        "{ops:?}"
    );
}

// ── Agent revision / 数据最小化 / 分页 ───────────────────────────

#[test]
fn agent_reads_ui_writes_and_agent_writes_revisions() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "初始");
    let (_, token) = agent(
        &db,
        "revision",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let before = mcp_ok(
        &ctx,
        "taskdock_novel_get_chapter",
        json!({"project_id": project, "chapter_id": "ch1"}),
    );
    assert_eq!(before["revision"], 0);
    assert!(before.get("content").is_none(), "元信息不得重复返回正文");

    // 先由 Agent 建立基线，之后 UI 直接改业务行才能被 effective revision 识别。
    mcp_ok(
        &ctx,
        "taskdock_novel_update_chapter_content",
        json!({
            "project_id": project,
            "chapter_id": "ch1",
            "content": "Agent 基线",
            "expected_revision": 0,
            "requestId": "rev-baseline",
        }),
    );

    // UI 直接改业务行（外部修改）
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content='UI 新正文', updated_at='2026-03-01T00:00:00Z'
             WHERE id='ch1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let after_ui = mcp_ok(
        &ctx,
        "taskdock_novel_get_chapter",
        json!({"project_id": project, "chapter_id": "ch1"}),
    );
    assert_eq!(
        after_ui["revision"], 2,
        "UI 外部修改必须被有效 revision 识别"
    );
    assert_eq!(after_ui["updatedAt"], "2026-03-01T00:00:00Z");

    let written = mcp_ok(
        &ctx,
        "taskdock_novel_update_chapter_content",
        json!({
            "project_id": project,
            "chapter_id": "ch1",
            "content": "Agent 写入",
            "expected_revision": 2,
            "requestId": "rev-write",
        }),
    );
    assert_eq!(written["revision"], 3);

    let content = mcp_ok(
        &ctx,
        "taskdock_novel_get_chapter_content",
        json!({"project_id": project, "chapter_id": "ch1"}),
    );
    assert_eq!(content["content"], "Agent 写入");
    assert_eq!(content["revision"], 3);
}
