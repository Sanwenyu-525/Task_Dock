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

    // A writer's long novel can exceed the default 200-item directory. The
    // first page must explicitly disclose the remaining portion and the next
    // requested offset must neither repeat nor omit chapters.
    for i in 120..205 {
        business::novel_chapter_save_impl(
            &db, None, "cli-novel".into(), None, format!("第{}章", i + 1), Some(i),
        ).unwrap();
    }
    let page_at = |offset| execute_with_request(
        &db, &p, &Cli { json: true, limit: 0, offset, fields: vec![] },
        args(), "chapter-long-directory", &store::NoGuard,
    ).unwrap();
    let first = page_at(0);
    let first_page = first.page.unwrap();
    assert_eq!((first_page.limit, first_page.total, first_page.has_more, first_page.next_offset), (200, 205, true, Some(200)));
    let second = page_at(first_page.next_offset.unwrap());
    let second_page = second.page.unwrap();
    assert_eq!((second_page.offset, second_page.total, second_page.has_more, second_page.next_offset), (200, 205, false, None));
    let rows: Vec<_> = first.data.as_array().unwrap().iter().chain(second.data.as_array().unwrap()).collect();
    assert_eq!(rows.len(), 205);
    assert_eq!(rows.iter().map(|row| row["id"].as_str().unwrap()).collect::<std::collections::HashSet<_>>().len(), 205);
    for (index, row) in rows.iter().enumerate() {
        assert_eq!(row["title"], format!("第{}章", index + 1));
        assert!(row.get("content").is_none());
    }
}

#[test]
fn chapter_cli_current_catalog_and_history_are_distinct_after_real_merge() {
    use business::chapter_merge as merge;

    let (db, p) = fixture("chapter-current-merge-history");
    let chapter = |title: &str, order: i64, content: &str, project: &str| {
        let row = business::novel_chapter_save_impl(
            &db, None, project.into(), None, title.into(), Some(order),
        ).unwrap();
        business::novel_chapter_save_content_impl(&db, &row.id, content.into()).unwrap();
        row.id
    };
    let target = chapter("保留章", 0, "前章正文", "cli-novel");
    let source = chapter("来源章", 1, "后章原稿", "cli-novel");
    let read = |sub: &str, action: &str, flag: &str, id: &str| {
        execute_with_request(
            &db, &p,
            &Cli { json: true, limit: 50, offset: 0, fields: vec![] },
            vec!["novel".into(), sub.into(), action.into(), "--project-id".into(),
                 "cli-novel".into(), flag.into(), id.into()],
            "current-history-read", &store::NoGuard,
        ).map(|out| out.data)
    };
    let source_before = read("chapter", "content", "--chapter-id", &source).unwrap();
    assert_eq!(source_before["content"], "后章原稿");
    let input = merge::NovelChapterMergeInput {
        target_chapter_id: target.clone(), source_chapter_id: source.clone(),
    };
    let preview = merge::novel_chapter_merge_preview_impl(&db, "cli-novel", input.clone()).unwrap();
    merge::novel_chapter_merge_apply_impl(&db, "cli-novel", input, &preview.preview_hash).unwrap();
    let (items, page) = novel::list_chapters(&db, &p, "cli-novel", Some(1), Some(0)).unwrap();
    assert_eq!(page.total, 1);
    assert!(!page.has_more);
    assert_eq!(items[0].chapter.id, target);
    let recent = novel::recent_chapters(&db, &p, "cli-novel", Some(10)).unwrap();
    assert_eq!(recent["chapters"].as_array().unwrap().len(), 1);
    assert_eq!(recent["chapters"][0]["id"], target);
    let meta = read("chapter", "get", "--chapter-id", &target).unwrap();
    let body = read("chapter", "content", "--chapter-id", &target).unwrap();
    assert_eq!(body["chapterId"], target);
    assert_eq!(body["content"], "前章正文\n\n后章原稿");
    assert_eq!(body["revision"], meta["revision"]);
    assert_eq!(body["contentSha256"], meta["contentSha256"]);
    // Genuine author archive remains readable; a current-context lookup of the
    // retired source must not silently return its old text as a live chapter.
    let history = read("revision", "list", "--chapter-id", &source).unwrap();
    assert_eq!(history["chapter"]["id"], source);
    let revision_id = history["revisions"][0]["id"].as_str().unwrap();
    let revision = read("revision", "get", "--revision-id", revision_id).unwrap();
    assert_eq!(revision["content"], source_before["content"]);
    assert_eq!(revision["revision"]["chapterId"], source);
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                      VALUES('foreign-current','其他作品','novel','active','t','t')", [])?;
        Ok(())
    }).unwrap();
    let foreign = chapter("其他章", 0, "其他正文", "foreign-current");
    for action in ["get", "content"] {
        let retired = read("chapter", action, "--chapter-id", &source).unwrap_err();
        assert!(matches!(&retired, AppError::Conflict(message) if message.contains("不是现行章节") && message.contains("revision list/get")));
        let inaccessible = read("chapter", action, "--chapter-id", &foreign).unwrap_err();
        let missing = read("chapter", action, "--chapter-id", "not-a-chapter").unwrap_err();
        assert!(matches!(&inaccessible, AppError::Forbidden(_)));
        assert_eq!(inaccessible.to_string(), missing.to_string());
    }
    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'", [])?;
        Ok(())
    }).unwrap();
    assert_eq!(read("chapter", "content", "--chapter-id", &target).unwrap(), body);
    assert_eq!(read("revision", "get", "--revision-id", revision_id).unwrap(), revision);
    assert!(matches!(read("chapter", "get", "--chapter-id", &source), Err(AppError::Conflict(_))));
}

#[test]
fn chapter_content_cli_validates_complete_input_before_any_business_write() {
    let (db, p) = fixture("chapter-content-arguments");
    let chapter = save(&db, &p, "chapter", json!({"title":"章节"}), "content-args-chapter").unwrap().data;
    let id = chapter["id"].as_str().unwrap();
    business::novel_chapter_save_content_impl(&db, id, "原始正文".into()).unwrap();
    let before = novel::read_chapter_content(&db, &p, "cli-novel", id).unwrap();
    let readback = || {
        let content = novel::read_chapter_content(&db, &p, "cli-novel", id).unwrap();
        let counts: (i64, i64, i64) = db.with_read(|conn| {
            Ok((
                conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.chapter.content.update'", [], |r|r.get(0))?,
                conn.query_row("SELECT COUNT(*) FROM agent_request_cache", [], |r|r.get(0))?,
                conn.query_row("SELECT COUNT(*) FROM novel_writing_activity_events", [], |r|r.get(0))?,
            ))
        }).unwrap();
        (json!(content), counts)
    };
    let initial = readback();
    let base = |revision: i64| vec![
        "novel".into(), "chapter".into(), "update-content".into(),
        "--project-id".into(), "cli-novel".into(), "--chapter-id".into(), id.into(),
        "--expected-revision".into(), revision.to_string(),
    ];
    let run = |args: Vec<String>, request: &str| execute_with_request(
        &db, &p, &Cli { json: true, limit: 50, offset: 0, fields: vec![] },
        args, request, &store::NoGuard,
    ).map(|out| out.data);
    let dir = std::env::temp_dir().join(format!("taskdock-content-args-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let valid = dir.join("正文.txt");
    let large = dir.join("oversize.txt");
    let invalid = dir.join("invalid.txt");
    let empty = dir.join("empty.txt");
    let exact = "首行\r\n\t下一行🌊  \n";
    std::fs::write(&valid, exact).unwrap();
    std::fs::write(&large, vec![b'a'; 256*1024+1]).unwrap();
    std::fs::write(&invalid, [0xff, 0xfe]).unwrap();
    std::fs::write(&empty, b"").unwrap();
    let path = |p: &std::path::Path| p.to_str().unwrap().to_string();
    let cases: Vec<Vec<String>> = vec![
        vec!["--file".into(), path(&valid), "--content".into(), "两种正文来源".into()],
        vec!["--content".into(), "不应写入".into(), "--unknown".into(), "value".into()],
        vec!["--content".into(), "不应写入".into(), "额外位置参数".into()],
        vec!["--content".into(), "不应写入".into(), "--project".into(), "cli-novel".into()],
        vec!["--content".into(), "不应写入".into(), format!("--chapter-id={id}")],
        vec!["--content".into(), "不应写入".into(), format!("--expected-revision={}",before.revision)],
        vec!["--content".into(), "不应写入".into(), "--content=重复".into()],
        vec!["--file".into(), path(&valid), format!("--file={}",path(&valid))],
        vec!["--content".into()],
        vec!["--content".into(), "--unknown".into()],
        vec!["--content".into(), "--file".into()],
        vec!["--file".into()],
        vec!["--file=".into()],
        vec!["--file".into(), path(&large)],
        vec!["--file".into(), path(&invalid)],
        vec!["--file".into(), path(&dir)],
        vec!["--content".into(), "a".repeat(256*1024+1)],
        vec![],
    ];
    for (index, invalid_args) in cases.into_iter().enumerate() {
        let mut args = base(before.revision);
        args.extend(invalid_args);
        assert!(run(args, &format!("invalid-content-{index}")).is_err(), "case {index}");
        assert_eq!(readback(), initial, "case {index} must not commit a body, revision, request receipt, or activity");
    }
    let mut missing_revision = base(before.revision);
    missing_revision.truncate(missing_revision.len()-2);
    missing_revision.extend(["--content".into(), "正文".into()]);
    assert!(run(missing_revision, "missing-content-revision").is_err());
    assert_eq!(readback(), initial);

    // Explicit empty content and author whitespace differ from an omitted
    // argument. Every actual save still traverses the existing revision CAS.
    let mut revision = before.revision;
    let values: Vec<(Vec<String>, &str)> = vec![
        (vec!["--content".into(), String::new()], ""),
        (vec!["--content".into(), " \t\n".into()], " \t\n"),
        (vec!["--content".into(), "---\n标题\n---".into()], "---\n标题\n---"),
        (vec!["--content=--literal".into()], "--literal"),
        (vec!["--content=".into()], ""),
        (vec!["--file".into(), path(&valid)], exact),
        (vec!["--file".into(), path(&empty)], ""),
    ];
    for (index,(arg, expected_body)) in values.into_iter().enumerate() {
        let mut args = base(revision);
        args.extend(arg);
        let receipt = run(args, &format!("valid-content-{index}")).unwrap();
        let content = novel::read_chapter_content(&db, &p, "cli-novel", id).unwrap();
        assert_eq!(content.content, expected_body);
        assert_eq!(content.revision, revision+1);
        assert_eq!(receipt["revision"], content.revision);
        assert_eq!(receipt["summary"]["id"], id);
        assert_eq!(receipt["summary"]["contentSha256"], content.content_sha256);
        revision = content.revision;
    }
    // The project alias and attached values remain compatible; a stale CAS
    // fails before writing a replacement body.
    let latest = readback();
    let mut stale = base(before.revision);
    stale.extend(["--content".into(), "过期写入".into()]);
    assert!(run(stale, "stale-content-args").is_err());
    // Failed writes may leave the standard failure audit trail, but never
    // a changed successful resource or writing activity.
    assert_eq!(readback().0, latest.0);
    let attached=vec!["novel".into(), "chapter".into(), "update-content".into(),
        "--project=cli-novel".into(), format!("--chapter-id={id}"),
        format!("--expected-revision={revision}"), "--content=作者正文".into()];
    assert_eq!(run(attached,"attached-args").unwrap()["revision"], revision+1);
    assert_eq!(novel::read_chapter_content(&db,&p,"cli-novel",id).unwrap().content,"作者正文");
    for file in [&valid,&large,&invalid,&empty] { std::fs::remove_file(file).unwrap(); }
    std::fs::remove_dir(dir).unwrap();
}
