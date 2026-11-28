//! Phase 1 领域架构验收：Manifest 授权、MCP 写事务、revision、分页与数据最小化。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::agent_access::store::NoGuard;
use crate::commands::project_workspace::{workspace_item_list_impl, workspace_item_save_checked_impl};
use crate::db::Db;
use crate::mcp::auth as mcp_auth;
use crate::mcp::permissions as mcp_perm;
use crate::mcp::tools::{run_tool_call, ToolCtx};

use super::domains::{comic, development, manifest, novel, registry};
use super::{domain_cli, domain_rest, Principal, Source};

fn memdb() -> Arc<Db> {
    Arc::new(Db::open_in_memory().unwrap())
}

fn seed_project(db: &Db, kind: &str, status: &str, root: &str) -> String {
    // 生产项目 ID 是 UUID；测试 ID 也不能把 kind 编进去，否则「错误信息泄露类型」
    // 的断言会被测试自身制造的字面量污染。
    let id = format!("p-{}", uuid::Uuid::new_v4());
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
             VALUES (?1,'领域测试项目',?2,?3,?4,NULL,'','2026-01-01','2026-01-01')",
            rusqlite::params![id, kind, status, root],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn seed_chapter(db: &Db, project: &str, id: &str, content: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_volumes
               (id, project_id, title, sort_order, created_at, updated_at)
             VALUES ('v1', ?1, '第一卷', 0, '2026-01-01', '2026-01-01')",
            [project],
        )
        .ok();
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 'v1', '第01章', ?3, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, content],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_shot(db: &Db, project: &str, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_episodes
               (id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at)
             VALUES ('ep1', ?1, 1, '第1集', '梗概', 'SECRET SCRIPT', 'draft', 0, '[]', 0,
                '2026-01-01','2026-01-01')",
            [project],
        )?;
        conn.execute(
            "INSERT INTO comic_shots
               (id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 'ep1', 1, '镜头', '[]', NULL, '', '', '', 0, 'todo',
                '[]', '', 0, '2026-01-01', '2026-01-01')",
            rusqlite::params![id, project],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_media(db: &Db, project: &str, media: &str, path: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_media_versions
               (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                version_label, status, review_note, source, created_at, updated_at)
             VALUES (?1, ?2, 'shot1', NULL, NULL, ?3, 'image', 'v1', 'candidate', '',
                'imported', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![media, project, path],
        )?;
        Ok(())
    })
    .unwrap();
}

/// 创建真实 RegisteredAgent；`caps` 为全局能力，`projects` 为显式项目授权。
fn agent(
    db: &Db,
    suffix: &str,
    scope: &str,
    caps: &[&str],
    projects: &[&str],
) -> (Principal, String) {
    let created = mcp_auth::create_agent(db, &format!("domain-{suffix}"), "领域测试 Agent")
        .expect("创建 Agent");
    mcp_auth::set_agent_scope(db, &created.info.id, scope).expect("设置 scope");
    for cap in caps {
        mcp_perm::grant(db, &created.info.id, cap, "").expect("授予能力");
    }
    for project in projects {
        mcp_auth::grant_project(db, &created.info.id, project).expect("授予项目");
    }
    let principal = Principal::agent(
        created.info.id.clone(),
        created.info.agent_id.clone(),
        Source::Mcp,
    );
    (principal, created.token)
}

fn agent_row(db: &Db, token: &str) -> crate::mcp::auth::McpAgentRow {
    db.with_conn(|conn| mcp_auth::find_agent_by_token(conn, token))
        .unwrap()
        .unwrap()
}

fn collector() -> crate::mcp::ChangeEmitter {
    Arc::new(|_| {})
}

fn call_mcp(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    run_tool_call(ctx, name, &args).unwrap_or_else(|e| panic!("{name} RPC 失败: {e:?}"))
}

fn mcp_ok(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = call_mcp(ctx, name, args);
    assert_eq!(result["isError"], false, "{name}: {result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

fn mcp_err(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = call_mcp(ctx, name, args);
    assert_eq!(result["isError"], true, "{name}: {result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

fn operations_of(db: &Db, action: &str) -> Vec<(String, String, String, String, Option<i64>)> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT resource_kind, resource_id, project_id, status, revision
             FROM agent_operations WHERE action = ?1 ORDER BY started_at, id",
        )?;
        let rows = stmt.query_map([action], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get::<_, Option<i64>>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
    .unwrap()
}

// ── Manifest 授权 ────────────────────────────────────────────────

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
    assert!(
        manifest::build_for_principal(&db, &readonly, &project).is_ok(),
        "readonly 是全局只读，不应要求逐项目 grant"
    );

    let (disabled, _) = agent(&db, "disabled", "disabled", &["projects.read"], &[&project]);
    assert!(manifest::build_for_principal(&db, &disabled, &project).is_err());

    let (revoked, _) = agent(&db, "revoked", "project_rw", &["projects.read"], &[&project]);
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
        assert!(operations.iter().all(|op| op["id"].as_str().unwrap().split('.').next() == Some(domain)));
    }
}

#[test]
fn manifest_operations_match_the_owning_domain_only() {
    let db = memdb();
    let p = Principal::local(Source::Cli);
    let novel_project = seed_project(&db, "novel", "active", "");
    let comic_project = seed_project(&db, "ai_comic", "active", "");
    let novel_manifest = manifest::build_for_principal(&db, &p, &novel_project).unwrap();
    assert!(novel_manifest.operations.iter().all(|o| o.id.starts_with("novel.")));
    let comic_manifest = manifest::build_for_principal(&db, &p, &comic_project).unwrap();
    assert!(comic_manifest.operations.iter().all(|o| o.id.starts_with("comic.")));
    let ids: Vec<&str> = registry::all_operations().iter().map(|o| o.id).collect();
    for op in novel_manifest.operations.iter().chain(comic_manifest.operations.iter()) {
        assert!(ids.contains(&op.id.as_str()), "Manifest 含未注册操作 {}", op.id);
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
    receiver.recv_timeout(Duration::from_secs(10)).expect("领域读取不能嵌套获取同一数据库锁");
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
    let (rows, page) = novel::list_characters(&db, &local, &novel_id, Some("入选_"), Some(2), Some(200)).unwrap();
    assert_eq!(rows[0].id, "hero-200");
    assert_eq!(rows.len(), 2);
    assert_page(page);
    let (rows, page) = novel::list_worldview(&db, &local, &novel_id, Some("location"), Some("入选_"), Some(2), Some(200)).unwrap();
    assert_eq!(rows[0].id, "world-200");
    assert_page(page);
    let (rows, page) = novel::list_refs(&db, &local, &novel_id, Some("character"), None, Some(2), Some(200)).unwrap();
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
    let (principal, _) = agent(&db, "reference-ownership", "project_rw", &["projects.read"], &[&owned]);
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
    let result = rx.recv_timeout(Duration::from_secs(15)).unwrap_or_else(|_| {
        panic!("MCP 领域写操作 15 秒未返回：判定为事务自锁死锁")
    });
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
    assert_eq!(operations_of(&db, "taskdock_novel_update_chapter_content").len(), 1);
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
    assert!(err["message"].as_str().unwrap().contains("版本冲突"), "{err}");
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
    for (suffix, token, content) in [
        ("a", token_a, "并发 A"),
        ("b", token_b, "并发 B"),
    ] {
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
    assert_eq!(after_ui["revision"], 2, "UI 外部修改必须被有效 revision 识别");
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

#[test]
fn ui_command_write_advances_revision_without_agent_baseline() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    seed_chapter(&db, &project, "ch1", "初始");
    // UI 命令层写入（真实入口）：应同步建立并推进 revision，而不是留下无基线 0。
    crate::commands::project_workspace::novel_chapter_save_content_impl(
        &db,
        "ch1",
        "UI 第一次写入".into(),
    )
    .unwrap();
    let (_, token) = agent(
        &db,
        "ui-revision",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let first = mcp_ok(
        &ctx,
        "taskdock_novel_get_chapter",
        json!({"project_id": project, "chapter_id": "ch1"}),
    );
    assert_eq!(first["revision"], 1, "UI 首次写入必须建立 revision=1");
    assert!(!first["updatedAt"].as_str().unwrap_or("").is_empty());

    crate::commands::project_workspace::novel_chapter_save_content_impl(
        &db,
        "ch1",
        "UI 第二次写入".into(),
    )
    .unwrap();
    let second = mcp_ok(
        &ctx,
        "taskdock_novel_get_chapter",
        json!({"project_id": project, "chapter_id": "ch1"}),
    );
    assert_eq!(second["revision"], 2, "UI 再次写入必须继续推进 revision");
}

#[test]
fn comic_ui_save_advances_revision_and_agent_reads_it() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", "shot.png");
    crate::commands::comic_workspace::comic_media_save_impl(
        &db,
        "m1",
        Some("UI 版本".into()),
        Some("candidate".into()),
        Some("UI 意见".into()),
    )
    .unwrap();
    let (_, token) = agent(
        &db,
        "comic-ui-revision",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let first = mcp_ok(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": project, "media_id": "m1"}),
    );
    assert_eq!(first["revision"], 1, "Comic UI 写入必须建立 revision=1");
    crate::commands::comic_workspace::comic_media_save_impl(
        &db,
        "m1",
        Some("UI 版本 2".into()),
        Some("rejected".into()),
        Some("UI 意见 2".into()),
    )
    .unwrap();
    let second = mcp_ok(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": project, "media_id": "m1"}),
    );
    assert_eq!(second["revision"], 2, "Comic UI 再次写入必须推进 revision");
    assert_eq!(second["status"], "rejected");
}

#[test]
fn comic_episode_list_hides_script_and_media_list_hides_absolute_paths() {
    let db = memdb();
    let root = std::env::temp_dir().join(format!("taskdock-mcp-path-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("assets")).unwrap();
    let inside = root.join("assets").join("shot.png");
    std::fs::write(&inside, b"x").unwrap();
    let project = seed_project(&db, "ai_comic", "active", root.to_string_lossy().as_ref());
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", inside.to_string_lossy().as_ref());
    let (_, token) = agent(
        &db,
        "minimal",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let episodes = mcp_ok(
        &ctx,
        "taskdock_comic_list_episodes",
        json!({"project_id": project}),
    );
    let text = episodes.to_string();
    assert!(!text.contains("SECRET SCRIPT"), "剧集列表不得返回完整剧本");
    assert_eq!(episodes["page"]["total"], 1);

    let media = mcp_ok(
        &ctx,
        "taskdock_comic_list_media_versions",
        json!({"project_id": project}),
    );
    let text = media.to_string();
    assert!(!text.contains(root.to_string_lossy().as_ref()), "不得输出本机绝对目录");
    assert_eq!(media["items"][0]["file"]["relativePath"], "assets/shot.png");
    assert_eq!(media["items"][0]["file"]["fileType"], "png");
    assert_eq!(media["items"][0]["revision"], 0);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn mcp_lists_apply_default_and_capped_pagination() {
    let db = memdb();
    let project = seed_project(&db, "novel", "active", "");
    db.with_conn(|conn| {
        for i in 0..60 {
            conn.execute(
                "INSERT INTO novel_chapters
                   (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, '', 0, ?4, '2026-01-01', '2026-01-01')",
                rusqlite::params![format!("ch-{i:02}"), project, format!("第{i:02}章"), i],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let (_, token) = agent(
        &db,
        "page",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let page1 = mcp_ok(
        &ctx,
        "taskdock_novel_list_chapters",
        json!({"project_id": project}),
    );
    assert_eq!(page1["items"].as_array().unwrap().len(), 50);
    assert_eq!(page1["page"]["total"], 60);
    assert_eq!(page1["page"]["has_more"], true);
    assert_eq!(page1["page"]["next_offset"], 50);
    let page2 = mcp_ok(
        &ctx,
        "taskdock_novel_list_chapters",
        json!({"project_id": project, "limit": 50, "offset": 50}),
    );
    assert_eq!(page2["items"].as_array().unwrap().len(), 10);
    assert_eq!(page2["page"]["has_more"], false);
}

#[test]
fn mcp_comic_update_rejects_oversized_metadata_and_adopted_bypass() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", "");
    let (_, token) = agent(
        &db,
        "comic-validate",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let label_241 = "a".repeat(241);
    let err = mcp_err(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": project,
            "media_id": "m1",
            "version_label": label_241,
            "expected_revision": 0,
            "requestId": "too-long",
        }),
    );
    assert!(err["message"].as_str().unwrap().contains("240"), "{err}");

    let err = mcp_err(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": project,
            "media_id": "m1",
            "version_label": "v2",
            "status": "adopted",
            "expected_revision": 0,
            "requestId": "adopted-bypass",
        }),
    );
    assert!(err["message"].as_str().unwrap().contains("candidate"), "{err}");

    let ok = mcp_ok(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": project,
            "media_id": "m1",
            "version_label": "v2",
            "status": "candidate",
            "review_note": "候选",
            "expected_revision": 0,
            "requestId": "candidate-ok",
        }),
    );
    assert_eq!(ok["media"]["status"], "candidate");
    assert_eq!(ok["revision"], 1);
}

#[test]
fn mcp_comic_adopt_advances_old_and_new_versions() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    seed_media(&db, &project, "m1", "");
    seed_media(&db, &project, "m2", "");
    let (_, token) = agent(
        &db,
        "adopt",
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
        "taskdock_comic_adopt_media_version",
        json!({"project_id": project, "media_id": "m1", "expected_revision": 0, "requestId": "adopt-1"}),
    );
    let m2 = mcp_ok(
        &ctx,
        "taskdock_comic_adopt_media_version",
        json!({"project_id": project, "media_id": "m2", "expected_revision": 0, "requestId": "adopt-2"}),
    );
    assert_eq!(m2["media"]["status"], "adopted");
    assert_eq!(m2["revision"], 1);
    let list = mcp_ok(
        &ctx,
        "taskdock_comic_list_media_versions",
        json!({"project_id": project, "shot_id": "shot1"}),
    );
    let items = list["items"].as_array().unwrap();
    let m1 = items.iter().find(|m| m["id"] == "m1").unwrap();
    assert_eq!(m1["status"], "candidate");
    assert_eq!(m1["revision"], 2, "被替换版本 revision 也必须推进（adopt 1 → 被替换 2）");
    assert_eq!(items.iter().filter(|m| m["status"] == "adopted").count(), 1);
}

// ── 五领域续作：真实 MCP、loopback REST 与 CLI 参数映射 ─────────────

struct DomainRestFixture {
    port: u16,
    _serial: std::sync::MutexGuard<'static, ()>,
}

impl DomainRestFixture {
    fn start(db: &Arc<Db>) -> Self {
        // 与既有 REST 生命周期测试使用同一把锁，避免进程级 runtime 互相覆盖。
        let serial = super::tests_v82_rest::serial();
        let _ = super::rest::stop();
        Self {
            port: super::tests_v82_rest::start_rest(db),
            _serial: serial,
        }
    }

    fn post(&self, path: &str, token: &str, input: &Value, key: &str) -> (u16, Value) {
        let body = serde_json::to_vec(input).unwrap();
        let (status, _, text) =
            super::tests_v82_rest::post(self.port, path, token, &body, Some(key));
        (status, serde_json::from_str(&text).unwrap())
    }

    fn put(&self, path: &str, token: &str, input: &Value, key: &str) -> (u16, Value) {
        let body = serde_json::to_vec(input).unwrap();
        let (status, _, text) =
            super::tests_v82_rest::put(self.port, path, token, &body, Some(key));
        (status, serde_json::from_str(&text).unwrap())
    }

    fn get(&self, path: &str, token: &str) -> (u16, Value) {
        let (status, _, text) = super::tests_v82_rest::get(self.port, path, Some(token), &[]);
        (status, serde_json::from_str(&text).unwrap())
    }
}

impl Drop for DomainRestFixture {
    fn drop(&mut self) {
        let _ = super::rest::stop();
    }
}

fn mcp_permission_denied(ctx: &ToolCtx, tool: &str, args: Value) {
    match run_tool_call(ctx, tool, &args) {
        Err(err) => assert_eq!(err.code, crate::mcp::protocol::ERR_FORBIDDEN, "{err:?}"),
        Ok(value) => {
            assert_eq!(value["isError"], true, "{value}");
            let error: Value =
                serde_json::from_str(value["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(error["error"], "PERMISSION_DENIED", "{error}");
        }
    }
}

/// CLI 的业务映射与实际外层 OperationGuard；不启动另一个 CLI 进程。
#[allow(clippy::too_many_arguments)]
fn cli_domain_value(
    db: &Db,
    principal: &Principal,
    group: &str,
    sub: &str,
    args: Vec<String>,
    request_id: &str,
    write: Option<&str>,
) -> crate::error::AppResult<Value> {
    let mut cli_principal = principal.clone();
    cli_principal.source = Source::Cli;
    let mut args = args;
    let operation = write.filter(|_| cli_principal.identity != super::Identity::RegisteredAgent).map(|id| {
        let def = registry::find_operation(id).unwrap();
        let project = args
            .windows(2)
            .find(|pair| pair[0] == "--project-id")
            .map(|pair| pair[1].as_str())
            .unwrap_or("");
        super::operations::try_start(
            db,
            &cli_principal,
            &super::operations::OperationInput {
                action: def.id,
                resource_kind: def.resource_kind,
                resource_id: "",
                project_id: project,
                request_id,
                detail: "",
            },
        )
        .expect("CLI 写入创建唯一操作")
    });
    let guard = super::operations::OperationGuard::new(
        operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default(),
    );
    let result = super::domain_cli::execute(
        db,
        &cli_principal,
        group,
        sub,
        &mut args,
        request_id,
        None,
        None,
        &guard,
    );
    match result {
        Ok((value, _page)) => {
            assert!(args.is_empty(), "CLI 参数必须全部消费: {args:?}");
            if let Some(operation) = operation {
                let def = registry::find_operation(write.unwrap()).unwrap();
                super::operations::complete(
                    db,
                    &operation.id,
                    &super::operations::OperationResult::from_value(def.resource_kind, &value),
                )?;
            }
            Ok(value)
        }
        Err(err) => {
            if let Some(operation) = operation {
                super::operations::fail(db, &operation.id, &err)?;
            }
            Err(err)
        }
    }
}

#[test]
fn deeper_resource_writes_share_cli_rest_mcp_versions_and_project_scope() {
    let db = memdb();
    let root = std::env::temp_dir().join(format!("taskdock-game-agent-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let game = seed_project(&db, "game", "active", root.to_str().unwrap());
    let general = seed_project(&db, "general", "active", "");
    let other = seed_project(&db, "general", "active", "");
    let (principal, token) = agent(&db, "deeper-resources", "project_rw",
        &["projects.read", "projects.write"], &[&game, &general, &other]);
    let ctx = ToolCtx { db: db.clone(), agent: agent_row(&db, &token), emit: collector() };
    let rest = DomainRestFixture::start(&db);

    let asset = mcp_ok(&ctx, "taskdock_game_save_asset", json!({
        "project_id": game, "requestId": "asset-register",
        "input": { "kind":"model", "name":"树", "relative_path":"assets/tree.glb" }
    }));
    assert_eq!(asset["revision"], 1);
    assert_eq!(asset["relativePath"], "assets/tree.glb");
    let assets_path = format!("/api/v1/projects/{game}/game/assets");
    let asset_edit = json!({
        "id": asset["id"], "kind": "model", "name":"松树",
        "relative_path": "assets/tree.glb", "expected_revision": 1,
    });
    let (status, edited) = rest.post(&assets_path, &token, &asset_edit, "asset-edit");
    assert_eq!(status, 201, "{edited}");
    assert_eq!(edited["data"]["revision"], 2);
    let (status, replay) = rest.post(&assets_path, &token, &asset_edit, "asset-edit");
    assert_eq!(status, 201);
    assert_eq!(replay["data"], edited["data"]);
    assert_eq!(operations_of(&db, "game.asset.save").len(), 1);
    let (status, _) = rest.post(&assets_path, &token, &asset_edit, "asset-edit-stale");
    assert_eq!(status, 409);
    let rows = cli_domain_value(&db, &principal, "game", "asset",
        vec!["list".into(), "--project-id".into(), game.clone()], "asset-list", None).unwrap();
    assert_eq!(rows[0]["name"], "松树");
    assert_eq!(rows[0]["revision"], 2);
    assert!(!rows.to_string().contains(root.to_str().unwrap()));

    let material_path = format!("/api/v1/projects/{general}/general/materials");
    let input = json!({ "title":"需求说明", "url":"https://example.invalid/private-target", "note":"旧备注" });
    let (status, posted) = rest.post(&material_path, &token, &input, "material-register");
    assert_eq!(status, 201, "{posted}");
    let material = &posted["data"];
    assert_eq!(material["revision"], 1);
    assert!(!material.to_string().contains("private-target"));
    let id = material["id"].as_str().unwrap();
    let edit = json!({ "id": id, "title":"更新说明", "expected_revision": 1 });
    let cli_args = vec!["save".into(), "--project-id".into(), general.clone(), "--payload".into(), edit.to_string()];
    let edited = cli_domain_value(&db, &principal, "general", "material",
        cli_args.clone(), "material-edit", Some("general.material.save")).unwrap();
    assert_eq!(edited["revision"], 2);
    assert_eq!(edited["note"], "旧备注");
    let replay = cli_domain_value(&db, &principal, "general", "material",
        cli_args, "material-edit", Some("general.material.save")).unwrap();
    assert_eq!(replay, edited);
    assert_eq!(operations_of(&db, "general.material.save").len(), 2, "REST 和 CLI 各提交一次");
    let read = mcp_ok(&ctx, "taskdock_general_get_material",
        json!({"project_id": general, "material_id": id}));
    assert_eq!(read, edited);
    let (status, read) = rest.get(&format!("{material_path}/{id}"), &token);
    assert_eq!(status, 200);
    assert_eq!(read["data"], edited);
    let (status, _) = rest.get(&format!("/api/v1/projects/{other}/general/materials/{id}"), &token);
    assert_eq!(status, 403);

    let statuses = std::thread::scope(|scope| {
        let writers = [("writer-a", "同时修改甲"), ("writer-b", "同时修改乙")].map(|(key, title)| {
            let rest = &rest;
            let path = &material_path;
            let token = &token;
            scope.spawn(move || {
                let input = json!({ "id": id, "expected_revision": 2, "title": title });
                rest.post(path, token, &input, key).0
            })
        });
        writers.map(|handle| handle.join().unwrap())
    });
    let mut statuses = statuses;
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 409]);
    let (status, read) = rest.get(&format!("{material_path}/{id}"), &token);
    assert_eq!(status, 200);
    assert_eq!(read["data"]["revision"], 3);
    assert!(matches!(read["data"]["title"].as_str(), Some("同时修改甲" | "同时修改乙")));
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn game_engine_confirmation_round_trips_and_recovers_committed_rest_write() {
    let db = memdb();
    let project = seed_project(&db, "game", "active", "");
    let other = seed_project(&db, "game", "active", "");
    let (principal, token) = agent(
        &db,
        "engine-confirmation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project, &other],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/game/facts");
    assert_eq!(rest.get(&path, &token).1["data"], Value::Null);
    let create = json!({
        "project_id": project, "requestId": "engine-create",
        "input": {"engine":"godot", "engine_version":"4.5"}
    });
    let first = mcp_ok(&ctx, "taskdock_game_confirm_facts", create.clone());
    assert_eq!(first["revision"], 1);
    assert_eq!(first["detectionMethod"], "manual");
    assert_eq!(
        mcp_ok(&ctx, "taskdock_game_confirm_facts", create.clone()),
        first
    );
    assert!(first.get("evidence").is_none());

    let id = first["id"].as_str().unwrap();
    let cli_payload = json!({"id":id,"engine":"custom","expected_revision":1});
    let cli_args = vec![
        "confirm".into(),
        "--project-id".into(),
        project.clone(),
        "--payload".into(),
        cli_payload.to_string(),
    ];
    let edited = cli_domain_value(
        &db,
        &principal,
        "game",
        "facts",
        cli_args.clone(),
        "engine-cli",
        Some("game.facts.confirm"),
    )
    .unwrap();
    assert_eq!(edited["revision"], 2);
    assert_eq!(edited["engineVersion"], "");

    let update = json!({"id":id,"engine":"unreal","engine_version":"5.7","expected_revision":2});
    let key = "engine-rest";
    let (status, saved) = rest.post(&path, &token, &update, key);
    assert_eq!(status, 201, "{saved}");
    assert_eq!(saved["data"]["id"], id);
    assert_eq!(saved["data"]["revision"], 3);
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE agent_request_cache SET state='committed', response_json=''
             WHERE idempotency_key=?1 AND operation_kind='game.facts'",
            [key],
        )?;
        assert_eq!(changed, 1, "确认应保存可恢复的业务资源指针");
        Ok(())
    })
    .unwrap();
    let row_id = principal.agent_row_id.as_deref().unwrap();
    mcp_perm::revoke(&db, row_id, "projects.read", "").unwrap();
    assert_eq!(rest.get(&path, &token).0, 403);
    let (status, recovered) = rest.post(&path, &token, &update, key);
    assert_eq!(status, 201, "{recovered}");
    assert_eq!(recovered["data"], saved["data"]);
    assert_eq!(recovered["meta"]["replayed"], true);
    mcp_perm::grant(&db, row_id, "projects.read", "").unwrap();
    assert_eq!(rest.get(&path, &token).1["data"], saved["data"]);
    assert_eq!(
        operations_of(&db, "game.facts.confirm").len(),
        2,
        "CLI 和 REST 各提交一次"
    );

    let (status, _) = rest.post(&path, &token, &update, "engine-stale");
    assert_eq!(status, 409);
    let other_path = format!("/api/v1/projects/{other}/game/facts");
    let (status, _) = rest.post(&other_path, &token, &update, "engine-wrong-project");
    assert_eq!(status, 403, "持有两个项目的授权也不能移用资源 ID");
    assert_eq!(rest.get(&other_path, &token).1["data"], Value::Null);
    let start = std::sync::Barrier::new(2);
    let mut results = std::thread::scope(|scope| {
        let writers = ["godot", "unity"].map(|engine| {
            let (rest, path, token, start) = (&rest, &other_path, &token, &start);
            scope.spawn(move || {
                start.wait();
                rest.post(path, token, &json!({"engine":engine}), engine).0
            })
        });
        writers.map(|writer| writer.join().unwrap())
    });
    results.sort_unstable();
    assert_eq!(results, [201, 400], "两个首次确认只允许提交一个");
    assert_eq!(rest.get(&other_path, &token).1["data"]["revision"], 1);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200);
    let route = &api["data"]["paths"]["/api/v1/projects/{id}/game/facts"];
    assert!(route["get"].is_object() && route["post"].is_object());

    mcp_auth::revoke_project(&db, principal.agent_row_id.as_deref().unwrap(), &project).unwrap();
    mcp_permission_denied(&ctx, "taskdock_game_confirm_facts", create);
    let denied = cli_domain_value(
        &db,
        &principal,
        "game",
        "facts",
        cli_args,
        "engine-cli",
        Some("game.facts.confirm"),
    )
    .unwrap_err();
    assert_eq!(super::error_code(&denied), "FORBIDDEN");
    assert_eq!(rest.post(&path, &token, &update, key).0, 403);
}

#[test]
fn development_build_trace_reads_only_linked_repo_records_without_exposing_paths() {
    let db = memdb();
    let root = std::env::temp_dir().join(format!("taskdock-build-trace-{}", uuid::Uuid::new_v4()));
    let build = "b01-desktop-r1";
    for (repo, status) in [("repo-a", "succeeded"), ("repo-b", "failed")] {
        let dir = root.join(repo).join("tmp").join("integration").join("builds").join(build);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("build.json"), json!({
            "id": build,
            "status": status,
            "platform": "desktop",
            "commit": "a".repeat(40),
            "exitCode": 0,
            "finishedAt": "2026-11-25T10:00:00Z",
            "dirty": false,
            "tasks": ["private-ledger-task"],
            "logPath": "D:/private-log",
            "artifacts": [{"path": "D:/private-artifact", "name":"secret-artifact-name"}],
        }).to_string()).unwrap();
    }
    let project = seed_project(&db, "development", "active", "");
    db.with_transaction(|conn| {
        for (repository, task) in [("repo-a", "own-task"), ("repo-b", "untouchable-task")] {
            let path = root.join(repository);
            conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, created_at, updated_at)
                 VALUES (?1, ?1, ?2, '2026-11-25', '2026-11-25')",
                rusqlite::params![repository, path.to_str().unwrap()],
            )?;
            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at)
                 VALUES (?1, ?1, '2026-11-25', '2026-11-25')", [task],
            )?;
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES (?1, ?2, '2026-11-25')", rusqlite::params![project, task],
            )?;
            conn.execute(
                "INSERT INTO dws_task_links (id, project_id, dev_project_id, task_id, build_id, created_at, updated_at)
                 VALUES (?1, ?2, ?1, ?3, ?4, '2026-11-25', '2026-11-25')",
                rusqlite::params![repository, project, task, build],
            )?;
        }
        conn.execute(
            "INSERT INTO dws_task_links (id, project_id, dev_project_id, task_id, build_id, created_at, updated_at)
             VALUES ('unsafe', ?1, 'repo-a', 'own-task', '../private-escalation', '2026-11-25', '2026-11-25')",
            [&project],
        )?;
        Ok(())
    }).unwrap();
    let (principal, token) = agent(&db, "trace-boundary", "project_rw", &["projects.read"], &[&project]);
    mcp_perm::grant(&db, principal.agent_row_id.as_deref().unwrap(), "tasks.read", "own-task").unwrap();
    let ctx = ToolCtx { db: db.clone(), agent: agent_row(&db, &token), emit: collector() };
    let response = mcp_ok(&ctx, "taskdock_development_list_build_trace",
        json!({"project_id": project, "task_id":"own-task", "limit":1}));
    assert_eq!(response["page"]["total"], 2);
    assert_eq!(response["items"][0]["record"]["status"], "succeeded");
    assert_eq!(response["items"][0]["record"]["artifactCount"], 1);
    let text = response.to_string();
    for excluded in ["private-log", "private-artifact", "secret-artifact-name", "private-ledger-task", "verdict"] {
        assert!(!text.contains(excluded), "{excluded}");
    }
    let rest = DomainRestFixture::start(&db);
    let (status, data) = rest.get(
        &format!("/api/v1/projects/{project}/development/build-trace?task_id=own-task&offset=1"), &token,
    );
    assert_eq!(status, 200, "{data}");
    assert!(data["data"][0]["buildId"].is_null());
    assert!(data["data"][0]["record"].is_null());
    let (status, _) = rest.get(
        &format!("/api/v1/projects/{project}/development/build-trace?task_id=untouchable-task"), &token,
    );
    assert_eq!(status, 403);
    let local = Principal::local(Source::Cli);
    let args = vec!["list".into(), "--project-id".into(), project.clone(),
        "--task-id".into(), "untouchable-task".into()];
    assert_eq!(cli_domain_value(&db, &local, "development", "build-trace",
        args.clone(), "trace-other-repo", None).unwrap()[0]["record"]["status"], "failed");
    let file = root.join("repo-b/tmp/integration/builds").join(build).join("build.json");
    for invalid in [
        json!({"id":"other-build","status":"succeeded"}).to_string(),
        json!({"id":build,"status":"succeeded","private":"x".repeat(512 * 1024)}).to_string(),
    ] {
        std::fs::write(&file, invalid).unwrap();
        assert!(cli_domain_value(&db, &local, "development", "build-trace",
            args.clone(), "trace-invalid-record", None).unwrap()[0]["record"].is_null());
    }
    let web_build = "b02-web-r1";
    let web_dir = root.join("repo-b/tmp/integration/builds").join(web_build);
    std::fs::create_dir(&web_dir).unwrap();
    std::fs::write(
        web_dir.join("build.json"),
        json!({"id":web_build,"status":"interrupted","platform":"web"}).to_string(),
    ).unwrap();
    db.with_conn(|conn| {
        conn.execute("UPDATE dws_task_links SET build_id=?1 WHERE id='repo-b'", [web_build])?;
        Ok(())
    }).unwrap();
    let web = cli_domain_value(&db, &local, "development", "build-trace",
        args, "trace-web", None).unwrap();
    assert_eq!(web[0]["record"]["status"], "interrupted");
    assert_eq!(web[0]["record"]["platform"], "web");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn general_three_transports_share_revision_and_deny_revoked_idempotent_replay() {
    let db = memdb();
    let project = seed_project(&db, "general", "active", "");
    let (principal, token) = agent(
        &db,
        "general-transports",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    let (status, openapi) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{openapi}");
    let methods = &openapi["data"]["paths"]["/api/v1/projects/{id}/general/milestones"];
    assert!(
        methods.get("get").is_some(),
        "同路径 GET 不得被 POST 覆盖: {methods}"
    );
    assert!(
        methods.get("post").is_some(),
        "同路径 POST 必须存在: {methods}"
    );
    let mcp_args = json!({
        "project_id": project, "requestId": "general-mcp-create",
        "input": {"title": "MCP 创建", "note": "三入口同一资源"},
    });
    let created = mcp_ok(&ctx, "taskdock_general_save_milestone", mcp_args.clone());
    let id = created["id"].as_str().unwrap();
    assert_eq!(created["revision"], 1);
    assert_eq!(
        operations_of(&db, "taskdock_general_save_milestone").len(),
        1
    );

    let cli_input = json!({"id": id, "title": "CLI 更新", "expected_revision": 1});
    let cli_args = vec![
        "save".into(),
        "--project-id".into(),
        project.clone(),
        "--payload".into(),
        cli_input.to_string(),
    ];
    let cli = cli_domain_value(
        &db,
        &principal,
        "general",
        "milestone",
        cli_args.clone(),
        "general-cli-update",
        Some("general.milestone.save"),
    )
    .unwrap();
    assert_eq!(cli["id"], id);
    assert_eq!(cli["revision"], 2);
    assert_eq!(cli["note"], "三入口同一资源");

    let path = format!("/api/v1/projects/{project}/general/milestones");
    let rest_input = json!({"id": id, "title": "REST 更新", "expected_revision": 2});
    let (status, saved) = rest.post(&path, &token, &rest_input, "general-rest-update");
    assert_eq!(status, 201, "{saved}");
    assert_eq!(saved["data"]["revision"], 3);
    let (status, replay) = rest.post(&path, &token, &rest_input, "general-rest-update");
    assert_eq!(status, 201, "{replay}");
    assert_eq!(replay["data"], saved["data"]);

    let read = mcp_ok(
        &ctx,
        "taskdock_general_list_milestones",
        json!({"project_id": project}),
    );
    assert_eq!(read["items"][0]["title"], "REST 更新");
    assert_eq!(read["items"][0]["revision"], 3);
    let cli_read = cli_domain_value(
        &db,
        &principal,
        "general",
        "milestone",
        vec!["list".into(), "--project-id".into(), project.clone()],
        "general-cli-read",
        None,
    )
    .unwrap();
    assert_eq!(cli_read[0]["revision"], 3);
    let (status, read) = rest.get(&path, &token);
    assert_eq!(status, 200, "{read}");
    assert_eq!(read["data"][0]["revision"], 3);
    let total: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM general_milestones WHERE project_id=?1",
                [&project],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(total, 1, "更新与重放都不能生成第二个里程碑");

    mcp_auth::revoke_project(&db, principal.agent_row_id.as_deref().unwrap(), &project).unwrap();
    mcp_permission_denied(&ctx, "taskdock_general_save_milestone", mcp_args);
    let denied = cli_domain_value(
        &db,
        &principal,
        "general",
        "milestone",
        cli_args,
        "general-cli-update",
        Some("general.milestone.save"),
    )
    .unwrap_err();
    assert_eq!(super::error_code(&denied), "FORBIDDEN");
    let (status, denied) = rest.post(&path, &token, &rest_input, "general-rest-update");
    assert_eq!(status, 403, "撤权后同 Key 不能返回缓存成功: {denied}");
}

#[test]
fn game_registration_round_trips_across_transports_without_promoting_verification() {
    let db = memdb();
    let project = seed_project(&db, "game", "active", "");
    let (principal, token) = agent(
        &db,
        "game-transports",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    let build = mcp_ok(
        &ctx,
        "taskdock_game_create_build",
        json!({
            "project_id": project, "requestId": "game-build-register",
            "input": {"target": "Windows", "status": "success", "log_summary": "Agent 登记成功"},
        }),
    );
    assert_eq!(build["verificationStatus"], "unverified");
    assert_eq!(build["source"], "imported");
    assert_eq!(build["revision"], 1);
    assert_eq!(operations_of(&db, "taskdock_game_create_build").len(), 1);

    let path = format!("/api/v1/projects/{project}/game/tests");
    let input = json!({"build_id": build["id"], "title": "登记回归", "result": "passed"});
    let (status, test) = rest.post(&path, &token, &input, "game-test-register");
    assert_eq!(status, 201, "{test}");
    assert_eq!(test["data"]["verificationStatus"], "unverified");
    assert_eq!(test["data"]["buildId"], build["id"]);
    assert_eq!(test["data"]["revision"], 1);
    let (status, replay) = rest.post(&path, &token, &input, "game-test-register");
    assert_eq!(status, 201, "{replay}");
    assert_eq!(replay["data"], test["data"]);
    assert_eq!(operations_of(&db, "game.test.create").len(), 1);

    for sub in ["build", "test"] {
        let rows = cli_domain_value(
            &db,
            &principal,
            "game",
            sub,
            vec!["list".into(), "--project-id".into(), project.clone()],
            "game-cli-list",
            None,
        )
        .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["verificationStatus"], "unverified");
    }
    let denied = mcp_err(
        &ctx,
        "taskdock_game_create_build",
        json!({
            "project_id": project, "requestId": "game-no-self-verify",
            "input": {"target": "Windows", "status": "success", "verification_status": "verified"},
        }),
    );
    assert!(denied.get("error").is_some(), "{denied}");
    let read = mcp_ok(
        &ctx,
        "taskdock_game_list_tests",
        json!({"project_id": project}),
    );
    assert_eq!(read["items"][0]["verificationStatus"], "unverified");
}

#[test]
fn development_transports_reject_other_task_evidence_and_read_back_real_links() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dws_workspace_probes
             (id, project_id, probed_at, git_status, branch, main_repo_path)
             VALUES ('probe-1', ?1, '2026-11-24', 'dirty', 'main', 'D:/private/repo')",
            [&project],
        )?;
        for task in ["dev-task-a", "dev-task-b"] {
            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at)
                 VALUES (?1, ?1, '2026-11-24', '2026-11-24')",
                [task],
            )?;
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES (?1, ?2, '2026-11-24')",
                rusqlite::params![project, task],
            )?;
            conn.execute(
                "INSERT INTO dev_handoff_packs
                 (id, task_id, title, version, content_md, created_at)
                 VALUES (?1, ?2, '真实交接', 1, '不得出现在证据摘要中的正文', '2026-11-24')",
                rusqlite::params![format!("pack-{task}"), task],
            )?;
            conn.execute(
                "INSERT INTO dev_acceptance_records
                 (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                 VALUES (?1, 'task', ?2, 'pass', '人工验收', '[]', '2026-11-24')",
                rusqlite::params![format!("accept-{task}"), task],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let (principal, token) = agent(
        &db,
        "development-transports",
        "project_rw",
        &["projects.read", "projects.write", "tasks.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let rest = DomainRestFixture::start(&db);
    let snapshot = mcp_ok(
        &ctx,
        "taskdock_development_get_git_snapshot",
        json!({"project_id": project}),
    );
    assert_eq!(snapshot["status"], "dirty");
    assert_eq!(snapshot["branch"], "main");
    assert!(!snapshot.to_string().contains("D:/private/repo"));
    let path = format!("/api/v1/projects/{project}/development/task-links");
    let wrong_pack = json!({"task_id": "dev-task-a", "handoff_pack_id": "pack-dev-task-b"});
    let (status, denied) = rest.post(&path, &token, &wrong_pack, "dev-wrong-pack");
    assert_eq!(status, 403, "{denied}");
    mcp_permission_denied(
        &ctx,
        "taskdock_development_create_task_link",
        json!({
            "project_id": project, "requestId": "dev-wrong-acceptance",
            "input": {"task_id": "dev-task-a", "acceptance_record_id": "accept-dev-task-b"},
        }),
    );

    let link = mcp_ok(
        &ctx,
        "taskdock_development_create_task_link",
        json!({
            "project_id": project, "requestId": "dev-link-real-evidence",
            "input": {"task_id": "dev-task-a", "handoff_pack_id": "pack-dev-task-a",
                "acceptance_record_id": "accept-dev-task-a", "note": "只关联已有证据"},
        }),
    );
    assert_eq!(link["taskId"], "dev-task-a");
    let read = cli_domain_value(
        &db,
        &principal,
        "development",
        "task-evidence",
        vec![
            "list".into(),
            "--project-id".into(),
            project.clone(),
            "--task-id".into(),
            "dev-task-a".into(),
        ],
        "dev-cli-evidence",
        None,
    )
    .unwrap();
    let rows = read.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row["linked"] == true));
    assert!(rows
        .iter()
        .any(|row| row["kind"] == "acceptance" && row["verdict"] == "pass"));
    assert!(!read.to_string().contains("不得出现在证据摘要中的正文"));
    assert!(!read.to_string().contains("dev-task-b"));
    let read_path =
        format!("/api/v1/projects/{project}/development/task-evidence?task_id=dev-task-a");
    let (status, read) = rest.get(&read_path, &token);
    assert_eq!(status, 200, "{read}");
    assert_eq!(read["data"].as_array().unwrap().len(), 2);
    assert!(read["data"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["linked"] == true));
    let count: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM dws_task_links WHERE project_id=?1",
                [&project],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 1, "拒绝的跨任务关联不得落库");
}

// ── P1-2：跨项目资源不可探测 ─────────────────────────────────────

/// 领域错误的最小可见性断言：错误码、HTTP 状态、用户文案，且不含外部项目 ID。
fn assert_resource_unavailable(err: &crate::error::AppError, foreign_project: &str) {
    let code = super::error_code(err);
    assert_eq!(code, "FORBIDDEN", "{err:?}");
    assert_eq!(super::http_status(code), 403, "{err:?}");
    assert_eq!(err.user_message(), "资源不可访问", "错误文案必须统一");
    assert!(
        !format!("{err:?}").contains(foreign_project),
        "错误不得含外部项目 ID: {err:?}"
    );
}

/// MCP 失败载荷 `(error_code, message)`：兼容 RPC 错误与 isError 结果。
fn mcp_failure(ctx: &ToolCtx, tool: &str, args: Value) -> (String, String) {
    match run_tool_call(ctx, tool, &args) {
        Err(err) => {
            assert_eq!(
                err.code,
                crate::mcp::protocol::ERR_FORBIDDEN,
                "{tool}: {err:?}"
            );
            ("PERMISSION_DENIED".to_string(), err.message)
        }
        Ok(value) => {
            assert_eq!(value["isError"], true, "{tool}: {value}");
            let error: Value =
                serde_json::from_str(value["content"][0]["text"].as_str().unwrap()).unwrap();
            (
                error["error"].as_str().unwrap_or_default().to_string(),
                error["message"].as_str().unwrap_or_default().to_string(),
            )
        }
    }
}

fn seed_chapter_without_volume(db: &Db, project: &str, id: &str, content: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, NULL, '第01章', ?3, 0, 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, content],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_comic_media(db: &Db, project: &str, media: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_episodes
               (id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 1, '第1集', '', '', 'draft', 0, '[]', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![format!("ep-{media}"), project],
        )?;
        conn.execute(
            "INSERT INTO comic_shots
               (id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, 1, '镜头', '[]', NULL, '', '', '', 0, 'todo',
                '[]', '', 0, '2026-01-01', '2026-01-01')",
            rusqlite::params![format!("shot-{media}"), project, format!("ep-{media}")],
        )?;
        conn.execute(
            "INSERT INTO comic_media_versions
               (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                version_label, status, review_note, source, created_at, updated_at)
             VALUES (?1, ?2, ?3, NULL, NULL, '', 'image', 'v1', 'candidate', '',
                'imported', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![media, project, format!("shot-{media}")],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_comic_character(db: &Db, project: &str, id: &str, name: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_characters
               (id, project_id, name, role, description, ref_image_path, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, '主角', '', '', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, name],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_comic_scene(db: &Db, project: &str, id: &str, name: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_scenes
               (id, project_id, name, description, ref_image_path, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, '', '', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, name],
        )?;
        Ok(())
    })
    .unwrap();
}

fn chapter_content(db: &Db, id: &str) -> String {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT content FROM novel_chapters WHERE id = ?1",
            [id],
            |row| row.get(0),
        )?)
    })
    .unwrap()
}

fn committed_operations(db: &Db, action: &str) -> usize {
    operations_of(db, action)
        .into_iter()
        .filter(|(_, _, _, status, _)| status == "committed")
        .count()
}

/// 注册 Agent 只拥有项目 A：B 的真实资源 ID 与随机不存在的 ID 必须表现完全一致。
#[test]
fn cross_project_resource_ids_are_indistinguishable_from_missing_ids() {
    let db = memdb();
    let novel_a = seed_project(&db, "novel", "active", "");
    let novel_b = seed_project(&db, "novel", "active", "");
    seed_chapter_without_volume(&db, &novel_a, "ch-a", "A 的正文");
    seed_chapter_without_volume(&db, &novel_b, "ch-b", "B 的正文");
    let comic_a = seed_project(&db, "ai_comic", "active", "");
    let comic_b = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &comic_a, "m-a");
    seed_comic_media(&db, &comic_b, "m-b");
    seed_comic_character(&db, &comic_a, "char-a", "A 的角色");
    seed_comic_character(&db, &comic_b, "char-b", "B 的角色");
    seed_comic_scene(&db, &comic_a, "scene-a", "A 的场景");
    seed_comic_scene(&db, &comic_b, "scene-b", "B 的场景");

    let (principal, token) = agent(
        &db,
        "resource-isolation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&novel_a, &comic_a],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    // 读：get / content.read；跨项目与不存在必须同一错误码与同一文案。
    for tool in [
        "taskdock_novel_get_chapter",
        "taskdock_novel_get_chapter_content",
    ] {
        let (foreign_code, foreign_msg) = mcp_failure(
            &ctx,
            tool,
            json!({"project_id": novel_a, "chapter_id": "ch-b"}),
        );
        let (missing_code, missing_msg) = mcp_failure(
            &ctx,
            tool,
            json!({"project_id": novel_a, "chapter_id": "ch-does-not-exist"}),
        );
        assert_eq!(foreign_code, "PERMISSION_DENIED", "{tool}");
        assert_eq!(foreign_code, missing_code, "{tool} 错误码必须一致");
        assert_eq!(foreign_msg, missing_msg, "{tool} 错误文案必须一致");
        assert_eq!(foreign_msg, "资源不可访问", "{tool}");
        assert!(!foreign_msg.contains(&novel_b), "{tool} 不得泄露外部项目 ID");
        assert!(!foreign_msg.contains("ch-b"), "{tool} 不得回显资源 ID");
    }

    // 写：跨项目章节不得落库，也不得留下已提交 Operation。
    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_novel_update_chapter_content",
        json!({
            "project_id": novel_a,
            "chapter_id": "ch-b",
            "content": "越权覆盖",
            "expected_revision": 0,
            "requestId": "iso-novel-update",
        }),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(msg, "资源不可访问");
    assert!(!msg.contains(&novel_b));
    assert_eq!(chapter_content(&db, "ch-b"), "B 的正文", "跨项目写入不得落库");
    assert_eq!(
        committed_operations(&db, "taskdock_novel_update_chapter_content"),
        0,
        "被拒绝的写入不得产生已提交 Operation"
    );
    // 本机直接调用同一核心：错误类型、状态码与文案必须一致。
    let direct = novel::update_chapter_content_with_guard(
        &db,
        &principal,
        &novel_a,
        "ch-b",
        "越权覆盖".into(),
        0,
        &crate::agent_access::store::NoGuard,
    )
    .unwrap_err();
    assert_resource_unavailable(&direct, &novel_b);

    // 漫剧：get / update / adopt
    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": comic_a, "media_id": "m-b"}),
    );
    let (missing_code, missing_msg) = mcp_failure(
        &ctx,
        "taskdock_comic_get_media_version",
        json!({"project_id": comic_a, "media_id": "m-does-not-exist"}),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(code, missing_code);
    assert_eq!(msg, missing_msg);
    assert_eq!(msg, "资源不可访问");
    assert!(!msg.contains(&comic_b));

    for (tool, key, foreign, missing) in [
        (
            "taskdock_comic_get_character",
            "character_id",
            "char-b",
            "char-does-not-exist",
        ),
        (
            "taskdock_comic_get_scene",
            "scene_id",
            "scene-b",
            "scene-does-not-exist",
        ),
    ] {
        let args = |id: &str| {
            let mut value = json!({"project_id": comic_a});
            value[key] = json!(id);
            value
        };
        let (foreign_code, foreign_msg) = mcp_failure(&ctx, tool, args(foreign));
        let (missing_code, missing_msg) = mcp_failure(&ctx, tool, args(missing));
        assert_eq!(foreign_code, "PERMISSION_DENIED", "{tool}");
        assert_eq!(foreign_code, missing_code, "{tool} 错误码必须一致");
        assert_eq!(foreign_msg, missing_msg, "{tool} 错误文案必须一致");
        assert_eq!(foreign_msg, "资源不可访问", "{tool}");
        assert!(!foreign_msg.contains(&comic_b), "{tool} 不得泄露外部项目 ID");
        assert!(!foreign_msg.contains(foreign), "{tool} 不得回显资源 ID");
    }

    let own_character = mcp_ok(
        &ctx,
        "taskdock_comic_get_character",
        json!({"project_id": comic_a, "character_id": "char-a"}),
    );
    assert_eq!(own_character["name"], "A 的角色");
    assert!(own_character["referenceImage"]["relativePath"].is_null());
    let own_scene = mcp_ok(
        &ctx,
        "taskdock_comic_get_scene",
        json!({"project_id": comic_a, "scene_id": "scene-a"}),
    );
    assert_eq!(own_scene["name"], "A 的场景");

    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_comic_save_media_version",
        json!({
            "project_id": comic_a,
            "media_id": "m-b",
            "version_label": "越权",
            "expected_revision": 0,
            "requestId": "iso-comic-update",
        }),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(msg, "资源不可访问");
    assert_eq!(
        committed_operations(&db, "taskdock_comic_save_media_version"),
        0
    );

    let (code, msg) = mcp_failure(
        &ctx,
        "taskdock_comic_adopt_media_version",
        json!({
            "project_id": comic_a,
            "media_id": "m-b",
            "expected_revision": 0,
            "requestId": "iso-comic-adopt",
        }),
    );
    assert_eq!(code, "PERMISSION_DENIED");
    assert_eq!(msg, "资源不可访问");
    assert_eq!(
        committed_operations(&db, "taskdock_comic_adopt_media_version"),
        0
    );
    let status: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT status FROM comic_media_versions WHERE id = 'm-b'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(status, "candidate", "跨项目 adopt 不得改变素材状态");

    // 列表过滤参数同样不得探测其他项目：B 的镜头/剧集与随机 ID 表现一致。
    let filter_args = |filter_key: &str, value: &str| {
        let mut args = serde_json::Map::new();
        args.insert("project_id".into(), json!(comic_a));
        args.insert(filter_key.to_string(), json!(value));
        Value::Object(args)
    };
    let filter_case = |ctx: &ToolCtx, tool: &str, filter_key: &str, foreign: &str, missing: &str| {
        let (foreign_code, foreign_msg) = mcp_failure(ctx, tool, filter_args(filter_key, foreign));
        let (missing_code, missing_msg) = mcp_failure(ctx, tool, filter_args(filter_key, missing));
        assert_eq!(foreign_code, "PERMISSION_DENIED", "{tool}");
        assert_eq!(foreign_code, missing_code, "{tool} 错误码必须一致");
        assert_eq!(foreign_msg, missing_msg, "{tool} 错误文案必须一致");
        assert!(!foreign_msg.contains("m-b"), "{tool} 不得回显外部资源 ID");
    };
    filter_case(
        &ctx,
        "taskdock_comic_list_media_versions",
        "shot_id",
        "shot-m-b",
        "shot-does-not-exist",
    );
    filter_case(
        &ctx,
        "taskdock_comic_list_shots",
        "episode_id",
        "ep-m-b",
        "ep-does-not-exist",
    );

    // 无项目授权：项目门禁必须先于任何资源读取，真实资源 ID 与随机 ID 表现一致。
    let (unauthorized, _) = agent(&db, "no-project", "project_rw", &["projects.read"], &[]);
    let foreign = novel::get_chapter(&db, &unauthorized, &novel_b, "ch-b").unwrap_err();
    let missing = novel::get_chapter(&db, &unauthorized, &novel_b, "ch-missing").unwrap_err();
    // 项目门禁错误由 `forbidden()` 产生（AppError::Agent / Forbidden 都映射 FORBIDDEN/403）。
    assert_eq!(super::error_code(&foreign), "FORBIDDEN", "{foreign:?}");
    assert_eq!(super::http_status("FORBIDDEN"), 403);
    assert_eq!(
        foreign.user_message(),
        missing.user_message(),
        "未授权项目不得先探测资源归属"
    );
}

/// 角色/场景详情读取在 MCP、CLI、REST 三个入口返回同一 DTO 语义。
#[test]
fn comic_detail_reads_are_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_character(&db, &project, "char-a", "林远");
    seed_comic_scene(&db, &project, "scene-a", "篮球场");
    let (principal, token) = agent(
        &db,
        "comic-detail-transports",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let mcp_character = mcp_ok(
        &ctx,
        "taskdock_comic_get_character",
        json!({"project_id": project, "character_id": "char-a"}),
    );
    let cli_character = cli_domain_value(
        &db,
        &principal,
        "comic",
        "character",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--character-id".into(),
            "char-a".into(),
        ],
        "detail-character",
        None,
    )
    .unwrap();
    assert_eq!(mcp_character, cli_character, "MCP 与 CLI 必须返回同一角色详情");
    assert_eq!(mcp_character["name"], "林远");

    let mcp_scene = mcp_ok(
        &ctx,
        "taskdock_comic_get_scene",
        json!({"project_id": project, "scene_id": "scene-a"}),
    );
    let cli_scene = cli_domain_value(
        &db,
        &principal,
        "comic",
        "scene",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--scene-id".into(),
            "scene-a".into(),
        ],
        "detail-scene",
        None,
    )
    .unwrap();
    assert_eq!(mcp_scene, cli_scene, "MCP 与 CLI 必须返回同一场景详情");
    assert_eq!(mcp_scene["name"], "篮球场");

    let rest = DomainRestFixture::start(&db);
    for (resource, id, expected_name) in [
        ("characters", "char-a", "林远"),
        ("scenes", "scene-a", "篮球场"),
    ] {
        let path = format!("/api/v1/projects/{project}/comic/{resource}/{id}");
        let (status, body) = rest.get(&path, &token);
        assert_eq!(status, 200, "{path}: {body}");
        assert_eq!(body["data"]["name"], expected_name, "{path}");
        let expected = if resource == "characters" {
            &mcp_character
        } else {
            &mcp_scene
        };
        assert_eq!(&body["data"], expected, "REST 与 MCP 必须返回同一详情");
    }

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    for path in [
        "/api/v1/projects/{id}/comic/episodes/{episodeId}",
        "/api/v1/projects/{id}/comic/episodes/{episodeId}/script",
        "/api/v1/projects/{id}/comic/characters/{characterId}",
        "/api/v1/projects/{id}/comic/scenes/{sceneId}",
    ] {
        assert!(
            api["data"]["paths"][path]["get"].is_object(),
            "OpenAPI 必须登记 {path}"
        );
    }
}

/// 剧集详情与有界剧本分页在 MCP、CLI、REST 三个入口返回同一 DTO。
#[test]
fn comic_episode_detail_and_script_are_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE comic_episodes SET script = 'ABCDE中文剧本' WHERE id = 'ep1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let (_, token) = agent(
        &db,
        "comic-episode-detail",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let p = Principal::local(Source::Cli);

    let mcp_detail = mcp_ok(
        &ctx,
        "taskdock_comic_get_episode",
        json!({"project_id": project, "episode_id": "ep1"}),
    );
    assert_eq!(mcp_detail["scriptBytes"], 17);
    assert_eq!(mcp_detail["hasScript"], true);
    assert!(mcp_detail.get("script").is_none(), "详情不得返回剧本正文");

    let mcp_script = mcp_ok(
        &ctx,
        "taskdock_comic_get_episode_script",
        json!({"project_id": project, "episode_id": "ep1", "offset": 0, "limit": 16}),
    );
    assert_eq!(mcp_script["script"], "ABCDE中文剧");
    assert_eq!(mcp_script["returnedBytes"], 14);
    assert_eq!(mcp_script["nextOffset"], 14);

    let cli_detail = cli_domain_value(
        &db,
        &p,
        "comic",
        "episode",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep1".into(),
        ],
        "episode-detail",
        None,
    )
    .unwrap();
    assert_eq!(mcp_detail, cli_detail, "MCP 与 CLI 必须返回同一剧集详情");

    let cli_script = cli_domain_value(
        &db,
        &p,
        "comic",
        "episode",
        vec![
            "script".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep1".into(),
            "--chunk-offset".into(),
            "0".into(),
            "--chunk-bytes".into(),
            "16".into(),
        ],
        "episode-script",
        None,
    )
    .unwrap();
    assert_eq!(mcp_script, cli_script, "MCP 与 CLI 必须返回同一分页");

    let rest = DomainRestFixture::start(&db);
    let (status, body) =
        rest.get(&format!("/api/v1/projects/{project}/comic/episodes/ep1"), &token);
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"], mcp_detail, "REST 与 MCP 必须返回同一剧集详情");

    let (status, body) = rest.get(
        &format!(
            "/api/v1/projects/{project}/comic/episodes/ep1/script?offset=0&limit=16"
        ),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"], mcp_script, "REST 与 MCP 必须返回同一分页");
}

/// 分镜写入在 MCP、CLI、REST 三个入口返回同一 DTO，并推进 revision。
#[test]
fn comic_shot_update_is_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &project, "a");
    let (principal, token) = agent(
        &db,
        "comic-shot-write",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let listed = mcp_ok(
        &ctx,
        "taskdock_comic_list_shots",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(listed["items"][0]["id"], "shot-a");
    assert_eq!(listed["items"][0]["revision"], 0);
    assert!(listed["items"][0].get("assetRefs").is_none());

    let mcp = mcp_ok(
        &ctx,
        "taskdock_comic_update_shot",
        json!({
            "project_id": project,
            "shot_id": "shot-a",
            "description": "MCP 写入镜头",
            "status": "doing",
            "duration_sec": 4.5,
            "expected_revision": 0,
            "requestId": "shot-mcp-1",
        }),
    );
    assert_eq!(mcp["revision"], 1);
    assert_eq!(mcp["shot"]["description"], "MCP 写入镜头");
    assert_eq!(mcp["shot"]["status"], "doing");

    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/comic/shots/shot-a");
    let (status, body) = rest.put(
        &path,
        &token,
        &json!({"description": "REST 写入镜头", "expected_revision": 1}),
        "shot-rest-1",
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["revision"], 2);
    assert_eq!(body["data"]["shot"]["description"], "REST 写入镜头");

    let cli_args = vec![
        "update".into(),
        "--project-id".into(),
        project.clone(),
        "--shot-id".into(),
        "shot-a".into(),
        "--description".into(),
        "CLI 写入镜头".into(),
        "--expected-revision".into(),
        "2".into(),
    ];
    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "shot",
        cli_args.clone(),
        "shot-cli-1",
        Some("comic.shot.update"),
    )
    .unwrap();
    assert_eq!(cli["revision"], 3);
    assert_eq!(cli["shot"]["description"], "CLI 写入镜头");
    let replay = cli_domain_value(
        &db,
        &principal,
        "comic",
        "shot",
        cli_args,
        "shot-cli-1",
        Some("comic.shot.update"),
    )
    .unwrap();
    assert_eq!(replay["revision"], 3, "相同 requestId 必须复用提交结果");
    assert_eq!(replay["shot"]["description"], "CLI 写入镜头");

    // 旧 revision 必须冲突，且不覆盖 CLI 写入。
    let stale = mcp_err(
        &ctx,
        "taskdock_comic_update_shot",
        json!({
            "project_id": project,
            "shot_id": "shot-a",
            "description": "旧客户端覆盖",
            "expected_revision": 1,
            "requestId": "shot-stale-1",
        }),
    );
    assert_eq!(stale["error"], "CONFLICT");
    let listed = mcp_ok(
        &ctx,
        "taskdock_comic_list_shots",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(listed["items"][0]["description"], "CLI 写入镜头");

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]
            ["/api/v1/projects/{id}/comic/shots/{shotId}"]
            ["put"]
            .is_object(),
        "OpenAPI 必须登记 PUT 分镜路由"
    );
}

/// 剧本全文替换在 MCP、CLI、REST 三个入口返回同一摘要，推进 revision，
/// 不回显正文；空字符串可清空，旧 revision 必须冲突。
#[test]
fn comic_episode_script_update_is_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &project, "a");
    let (principal, token) = agent(
        &db,
        "comic-script-write",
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
        "taskdock_comic_get_episode",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(before["revision"], 0);
    assert_eq!(before["scriptBytes"], 0);
    assert_eq!(before["hasScript"], false);

    let mcp_content = "MCP 第一场\n第二场";
    let mcp = mcp_ok(
        &ctx,
        "taskdock_comic_update_episode_script",
        json!({
            "project_id": project,
            "episode_id": "ep-a",
            "content": mcp_content,
            "expected_revision": 0,
            "requestId": "script-mcp-1",
        }),
    );
    assert_eq!(mcp["revision"], 1);
    assert_eq!(mcp["episode"]["scriptBytes"], mcp_content.len() as i64);
    assert_eq!(mcp["episode"]["hasScript"], true);
    assert!(
        mcp["episode"].get("script").is_none(),
        "摘要不得回显剧本正文"
    );

    let rest = DomainRestFixture::start(&db);
    let path = format!("/api/v1/projects/{project}/comic/episodes/ep-a/script");
    let rest_content = "REST 版本";
    let (status, body) = rest.put(
        &path,
        &token,
        &json!({"content": rest_content, "expected_revision": 1}),
        "script-rest-1",
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["revision"], 2);
    assert_eq!(body["data"]["episode"]["scriptBytes"], rest_content.len() as i64);

    let cli_args = vec![
        "update-script".into(),
        "--project-id".into(),
        project.clone(),
        "--episode-id".into(),
        "ep-a".into(),
        "--content".into(),
        "CLI 版本".into(),
        "--expected-revision".into(),
        "2".into(),
    ];
    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "episode",
        cli_args.clone(),
        "script-cli-1",
        Some("comic.episode.script.update"),
    )
    .unwrap();
    assert_eq!(cli["revision"], 3);
    assert_eq!(cli["episode"]["scriptBytes"], "CLI 版本".len() as i64);
    let replay = cli_domain_value(
        &db,
        &principal,
        "comic",
        "episode",
        cli_args,
        "script-cli-1",
        Some("comic.episode.script.update"),
    )
    .unwrap();
    assert_eq!(replay["revision"], 3, "相同 requestId 必须复用提交结果");

    let stale = mcp_err(
        &ctx,
        "taskdock_comic_update_episode_script",
        json!({
            "project_id": project,
            "episode_id": "ep-a",
            "content": "旧客户端覆盖",
            "expected_revision": 1,
            "requestId": "script-stale-1",
        }),
    );
    assert_eq!(stale["error"], "CONFLICT");

    let script = mcp_ok(
        &ctx,
        "taskdock_comic_get_episode_script",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(script["script"], "CLI 版本");
    assert_eq!(script["totalBytes"], "CLI 版本".len() as i64);

    let cleared = cli_domain_value(
        &db,
        &principal,
        "comic",
        "episode",
        vec![
            "update-script".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep-a".into(),
            "--content".into(),
            "".into(),
            "--expected-revision".into(),
            "3".into(),
        ],
        "script-clear-1",
        Some("comic.episode.script.update"),
    )
    .unwrap();
    assert_eq!(cleared["revision"], 4);
    assert_eq!(cleared["episode"]["scriptBytes"], 0);
    assert_eq!(cleared["episode"]["hasScript"], false);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]
            ["/api/v1/projects/{id}/comic/episodes/{episodeId}/script"]
            ["put"]
            .is_object(),
        "OpenAPI 必须登记 PUT 剧本路由"
    );
}


/// 提示词模板列表只返回元信息；版本正文通过独立读取返回，并受 240 KiB 上限。
#[test]
fn comic_prompts_are_readable_across_mcp_cli_rest_and_bounded() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_prompt_templates
               (id, project_id, name, category, description, created_at, updated_at)
             VALUES ('pt-1', ?1, '角色提示词', 'character_reference', '角色设定模板',
                     '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_versions
               (id, template_id, version_no, content, variables_json, content_hash,
                change_note, is_default, created_at)
             VALUES ('pv-1', 'pt-1', 1, '角色：{{name}}\n风格：{{style}}',
                     '[\"name\",\"style\"]', 'hash-1', '首版', 1,
                     '2026-01-02T00:00:00Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_templates
               (id, project_id, name, category, description, created_at, updated_at)
             VALUES ('pt-big', ?1, '超大提示词', 'other', '',
                     '2026-01-01T00:00:00Z', '2026-01-03T00:00:00Z')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_versions
               (id, template_id, version_no, content, variables_json, content_hash,
                change_note, is_default, created_at)
             VALUES ('pv-big', 'pt-big', 1, ?1, '[]', 'hash-big', '', 1,
                     '2026-01-03T00:00:00Z')",
            rusqlite::params!["x".repeat(comic::MAX_AGENT_PROMPT_BYTES + 1)],
        )?;
        Ok(())
    })
    .unwrap();

    let (principal, token) = agent(
        &db,
        "comic-prompt-read",
        "readonly",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let list = mcp_ok(
        &ctx,
        "taskdock_comic_list_prompts",
        json!({"project_id": project}),
    );
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|item| item.get("content").is_none()));
    assert!(items.iter().any(|item| item["id"] == "pt-1"));

    let detail = mcp_ok(
        &ctx,
        "taskdock_comic_get_prompt_version",
        json!({"project_id": project, "prompt_version_id": "pv-1"}),
    );
    assert_eq!(detail["content"], "角色：{{name}}\n风格：{{style}}");
    assert_eq!(detail["variables"], json!(["name", "style"]));
    assert_eq!(detail["templateName"], "角色提示词");

    let oversized = mcp_err(
        &ctx,
        "taskdock_comic_get_prompt_version",
        json!({"project_id": project, "prompt_version_id": "pv-big"}),
    );
    assert_eq!(oversized["error"], "VALIDATION_ERROR");

    let rest = DomainRestFixture::start(&db);
    let (status, body) = rest.get(&format!("/api/v1/projects/{project}/comic/prompts"), &token);
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"].as_array().unwrap().len(), 2);
    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/prompts/pv-1"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["content"], detail["content"]);

    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "prompt",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--prompt-version-id".into(),
            "pv-1".into(),
        ],
        "",
        Some("comic.prompt.get"),
    )
    .unwrap();
    assert_eq!(cli["content"], detail["content"]);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]
            ["/api/v1/projects/{id}/comic/prompts/{promptVersionId}"]
            ["get"]
            .is_object(),
        "OpenAPI 必须登记提示词版本读取路由"
    );
}

/// Skill 快照列表只返回元信息；正文通过独立读取返回，并受 240 KiB 上限。
#[test]
fn comic_skill_snapshots_are_readable_across_mcp_cli_rest_and_bounded() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_skill_snapshots
               (id, project_id, source_skill_id, skill_name, declared_version, content_hash,
                content_snapshot, files_manifest_json, files_manifest_hash,
                snapshot_fingerprint, created_at)
             VALUES ('sk-1', ?1, 'skill-a', '漫剧分镜', '1.0', 'sh-1',
                     '# 分镜规则\n保持角色一致', '[{\"path\":\"SKILL.md\",\"isDir\":false},{\"path\":\"refs\",\"isDir\":true}]',
                     'mh-1', 'fp-1', '2026-01-02T00:00:00Z')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_skill_snapshots
               (id, project_id, source_skill_id, skill_name, declared_version, content_hash,
                content_snapshot, files_manifest_json, files_manifest_hash,
                snapshot_fingerprint, created_at)
             VALUES ('sk-big', ?1, 'skill-big', '超大 Skill', '', 'sh-big',
                     ?2, '[]', 'mh-big', 'fp-big', '2026-01-03T00:00:00Z')",
            rusqlite::params![&project, "x".repeat(comic::MAX_AGENT_SKILL_SNAPSHOT_BYTES + 1)],
        )?;
        Ok(())
    })
    .unwrap();

    let (principal, token) = agent(
        &db,
        "comic-skill-read",
        "readonly",
        &["projects.read"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };

    let list = mcp_ok(
        &ctx,
        "taskdock_comic_list_skill_snapshots",
        json!({"project_id": project}),
    );
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|item| item.get("content").is_none()));
    let first = items.iter().find(|item| item["id"] == "sk-1").unwrap();
    assert_eq!(first["fileCount"], 1);

    let detail = mcp_ok(
        &ctx,
        "taskdock_comic_get_skill_snapshot",
        json!({"project_id": project, "snapshot_id": "sk-1"}),
    );
    assert_eq!(detail["content"], "# 分镜规则\n保持角色一致");
    assert_eq!(detail["contentBytes"], "# 分镜规则\n保持角色一致".len() as i64);
    assert_eq!(detail["snapshotFingerprint"], "fp-1");

    let oversized = mcp_err(
        &ctx,
        "taskdock_comic_get_skill_snapshot",
        json!({"project_id": project, "snapshot_id": "sk-big"}),
    );
    assert_eq!(oversized["error"], "VALIDATION_ERROR");

    let rest = DomainRestFixture::start(&db);
    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/skill-snapshots"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"].as_array().unwrap().len(), 2);
    let (status, body) = rest.get(
        &format!("/api/v1/projects/{project}/comic/skill-snapshots/sk-1"),
        &token,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["data"]["content"], detail["content"]);

    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "skill",
        vec![
            "get".into(),
            "--project-id".into(),
            project.clone(),
            "--snapshot-id".into(),
            "sk-1".into(),
        ],
        "",
        Some("comic.skill.get"),
    )
    .unwrap();
    assert_eq!(cli["content"], detail["content"]);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]
            ["/api/v1/projects/{id}/comic/skill-snapshots/{snapshotId}"]
            ["get"]
            .is_object(),
        "OpenAPI 必须登记 Skill 快照读取路由"
    );
}

/// 外部生成记录创建必须绑定真实提示词版本与项目；列表只返回摘要，不放大正文。
#[test]
fn comic_generation_runs_are_created_and_read_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_shot(&db, &project, "shot1");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_prompt_templates
               (id, project_id, name, category, description, created_at, updated_at)
             VALUES ('tpl-g1', ?1, '生成模板', 'image_generation', '', '2026-01-01', '2026-01-01')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_versions
               (id, template_id, version_no, content, variables_json, content_hash,
                change_note, is_default, created_at)
             VALUES ('pv-g1', 'tpl-g1', 1, '模板正文', '[]', 'hash-g1', '', 1, '2026-01-01')",
            [],
        )?;
        Ok(())
    })
    .unwrap();

    let (principal, token) = agent(
        &db,
        "generation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let base_args = json!({
        "project_id": project,
        "episode_id": "ep1",
        "shot_id": "shot1",
        "prompt_version_id": "pv-g1",
        "rendered_prompt_snapshot": "实际提示词\n保持角色一致",
        "model_provider": "openai",
        "model_name": "gpt-image-1",
        "model_version": "2026-01",
        "seed": "42",
        "external_job_id": "job-g1",
        "note": "P2-6 测试",
        "requestId": "gen-mcp-1",
    });

    let read_only = agent(
        &db,
        "generation-readonly",
        "project_rw",
        &["projects.read"],
        &[&project],
    );
    let read_ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &read_only.1),
        emit: collector(),
    };
    let denied = mcp_err(
        &read_ctx,
        "taskdock_comic_create_generation_run",
        base_args.clone(),
    );
    assert_eq!(denied["error"], "AGENT_ERROR");
    assert!(
        denied["message"]
            .as_str()
            .unwrap_or("")
            .contains("projects.write"),
        "{denied}"
    );

    let created = mcp_ok(
        &ctx,
        "taskdock_comic_create_generation_run",
        base_args.clone(),
    );
    assert!(created.get("renderedPromptSnapshot").is_none());
    assert_eq!(
        created["renderedPromptBytes"],
        "实际提示词\n保持角色一致".len() as i64
    );
    let replay = mcp_ok(&ctx, "taskdock_comic_create_generation_run", base_args);
    assert_eq!(replay["id"], created["id"], "同一 requestId 必须重放同一记录");

    let list = mcp_ok(
        &ctx,
        "taskdock_comic_list_generation_runs",
        json!({"project_id": project, "episode_id": "ep1"}),
    );
    assert_eq!(list["page"]["total"], 1);
    let item = &list["items"][0];
    assert_eq!(item["id"], created["id"]);
    assert!(item.get("renderedPromptSnapshot").is_none());

    let rest = DomainRestFixture::start(&db);
    let (status, body) = rest.post(
        &format!("/api/v1/projects/{project}/comic/generation-runs"),
        &token,
        &json!({
            "episodeId": "ep1",
            "shotId": "shot1",
            "promptVersionId": "pv-g1",
            "renderedPromptSnapshot": "REST 实际提示词",
            "modelProvider": "openai",
            "modelName": "gpt-image-1",
            "modelVersion": "2026-01"
        }),
        "gen-rest-1",
    );
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["data"]["episodeId"], "ep1");
    assert!(body["data"].get("renderedPromptSnapshot").is_none());

    let cli = cli_domain_value(
        &db,
        &principal,
        "comic",
        "generation",
        vec![
            "create".into(),
            "--project-id".into(),
            project.clone(),
            "--episode-id".into(),
            "ep1".into(),
            "--shot-id".into(),
            "shot1".into(),
            "--prompt-version-id".into(),
            "pv-g1".into(),
            "--rendered-prompt".into(),
            "CLI 实际提示词".into(),
            "--model-provider".into(),
            "openai".into(),
            "--model-name".into(),
            "gpt-image-1".into(),
            "--model-version".into(),
            "2026-01".into(),
            "--note".into(),
            "CLI 登记".into(),
        ],
        "gen-cli-1",
        Some("comic.generation.create"),
    )
    .unwrap();
    assert_eq!(cli["note"], "CLI 登记");

    let oversized = "字".repeat(comic::MAX_AGENT_GENERATION_PROMPT_BYTES + 1);
    let input = crate::commands::comic_workspace::ComicGenerationRecordInput {
        project_id: project.clone(),
        episode_id: "ep1".into(),
        shot_id: Some("shot1".into()),
        prompt_version_id: "pv-g1".into(),
        rendered_prompt_snapshot: oversized,
        skill_snapshot_id: None,
        model_provider: "openai".into(),
        model_name: "gpt-image-1".into(),
        model_version: "2026-01".into(),
        parameters_json: None,
        seed: String::new(),
        input_media_ids: None,
        external_job_id: String::new(),
        note: String::new(),
    };
    let err = comic::create_generation_with_guard(
        &db,
        &principal,
        &project,
        input,
        &crate::agent_access::store::NoGuard,
    )
    .unwrap_err();
    assert!(matches!(err, crate::error::AppError::Validation(_)));

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200, "{api}");
    assert!(
        api["data"]["paths"]["/api/v1/projects/{id}/comic/generation-runs"]["post"]
            .is_object(),
        "OpenAPI 必须登记生成记录创建"
    );
}

/// UI 保存分镜必须推进 revision，Agent 才能安全地基于新版本继续写入。
#[test]
fn comic_ui_shot_save_advances_revision_and_agent_writes_on_top() {
    let db = memdb();
    let project = seed_project(&db, "ai_comic", "active", "");
    seed_comic_media(&db, &project, "a");
    crate::commands::comic_workspace::comic_shot_save_impl(
        &db,
        Some("shot-a".into()),
        project.clone(),
        "ep-a".into(),
        None,
        "UI 保存的镜头".into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        None,
        "todo".into(),
        None,
        "".into(),
        None,
    )
    .unwrap();

    let (_principal, token) = agent(
        &db,
        "comic-shot-ui-revision",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = ToolCtx {
        db: db.clone(),
        agent: agent_row(&db, &token),
        emit: collector(),
    };
    let listed = mcp_ok(
        &ctx,
        "taskdock_comic_list_shots",
        json!({"project_id": project, "episode_id": "ep-a"}),
    );
    assert_eq!(listed["items"][0]["revision"], 1, "UI 保存必须推进 revision");
    assert_eq!(listed["items"][0]["description"], "UI 保存的镜头");

    let updated = mcp_ok(
        &ctx,
        "taskdock_comic_update_shot",
        json!({
            "project_id": project,
            "shot_id": "shot-a",
            "description": "Agent 基于 UI 版本继续",
            "expected_revision": 1,
            "requestId": "shot-after-ui-1",
        }),
    );
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["shot"]["description"], "Agent 基于 UI 版本继续");
}

/// 文件导入：指向项目 B 的资源时，注册 Agent 只能拿到统一错误，
/// 且错误里不能出现 B 的项目 ID / 资源 ID，也不能产生业务写入。
#[test]
fn file_import_hides_foreign_project_and_missing_resource_equally() {
    use std::path::Path;

    let db = memdb();
    let project_a = seed_project(&db, "novel", "active", "");
    let project_b = seed_project(&db, "novel", "active", "");
    seed_chapter_without_volume(&db, &project_a, "ch-a", "A 的正文");
    seed_chapter_without_volume(&db, &project_b, "ch-b", "B 的正文");

    let grant = super::ImportGrant {
        authorization_id: "policy-1".into(),
        capabilities: vec![mcp_perm::Capability::ProjectsWrite],
        project_id: project_a.clone(),
        agent_row_id: None,
        approved_by: "test".into(),
    };
    let doc = |chapter: &str, declared: &str| {
        let raw = json!({
            "schema": "taskdock.import/1",
            "kind": "novel.chapter.content.update",
            "base_revision": 0,
            "project_id": declared,
            "payload": { "chapter_id": chapter, "content": "越权覆盖" },
        })
        .to_string();
        super::sync::parse_external_document(&raw, Path::new("import.json")).unwrap()
    };
    let kind = "novel.chapter.content.update";
    let foreign = super::sync::effective_import_project(
        &db,
        Some(&grant),
        kind,
        &doc("ch-b", &project_a),
    )
    .unwrap_err();
    let missing = super::sync::effective_import_project(
        &db,
        Some(&grant),
        kind,
        &doc("ch-missing", &project_a),
    )
    .unwrap_err();
    let foreign_declared = super::sync::effective_import_project(
        &db,
        Some(&grant),
        kind,
        &doc("ch-b", &project_b),
    )
    .unwrap_err();

    assert_resource_unavailable(&foreign, &project_b);
    assert_eq!(
        foreign.user_message(),
        missing.user_message(),
        "不存在与跨项目必须同一文案"
    );
    assert_eq!(foreign.user_message(), foreign_declared.user_message());
    assert!(!foreign_declared.user_message().contains(&project_b));
    assert_eq!(chapter_content(&db, "ch-b"), "B 的正文", "导入不得产生写入");
}
// ── 开发事项：三入口一致性与并发/权限/校验 ─────────────────────────

fn cli_principal(base: &Principal) -> Principal {
    let mut principal = base.clone();
    principal.source = Source::Cli;
    principal
}

fn rest_principal(base: &Principal) -> Principal {
    let mut principal = base.clone();
    principal.source = Source::Rest;
    principal
}

fn cli_call(
    db: &Db,
    principal: &Principal,
    action: &str,
    project: &str,
    extra: &[&str],
    request_id: &str,
) -> crate::error::AppResult<Value> {
    let mut args = vec![
        action.to_string(),
        "--project-id".to_string(),
        project.to_string(),
    ];
    args.extend(extra.iter().map(|value| value.to_string()));
    domain_cli::execute(
        db,
        principal,
        "development",
        "item",
        &mut args,
        request_id,
        None,
        None,
        &NoGuard,
    )
    .map(|(value, _)| value)
}

fn cli_save_item(
    db: &Db,
    principal: &Principal,
    project: &str,
    payload: Value,
    request_id: &str,
) -> crate::error::AppResult<Value> {
    cli_call(
        db,
        principal,
        "save",
        project,
        &["--payload", &payload.to_string()],
        request_id,
    )
}

fn cli_get_item(
    db: &Db,
    principal: &Principal,
    project: &str,
    item_id: &str,
) -> crate::error::AppResult<Value> {
    cli_call(
        db,
        principal,
        "get",
        project,
        &["--item-id", item_id],
        "",
    )
}

fn rest_call(
    db: &Db,
    principal: &Principal,
    method: &str,
    rest: &[&str],
    query: HashMap<String, String>,
) -> (Value, Option<crate::agent_access::Page>) {
    domain_rest::handle(
        db,
        principal,
        method,
        rest,
        &query,
        b"",
        &NoGuard,
    )
    .expect("领域路由必须命中")
    .unwrap()
}

fn development_ctx(db: &Arc<Db>, token: &str) -> ToolCtx {
    ToolCtx {
        db: db.clone(),
        agent: agent_row(db, token),
        emit: collector(),
    }
}

fn item_in_list(db: &Db, project: &str, id: &str) -> crate::commands::project_workspace::WorkspaceItem {
    workspace_item_list_impl(db, project)
        .unwrap()
        .into_iter()
        .find(|item| item.id == id)
        .expect("事项必须存在")
}

#[test]
fn development_item_shared_read_chain_is_consistent_across_mcp_cli_rest() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, token) = agent(
        &db,
        "item-cross",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let ctx = development_ctx(&db, &token);

    let created = mcp_ok(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-create-1",
            "input": {
                "title": "跨入口事项",
                "stage": "验收",
                "status": "doing",
                "sort_order": 7,
                "metadata_json": "{\"source\":\"mcp\"}"
            }
        }),
    );
    assert_eq!(created["item"]["title"], "跨入口事项");
    assert_eq!(created["item"]["stage"], "验收");
    assert_eq!(created["item"]["status"], "doing");
    assert_eq!(created["item"]["sortOrder"], 7);
    assert_eq!(created["revision"], 1);
    let item_id = created["item"]["id"].as_str().unwrap().to_string();

    let cli = cli_principal(&principal);
    let cli_read = cli_get_item(&db, &cli, &project, &item_id).unwrap();
    assert_eq!(cli_read["id"], item_id);
    assert_eq!(cli_read["title"], "跨入口事项");
    assert_eq!(cli_read["revision"], 1);

    let rest = rest_principal(&principal);
    let rest_read = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items", &item_id],
        HashMap::new(),
    )
    .0;
    assert_eq!(rest_read["id"], item_id);
    assert_eq!(rest_read["revision"], 1);

    let (list, page) = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items"],
        HashMap::new(),
    );
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], item_id);

    let mut doing = HashMap::new();
    doing.insert("status".to_string(), "doing".to_string());
    let (filtered, page) = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items"],
        doing,
    );
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(filtered[0]["id"], item_id);

    let ops = operations_of(&db, "taskdock_development_save_item");
    assert_eq!(ops.len(), 1);
    assert_eq!(ops[0].0, "development.item");
    assert_eq!(ops[0].1, item_id);
    assert_eq!(ops[0].2, project);
    assert_eq!(ops[0].3, "committed");
}

#[test]
fn development_item_cross_entry_update_and_revision_conflict() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, token) = agent(
        &db,
        "item-update",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let cli = cli_principal(&principal);
    let rest = rest_principal(&principal);

    let created = cli_save_item(
        &db,
        &cli,
        &project,
        json!({
            "title": "CLI 创建",
            "stage": "待办",
            "status": "todo",
            "sort_order": 1,
            "metadata_json": "{\"createdBy\":\"cli\"}"
        }),
        "cli-item-create-1",
    )
    .unwrap();
    let item_id = created["item"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["revision"], 1);

    let ctx = development_ctx(&db, &token);
    let updated = mcp_ok(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-update-1",
            "input": {
                "id": item_id,
                "title": "MCP 更新",
                "expected_revision": 1
            }
        }),
    );
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["item"]["title"], "MCP 更新");
    assert_eq!(updated["item"]["stage"], "待办", "未传字段必须保持原值");
    assert_eq!(
        updated["item"]["metadataJson"],
        "{\"createdBy\":\"cli\"}",
        "未传 metadata 不能被重置"
    );

    let rest_read = rest_call(
        &db,
        &rest,
        "GET",
        &["projects", &project, "development", "items", &item_id],
        HashMap::new(),
    )
    .0;
    assert_eq!(rest_read["title"], "MCP 更新");
    assert_eq!(rest_read["revision"], 2);

    let ui = workspace_item_save_checked_impl(
        &db,
        Some(item_id.clone()),
        project.clone(),
        None,
        "桌面端更新".to_string(),
        Some("进行中".to_string()),
        Some("doing".to_string()),
        Some(2),
        Some("{\"createdBy\":\"ui\"}".to_string()),
        Some(2),
    )
    .unwrap();
    assert_eq!(ui.revision, 3);
    assert_eq!(ui.title, "桌面端更新");

    let stale = mcp_err(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-stale-1",
            "input": {
                "id": item_id,
                "title": "旧版本覆盖",
                "expected_revision": 2
            }
        }),
    );
    assert!(
        stale["message"].as_str().unwrap().contains("版本冲突"),
        "{stale}"
    );
    let after_conflict = item_in_list(&db, &project, &item_id);
    assert_eq!(after_conflict.title, "桌面端更新", "冲突不能写入");
    assert_eq!(after_conflict.revision, 3);

    let fresh = mcp_ok(
        &ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "mcp-item-update-2",
            "input": {
                "id": item_id,
                "status": "done",
                "expected_revision": 3
            }
        }),
    );
    assert_eq!(fresh["revision"], 4);
    assert_eq!(fresh["item"]["status"], "done");
    assert_eq!(fresh["item"]["title"], "桌面端更新", "未传 title 必须保持");
}

#[test]
fn development_item_request_id_is_idempotent() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, _) = agent(
        &db,
        "item-idem",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let cli = cli_principal(&principal);
    let payload = json!({
        "title": "只创建一次",
        "status": "todo",
        "metadata_json": "{}"
    });

    let first = cli_save_item(&db, &cli, &project, payload.clone(), "cli-item-idem-1").unwrap();
    let second = cli_save_item(&db, &cli, &project, payload, "cli-item-idem-1").unwrap();
    assert_eq!(first["item"]["id"], second["item"]["id"]);
    let count: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1",
                [&project],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 1, "相同 requestId 只能产生一次业务写入");
    // NoGuard 不落 Operation；此处只验证幂等缓存避免重复业务写入。
}

#[test]
fn development_item_authorization_and_project_isolation() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let other = seed_project(&db, "development", "active", "");

    let (_no_grant, no_grant_token) = agent(
        &db,
        "item-no-grant",
        "project_rw",
        &["projects.read", "projects.write"],
        &[],
    );
    let no_grant_ctx = development_ctx(&db, &no_grant_token);
    let denied = mcp_err(
        &no_grant_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "no-grant-item-1",
            "input": {"title": "无授权", "status": "todo"}
        }),
    );
    assert!(
        denied["message"].as_str().unwrap().contains("授权"),
        "{denied}"
    );

    let (_readonly, readonly_token) = agent(
        &db,
        "item-readonly",
        "readonly",
        &["projects.read"],
        &[&project],
    );
    let readonly_ctx = development_ctx(&db, &readonly_token);
    let denied = mcp_err(
        &readonly_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": project,
            "requestId": "readonly-item-1",
            "input": {"title": "只读 Agent", "status": "todo"}
        }),
    );
    assert!(
        denied["message"].as_str().unwrap().contains("不允许写"),
        "{denied}"
    );

    let general = seed_project(&db, "general", "active", "");
    let (_general_agent, general_token) = agent(
        &db,
        "item-wrong-kind",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&general],
    );
    let general_ctx = development_ctx(&db, &general_token);
    let wrong_kind = mcp_err(
        &general_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": general,
            "requestId": "wrong-kind-item-1",
            "input": {"title": "错误领域", "status": "todo"}
        }),
    );
    assert!(
        wrong_kind["message"].as_str().unwrap().contains("项目类型不匹配"),
        "{wrong_kind}"
    );

    let archived = seed_project(&db, "development", "archived", "");
    let (_archived_agent, archived_token) = agent(
        &db,
        "item-archived",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&archived],
    );
    let archived_ctx = development_ctx(&db, &archived_token);
    let archived_err = mcp_err(
        &archived_ctx,
        "taskdock_development_save_item",
        json!({
            "project_id": archived,
            "requestId": "archived-item-1",
            "input": {"title": "归档项目", "status": "todo"}
        }),
    );
    assert!(
        archived_err["message"].as_str().unwrap().contains("已归档"),
        "{archived_err}"
    );

    let (both, _both_token) = agent(
        &db,
        "item-both-projects",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project, &other],
    );
    let cross_item = workspace_item_save_checked_impl(
        &db,
        None,
        project.clone(),
        None,
        "A 项目事项".to_string(),
        None,
        Some("todo".to_string()),
        None,
        None,
        None,
    )
    .unwrap();
    let both_cli = cli_principal(&both);
    let cross_err = cli_save_item(
        &db,
        &both_cli,
        &other,
        json!({
            "id": cross_item.id,
            "title": "跨项目修改",
            "expected_revision": cross_item.revision
        }),
        "cross-project-item-1",
    )
    .unwrap_err();
    assert_eq!(cross_err.user_message(), "资源不可访问");

    let parent = workspace_item_save_checked_impl(
        &db,
        None,
        project,
        None,
        "A 项目父级".to_string(),
        None,
        Some("todo".to_string()),
        None,
        None,
        None,
    )
    .unwrap();
    let parent_err = cli_save_item(
        &db,
        &both_cli,
        &other,
        json!({
            "title": "跨项目子级",
            "parent_id": parent.id,
            "status": "todo"
        }),
        "cross-project-parent-1",
    )
    .unwrap_err();
    assert!(
        parent_err.user_message().contains("父级事项不属于当前项目"),
        "{parent_err}"
    );
}

#[test]
fn development_item_validates_fields_and_parent_cycles() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, _) = agent(
        &db,
        "item-validation",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let cli = cli_principal(&principal);

    let empty = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "   ", "status": "todo"}),
        "valid-empty-title",
    )
    .unwrap_err();
    assert!(empty.user_message().contains("事项标题不能为空"), "{empty}");

    let long_title = "长".repeat(241);
    let long = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": long_title, "status": "todo"}),
        "valid-long-title",
    )
    .unwrap_err();
    assert!(long.user_message().contains("超过 240 字符"), "{long}");

    let bad_status = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "坏状态", "status": "unknown"}),
        "valid-bad-status",
    )
    .unwrap_err();
    assert!(
        bad_status.user_message().contains("事项状态"),
        "{bad_status}"
    );

    let long_stage = "阶".repeat(65);
    let stage_err = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "长阶段", "stage": long_stage, "status": "todo"}),
        "valid-long-stage",
    )
    .unwrap_err();
    assert!(stage_err.user_message().contains("阶段超过 64 字符"), "{stage_err}");

    let bad_json = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "坏 JSON", "metadata_json": "{", "status": "todo"}),
        "valid-bad-json",
    )
    .unwrap_err();
    assert!(bad_json.user_message().contains("合法 JSON"), "{bad_json}");

    let huge_metadata = json!({"x": "a".repeat(70 * 1024)}).to_string();
    let huge = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "大元数据", "metadata_json": huge_metadata, "status": "todo"}),
        "valid-huge-metadata",
    )
    .unwrap_err();
    assert!(huge.user_message().contains("超过大小上限"), "{huge}");

    let missing_parent = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "无父级", "parent_id": "missing-parent", "status": "todo"}),
        "valid-missing-parent",
    )
    .unwrap_err();
    assert!(missing_parent.user_message().contains("父级事项不存在"), "{missing_parent}");

    let a = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "A", "status": "todo"}),
        "valid-cycle-a",
    )
    .unwrap();
    let b = cli_save_item(
        &db,
        &cli,
        &project,
        json!({"title": "B", "parent_id": a["item"]["id"], "status": "todo"}),
        "valid-cycle-b",
    )
    .unwrap();
    let cycle = cli_save_item(
        &db,
        &cli,
        &project,
        json!({
            "id": a["item"]["id"],
            "parent_id": b["item"]["id"],
            "expected_revision": a["revision"]
        }),
        "valid-cycle-update",
    )
    .unwrap_err();
    assert!(cycle.user_message().contains("事项层级不能形成循环"), "{cycle}");

    let missing = cli_save_item(
        &db,
        &cli,
        &project,
        json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "title": "不存在",
            "expected_revision": 0
        }),
        "valid-missing-item",
    )
    .unwrap_err();
    assert_eq!(missing.user_message(), "资源不可访问");
}

#[test]
fn other_workspace_kinds_still_share_item_core() {
    let db = memdb();
    for kind in ["general", "novel", "ai_comic", "game"] {
        let project = seed_project(&db, kind, "active", "");
        let created = workspace_item_save_checked_impl(
            &db,
            None,
            project.clone(),
            None,
            format!("{kind} 事项"),
            Some("阶段".to_string()),
            Some("doing".to_string()),
            Some(0),
            Some("{\"kind\":\"shared\"}".to_string()),
            None,
        )
        .unwrap();
        assert_eq!(created.revision, 1);
        let listed = workspace_item_list_impl(&db, &project).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title, format!("{kind} 事项"));
        assert_eq!(listed[0].revision, 1);
    }
}




#[test]
fn development_items_route_through_real_rest_with_idempotency_and_openapi() {
    let db = memdb();
    let project = seed_project(&db, "development", "active", "");
    let (principal, token) = agent(
        &db,
        "item-http",
        "project_rw",
        &["projects.read", "projects.write"],
        &[&project],
    );
    let rest = DomainRestFixture::start(&db);
    let base = format!("/api/v1/projects/{project}/development/items");

    let create = json!({
        "title": "HTTP 创建",
        "stage": "联调",
        "status": "todo",
        "sort_order": 3
    });
    let (status, created) = rest.post(&base, &token, &create, "http-item-create");
    assert_eq!(status, 201, "{created}");
    let item_id = created["data"]["item"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["data"]["revision"], 1);
    assert_eq!(created["data"]["item"]["title"], "HTTP 创建");

    assert_eq!(rest.get(&base, &token).0, 200);
    let list = rest.get(&base, &token).1;
    assert_eq!(list["data"][0]["id"], item_id);
    let detail = rest.get(&format!("{base}/{item_id}"), &token).1;
    assert_eq!(detail["data"]["revision"], 1);

    let update = json!({
        "id": item_id,
        "title": "HTTP 更新",
        "status": "doing",
        "expected_revision": 1
    });
    let url = format!("{base}/{item_id}");
    let (status, updated) = rest.put(&url, &token, &update, "http-item-update");
    assert_eq!(status, 200, "{updated}");
    assert_eq!(updated["data"]["revision"], 2);
    assert_eq!(updated["data"]["item"]["title"], "HTTP 更新");

    let (status, replayed) = rest.post(&base, &token, &create, "http-item-create");
    assert_eq!(status, 201, "{replayed}");
    assert_eq!(replayed["meta"]["replayed"], true);
    assert_eq!(replayed["data"]["item"]["id"], item_id);
    let ops = operations_of(&db, "development.item.save");
    assert_eq!(ops.len(), 2, "创建与更新各一条权威 Operation");
    assert_eq!(ops[0].1, item_id);
    assert_eq!(ops[1].1, item_id);

    let stale = json!({
        "id": item_id,
        "title": "旧版本",
        "expected_revision": 1
    });
    assert_eq!(rest.put(&url, &token, &stale, "http-item-stale").0, 409);
    let (_, second) = rest.post(
        &base,
        &token,
        &json!({"title": "第二个事项", "status": "todo"}),
        "http-item-create-2",
    );
    let second_id = second["data"]["item"]["id"].as_str().unwrap();
    let mismatch = json!({
        "id": second_id,
        "title": "路径不一致",
        "expected_revision": 1
    });
    assert_eq!(rest.put(&url, &token, &mismatch, "http-item-mismatch").0, 400);

    let (status, api) = rest.get("/api/v1/openapi.json", &token);
    assert_eq!(status, 200);
    let route = &api["data"]["paths"]["/api/v1/projects/{id}/development/items"];
    assert!(route["get"].is_object() && route["post"].is_object());
    let create_schema = &route["post"]["requestBody"]["content"]["application/json"]["schema"];
    assert_eq!(create_schema["required"], json!(["title"]));
    assert_eq!(create_schema["properties"]["title"]["maxLength"], 240);
    assert_eq!(
        create_schema["properties"]["status"]["enum"],
        json!(["todo", "doing", "blocked", "done", "archived"])
    );
    let item_route = &api["data"]["paths"]["/api/v1/projects/{id}/development/items/{itemId}"];
    assert!(item_route["get"].is_object() && item_route["put"].is_object());
    let update_schema = &item_route["put"]["requestBody"]["content"]["application/json"]["schema"];
    assert_eq!(update_schema["required"], json!(["id", "expected_revision"]));
    assert_eq!(update_schema["additionalProperties"], false);

    mcp_auth::revoke_project(&db, principal.agent_row_id.as_deref().unwrap(), &project).unwrap();
    assert_eq!(rest.get(&base, &token).0, 403);
    assert_eq!(
        rest.post(&base, &token, &create, "http-item-create").0,
        403,
        "重放必须按当前授权重新校验"
    );
}
