use crate::{auth, json, permissions, string, Db, Path, Run, Value};

fn create_project(run: &mut Run, name: &str) -> String {
    string(
        &run.call(
            false,
            &[
                "project",
                "create",
                "--name",
                name,
                "--kind",
                "game",
                "--dir-mode",
                "metadata_only",
            ],
            None,
        )["data"]["project"]["id"],
    )
    .to_owned()
}

fn read(run: &mut Run, project: &str, id: &str, error: Option<&str>) -> Value {
    run.call(
        true,
        &[
            "game",
            "requirement",
            "get",
            "--project-id",
            project,
            "--requirement-id",
            id,
        ],
        error,
    )["data"]
        .clone()
}

#[test]
fn real_cli_requirement_rejects_invalid_and_unauthorized_changes() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tmp/acceptance/game-requirement-cli-checks")
        .join(format!("rust-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let database = dir.join("task-dock.db");
    let db = Db::open(&database).unwrap();
    let mut run = Run {
        dir,
        database,
        token: String::new(),
        steps: Vec::new(),
    };
    let project = create_project(&mut run, "玩家需求 CLI 独立负例");
    let outside = create_project(&mut run, "玩家需求 CLI 跨项目对照");
    let agent =
        auth::create_agent(&db, "game-requirement-checks", "玩家需求 CLI 验收代理").unwrap();
    auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    auth::grant_project(&db, &agent.info.id, &project).unwrap();
    for cap in ["projects.read", "projects.write"] {
        permissions::grant(&db, &agent.info.id, cap, &project).unwrap();
    }
    run.token = agent.token;
    let payload = json!({"title":"闪避可预期", "problem":"玩家无法判断无敌窗口",
        "goal":"提示和输入反馈一致", "acceptanceCriteria":["提示覆盖完整无敌窗口"]});
    for (key, field, value) in [
        ("empty-title", "title", json!(" ")),
        ("empty-problem", "problem", json!(" ")),
        ("empty-goal", "goal", json!(" ")),
        ("empty-criteria", "acceptanceCriteria", json!([])),
        ("blank-criterion", "acceptanceCriteria", json!([" "])),
        ("unknown-field", "unexpected", json!(true)),
        ("override-project", "projectId", json!(outside)),
    ] {
        let mut invalid = payload.clone();
        invalid[field] = value;
        run.write(
            true,
            &project,
            ["requirement", "create"],
            key,
            invalid,
            Some("VALIDATION"),
        );
    }
    let original = run.write(
        true,
        &project,
        ["requirement", "create"],
        "create-replay",
        payload.clone(),
        None,
    );
    let id = string(&original["id"]).to_owned();
    assert_eq!(original["revision"], 1);
    assert_eq!(
        run.write(
            true,
            &project,
            ["requirement", "create"],
            "create-replay",
            payload.clone(),
            None
        ),
        original
    );
    let mut changed = payload.clone();
    changed["title"] = json!("不同内容不能复用请求 ID");
    run.write(
        true,
        &project,
        ["requirement", "create"],
        "create-replay",
        changed,
        Some("CONFLICT"),
    );
    let local = run.write(
        false,
        &project,
        ["requirement", "create"],
        "create-replay",
        payload.clone(),
        None,
    );
    assert_ne!(local["id"], original["id"]);
    assert_eq!(
        run.write(
            false,
            &project,
            ["requirement", "create"],
            "create-replay",
            payload.clone(),
            None
        ),
        local
    );

    let mut update = payload.clone();
    update["id"] = json!(id);
    update["expectedRevision"] = json!(1);
    update["title"] = json!("明确闪避的完整无敌窗口");
    let updated = run.write(
        true,
        &project,
        ["requirement", "update"],
        "update-current",
        update.clone(),
        None,
    );
    assert_eq!(updated["revision"], 2);
    run.write(
        true,
        &project,
        ["requirement", "update"],
        "update-stale",
        update.clone(),
        Some("CONFLICT"),
    );
    assert_eq!(read(&mut run, &project, &id, None)["requirement"], updated);

    permissions::revoke(&db, &agent.info.id, "projects.write", &project).unwrap();
    run.write(
        true,
        &project,
        ["requirement", "create"],
        "missing-write-capability",
        payload.clone(),
        Some("FORBIDDEN"),
    );
    assert_eq!(read(&mut run, &project, &id, None)["requirement"], updated);
    permissions::grant(&db, &agent.info.id, "projects.write", &project).unwrap();
    permissions::revoke(&db, &agent.info.id, "projects.read", &project).unwrap();
    read(&mut run, &project, &id, Some("FORBIDDEN"));
    permissions::grant(&db, &agent.info.id, "projects.read", &project).unwrap();
    auth::revoke_project(&db, &agent.info.id, &project).unwrap();
    read(&mut run, &project, &id, Some("FORBIDDEN"));
    run.write(
        true,
        &project,
        ["requirement", "create"],
        "missing-project-grant",
        payload.clone(),
        Some("FORBIDDEN"),
    );
    auth::grant_project(&db, &agent.info.id, &project).unwrap();
    auth::set_agent_scope(&db, &agent.info.id, "readonly").unwrap();
    run.write(
        true,
        &project,
        ["requirement", "create"],
        "readonly-agent",
        payload.clone(),
        Some("FORBIDDEN"),
    );
    auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();

    let other = run.write(
        false,
        &outside,
        ["requirement", "create"],
        "outside-create",
        payload.clone(),
        None,
    );
    read(&mut run, &project, string(&other["id"]), Some("FORBIDDEN"));
    read(&mut run, &outside, &id, Some("FORBIDDEN"));
    let item = |run: &mut Run, project: &str, title: &str| {
        string(
            &run.call(
                false,
                &[
                    "project",
                    "item",
                    "save",
                    "--project-id",
                    project,
                    "--payload",
                    &json!({"title":title}).to_string(),
                ],
                None,
            )["data"]["id"],
        )
        .to_owned()
    };
    let item_id = item(&mut run, &project, "同项目制作事项");
    let outside_item = item(&mut run, &outside, "其他项目制作事项");
    let mut link = json!({"id":id, "kind":"workspace_item", "targetId":outside_item});
    run.write(
        true,
        &project,
        ["requirement", "link"],
        "cross-project-target",
        link.clone(),
        Some("VALIDATION"),
    );
    link["targetId"] = json!("missing-target");
    run.write(
        true,
        &project,
        ["requirement", "link"],
        "missing-target",
        link.clone(),
        Some("VALIDATION"),
    );
    link["targetId"] = json!(item_id);
    let linked = run.write(
        true,
        &project,
        ["requirement", "link"],
        "link-first",
        link.clone(),
        None,
    );
    assert_eq!(linked["revision"], 3);
    assert_eq!(
        run.write(
            true,
            &project,
            ["requirement", "link"],
            "link-repeat",
            link.clone(),
            None
        ),
        linked
    );
    assert_eq!(
        read(&mut run, &project, &id, None)["links"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let unlinked = run.write(
        true,
        &project,
        ["requirement", "unlink"],
        "unlink-first",
        link.clone(),
        None,
    );
    assert_eq!(unlinked["revision"], 4);
    assert_eq!(
        run.write(
            true,
            &project,
            ["requirement", "unlink"],
            "unlink-repeat",
            link.clone(),
            None
        ),
        unlinked
    );
    assert!(read(&mut run, &project, &id, None)["links"]
        .as_array()
        .unwrap()
        .is_empty());

    let summary = run.call(false, &["project", "get", &project], None);
    run.call(
        false,
        &[
            "project",
            "update",
            &project,
            "--base-revision",
            &summary["data"]["summary"]["revision"].to_string(),
            "--status",
            "archived",
        ],
        None,
    );
    let archived = read(&mut run, &project, &id, None);
    assert_eq!(archived["readOnly"], true);
    assert_eq!(archived["requirement"], unlinked);
    update["expectedRevision"] = json!(4);
    for (action, key, fields) in [
        ("create", "archived-create", payload),
        ("update", "archived-update", update),
        ("link", "archived-link", link.clone()),
        ("unlink", "archived-unlink", link),
    ] {
        run.write(
            true,
            &project,
            ["requirement", action],
            key,
            fields,
            Some("FORBIDDEN"),
        );
    }
    assert_eq!(read(&mut run, &project, &id, None), archived);
    db.with_read(|conn| {
        let count: i64 = conn.query_row("SELECT count(*) FROM game_requirements WHERE project_id=?1", [&project], |row| row.get(0))?;
        assert_eq!(count, 2);
        let count: i64 = conn.query_row("SELECT count(*) FROM agent_operations WHERE project_id=?1 AND request_id='create-replay' AND status='committed' AND resource_id=?2 AND revision=1", [&project, &id], |row| row.get(0))?;
        assert_eq!(count, 1);
        Ok(())
    }).unwrap();
}
