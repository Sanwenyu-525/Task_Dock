//! 导出 CLI 的文件落地、项目授权、只读与请求重放回归。
use super::*;
use crate::agent_access::domains::novel;

fn export_fixture() -> (std::path::PathBuf, Db, Principal) {
    let dir = std::env::temp_dir().join(format!("taskdock-export-cli-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Db::open(&dir.join("test.db")).unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('cli-novel','导出小说','novel','active','2026-01-01','2026-01-01')", [])?;
        conn.execute("INSERT INTO novel_chapters(id,project_id,title,content,word_count,created_at,updated_at) VALUES('export-chapter','cli-novel','第一章','导出原稿\n第二行',8,'2026-01-01','2026-01-01')", [])?;
        Ok(())
    }).unwrap();
    let agent = crate::mcp::auth::create_agent(&db, "export-agent", "导出测试").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    crate::mcp::auth::grant_project(&db, &agent.info.id, "cli-novel").unwrap();
    let principal = Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli);
    (dir, db, principal)
}

fn create(db: &Db, p: &Principal, input: Value, request: &str) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        vec![
            "novel".into(),
            "export".into(),
            "create".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
        &store::NoGuard,
    )
    .map(|out| out.data)
}

#[test]
fn export_cli_creates_fixed_file_and_replays_without_new_exports() {
    let (dir, db, principal) = export_fixture();
    let first = create(&db, &principal, json!({"confirm":true}), "export-once").unwrap();
    let path = std::path::Path::new(first["record"]["filePath"].as_str().unwrap());
    assert!(path
        .canonicalize()
        .unwrap()
        .starts_with(dir.canonicalize().unwrap().join("novel-exports")));
    let content = std::fs::read_to_string(path).unwrap();
    assert!(content.contains("导出原稿\n第二行"));
    assert_eq!(
        create(&db, &principal, json!({"confirm":true}), "export-once").unwrap(),
        first
    );
    let mut readonly = principal.clone();
    readonly.read_only = true;
    assert_eq!(
        error_code(&create(&db, &readonly, json!({"confirm":true}), "export-once").unwrap_err()),
        "FORBIDDEN"
    );
    let (_, page) = novel::list_exports(&db, &principal, "cli-novel", Some(1), None).unwrap();
    assert_eq!(page.total, 1);
    let detail = novel::get_export(
        &db,
        &principal,
        "cli-novel",
        first["record"]["id"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(detail["chapters"].as_array().unwrap().len(), 1);
    assert!(
        !detail.to_string().contains("导出原稿"),
        "历史清单不返回章节正文"
    );
    let local = Principal::local(Source::Cli);
    let local_first = create(&db, &local, json!({"confirm":true}), "local-export-once").unwrap();
    assert_eq!(
        create(&db, &local, json!({"confirm":true}), "local-export-once").unwrap(),
        local_first
    );
    assert_eq!(
        novel::list_exports(&db, &local, "cli-novel", None, None)
            .unwrap()
            .1
            .total,
        2
    );
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(create(&db, &local, json!({"confirm":true}), "local-export-once").is_err());
    assert_eq!(
        novel::list_exports(&db, &local, "cli-novel", None, None)
            .unwrap()
            .1
            .total,
        2
    );
    drop(db);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn export_cli_rejects_missing_confirmation_paths_readonly_and_foreign_reads() {
    let (dir, db, principal) = export_fixture();
    for input in [
        json!({}),
        json!({"confirm":false}),
        json!({"confirm":true,"path":"out.txt"}),
    ] {
        assert!(create(&db, &principal, input, "invalid-export").is_err());
    }
    let mut readonly = principal.clone();
    readonly.read_only = true;
    let error = create(&db, &readonly, json!({"confirm":true}), "readonly-export").unwrap_err();
    assert_eq!(error_code(&error), "FORBIDDEN");
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('foreign-export','私有','novel','active','2026-01-01','2026-01-01')", [])?;
        Ok(())
    }).unwrap();
    assert!(novel::list_exports(&db, &principal, "foreign-export", None, None).is_err());
    for id in ["foreign-export-id", "missing"] {
        assert_eq!(
            error_code(&novel::get_export(&db, &principal, "cli-novel", id).unwrap_err()),
            "FORBIDDEN"
        );
    }
    assert_eq!(
        novel::list_exports(&db, &principal, "cli-novel", None, None)
            .unwrap()
            .1
            .total,
        0
    );
    assert!(!dir.join("novel-exports").exists());
    drop(db);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn export_cli_write_discovery_and_help_match_registered_operations() {
    assert_eq!(
        classify_cli_write(&["novel".into(), "export".into(), "create".into()])
            .unwrap()
            .0,
        "novel.export.create"
    );
    for action in ["get", "list"] {
        assert!(classify_cli_write(&["novel".into(), "export".into(), action.into()]).is_none());
        let def = crate::agent_access::domains::find_operation(&format!("novel.export.{action}"))
            .unwrap();
        assert_eq!(
            def.access,
            crate::agent_access::domains::OperationAccess::Read
        );
    }
    check_cli_documentation_contract(USAGE).unwrap();
}

#[test]
fn export_cli_response_failure_rolls_back_record_and_new_file() {
    struct FailResponse;
    impl store::WriteGuard for FailResponse {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Validation("模拟响应写入失败".into()))
        }
    }
    fn text_file_count(path: &std::path::Path) -> usize {
        if !path.exists() {
            return 0;
        }
        std::fs::read_dir(path)
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    text_file_count(&path)
                } else {
                    usize::from(path.extension().is_some_and(|ext| ext == "txt"))
                }
            })
            .sum()
    }
    let (dir, db, principal) = export_fixture();
    let error = novel::create_export(
        &db,
        &principal,
        "cli-novel",
        novel::CreateExportInput { confirm: true },
        "response-failed-export",
        &FailResponse,
    )
    .unwrap_err();
    assert!(error.user_message().contains("模拟响应写入失败"));
    assert_eq!(
        novel::list_exports(&db, &principal, "cli-novel", None, None)
            .unwrap()
            .1
            .total,
        0
    );
    assert_eq!(text_file_count(&dir.join("novel-exports")), 0);
    drop(db);
    std::fs::remove_dir_all(dir).unwrap();
}
