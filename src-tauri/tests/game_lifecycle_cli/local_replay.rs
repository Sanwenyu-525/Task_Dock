use crate::{json, string, Db, Run};
use task_dock_lib::mcp::{auth, permissions};

pub(crate) fn verify(db: &Db, run: &mut Run, agent_id: &str, other: &str) {
    let project = run.call(
        false,
        &[
            "project",
            "create",
            "--name",
            "本机回放和注册 Agent 隔离验收",
            "--kind",
            "game",
            "--dir-mode",
            "metadata_only",
        ],
        None,
    );
    let project = string(&project["data"]["project"]["id"]);
    auth::grant_project(db, agent_id, project).unwrap();
    for capability in ["projects.read", "projects.write"] {
        permissions::grant(db, agent_id, capability, project).unwrap();
    }

    let operation = ["lifecycle", "record"];
    let key = "local-and-agent-separate";
    let local = json!({"expectedRevision":0,"kind":"brief","title":"本机立项","details":"独立回放","source":"本机"});
    let first = run.write(false, project, operation, key, local.clone(), None);
    assert_eq!(first["revision"], 1);
    assert_eq!(first["evidence"][0]["recordedBy"], "local");
    assert_eq!(
        run.write(false, project, operation, key, local.clone(), None),
        first
    );
    let mut changed = local.clone();
    changed["title"] = json!("重用请求 ID 的不同内容");
    run.write(false, project, operation, key, changed, Some("CONFLICT"));
    run.write(
        false,
        other,
        operation,
        key,
        local.clone(),
        Some("CONFLICT"),
    );

    let agent = json!({"expectedRevision":1,"kind":"feedback","title":"Agent 反馈","details":"相同请求 ID","source":"Agent"});
    let second = run.write(true, project, operation, key, agent.clone(), None);
    assert_eq!(second["revision"], 2);
    assert_eq!(second["evidence"][0]["recordedBy"], "game-ci-test");
    assert_eq!(
        run.write(true, project, operation, key, agent, None),
        second
    );
    assert_eq!(
        run.write(false, project, operation, key, local.clone(), None),
        first
    );

    let review =
        json!({"expectedRevision":2,"decision":"approve","reason":"立项作为本机评审已完成"});
    let approved = run.write(
        false,
        project,
        ["lifecycle", "review"],
        "review-local-replay",
        review.clone(),
        None,
    );
    assert_eq!(approved["stage"], "pre_production");
    assert_eq!(
        run.write(
            false,
            project,
            ["lifecycle", "review"],
            "review-local-replay",
            review,
            None
        ),
        approved
    );

    let content = json!({"objectType":"system","name":"本机幂等策划对象"});
    let object = run.write(
        false,
        project,
        ["content", "save"],
        "game-draft-local-replay",
        content.clone(),
        None,
    );
    assert_eq!(
        run.write(
            false,
            project,
            ["content", "save"],
            "game-draft-local-replay",
            content,
            None
        ),
        object
    );
    db.with_conn(|conn| {
        let count: i64 = conn.query_row(
            "SELECT count(*) FROM game_lifecycle_activity WHERE project_id=?1",
            [project],
            |row| row.get(0),
        )?;
        assert_eq!(count, 3);
        let active: bool = conn.query_row(
            "SELECT expires_at > unixepoch() FROM game_cli_local_requests WHERE request_id=?1",
            [key],
            |row| row.get(0),
        )?;
        assert!(active);
        conn.execute(
            "UPDATE game_cli_local_requests SET expires_at=0 WHERE request_id=?1",
            [key],
        )?;
        Ok(())
    })
    .unwrap();
    run.write(false, project, operation, key, local, Some("CONFLICT"));
}
