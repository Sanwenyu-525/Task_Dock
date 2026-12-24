//! 注册 Agent 经 CLI 分发创建卷章、移动章节、幂等及 UI 冲突。
use super::*;
use crate::agent_access::domains::novel;
use crate::commands::project_workspace as business;

#[test]
fn structure_completion_failure_rolls_back_business_revision_and_operation() {
    struct FailCompletion;
    impl store::WriteGuard for FailCompletion {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Err(AppError::Conflict("测试事务收尾失败".into()))
        }
    }
    let (db, p) = fixture("structure-rollback");
    for resource in ["volume", "chapter"] {
        let result = execute_with_request(
            &db,
            &p,
            &Cli {
                json: true,
                limit: 50,
                offset: 0,
                fields: vec![],
            },
            vec![
                "novel".into(),
                resource.into(),
                "save".into(),
                "--project-id".into(),
                "cli-novel".into(),
                "--payload".into(),
                json!({"title":"必须回滚"}).to_string(),
            ],
            &format!("rollback-{resource}"),
            &FailCompletion,
        );
        assert!(result.is_err());
    }
    db.with_read(|conn| {
        for table in [
            "novel_volumes",
            "novel_chapters",
            "agent_resource_revisions",
        ] {
            let count: i64 =
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            assert_eq!(count, 0, "{table} 必须与业务事务一同回滚");
        }
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM agent_operations WHERE status='committed'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(count, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn volume_cli_paging_replay_ui_revision_and_scope() {
    let (db, p) = fixture("volume");
    let input = json!({"title":"第一卷","sortOrder":3});
    let first = save(&db, &p, "volume", input.clone(), "volume-create")
        .unwrap()
        .data;
    assert_eq!(
        save(&db, &p, "volume", input, "volume-create")
            .unwrap()
            .data,
        first
    );
    let id = first["id"].as_str().unwrap();
    let rev = first["revision"].as_i64().unwrap();
    save(
        &db,
        &p,
        "volume",
        json!({"title":"第二卷","sortOrder":1}),
        "volume-two",
    )
    .unwrap();
    let (rows, page) = novel::list_volumes(&db, &p, "cli-novel", Some(1), Some(1)).unwrap();
    assert_eq!(page.total, 2);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], id);
    business::novel_volume_save_impl(
        &db,
        Some(id.into()),
        "cli-novel".into(),
        "UI 卷名".into(),
        None,
    )
    .unwrap();
    assert_eq!(
        novel::get_volume(&db, &p, "cli-novel", id).unwrap()["revision"],
        rev + 1
    );
    assert!(save(
        &db,
        &p,
        "volume",
        json!({"id":id,"title":"过期","expectedRevision":rev}),
        "stale-volume"
    )
    .is_err());
    assert!(novel::get_volume(&db, &p, "cli-novel", "missing").is_err());
}

#[test]
fn chapter_cli_partial_update_detach_preserves_content_and_detects_ui_edit() {
    let (db, p) = fixture("chapter");
    let volume = save(
        &db,
        &p,
        "volume",
        json!({"title":"第一卷"}),
        "create-volume",
    )
    .unwrap()
    .data;
    let volume = volume["id"].as_str().unwrap();
    let input = json!({"title":"第一章","volumeId":volume});
    let chapter = save(&db, &p, "chapter", input.clone(), "create-chapter")
        .unwrap()
        .data;
    assert_eq!(
        save(&db, &p, "chapter", input, "create-chapter")
            .unwrap()
            .data,
        chapter
    );
    let id = chapter["id"].as_str().unwrap();
    let initial = chapter["revision"].as_i64().unwrap();
    business::novel_chapter_save_content_impl(&db, id, "正文必须保留".into()).unwrap();
    assert!(save(
        &db,
        &p,
        "chapter",
        json!({"id":id,"title":"过期","expectedRevision":initial}),
        "stale-chapter"
    )
    .is_err());
    let rev = novel::get_chapter(&db, &p, "cli-novel", id)
        .unwrap()
        .revision;
    let updated = save(
        &db,
        &p,
        "chapter",
        json!({"id":id,"title":"新章名","expectedRevision":rev}),
        "rename-chapter",
    )
    .unwrap()
    .data;
    assert_eq!(updated["volumeId"], volume, "缺省 volumeId 保留所属卷");
    let content = novel::read_chapter_content(&db, &p, "cli-novel", id).unwrap();
    assert_eq!(content.content, "正文必须保留");
    let detached = save(
        &db,
        &p,
        "chapter",
        json!({"id":id,"volumeId":null,"expectedRevision":content.revision}),
        "detach-chapter",
    )
    .unwrap()
    .data;
    assert!(detached["volumeId"].is_null());
    assert_eq!(detached["title"], "新章名");
    assert_eq!(detached["revision"], content.revision + 1);
    assert!(novel::update_chapter_content_with_request(
        &db,
        &p,
        "cli-novel",
        id,
        "过期正文".into(),
        content.revision,
        "stale-content",
        &store::NoGuard
    )
    .is_err());
}

#[test]
fn chapter_cli_rejects_foreign_volume_and_archived_project_without_partial_writes() {
    let (db, p) = fixture("structure-denied");
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES ('foreign','他人小说','novel','active','','')", [])?;
        Ok(())
    }).unwrap();
    let foreign =
        business::novel_volume_save_impl(&db, None, "foreign".into(), "不授权卷".into(), None)
            .unwrap();
    assert!(matches!(
        save(
            &db,
            &p,
            "chapter",
            json!({"title":"非法章节","volumeId":foreign.id}),
            "foreign-volume"
        ),
        Err(AppError::Forbidden(_))
    ));
    assert!(novel::get_volume(&db, &p, "cli-novel", &foreign.id).is_err());
    assert!(novel::list_chapters(&db, &p, "cli-novel", None, None)
        .unwrap()
        .0
        .is_empty());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    for resource in ["volume", "chapter"] {
        assert!(save(
            &db,
            &p,
            resource,
            json!({"title":"禁写"}),
            &format!("archive-{resource}")
        )
        .is_err());
    }
}

#[test]
fn chapter_cli_default_page_reads_full_200_chapter_catalog() {
    let (db, p) = fixture("chapter-default-page");
    for i in 0..120 {
        business::novel_chapter_save_impl(
            &db,
            None,
            "cli-novel".into(),
            None,
            format!("第{}章", i + 1),
            Some(i),
        )
        .unwrap();
    }
    let args = || {
        vec![
            "novel".into(),
            "chapter".into(),
            "list".into(),
            "--project-id".into(),
            "cli-novel".into(),
        ]
    };
    let outcome = execute_with_request(
        &db,
        &p,
        &Cli {
            json: true,
            limit: 0,
            offset: 0,
            fields: vec![],
        },
        args(),
        "chapter-default-page",
        &store::NoGuard,
    )
    .unwrap();
    assert_eq!(outcome.data.as_array().unwrap().len(), 120);
    let page = outcome.page.unwrap();
    assert_eq!(
        (page.limit, page.total, page.has_more, page.next_offset),
        (200, 120, false, None)
    );

    let outcome = execute_with_request(
        &db,
        &p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        args(),
        "chapter-explicit-page",
        &store::NoGuard,
    )
    .unwrap();
    assert_eq!(outcome.data.as_array().unwrap().len(), 50);
    let page = outcome.page.unwrap();
    assert_eq!(
        (page.limit, page.total, page.has_more, page.next_offset),
        (50, 120, true, Some(50))
    );
}
