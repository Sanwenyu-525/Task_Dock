//! GPM-01：目标与计划（项目目标结构化字段 / 计划阶段与里程碑）集成测试。
//!
//! 直接跑真实 SQLite 迁移与 service 事务：
//! - 目标新增字段与弱引用关联、项目作用域隔离、来源删除后回退；
//! - 计划阶段（kind=phase）与里程碑（kind=milestone）的归属、删除清理和日期校验。
//!
//! 运行：`cargo test --test gpm01_goal_plan`

use rusqlite::params;
use task_dock_lib::commands::planning::{
    create_milestone_impl, create_project_impl, delete_milestone_checked_impl,
    delete_milestone_impl, list_milestones_impl,
    update_milestone_impl, MilestoneInput, MilestonePatch, ProjectInput,
};
use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;
use task_dock_lib::project_hub::service::{
    create_active_project_plan, create_goal, delete_goal, load_goal_row, load_milestones,
    load_phases, load_plan_goal_ids,
    set_plan_goals, update_goal, GoalInput, GoalPatch,
};

const NOW: &str = "2026-12-09T00:00:00+08:00";

fn insert_project(conn: &rusqlite::Connection, id: &str, name: &str) {
    conn.execute(
        "INSERT INTO workspace_projects
           (id, name, kind, status, root_path, created_at, updated_at)
         VALUES (?1, ?2, 'game', 'active', '', ?3, ?3)",
        params![id, name, NOW],
    )
    .unwrap();
}

fn insert_requirement(conn: &rusqlite::Connection, project_id: &str, id: &str, title: &str) {
    conn.execute(
        "INSERT INTO game_requirements
           (id, project_id, title, problem, goal, acceptance_criteria_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, '', '', '[]', ?4, ?4)",
        params![id, project_id, title, NOW],
    )
    .unwrap();
}

fn insert_item(conn: &rusqlite::Connection, project_id: &str, id: &str, title: &str) {
    conn.execute(
        "INSERT INTO workspace_items (id, project_id, title, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, project_id, title, NOW],
    )
    .unwrap();
}

fn goal_input() -> GoalInput {
    GoalInput {
        title: "完成核心战斗循环".into(),
        note: String::new(),
        kind: None,
        metric: "可玩遭遇数".into(),
        target_value: Some(10.0),
        unit: "个".into(),
        status: None,
        parent_id: None,
        sort_order: None,
        priority: Some("P0".into()),
        target_date: Some("2027-03-31".into()),
        current_value: Some(3.0),
        lifecycle_stage_key: Some("vertical_slice".into()),
        requirement_ids: Vec::new(),
        item_ids: Vec::new(),
    }
}

fn patch_with(revision: i64, title: Option<&str>) -> GoalPatch {
    GoalPatch {
        expected_revision: revision,
        title: title.map(str::to_string),
        note: None,
        kind: None,
        metric: None,
        target_value: None,
        unit: None,
        status: None,
        parent_id: None,
        sort_order: None,
        priority: None,
        target_date: None,
        current_value: None,
        lifecycle_stage_key: None,
        requirement_ids: None,
        item_ids: None,
    }
}

#[test]
fn goal_v164_fields_and_links_roundtrip() {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        insert_project(conn, "p1", "星港纪元");
        insert_requirement(conn, "p1", "req-1", "战斗手感");
        insert_item(conn, "p1", "item-1", "战斗原型");
        Ok(())
    })
    .unwrap();

    let mut input = goal_input();
    input.requirement_ids = vec!["req-1".into()];
    input.item_ids = vec!["item-1".into()];
    let goal = create_goal(&db, "p1", input).unwrap();
    assert_eq!(goal.priority, "P0");
    assert_eq!(goal.target_date.as_deref(), Some("2027-03-31"));
    assert_eq!(goal.current_value, Some(3.0));
    assert_eq!(goal.lifecycle_stage_key, "vertical_slice");
    assert_eq!(goal.links.len(), 2);
    assert!(goal
        .links
        .iter()
        .any(|link| link.target_kind == "requirement" && link.title.as_deref() == Some("战斗手感")));
    assert!(goal
        .links
        .iter()
        .any(|link| link.target_kind == "item" && link.title.as_deref() == Some("战斗原型")));

    let patch = GoalPatch {
        expected_revision: goal.revision,
        status: Some("achieved".into()),
        priority: Some("P2".into()),
        target_date: Some(None),
        current_value: Some(Some(10.0)),
        lifecycle_stage_key: Some(String::new()),
        requirement_ids: Some(Vec::new()),
        ..patch_with(goal.revision, None)
    };
    let updated = update_goal(&db, "p1", &goal.id, patch).unwrap();
    assert_eq!(updated.status, "achieved");
    assert_eq!(updated.priority, "P2");
    assert_eq!(updated.target_date, None, "显式 null 必须清空目标日期");
    assert_eq!(updated.current_value, Some(10.0));
    assert_eq!(updated.lifecycle_stage_key, "");
    assert_eq!(updated.revision, goal.revision + 1, "写入必须递增行级 revision");
    assert_eq!(updated.links.len(), 1, "玩家需求关联整体替换为空，制作事项保留");
    assert_eq!(updated.links[0].target_kind, "item");
}

#[test]
fn goal_new_link_to_unknown_source_rolls_back_whole_create() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        insert_project(conn, "p1", "星港纪元");
        Ok(())
    })
    .unwrap();
    let mut input = goal_input();
    input.requirement_ids = vec!["missing".into()];
    let error = create_goal(&db, "p1", input).unwrap_err();
    assert!(matches!(error, AppError::Validation(_)), "{error:?}");
    let count: i64 = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM project_goals WHERE project_id = 'p1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 0, "关联校验失败必须回滚整个新增事务");
}

#[test]
fn goal_writes_are_project_scoped_and_revision_guarded() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        insert_project(conn, "p1", "项目 A");
        insert_project(conn, "p2", "项目 B");
        Ok(())
    })
    .unwrap();
    let goal = create_goal(&db, "p1", goal_input()).unwrap();

    assert!(matches!(
        update_goal(&db, "p2", &goal.id, patch_with(goal.revision, Some("串项目"))).unwrap_err(),
        AppError::Forbidden(_)
    ));
    assert!(matches!(
        update_goal(&db, "p1", &goal.id, patch_with(goal.revision + 1, Some("过期版本"))).unwrap_err(),
        AppError::Conflict(_)
    ));
    assert!(matches!(
        delete_goal(&db, "p2", &goal.id, goal.revision).unwrap_err(),
        AppError::Forbidden(_)
    ));
    let changed =
        update_goal(&db, "p1", &goal.id, patch_with(goal.revision, Some("完成战斗原型"))).unwrap();
    assert_eq!(changed.title, "完成战斗原型");
}

#[test]
fn goal_deleted_source_keeps_link_with_missing_title() {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        insert_project(conn, "p1", "星港纪元");
        insert_requirement(conn, "p1", "req-1", "战斗手感");
        Ok(())
    })
    .unwrap();
    let mut input = goal_input();
    input.requirement_ids = vec!["req-1".into()];
    let goal = create_goal(&db, "p1", input).unwrap();
    db.with_conn(|conn| {
        conn.execute("DELETE FROM game_requirements WHERE id = 'req-1'", [])?;
        Ok(())
    })
    .unwrap();
    let goal = db
        .with_conn(|conn| load_goal_row(conn, &goal.id))
        .unwrap()
        .expect("目标仍应存在");
    assert_eq!(goal.links.len(), 1, "来源删除后弱引用保留，供用户决定是否移除");
    assert_eq!(goal.links[0].title, None, "来源删除后标题必须为空，不伪造");
}

#[test]
fn goal_invalid_stage_and_date_are_rejected() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        insert_project(conn, "p1", "星港纪元");
        Ok(())
    })
    .unwrap();
    let mut input = goal_input();
    input.lifecycle_stage_key = Some("vertical-slice".into());
    assert!(matches!(
        create_goal(&db, "p1", input.clone()).unwrap_err(),
        AppError::Validation(_)
    ));
    input.lifecycle_stage_key = Some("alpha".into());
    input.target_date = Some("2027-02-30".into());
    assert!(matches!(
        create_goal(&db, "p1", input).unwrap_err(),
        AppError::Validation(_)
    ));
}

fn phase_input(name: &str) -> MilestoneInput {
    MilestoneInput {
        name: name.into(),
        description: String::new(),
        target_date: Some("2027-06-30".into()),
        kind: Some("phase".into()),
        phase_id: None,
        start_date: Some("2027-01-01".into()),
    }
}

fn milestone_input(name: &str, phase_id: Option<String>) -> MilestoneInput {
    MilestoneInput {
        name: name.into(),
        description: String::new(),
        target_date: Some("2027-04-30".into()),
        kind: Some("milestone".into()),
        phase_id,
        start_date: None,
    }
}

fn proj_input(name: &str) -> ProjectInput {
    ProjectInput {
        name: name.into(),
        description: String::new(),
        status: None,
        target_date: None,
    }
}

#[test]
fn plan_phase_and_milestone_are_distinct_structures() {
    let db = Db::open_in_memory().unwrap();
    let p = create_project_impl(&db, proj_input("计划阶段")).unwrap();
    let phase = create_milestone_impl(&db, p.id.clone(), phase_input("垂直切片阶段")).unwrap();
    assert_eq!(phase.kind, "phase");
    assert_eq!(phase.start_date.as_deref(), Some("2027-01-01"));
    assert_eq!(phase.phase_id, None);

    let milestone = create_milestone_impl(
        &db,
        p.id.clone(),
        milestone_input("可玩关卡完成", Some(phase.id.clone())),
    )
    .unwrap();
    assert_eq!(milestone.kind, "milestone");
    assert_eq!(milestone.phase_id.as_deref(), Some(phase.id.as_str()));
    assert_eq!(milestone.start_date, None);

    let rows = list_milestones_impl(&db, p.id.clone()).unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|row| row.kind == "phase" && row.name == "垂直切片阶段"));
    assert!(rows
        .iter()
        .any(|row| row.kind == "milestone" && row.phase_id.as_deref() == Some(phase.id.as_str())));

    // 解除阶段归属仍走同一条更新命令。
    let detached = update_milestone_impl(
        &db,
        milestone.id.clone(),
        MilestonePatch {
            expected_revision: None,
            name: None,
            description: None,
            target_date: None,
            sort_order: None,
            phase_id: Some(None),
            start_date: None,
        },
    )
    .unwrap();
    assert_eq!(detached.phase_id, None);
}

#[test]
fn milestone_cannot_attach_to_foreign_or_non_phase_rows() {
    let db = Db::open_in_memory().unwrap();
    let p1 = create_project_impl(&db, proj_input("P1")).unwrap();
    let p2 = create_project_impl(&db, proj_input("P2")).unwrap();
    let foreign = create_milestone_impl(&db, p2.id.clone(), phase_input("别的项目阶段")).unwrap();
    assert!(matches!(
        create_milestone_impl(
            &db,
            p1.id.clone(),
            milestone_input("串项目里程碑", Some(foreign.id)),
        )
        .unwrap_err(),
        AppError::Validation(_)
    ));

    let plain = create_milestone_impl(&db, p1.id.clone(), milestone_input("普通里程碑", None)).unwrap();
    assert!(matches!(
        create_milestone_impl(
            &db,
            p1.id.clone(),
            milestone_input("挂到里程碑", Some(plain.id)),
        )
        .unwrap_err(),
        AppError::Validation(_)
    ));
}

#[test]
fn deleting_phase_detaches_milestones_without_deleting_them() {
    let db = Db::open_in_memory().unwrap();
    let p = create_project_impl(&db, proj_input("删除阶段")).unwrap();
    let phase = create_milestone_impl(&db, p.id.clone(), phase_input("阶段 A")).unwrap();
    let milestone = create_milestone_impl(
        &db,
        p.id.clone(),
        milestone_input("节点 A", Some(phase.id.clone())),
    )
    .unwrap();

    delete_milestone_impl(&db, phase.id.clone()).unwrap();
    let rows = list_milestones_impl(&db, p.id.clone()).unwrap();
    assert_eq!(rows.len(), 1, "删除阶段不能连带删除里程碑");
    let remaining = rows.iter().find(|row| row.id == milestone.id).unwrap();
    assert_eq!(remaining.phase_id, None, "阶段删除后必须解除归属，不能留悬挂引用");
    assert_eq!(remaining.revision, milestone.revision + 1);
}

#[test]
fn invalid_phase_dates_and_milestone_start_date_are_rejected() {
    let db = Db::open_in_memory().unwrap();
    let p = create_project_impl(&db, proj_input("日期校验")).unwrap();
    let mut input = phase_input("倒序阶段");
    input.start_date = Some("2027-07-01".into());
    input.target_date = Some("2027-06-30".into());
    assert!(matches!(
        create_milestone_impl(&db, p.id.clone(), input).unwrap_err(),
        AppError::Validation(_)
    ));

    let phase = create_milestone_impl(&db, p.id.clone(), phase_input("合法阶段")).unwrap();
    let mut bad = milestone_input("带开始日期的里程碑", Some(phase.id));
    bad.start_date = Some("2027-01-01".into());
    assert!(matches!(
        create_milestone_impl(&db, p.id.clone(), bad).unwrap_err(),
        AppError::Validation(_)
    ));
}

fn active_plan_for(db: &Db, project_id: &str) -> String {
    let revision: i64 = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT revision FROM workspace_projects WHERE id = ?1",
                params![project_id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    create_active_project_plan(
        db,
        project_id,
        revision,
        &format!("gpm01-link-{project_id}"),
    )
    .unwrap()
    .id
}

#[test]
fn plan_goal_links_are_scoped_and_cascade_on_goal_delete() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        insert_project(conn, "p1", "项目 A");
        Ok(())
    })
    .unwrap();
    let plan = active_plan_for(&db, "p1");
    let g1 = create_goal(&db, "p1", goal_input()).unwrap();
    let g2 = create_goal(&db, "p1", goal_input()).unwrap();

    let saved = set_plan_goals(&db, "p1", &plan, vec![], vec![g1.id.clone(), g2.id.clone()]).unwrap();
    assert_eq!(saved, vec![g1.id.clone(), g2.id.clone()]);
    let ids = db
        .with_conn(|conn| load_plan_goal_ids(conn, "p1", &plan))
        .unwrap();
    assert_eq!(ids, vec![g1.id.clone(), g2.id.clone()]);

    // 目标删除由外键级联清理关联，避免计划详情展示已删除目标。
    delete_goal(&db, "p1", &g1.id, g1.revision).unwrap();
    let remaining = db
        .with_conn(|conn| load_plan_goal_ids(conn, "p1", &plan))
        .unwrap();
    assert_eq!(remaining, vec![g2.id.clone()]);
}

#[test]
fn plan_goal_links_reject_foreign_goal_or_plan() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        insert_project(conn, "p1", "项目 A");
        insert_project(conn, "p2", "项目 B");
        Ok(())
    })
    .unwrap();
    let plan = active_plan_for(&db, "p1");
    let goal = create_goal(&db, "p1", goal_input()).unwrap();
    let foreign_goal = create_goal(&db, "p2", goal_input()).unwrap();
    let foreign_plan = active_plan_for(&db, "p2");

    assert!(matches!(
        set_plan_goals(&db, "p1", &plan, vec![], vec![foreign_goal.id.clone()]).unwrap_err(),
        AppError::Validation(_)
    ));
    assert!(matches!(
        set_plan_goals(&db, "p2", &plan, vec![], vec![goal.id.clone()]).unwrap_err(),
        AppError::Forbidden(_)
    ));
    assert!(matches!(
        set_plan_goals(&db, "p1", &foreign_plan, vec![], vec![goal.id.clone()]).unwrap_err(),
        AppError::Forbidden(_)
    ));
}

#[test]
fn plan_goal_links_reject_stale_sets_without_overwriting_or_emitting_events() {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        insert_project(conn, "p1", "项目 A");
        Ok(())
    })
    .unwrap();
    let plan = active_plan_for(&db, "p1");
    let first = create_goal(&db, "p1", goal_input()).unwrap();
    let second = create_goal(&db, "p1", goal_input()).unwrap();
    let original = vec![first.id.clone(), second.id.clone()];
    let kept = vec![second.id.clone()];
    let load = || db.with_read(|conn| load_plan_goal_ids(conn, "p1", &plan)).unwrap();
    let event_count = || {
        db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM project_events WHERE project_id = ?1 AND kind = ?2",
                params!["p1", "plan_goals_updated"],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .unwrap()
    };

    set_plan_goals(&db, "p1", &plan, vec![], original.clone()).unwrap();
    // Another editor may have the same baseline in a different display order.
    let reversed = original.iter().rev().cloned().collect();
    set_plan_goals(&db, "p1", &plan, reversed, kept.clone()).unwrap();
    let count = event_count();
    assert!(matches!(
        set_plan_goals(&db, "p1", &plan, original, vec![first.id.clone()]),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        set_plan_goals(&db, "p1", &plan, vec![], vec![]),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(load(), kept);
    assert_eq!(event_count(), count);

    // A cascade can make an expected goal disappear. It still means a stale baseline.
    delete_goal(&db, "p1", &second.id, second.revision).unwrap();
    assert!(matches!(
        set_plan_goals(&db, "p1", &plan, kept, vec![first.id]),
        Err(AppError::Conflict(_))
    ));
    assert!(load().is_empty());
    assert_eq!(event_count(), count);
}

/// The workspace and the independent planning list must agree on row revisions.
#[test]
fn phase_and_milestone_revision_conflicts_preserve_latest_data() {
    let db = Db::open_in_memory().unwrap();
    let plan = create_project_impl(&db, proj_input("版本保护")).unwrap();
    let phase = create_milestone_impl(&db, plan.id.clone(), phase_input("原阶段")).unwrap();
    let milestone = create_milestone_impl(
        &db,
        plan.id.clone(),
        milestone_input("原里程碑", Some(phase.id.clone())),
    )
    .unwrap();
    let latest_phase = update_milestone_impl(
        &db,
        phase.id.clone(),
        serde_json::from_value(serde_json::json!({
            "name": "新阶段", "expectedRevision": phase.revision,
        })).unwrap(),
    ).unwrap();
    let latest_milestone = update_milestone_impl(
        &db,
        milestone.id.clone(),
        serde_json::from_value(serde_json::json!({
            "name": "新里程碑", "expected_revision": milestone.revision,
        })).unwrap(),
    ).unwrap();
    for row in [&phase, &milestone] {
        let error = update_milestone_impl(
            &db,
            row.id.clone(),
            serde_json::from_value(serde_json::json!({
                "name": "过时尝试", "expected_revision": row.revision,
            })).unwrap(),
        ).unwrap_err();
        assert!(matches!(error, AppError::Conflict(_)));
        assert!(matches!(
            delete_milestone_checked_impl(&db, row.id.clone(), Some(row.revision)),
            Err(AppError::Conflict(_))
        ));
    }
    db.with_read(|conn| {
        let root: String = conn.query_row(
            "SELECT workspace_project_id FROM planning_projects WHERE id=?1",
            [&plan.id],
            |r| r.get(0),
        )?;
        let phases = load_phases(conn, &root, Some(&plan.id))?;
        let milestones = load_milestones(conn, Some(&plan.id))?;
        assert_eq!(phases.len(), 1);
        assert_eq!(phases[0].name, "新阶段");
        assert_eq!(phases[0].revision, latest_phase.revision);
        assert_eq!(milestones.len(), 1);
        assert_eq!(milestones[0].name, "新里程碑");
        assert_eq!(milestones[0].phase_id.as_deref(), Some(phase.id.as_str()));
        assert_eq!(milestones[0].revision, latest_milestone.revision);
        Ok(())
    }).unwrap();

    delete_milestone_checked_impl(&db, phase.id, Some(latest_phase.revision)).unwrap();
    assert!(matches!(
        delete_milestone_checked_impl(
            &db, milestone.id.clone(), Some(latest_milestone.revision),
        ),
        Err(AppError::Conflict(_))
    ), "detach must invalidate cached child editors");
    let after = list_milestones_impl(&db, plan.id).unwrap();
    assert_eq!(after.len(), 1);
    assert_eq!(after[0].phase_id, None);
    assert_eq!(after[0].revision, latest_milestone.revision + 1);
    delete_milestone_checked_impl(&db, milestone.id, Some(after[0].revision)).unwrap();
}

#[test]
fn concurrent_updates_on_one_phase_revision_have_one_winner() {
    let db = Db::open_in_memory().unwrap();
    let plan = create_project_impl(&db, proj_input("并发版本保护")).unwrap();
    let phase = create_milestone_impl(&db, plan.id.clone(), phase_input("原阶段")).unwrap();
    let barrier = std::sync::Barrier::new(2);
    let outcomes = std::thread::scope(|scope| {
        let write = |name: &'static str| {
            barrier.wait();
            update_milestone_impl(
                &db,
                phase.id.clone(),
                serde_json::from_value(serde_json::json!({
                    "name": name, "expected_revision": phase.revision,
                })).unwrap(),
            )
        };
        let first = scope.spawn(move || write("并发 A"));
        let second = scope.spawn(move || write("并发 B"));
        [first.join().unwrap(), second.join().unwrap()]
    });
    let winners: Vec<_> = outcomes.iter().filter_map(|result| result.as_ref().ok()).collect();
    assert_eq!(winners.len(), 1);
    assert_eq!(outcomes.iter().filter(|result| matches!(result, Err(AppError::Conflict(_)))).count(), 1);
    let rows = list_milestones_impl(&db, plan.id).unwrap();
    assert_eq!(rows[0].name, winners[0].name);
    assert_eq!(rows[0].revision, phase.revision + 1);
}


fn assert_phase_milestone_archived_scope_is_read_only(archive_root: bool) {
    let db = Db::open_in_memory().unwrap();
    let plan = create_project_impl(&db, proj_input("归档写保护")).unwrap();
    let phase = create_milestone_impl(&db, plan.id.clone(), phase_input("现有阶段")).unwrap();
    let milestone = create_milestone_impl(
        &db,
        plan.id.clone(),
        milestone_input("现有里程碑", Some(phase.id.clone())),
    )
    .unwrap();

    db.with_conn(|conn| {
        let sql = if archive_root {
            "UPDATE workspace_projects SET status = 'archived'
             WHERE id = (SELECT workspace_project_id FROM planning_projects WHERE id = ?1)"
        } else {
            "UPDATE planning_projects SET archived = 1 WHERE id = ?1"
        };
        assert_eq!(conn.execute(sql, params![plan.id])?, 1);
        Ok(())
    })
    .unwrap();
    let read_rows = || {
        let rows = list_milestones_impl(&db, plan.id.clone()).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows.iter()
                .find(|row| row.id == milestone.id)
                .unwrap()
                .phase_id
                .as_deref(),
            Some(phase.id.as_str())
        );
        serde_json::to_value(rows).unwrap()
    };
    let original = read_rows();
    for input in [
        phase_input("不可创建的新阶段"),
        milestone_input("不可创建的新里程碑", Some(phase.id.clone())),
    ] {
        assert!(matches!(
            create_milestone_impl(&db, plan.id.clone(), input),
            Err(AppError::Forbidden(_))
        ));
    }
    for row in [&phase, &milestone] {
        for expected_revision in [Some(row.revision), Some(row.revision + 1), None] {
            let patch = serde_json::from_value(serde_json::json!({
                "name": "不可修改",
                "expected_revision": expected_revision,
            }))
            .unwrap();
            assert!(matches!(
                update_milestone_impl(&db, row.id.clone(), patch),
                Err(AppError::Forbidden(_))
            ));
            assert!(matches!(
                delete_milestone_checked_impl(&db, row.id.clone(), expected_revision),
                Err(AppError::Forbidden(_))
            ));
        }
    }
    assert_eq!(read_rows(), original, "blocked writes must preserve rows and links");
}

#[test]
fn archived_plan_keeps_phases_and_milestones_readable_but_blocks_all_writes() {
    assert_phase_milestone_archived_scope_is_read_only(false);
}

#[test]
fn archived_root_keeps_phases_and_milestones_readable_but_blocks_all_writes() {
    assert_phase_milestone_archived_scope_is_read_only(true);
}

#[test]
fn unlinked_legacy_plan_keeps_phase_and_milestone_writes_compatible() {
    for root in [None, Some("")] {
        let db = Db::open_in_memory().unwrap();
        let plan = create_project_impl(&db, proj_input("无项目根的旧计划")).unwrap();
        db.with_conn(|conn| {
            assert_eq!(
                conn.execute(
                    "UPDATE planning_projects SET workspace_project_id = ?2 WHERE id = ?1",
                    params![plan.id, root],
                )?,
                1
            );
            Ok(())
        })
        .unwrap();

        let phase = create_milestone_impl(&db, plan.id.clone(), phase_input("旧阶段")).unwrap();
        let milestone = create_milestone_impl(
            &db,
            plan.id.clone(),
            milestone_input("旧里程碑", Some(phase.id.clone())),
        )
        .unwrap();
        for row in [milestone, phase] {
            let patch = serde_json::from_value(serde_json::json!({"name": "兼容修改"})).unwrap();
            let latest = update_milestone_impl(&db, row.id.clone(), patch).unwrap();
            assert_eq!(latest.name, "兼容修改");
            assert_eq!(latest.revision, row.revision + 1);
            assert!(matches!(
                delete_milestone_checked_impl(&db, row.id.clone(), Some(row.revision)),
                Err(AppError::Conflict(_))
            ));
            delete_milestone_impl(&db, row.id).unwrap();
        }
        assert!(list_milestones_impl(&db, plan.id).unwrap().is_empty());
    }
}


fn assert_planning_stage_owner_boundary(use_legacy_owner: bool, owner: Option<&str>) {
    let db = Db::open_in_memory().unwrap();
    let plan = create_project_impl(&db, proj_input("计划所有权边界")).unwrap();
    let phase = create_milestone_impl(&db, plan.id.clone(), phase_input("已保存阶段")).unwrap();
    let milestone = create_milestone_impl(
        &db,
        plan.id.clone(),
        milestone_input("已保存里程碑", Some(phase.id.clone())),
    )
    .unwrap();
    db.with_conn(|conn| {
        insert_project(conn, &plan.id, "同 ID 的项目根");
        if use_legacy_owner {
            assert_eq!(
                conn.execute(
                    "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
                    params![plan.id],
                )?,
                1
            );
        }
        assert_eq!(
            conn.execute(
                "UPDATE planning_projects SET workspace_project_id = ?2 WHERE id = ?1",
                params![plan.id, owner],
            )?,
            1
        );
        Ok(())
    })
    .unwrap();

    let read_rows = || serde_json::to_value(list_milestones_impl(&db, plan.id.clone()).unwrap()).unwrap();
    let read_roots = || {
        db.with_read(|conn| {
            let mut stmt = conn.prepare("SELECT id FROM workspace_projects ORDER BY id")?;
            let roots = stmt
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(roots)
        })
        .unwrap()
    };
    let before_rows = read_rows();
    let before_roots = read_roots();
    let assert_rejected = |error| {
        if use_legacy_owner {
            assert!(matches!(error, AppError::Forbidden(_)), "{error:?}");
        } else {
            assert!(matches!(error, AppError::NotFound(_)), "{error:?}");
        }
    };
    for input in [
        phase_input("不可创建的新阶段"),
        milestone_input("不可创建的新里程碑", Some(phase.id.clone())),
    ] {
        assert_rejected(create_milestone_impl(&db, plan.id.clone(), input).unwrap_err());
    }
    for row in [&phase, &milestone] {
        let patch = serde_json::from_value(serde_json::json!({
            "name": "不可修改",
            "expected_revision": row.revision,
        }))
        .unwrap();
        assert_rejected(update_milestone_impl(&db, row.id.clone(), patch).unwrap_err());
        assert_rejected(delete_milestone_checked_impl(&db, row.id.clone(), Some(row.revision)).unwrap_err());
    }
    assert_eq!(read_rows(), before_rows);
    assert_eq!(read_roots(), before_roots, "must not create a missing owner");
}

#[test]
fn missing_explicit_plan_owner_is_not_created_or_replaced_by_same_id_root() {
    assert_planning_stage_owner_boundary(false, Some("missing-explicit-root"));
}

#[test]
fn archived_same_id_legacy_root_blocks_phase_and_milestone_writes() {
    for owner in [None, Some("")] {
        assert_planning_stage_owner_boundary(true, owner);
    }
}

fn schedule_test_owner(conn: &rusqlite::Connection, plan_id: &str) -> String {
    conn.query_row(
        "SELECT workspace_project_id FROM planning_projects WHERE id = ?1",
        [plan_id],
        |row| row.get(0),
    )
    .unwrap()
}

fn schedule_test_task(conn: &rusqlite::Connection, id: &str) {
    conn.execute(
        "INSERT INTO tasks(id,title,created_at,updated_at) VALUES (?1,?1,?2,?2)",
        params![id, NOW],
    )
    .unwrap();
}

fn schedule_test_link(conn: &rusqlite::Connection, id: &str, root: &str, task: &str, phase: &str, milestone: &str) {
    conn.execute(
        "INSERT INTO task_plan_links(id,task_id,project_id,phase_id,milestone_id,created_at)
         VALUES (?1,?2,?3,?4,?5,?6)",
        params![id, task, root, phase, milestone, NOW],
    )
    .unwrap();
}

#[test]
fn deleting_schedule_keeps_tasks_and_valid_remaining_links() {
    let db = Db::open_in_memory().unwrap();
    let p = create_project_impl(&db, proj_input("排期清理")).unwrap();
    let phase = create_milestone_impl(&db, p.id.clone(), phase_input("阶段")).unwrap();
    let other = create_milestone_impl(&db, p.id.clone(), phase_input("保留阶段")).unwrap();
    let m = create_milestone_impl(&db, p.id.clone(), milestone_input("子里程碑", Some(phase.id.clone()))).unwrap();
    let root = db.with_transaction(|c| {
        let root = schedule_test_owner(c, &p.id);
        for task in ["task-both", "task-phase", "task-milestone"] {
            schedule_test_task(c, task);
        }
        schedule_test_link(c, "preserved", &root, "task-both", "", &m.id);
        schedule_test_link(c, "duplicate", &root, "task-both", &phase.id, &m.id);
        schedule_test_link(c, "unscheduled", &root, "task-phase", &phase.id, "");
        c.execute(
            "INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,created_at,updated_at)
             VALUES ('schedule-issue',?1,?2,'feature','保留关联的需求',?3,?3)",
            params![p.id, root, NOW],
        )?;
        c.execute(
            "INSERT INTO collab_issue_task_links(id,workspace_project_id,issue_id,task_id,relation,created_by,created_at)
             VALUES ('schedule-issue-task',?1,'schedule-issue','task-phase','handled_by','local-user',?2)",
            params![root, NOW],
        )?;

        schedule_test_link(c, "only-phase-after", &root, "task-milestone", &other.id, &m.id);
        Ok(root)
    }).unwrap();
    delete_milestone_checked_impl(&db, phase.id.clone(), Some(phase.revision)).unwrap();
    let detached = list_milestones_impl(&db, p.id.clone()).unwrap().into_iter().find(|row| row.id == m.id).unwrap();
    assert_eq!(detached.phase_id, None);
    assert_eq!(detached.revision, m.revision + 1);
    db.with_read(|c| {
        assert_eq!(c.query_row("SELECT COUNT(*) FROM task_plan_links WHERE phase_id=?1", [&phase.id], |r| r.get::<_,i64>(0))?, 0);
        assert_eq!(c.query_row("SELECT id FROM task_plan_links WHERE project_id=?1 AND task_id='task-both'", [&root], |r| r.get::<_,String>(0))?, "preserved");
        assert!(c.query_row("SELECT EXISTS(SELECT 1 FROM workspace_task_links WHERE project_id=?1 AND task_id='task-phase')", [&root], |r| r.get::<_,bool>(0))?);
        assert!(c.query_row("SELECT EXISTS(SELECT 1 FROM collab_issue_task_links WHERE id='schedule-issue-task')", [], |r| r.get::<_,bool>(0))?);
        Ok(())
    }).unwrap();
    delete_milestone_checked_impl(&db, m.id.clone(), Some(detached.revision)).unwrap();
    db.with_read(|c| {
        assert_eq!(c.query_row("SELECT COUNT(*) FROM tasks WHERE id IN ('task-both','task-phase','task-milestone')", [], |r| r.get::<_,i64>(0))?, 3);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM workspace_task_links WHERE project_id=?1 AND task_id IN ('task-both','task-phase')", [&root], |r| r.get::<_,i64>(0))?, 2);
        let remaining: (String,String) = c.query_row("SELECT phase_id,milestone_id FROM task_plan_links WHERE project_id=?1 AND task_id='task-milestone'", [&root], |r| Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(remaining, (other.id.clone(),String::new()));
        Ok(())
    }).unwrap();
}

#[test]
fn deleting_schedule_does_not_overwrite_cross_project_slot_or_partially_cleanup() {
    let db = Db::open_in_memory().unwrap();
    let p = create_project_impl(&db, proj_input("本项目")).unwrap();
    let foreign = create_project_impl(&db, proj_input("外项目")).unwrap();
    let phase = create_milestone_impl(&db, p.id.clone(), phase_input("阶段")).unwrap();
    let m = create_milestone_impl(&db, p.id.clone(), milestone_input("子里程碑", Some(phase.id.clone()))).unwrap();
    let root = db.with_transaction(|c| {
        let root = schedule_test_owner(c, &p.id);
        let foreign = schedule_test_owner(c, &foreign.id);
        for task in ["task-early", "task-shared"] {
            schedule_test_task(c, task);
        }
        schedule_test_link(c, "a-stage-only", &root, "task-early", &phase.id, "");
        schedule_test_link(c, "z-stage-and-milestone", &root, "task-shared", &phase.id, &m.id);
        schedule_test_link(c, "foreign-occupied", &foreign, "task-shared", "", &m.id);
        Ok(root)
    }).unwrap();
    for revision in [phase.revision + 1, phase.revision] {
        assert!(matches!(delete_milestone_checked_impl(&db, phase.id.clone(), Some(revision)), Err(AppError::Conflict(_))));
    }
    let snapshot = list_milestones_impl(&db, p.id).unwrap();
    assert!(snapshot.iter().any(|row| row.id == phase.id));
    let child = snapshot.iter().find(|row| row.id == m.id).unwrap();
    assert_eq!(child.phase_id.as_deref(), Some(phase.id.as_str()));
    assert_eq!(child.revision, m.revision);
    db.with_read(|c| {
        assert_eq!(c.query_row("SELECT COUNT(*) FROM task_plan_links", [], |r| r.get::<_,i64>(0))?, 3);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM workspace_task_links WHERE project_id=?1", [&root], |r| r.get::<_,i64>(0))?, 0);
        Ok(())
    }).unwrap();
}

#[test]
fn deleting_a_phase_removes_only_its_own_project_dependency_edges() {
    let db = Db::open_in_memory().unwrap();
    let plan = create_project_impl(&db, proj_input("阶段依赖")).unwrap();
    let foreign = create_project_impl(&db, proj_input("外项目")).unwrap();
    let phase = create_milestone_impl(&db, plan.id.clone(), phase_input("待删除阶段")).unwrap();
    let before = create_milestone_impl(&db, plan.id.clone(), phase_input("前置阶段")).unwrap();
    let after = create_milestone_impl(&db, plan.id.clone(), phase_input("后续阶段")).unwrap();
    db.with_transaction(|conn| {
        let root = schedule_test_owner(conn, &plan.id);
        let other_root = schedule_test_owner(conn, &foreign.id);
        for (id, owner, source, target) in [
            ("inbound", &root, &after.id, &phase.id),
            ("outbound", &root, &phase.id, &before.id),
            ("keep", &root, &after.id, &before.id),
            // Preserve another project's legacy weak reference; repairing it is a separate action.
            ("foreign", &other_root, &after.id, &phase.id),
        ] {
            conn.execute(
                "INSERT INTO plan_dependencies(id,project_id,phase_id,depends_on_phase_id,created_at)
                 VALUES (?1,?2,?3,?4,?5)",
                params![id, owner, source, target, NOW],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let dependencies = || {
        db.with_read(|conn| {
            let mut stmt = conn.prepare("SELECT id FROM plan_dependencies ORDER BY id")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .unwrap()
    };
    assert!(matches!(
        delete_milestone_checked_impl(&db, phase.id.clone(), Some(phase.revision + 1)),
        Err(AppError::Conflict(_))
    ));
    db.with_transaction(|conn| {
        conn.execute("UPDATE planning_projects SET archived=1 WHERE id=?1", [&plan.id])?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        delete_milestone_checked_impl(&db, phase.id.clone(), Some(phase.revision)),
        Err(AppError::Forbidden(_))
    ));
    assert_eq!(dependencies(), ["foreign", "inbound", "keep", "outbound"]);
    db.with_transaction(|conn| {
        conn.execute("UPDATE planning_projects SET archived=0 WHERE id=?1", [&plan.id])?;
        Ok(())
    })
    .unwrap();
    delete_milestone_checked_impl(&db, phase.id, Some(phase.revision)).unwrap();
    assert_eq!(dependencies(), ["foreign", "keep"]);
    let retained = list_milestones_impl(&db, plan.id).unwrap();
    assert!(retained.iter().any(|row| row.id == before.id));
    assert!(retained.iter().any(|row| row.id == after.id));
}
