//! CLI project_update_tests（自 agent_access/cli.rs 2100–2331 行原样拆出）。

use super::*;

fn args(raw: &[&str]) -> Vec<String> {
    raw.iter().map(|s| s.to_string()).collect()
}

fn cli() -> Cli {
    Cli {
        json: false,
        limit: 50,
        offset: 0,
        fields: Vec::new(),
    }
}

/// 本机人类创建一个 metadata_only 项目，返回 (根 ID, 计划 ID)。
fn create_human_project(db: &Db, name: &str) -> (String, String) {
    let outcome = execute(
        db,
        &Principal::local(Source::Cli),
        &cli(),
        args(&["project", "create", "--name", name]),
        &store::NoGuard,
    )
    .expect("本机用户创建项目");
    let root = outcome.data["project"]["id"].as_str().expect("项目根 ID");
    let plan = outcome.data["activePlan"]["id"].as_str().expect("计划 ID");
    (root.to_string(), plan.to_string())
}

#[test]
fn local_human_updates_project_and_revision_bumps() {
    let db = Db::open_in_memory().expect("内存库");
    let (root, _) = create_human_project(&db, "更新前");

    let outcome = execute(
        &db,
        &Principal::local(Source::Cli),
        &cli(),
        args(&[
            "project",
            "update",
            &root,
            "--name",
            "更新后",
            "--goal",
            "完成第一卷",
            "--target-date",
            "2027-01-26",
            "--base-revision",
            "1",
        ]),
        &store::NoGuard,
    )
    .expect("本机用户更新项目");

    assert_eq!(outcome.data["id"].as_str(), Some(root.as_str()));
    assert_eq!(outcome.data["name"], "更新后");
    assert_eq!(outcome.data["goal"], "完成第一卷");
    assert_eq!(outcome.data["targetDate"], "2027-01-26");
    assert_eq!(outcome.data["revision"], 2);
}

#[test]
fn stale_base_revision_conflicts() {
    let db = Db::open_in_memory().expect("内存库");
    let (root, _) = create_human_project(&db, "并发项目");

    let err = match execute(
        &db,
        &Principal::local(Source::Cli),
        &cli(),
        args(&[
            "project",
            "update",
            &root,
            "--name",
            "过期提交",
            "--base-revision",
            "99",
        ]),
        &store::NoGuard,
    ) {
        Err(err) => err,
        Ok(_) => panic!("过期 revision 必须冲突"),
    };

    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
}

#[test]
fn agent_without_project_grant_is_forbidden() {
    let db = Db::open_in_memory().expect("内存库");
    let (root, _) = create_human_project(&db, "他人项目");
    // project_rw + 全局 projects.write 能力，但没有该项目根的 grant（v92 第三层）。
    let created = crate::mcp::auth::create_agent(&db, "upd-no-grant", "无授权 Agent")
        .expect("创建 Agent");
    crate::mcp::auth::set_agent_scope(&db, &created.info.id, "project_rw").expect("设置 scope");
    crate::mcp::permissions::grant(&db, &created.info.id, "projects.write", "")
        .expect("授予能力");
    let principal = Principal::agent(
        created.info.id.clone(),
        created.info.agent_id.clone(),
        Source::Cli,
    );

    let err = match execute(
        &db,
        &principal,
        &cli(),
        args(&["project", "update", &root, "--name", "越权更新"]),
        &store::NoGuard,
    ) {
        Err(err) => err,
        Ok(_) => panic!("无 grant 必须拒绝"),
    };

    assert_eq!(super::super::error_code(&err), "FORBIDDEN", "{err:?}");
    assert!(err.user_message().contains("未授权项目"), "{err:?}");
}

#[test]
fn plan_id_resolves_to_root_and_mirrors_name() {
    let db = Db::open_in_memory().expect("内存库");
    let (root, plan) = create_human_project(&db, "归一根前");

    let outcome = execute(
        &db,
        &Principal::local(Source::Cli),
        &cli(),
        args(&[
            "project",
            "update",
            &plan,
            "--name",
            "归一根后",
            "--base-revision",
            "1",
        ]),
        &store::NoGuard,
    )
    .expect("计划 ID 入参必须归一到项目根");

    assert_eq!(
        outcome.data["id"].as_str(),
        Some(root.as_str()),
        "更新落在项目根上"
    );
    assert_eq!(outcome.data["revision"], serde_json::json!(2));
    // 计划容器镜像列同步更新。
    let mirrored: Vec<String> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT name FROM planning_projects WHERE workspace_project_id = ?1",
            )?;
            let rows = stmt.query_map(rusqlite::params![root], |r| r.get(0))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })
        .expect("查询计划镜像");
    assert_eq!(mirrored, vec!["归一根后".to_string()], "计划镜像名同步");
}

#[test]
fn operation_record_points_to_root() {
    let db = Db::open_in_memory().expect("内存库");
    let (_, plan) = create_human_project(&db, "操作记录项目");
    let principal = Principal::local(Source::Cli);
    // 仿 main_entry：写命令先登记操作，业务成功后写终态。
    let operation = operations::try_start(
        &db,
        &principal,
        &operations::OperationInput {
            action: "project.update",
            resource_kind: "project",
            resource_id: &plan,
            project_id: "",
            request_id: "req-update-test",
            detail: "",
        },
    )
    .expect("登记操作");

    let outcome = execute(
        &db,
        &principal,
        &cli(),
        args(&[
            "project",
            "update",
            &plan,
            "--name",
            "操作记录后",
            "--base-revision",
            "1",
        ]),
        &store::NoGuard,
    )
    .expect("更新成功");
    // 终态提取：ProjectSummary（顶层 id）形状 → resource_id 与 project 指针都是根。
    let result = cli_operation_result(&outcome.data, "project");
    operations::complete(&db, &operation.id, &result).expect("写操作终态");

    let (status, resource_kind, resource_id, project_id, revision): (
        String,
        String,
        String,
        String,
        i64,
    ) = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT status, resource_kind, resource_id, project_id, revision
                 FROM agent_operations WHERE id = ?1",
                rusqlite::params![operation.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?)
        })
        .expect("查询操作记录");
    assert_eq!(status, "committed");
    assert_eq!(resource_kind, "project");
    assert_eq!(resource_id, root_of(&db, &plan), "resource_id 归一到项目根");
    assert_eq!(project_id, root_of(&db, &plan), "project_id 是项目根");
    assert_eq!(revision, 2, "操作记录携带更新后的项目根 revision");
}

fn root_of(db: &Db, plan_id: &str) -> String {
    db.with_read(|conn| perms::resolve_project_root(conn, plan_id))
        .expect("解析项目根")
        .expect("计划 ID 必须能归一根")
