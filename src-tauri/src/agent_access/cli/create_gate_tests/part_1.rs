//! create_gate_tests 测试分片 1。

use super::*;

#[test]
fn cli_novel_write_has_one_operation_with_real_project_and_resource() {
    let db = Db::open_in_memory().expect("内存库");
    let project = format!("p-cli-{}", uuid::Uuid::new_v4());
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
             VALUES (?1,'CLI 领域测试','novel','active','',NULL,'','2026-01-01','2026-01-01')",
            [&project],
        )?;
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES ('ch-cli', ?1, NULL, '第01章', '初始', 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();

    let args = args(&[
        "novel",
        "chapter",
        "update-content",
        "--project-id",
        project.as_str(),
        "--chapter-id",
        "ch-cli",
        "--content",
        "CLI 写入正文",
        "--expected-revision",
        "0",
    ]);
    let (action, kind, target) = classify_cli_write(&args).expect("写命令");
    let principal = Principal::local(Source::Cli);
    let operation = operations::try_start(
        &db,
        &principal,
        &operations::OperationInput {
            action,
            resource_kind: kind,
            resource_id: &target,
            project_id: &project,
            request_id: "cli-novel-1",
            detail: "",
        },
    )
    .expect("开始操作");
    let guard = operations::OperationGuard::new(operation.id.clone());
    let outcome = execute_with_request(&db, &principal, &cli(), args, "cli-novel-1", &guard)
        .expect("CLI 领域写成功");
    assert_eq!(outcome.data["revision"], 1);
    assert_eq!(
        db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM novel_chapters WHERE id='ch-cli'",
                [],
                |r| r.get::<_, String>(0),
            )?)
        })
        .unwrap(),
        "CLI 写入正文"
    );

    let ops: Vec<(String, String, String, String)> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT resource_kind, resource_id, project_id, status
                 FROM agent_operations WHERE action='novel.chapter.content.update'",
            )?;
            let rows =
                stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .unwrap();
    assert_eq!(ops.len(), 1, "一次 CLI 写入只能产生一条 Operation");
    assert_eq!(ops[0].0, "novel.chapter");
    assert_eq!(ops[0].1, "ch-cli", "resource_id 不得是 update-content");
    assert_eq!(ops[0].2, project);
    assert_eq!(ops[0].3, "committed");
    assert_eq!(guard.operation_id(), operation.id.as_str());
}


#[test]
fn registered_cli_novel_details_enforce_read_capability_and_project_scope() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES ('detail-project','小说','novel','active','2026-01-01','2026-01-01')", [])?;
        conn.execute("INSERT INTO novel_characters (id,project_id,name,created_at,updated_at) VALUES ('detail-character','detail-project','角色','2026-01-01','2026-01-01')", [])?;
        conn.execute("INSERT INTO novel_worldview_entries (id,project_id,kind,name,created_at,updated_at) VALUES ('detail-worldview','detail-project','location','地点','2026-01-01','2026-01-01')", [])?;
        Ok(())
    }).unwrap();
    let (reader, reader_id) =
        agent_principal(&db, "novel-detail-reader", &[("projects.read", "")]);
    let (denied, denied_id) = agent_principal(&db, "novel-detail-denied", &[]);
    for (sub, flag, id) in [
        ("character", "--character-id", "detail-character"),
        ("worldview", "--worldview-id", "detail-worldview"),
    ] {
        let argv = args(&[
            "novel",
            sub,
            "get",
            "--project-id",
            "detail-project",
            flag,
            id,
        ]);
        assert!(execute_with_request(
            &db,
            &reader,
            &cli(),
            argv.clone(),
            "detail-no-project",
            &store::NoGuard
        )
        .is_err());
        crate::mcp::auth::grant_project(&db, &reader_id, "detail-project").unwrap();
        crate::mcp::auth::grant_project(&db, &denied_id, "detail-project").unwrap();
        assert!(execute_with_request(
            &db,
            &denied,
            &cli(),
            argv.clone(),
            "detail-no-capability",
            &store::NoGuard
        )
        .is_err());
        let result = execute_with_request(
            &db,
            &reader,
            &cli(),
            argv,
            "detail-read-ok",
            &store::NoGuard,
        )
        .unwrap();
        assert_eq!(result.data["id"], id);
        // 下一轮再次测试无项目授权，避免仅第一种资源验证到此门禁。
        db.with_conn(|conn| {
            conn.execute(
                "DELETE FROM mcp_agent_grants WHERE agent_row_id=?1",
                [&reader_id],
            )?;
            Ok(())
        })
        .unwrap();
    }
}


#[test]
fn registered_cli_novel_replay_keeps_original_operation_and_revision() {
    let db = Db::open_in_memory().expect("内存库");
    let (principal, agent_row_id) =
        agent_principal(&db, "novel-replay", &[("projects.write", "")]);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at)
             VALUES ('p-cli-replay','CLI 幂等小说','novel','active','2026-01-01','2026-01-01')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_chapters
               (id,project_id,title,content,word_count,sort_order,created_at,updated_at)
             VALUES ('ch-cli-replay','p-cli-replay','第01章','初始',0,0,'2026-01-01','2026-01-01')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    crate::mcp::auth::grant_project(&db, &agent_row_id, "p-cli-replay").unwrap();
    let argv = args(&[
        "novel",
        "chapter",
        "update-content",
        "--project-id",
        "p-cli-replay",
        "--chapter-id",
        "ch-cli-replay",
        "--content",
        "注册 Agent 正文",
        "--expected-revision",
        "0",
    ]);

    let run = || {
        execute_with_request(
            &db,
            &principal,
            &cli(),
            argv.clone(),
            "cli-novel-replay",
            &store::NoGuard,
        )
        .expect("领域 CLI 执行或重放")
    };
    let first = run();
    let replay = run();
    assert_eq!(first.data, replay.data);
    assert_eq!(replay.data["revision"], 1);
    let ops = db
        .with_read(|conn| {
            let count: i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations", [], |row| row.get(0))?;
            let operation: (String, String, String, String, i64) = conn.query_row(
                "SELECT status,resource_id,project_id,request_id,revision FROM agent_operations",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )?;
            Ok((count, operation))
        })
        .unwrap();
    assert_eq!(ops.0, 1, "重放不追加 Operation");
    assert_eq!(
        ops.1,
        (
            "committed".into(),
            "ch-cli-replay".into(),
            "p-cli-replay".into(),
            "cli-novel-replay".into(),
            1,
        )
    );
}

