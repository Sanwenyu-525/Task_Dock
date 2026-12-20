//! create_gate_tests 测试分片 2。

use super::*;

#[test]
fn local_human_can_create_new_directory() {
    let db = Db::open_in_memory().expect("内存库");
    let parent =
        std::env::temp_dir().join(format!("td-cli-create-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&parent).expect("建立父目录");
    let target = parent.join("新目录");

    let outcome = execute(
        &db,
        &Principal::local(Source::Cli),
        &cli(),
        args(&[
            "project",
            "create",
            "--name",
            "本地创建",
            "--root",
            target.to_str().expect("utf8 路径"),
            "--dir-mode",
            "create_new",
        ]),
        &store::NoGuard,
    )
    .expect("本机用户允许 create_new");

    assert_eq!(outcome.data["created"], serde_json::json!(true));
    assert_eq!(
        outcome.data["project"]["name"],
        serde_json::json!("本地创建")
    );
    assert_eq!(
        outcome.data["provisioningStatus"],
        serde_json::json!("created"),
        "目录应真实创建"
    );
    assert!(target.is_dir(), "create_new 必须落目录");
    std::fs::remove_dir_all(&parent).ok();
}


#[test]
fn registered_agent_cannot_create_new_directory() {
    let db = Db::open_in_memory().expect("内存库");
    let (principal, _) = agent_principal(&db, "gate", &[("projects.create", "")]);
    let parent = std::env::temp_dir().join(format!(
        "td-cli-agent-gate-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&parent).expect("建立父目录");
    let target = parent.join("不得创建");

    let err = match execute(
        &db,
        &principal,
        &cli(),
        args(&[
            "project",
            "create",
            "--name",
            "越权创建",
            "--root",
            target.to_str().expect("utf8 路径"),
            "--dir-mode",
            "create_new",
        ]),
        &store::NoGuard,
    ) {
        Err(err) => err,
        Ok(_) => panic!("RegisteredAgent 的 create_new 必须被拒绝"),
    };

    assert!(matches!(err, AppError::Agent(_)), "{err:?}");
    assert!(
        err.user_message().contains("CLI Agent 不能创建新目录"),
        "错误文案必须明确指引: {}",
        err.user_message()
    );
    assert!(err.user_message().contains("metadata_only"));
    assert!(!target.exists(), "拒绝后不得创建目录");
    std::fs::remove_dir_all(&parent).ok();
}


#[test]
fn registered_agent_can_attach_existing_with_capability_and_grant() {
    let db = Db::open_in_memory().expect("内存库");
    let (principal, row_id) = agent_principal(&db, "attach", &[("projects.create", "")]);
    // attach_existing 允许离线目录：路径不存在不是失败，而是 attached_offline。
    let missing = std::env::temp_dir()
        .join(format!("td-cli-offline-{}", uuid::Uuid::new_v4().simple()))
        .join("不存在");

    let outcome = execute(
        &db,
        &principal,
        &cli(),
        args(&[
            "project",
            "create",
            "--name",
            "离线关联",
            "--root",
            missing.to_str().expect("utf8 路径"),
            "--dir-mode",
            "attach_existing",
        ]),
        &store::NoGuard,
    )
    .expect("有 projects.create 能力的 Agent 允许 attach_existing");

    let project_id = outcome.data["project"]["id"].as_str().expect("项目根 ID");
    assert_eq!(
        outcome.data["provisioningStatus"],
        serde_json::json!("attached_offline"),
        "目录不存在不能被当成创建成功，而是离线关联"
    );
    // 创建后自动授予该项目根（capability 决定能不能建，grant 落到具体项目）。
    let granted: i64 = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM mcp_agent_grants WHERE agent_row_id = ?1 AND project_id = ?2",
                rusqlite::params![row_id, project_id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .expect("查询授权");
    assert_eq!(granted, 1, "创建者应自动获得该项目根授权");
}


#[test]
fn registered_agent_metadata_only_passes() {
    let db = Db::open_in_memory().expect("内存库");
    let (principal, _) = agent_principal(&db, "meta", &[("projects.create", "")]);

    let outcome = execute(
        &db,
        &principal,
        &cli(),
        args(&[
            "project",
            "create",
            "--name",
            "仅元数据",
            "--dir-mode",
            "metadata_only",
        ]),
        &store::NoGuard,
    )
    .expect("有 projects.create 能力的 Agent 允许 metadata_only");

    assert_eq!(
        outcome.data["project"]["name"],
        serde_json::json!("仅元数据")
    );
    let status = outcome.data["provisioningStatus"].as_str().expect("状态");
    assert!(
        status == "metadata_only" || status == "none",
        "仅元数据不落目录: {status}"
    );
}


#[test]
fn registered_agent_without_create_capability_is_rejected() {
    let db = Db::open_in_memory().expect("内存库");
    // scope=project_rw 但未授予 projects.create：统一授权第二/三层必须拒绝。
    let (principal, _) = agent_principal(&db, "nocap", &[]);

    let err = match execute(
        &db,
        &principal,
        &cli(),
        args(&[
            "project",
            "create",
            "--name",
            "无能力创建",
            "--dir-mode",
            "metadata_only",
        ]),
        &store::NoGuard,
    ) {
        Err(err) => err,
        Ok(_) => panic!("缺 projects.create 必须拒绝"),
    };

    assert!(matches!(err, AppError::Agent(_)), "{err:?}");
    assert!(
        err.user_message().contains("projects.create"),
        "错误必须指明缺失的能力: {}",
        err.user_message()
    );
}
