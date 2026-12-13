use super::*;
use crate::commands::{development_workspace, planning};
use crate::project_hub::service;

const TASK: &str = "v124-unlink-task";

fn setup_project(db: &Db, name: &str) -> (String, String, String) {
    let plan = planning::create_project_impl(
        db,
        planning::ProjectInput {
            name: name.into(),
            description: String::new(),
            status: None,
            target_date: None,
        },
    )
    .unwrap();
    let feature = planning::create_feature_impl(
        db,
        plan.id.clone(),
        planning::FeatureInput {
            title: format!("{name}的功能"),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
        },
    )
    .unwrap();
    (plan.workspace_project_id.unwrap(), plan.id, feature.id)
}

fn setup() -> (Db, String, String, String) {
    let db = Db::open_in_memory().unwrap();
    let (project_id, plan_id, feature_id) = setup_project(&db, "项目");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at)
             VALUES (?1, '研发任务', ?2, ?2)",
            params![TASK, now_iso()],
        )?;
        Ok(())
    })
    .unwrap();
    workspace_task_link_add_impl(&db, &project_id, TASK).unwrap();
    (db, project_id, plan_id, feature_id)
}

fn add_plan_link(db: &Db, project_id: &str, phase_id: &str, milestone_id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO task_plan_links
                (id, project_id, task_id, phase_id, milestone_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                TASK,
                phase_id,
                milestone_id,
                now_iso()
            ],
        )?;
        Ok(())
    })
    .unwrap();
}

fn add_milestone(db: &Db, plan_id: &str, node_id: &str, kind: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO planning_milestones
                (id, project_id, name, kind, created_at, updated_at)
             VALUES (?1, ?2, ?1, ?3, ?4, ?4)",
            params![node_id, plan_id, kind, now_iso()],
        )?;
        Ok(())
    })
    .unwrap();
}

fn assert_requires_feature_unlink(db: &Db, project_id: &str) {
    match workspace_task_unlink_impl(db, project_id, TASK).unwrap_err() {
        // 第三轮起用独立业务码区分「最后一个项目任务来源被功能关系阻塞」；
        // 面向用户的中文文案保持不变。
        AppError::TaskLinkBlockedByFeature(message) | AppError::Validation(message) => {
            assert!(message.contains("先解除对应功能关联"))
        }
        other => panic!("expected blocked-by-feature error, got {other}"),
    }
}

#[test]
fn last_source_block_returns_stable_business_code_and_keeps_chinese_message() {
    let (db, project_id, _, feature_id) = setup();
    planning::add_feature_task_link_impl(&db, &project_id, &feature_id, TASK, "implements", "qa")
        .unwrap();
    let error = workspace_task_unlink_impl(&db, &project_id, TASK).unwrap_err();
    let payload = serde_json::to_value(&error).unwrap();
    assert_eq!(payload["code"], "TASK_LINK_BLOCKED_BY_FEATURE");
    assert_eq!(payload["category"], "validation");
    assert_eq!(payload["retryable"], false);
    assert_eq!(
        payload["message"],
        "此任务仍关联本项目的功能，且没有其他有效项目任务来源；请先解除对应功能关联"
    );
    // 阻塞错误不会顺手删除关系，也不是可重试的瞬时失败。
    assert_eq!(
        planning::list_feature_task_links_impl(&db, &project_id, &feature_id)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        workspace_task_link_list_impl(&db, &project_id)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn no_feature_relation_allows_workspace_unlink() {
    let (db, project_id, _, _) = setup();
    workspace_task_unlink_impl(&db, &project_id, TASK).unwrap();
    assert!(workspace_task_link_list_impl(&db, &project_id)
        .unwrap()
        .is_empty());
    assert!(matches!(
        workspace_task_unlink_impl(&db, &project_id, TASK).unwrap_err(),
        AppError::NotFound(_)
    ));
}

#[test]
fn rejects_last_project_source_without_changing_any_relation() {
    let (db, project_id, _, feature_id) = setup();
    let (other, _, _) = setup_project(&db, "另一个项目");
    add_plan_link(&db, &other, "", "");
    let link = planning::add_feature_task_link_impl(
        &db,
        &project_id,
        &feature_id,
        TASK,
        "implements",
        "qa",
    )
    .unwrap();
    let before = workspace_task_link_list_impl(&db, &project_id).unwrap();

    assert_requires_feature_unlink(&db, &project_id);

    let workspace_links = workspace_task_link_list_impl(&db, &project_id).unwrap();
    assert_eq!(workspace_links.len(), 1);
    assert_eq!(workspace_links[0].created_at, before[0].created_at);
    assert_eq!(workspace_links[0].task_id, TASK);
    let feature_links =
        planning::list_feature_task_links_impl(&db, &project_id, &feature_id).unwrap();
    assert_eq!(feature_links.len(), 1);
    assert_eq!(feature_links[0].id, link.id);
    assert_eq!(feature_links[0].task_id, TASK);
    assert_eq!(feature_links[0].relation, "implements");
    assert_eq!(feature_links[0].created_by, "qa");
    assert_eq!(feature_links[0].created_at, link.created_at);

    planning::remove_feature_task_link_impl(&db, &project_id, &feature_id, TASK, "implements")
        .unwrap();
    workspace_task_unlink_impl(&db, &project_id, TASK).unwrap();
    assert!(workspace_task_link_list_impl(&db, &project_id)
        .unwrap()
        .is_empty());
}

#[test]
fn same_project_plan_source_keeps_feature_association_and_d1_projection() {
    let (db, project_id, _, feature_id) = setup();
    let feature_link =
        planning::add_feature_task_link_impl(&db, &project_id, &feature_id, TASK, "supports", "")
            .unwrap();
    // 即使未安排到具体计划阶段，该计划关联也提供项目域归属。
    add_plan_link(&db, &project_id, "", "");
    workspace_task_unlink_impl(&db, &project_id, TASK).unwrap();
    assert!(workspace_task_link_list_impl(&db, &project_id)
        .unwrap()
        .is_empty());
    let links = planning::list_feature_task_links_impl(&db, &project_id, &feature_id).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].id, feature_link.id);
    let refs = db
        .with_read(|conn| development_workspace::task_refs(conn, &project_id))
        .unwrap();
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0].task_id, TASK);
    assert_eq!(refs[0].link_origin, "plan");
}

#[test]
fn deleting_a_plan_preserves_task_bound_via_phase_and_milestone() {
    for kind in ["phase", "milestone"] {
        let (db, project_id, _, surviving_feature_id) = setup();
        let removed_plan_id = service::create_project_plan(
            &db,
            service::CreatePlanInput {
                project_id: project_id.clone(),
                name: None,
                description: None,
                target_date: None,
                status: None,
                template_id: None,
                make_active: false,
            },
        )
        .unwrap();
        add_milestone(&db, &removed_plan_id, "node-to-delete", kind);
        if kind == "phase" {
            add_plan_link(&db, &project_id, "node-to-delete", "");
        } else {
            add_plan_link(&db, &project_id, "", "node-to-delete");
        }
        planning::add_feature_task_link_impl(
            &db,
            &project_id,
            &surviving_feature_id,
            TASK,
            "tests",
            "",
        )
        .unwrap();

        workspace_task_unlink_impl(&db, &project_id, TASK).unwrap();
        service::delete_plan(&db, &removed_plan_id).unwrap();

        let links = workspace_task_link_list_impl(&db, &project_id).unwrap();
        assert_eq!(links.len(), 1, "{kind}");
        assert_eq!(links[0].task_id, TASK);
        assert_requires_feature_unlink(&db, &project_id);
    }
}

#[test]
fn deleting_whole_project_cascades_links_but_retains_global_task() {
    let (db, project_id, _, feature_id) = setup();
    planning::add_feature_task_link_impl(&db, &project_id, &feature_id, TASK, "implements", "")
        .unwrap();
    add_plan_link(&db, &project_id, "", "");
    workspace_project_delete_impl(&db, &project_id).unwrap();

    db.with_read(|conn| {
        let actual: (i64, i64, i64, i64) = conn.query_row(
            "SELECT
                (SELECT count(*) FROM tasks WHERE id = ?2),
                (SELECT count(*) FROM workspace_task_links WHERE project_id = ?1),
                (SELECT count(*) FROM task_plan_links WHERE project_id = ?1),
                (SELECT count(*) FROM planning_feature_task_links WHERE workspace_project_id = ?1)",
            params![project_id, TASK],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )?;
        assert_eq!(actual, (1, 0, 0, 0));
        Ok(())
    })
    .unwrap();
}

#[test]
fn agent_service_guards_last_source_without_success_activity_and_preserves_idempotency() {
    use crate::agent_access::{service as agent_service, store::NoGuard, Principal, Source};

    let (db, project_id, _, feature_id) = setup();
    let link =
        planning::add_feature_task_link_impl(&db, &project_id, &feature_id, TASK, "implements", "")
            .unwrap();
    let principal = Principal::local(Source::Cli);
    let activity_count = || {
        db.with_read(|conn| {
            conn.query_row(
                "SELECT count(*) FROM agent_activity_logs
                 WHERE action = 'task.unlink' AND project_id = ?1 AND resource_id = ?2",
                params![project_id, TASK],
                |row| row.get::<_, i64>(0),
            )
            .map_err(AppError::from)
        })
        .unwrap()
    };
    let err =
        agent_service::set_project_task_link(&db, &principal, &project_id, TASK, false, &NoGuard)
            .err()
            .expect("last source must fail");
    assert!(
        matches!(err, AppError::TaskLinkBlockedByFeature(message) if message.contains("先解除对应功能关联"))
    );
    assert_eq!(activity_count(), 0);
    assert_eq!(
        workspace_task_link_list_impl(&db, &project_id)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        planning::list_feature_task_links_impl(&db, &project_id, &feature_id).unwrap()[0].id,
        link.id
    );

    planning::remove_feature_task_link_impl(&db, &project_id, &feature_id, TASK, "implements")
        .unwrap();
    for _ in 0..2 {
        let result = agent_service::set_project_task_link(
            &db,
            &principal,
            &project_id,
            TASK,
            false,
            &NoGuard,
        )
        .unwrap();
        assert!(!result.linked);
        assert_eq!(activity_count(), 1, "重复解除不能产生额外成功记录");
    }
}

#[test]
fn archived_project_allows_reading_but_blocks_both_task_link_writes() {
    let (db, project_id, _, _) = setup();
    db.with_conn(|conn| {
        conn.execute("UPDATE workspace_projects SET status = 'archived' WHERE id = ?1", params![project_id])?;
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('new-task', '候选任务', ?1, ?1)",
            params![now_iso()],
        )?;
        Ok(())
    }).unwrap();
    let check = |error| match error {
        AppError::Validation(message) => {
            assert!(message.contains("归档") && message.contains("只读"))
        }
        other => panic!("expected archived validation, got {other}"),
    };
    check(workspace_task_link_add_impl(&db, &project_id, "new-task").unwrap_err());
    check(workspace_task_unlink_impl(&db, &project_id, TASK).unwrap_err());
    let remaining = workspace_task_link_list_impl(&db, &project_id).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].task_id, TASK);
}
