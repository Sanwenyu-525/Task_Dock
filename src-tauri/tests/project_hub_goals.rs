//! 结构化项目目标 CRUD 集成测试（v126，真实 SQLite）。
//!
//! 覆盖：新增 / 编辑 / 删除 / 父子关系（含环检测与跨项目校验）/ 衡量指标 /
//! 状态 / 排序 / 归档保护 / 行级并发冲突 / 删除时的子目标级联计数。

use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;
use task_dock_lib::project_hub::service::{
    create_goal, create_project_root, delete_goal, get_snapshot, update_goal,
    CreateProjectRootInput, GoalInput, GoalPatch,
};

fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

fn count(db: &Db, sql: &str) -> i64 {
    db.with_conn(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
        .unwrap()
}

fn root_input(name: &str) -> CreateProjectRootInput {
    CreateProjectRootInput {
        name: name.into(),
        kind: "general".into(),
        description: "描述".into(),
        goal: "目标".into(),
        target_date: None,
        root_path: None,
        dev_project_id: None,
        note: None,
        template_id: None,
        plan_name: None,
        plan_description: None,
        plan_status: None,
        plan_sort_order: None,
    }
}

fn project(db: &Db, name: &str) -> String {
    create_project_root(db, root_input(name)).unwrap().id
}

fn input(title: &str) -> GoalInput {
    GoalInput {
        title: title.into(),
        note: String::new(),
        kind: None,
        metric: String::new(),
        target_value: None,
        unit: String::new(),
        status: None,
        parent_id: None,
        sort_order: None,
        priority: None,
        target_date: None,
        current_value: None,
        lifecycle_stage_key: None,
        requirement_ids: Vec::new(),
        item_ids: Vec::new(),
    }
}

fn patch(expected_revision: i64) -> GoalPatch {
    GoalPatch {
        expected_revision,
        title: None,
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
fn creating_a_goal_persists_defaults_and_orders_it_last() {
    let db = memdb();
    let project_id = project(&db, "目标项目");

    let first = create_goal(&db, &project_id, input("第一目标")).unwrap();
    assert_eq!(first.title, "第一目标");
    assert_eq!(first.kind, "goal");
    assert_eq!(first.status, "active");
    assert_eq!(first.source, "user", "维护入口写入的来源固定为 user");
    assert_eq!(first.revision, 1);
    assert_eq!(first.sort_order, 0);
    assert_eq!(first.priority, "P1");
    assert_eq!(first.target_date, None);
    assert_eq!(first.current_value, None);
    assert!(first.lifecycle_stage_key.is_empty());
    assert!(first.links.is_empty());

    let second = create_goal(&db, &project_id, input("第二目标")).unwrap();
    assert_eq!(second.sort_order, 1, "缺省排序取同项目 MAX+1");

    // 审计记录已写入。
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM project_events WHERE kind = 'goal_created'"),
        2
    );
}

#[test]
fn metric_target_value_and_unit_round_trip_and_reject_bad_numbers() {
    let db = memdb();
    let project_id = project(&db, "指标项目");

    let created = create_goal(
        &db,
        &project_id,
        GoalInput {
            metric: "完成字数".into(),
            target_value: Some(10.0),
            current_value: Some(2.5),
            unit: "万字".into(),
            ..input("带指标目标")
        },
    )
    .unwrap();
    assert_eq!(created.metric, "完成字数");
    assert_eq!(created.target_value, Some(10.0));
    assert_eq!(created.current_value, Some(2.5));
    assert_eq!(created.unit, "万字");

    // 负数与 NaN 被拒绝，不静默截断。
    let negative = create_goal(
        &db,
        &project_id,
        GoalInput {
            target_value: Some(-1.0),
            ..input("负数目标")
        },
    );
    assert!(matches!(negative, Err(AppError::Validation(_))), "{negative:?}");

    let nan = create_goal(
        &db,
        &project_id,
        GoalInput {
            target_value: Some(f64::NAN),
            ..input("NaN 目标")
        },
    );
    assert!(matches!(nan, Err(AppError::Validation(_))), "{nan:?}");

    // 显式清空目标值。
    let cleared = update_goal(
        &db,
        &project_id,
        &created.id,
        GoalPatch {
            target_value: Some(None),
            ..patch(created.revision)
        },
    )
    .unwrap();
    assert_eq!(cleared.target_value, None);
    assert_eq!(cleared.current_value, Some(2.5), "缺省当前值补丁必须保留已记录值");
    assert_eq!(cleared.metric, "完成字数", "清空目标值不动指标文本");
}

#[test]
fn parent_child_relationship_rejects_self_cross_project_and_cycles() {
    let db = memdb();
    let a = project(&db, "项目 A");
    let b = project(&db, "项目 B");

    let root_goal = create_goal(&db, &a, input("顶层目标")).unwrap();
    let child = create_goal(
        &db,
        &a,
        GoalInput {
            kind: Some("subgoal".into()),
            parent_id: Some(root_goal.id.clone()),
            ..input("子目标")
        },
    )
    .unwrap();
    assert_eq!(child.parent_id.as_deref(), Some(root_goal.id.as_str()));

    // 自引用被拒绝。
    let selfish = update_goal(
        &db,
        &a,
        &root_goal.id,
        GoalPatch {
            parent_id: Some(Some(root_goal.id.clone())),
            ..patch(root_goal.revision)
        },
    );
    assert!(matches!(selfish, Err(AppError::Validation(_))), "{selfish:?}");

    // 跨项目父目标被拒绝。
    let foreign = create_goal(&db, &b, input("B 的目标")).unwrap();
    let cross = update_goal(
        &db,
        &a,
        &child.id,
        GoalPatch {
            parent_id: Some(Some(foreign.id.clone())),
            ..patch(child.revision)
        },
    );
    assert!(matches!(cross, Err(AppError::Validation(_))), "{cross:?}");

    // 环被拒绝：让顶层目标的父指向它的子目标。
    let cycle = update_goal(
        &db,
        &a,
        &root_goal.id,
        GoalPatch {
            parent_id: Some(Some(child.id.clone())),
            ..patch(root_goal.revision)
        },
    );
    assert!(matches!(cycle, Err(AppError::Validation(_))), "{cycle:?}");

    // 不存在的父目标被拒绝。
    let missing = update_goal(
        &db,
        &a,
        &child.id,
        GoalPatch {
            parent_id: Some(Some("no-such-goal".into())),
            ..patch(child.revision)
        },
    );
    assert!(matches!(missing, Err(AppError::Validation(_))), "{missing:?}");
}

#[test]
fn parent_can_be_cleared_and_status_and_sort_order_are_editable() {
    let db = memdb();
    let project_id = project(&db, "编辑项目");
    let parent = create_goal(&db, &project_id, input("父")).unwrap();
    let child = create_goal(
        &db,
        &project_id,
        GoalInput {
            parent_id: Some(parent.id.clone()),
            ..input("子")
        },
    )
    .unwrap();

    let updated = update_goal(
        &db,
        &project_id,
        &child.id,
        GoalPatch {
            status: Some("achieved".into()),
            sort_order: Some(7),
            parent_id: Some(None),
            ..patch(child.revision)
        },
    )
    .unwrap();
    assert_eq!(updated.status, "achieved");
    assert_eq!(updated.sort_order, 7);
    assert_eq!(updated.parent_id, None, "显式 null = 设为顶层目标");
    assert_eq!(updated.revision, child.revision + 1);

    // 非法状态被拒绝。
    let invalid = update_goal(
        &db,
        &project_id,
        &child.id,
        GoalPatch {
            status: Some("done".into()),
            ..patch(updated.revision)
        },
    );
    assert!(matches!(invalid, Err(AppError::Validation(_))), "{invalid:?}");

    // 空补丁被拒绝（版本令牌不算字段）。
    let empty = update_goal(&db, &project_id, &child.id, patch(updated.revision));
    assert!(matches!(empty, Err(AppError::Validation(_))), "{empty:?}");
}

#[test]
fn deleting_a_goal_cascades_children_and_reports_the_count() {
    let db = memdb();
    let project_id = project(&db, "删除项目");
    let parent = create_goal(&db, &project_id, input("父目标")).unwrap();
    let child = create_goal(
        &db,
        &project_id,
        GoalInput {
            parent_id: Some(parent.id.clone()),
            ..input("子目标")
        },
    )
    .unwrap();
    let grandchild = create_goal(
        &db,
        &project_id,
        GoalInput {
            parent_id: Some(child.id.clone()),
            ..input("孙目标")
        },
    )
    .unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 3);

    let outcome = delete_goal(&db, &project_id, &parent.id, parent.revision).unwrap();
    assert_eq!(outcome.removed, 1);
    assert_eq!(outcome.cascaded_children, 2, "必须如实报告级联删除的子目标数量");

    // 父子链全部删除（外键 ON DELETE CASCADE）。
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 0);
    // 项目本身不受影响。
    assert_eq!(count(&db, "SELECT COUNT(*) FROM workspace_projects"), 1);
    // 审计记录保留。
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM project_events WHERE kind = 'goal_deleted'"),
        1
    );
    let _ = grandchild;
}

#[test]
fn goals_are_isolated_between_projects() {
    let db = memdb();
    let a = project(&db, "项目 A");
    let b = project(&db, "项目 B");
    let goal = create_goal(&db, &a, input("A 的目标")).unwrap();

    let edit = update_goal(
        &db,
        &b,
        &goal.id,
        GoalPatch {
            title: Some("越权改名".into()),
            ..patch(goal.revision)
        },
    );
    assert!(matches!(edit, Err(AppError::Forbidden(_))), "{edit:?}");

    let delete = delete_goal(&db, &b, &goal.id, goal.revision);
    assert!(matches!(delete, Err(AppError::Forbidden(_))), "{delete:?}");

    // A 的目标仍在，B 的快照里看不到。
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 1);
    assert!(get_snapshot(&db, &b).unwrap().goals.is_empty());
}

#[test]
fn archived_projects_reject_goal_writes() {
    let db = memdb();
    let project_id = project(&db, "归档项目");
    let goal = create_goal(&db, &project_id, input("归档前")).unwrap();

    db.with_conn(|c| {
        c.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
            rusqlite::params![project_id],
        )?;
        Ok(())
    })
    .unwrap();

    let create = create_goal(&db, &project_id, input("归档后"));
    assert!(matches!(create, Err(AppError::Validation(_))), "{create:?}");

    let edit = update_goal(
        &db,
        &project_id,
        &goal.id,
        GoalPatch {
            title: Some("改名".into()),
            ..patch(goal.revision)
        },
    );
    assert!(matches!(edit, Err(AppError::Validation(_))), "{edit:?}");

    let delete = delete_goal(&db, &project_id, &goal.id, goal.revision);
    assert!(matches!(delete, Err(AppError::Validation(_))), "{delete:?}");

    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 1);
}

#[test]
fn stale_expected_revision_is_rejected_without_overwriting() {
    let db = memdb();
    let project_id = project(&db, "并发项目");
    let goal = create_goal(&db, &project_id, input("原标题")).unwrap();

    let updated = update_goal(
        &db,
        &project_id,
        &goal.id,
        GoalPatch {
            title: Some("第一次改名".into()),
            ..patch(goal.revision)
        },
    )
    .unwrap();
    assert_eq!(updated.revision, goal.revision + 1);

    // 用过期 revision 再写：Conflict，且不覆盖已提交的值。
    let stale = update_goal(
        &db,
        &project_id,
        &goal.id,
        GoalPatch {
            title: Some("第二次改名".into()),
            ..patch(goal.revision)
        },
    );
    assert!(matches!(stale, Err(AppError::Conflict(_))), "{stale:?}");

    let title: String = db
        .with_conn(|c| {
            c.query_row("SELECT title FROM project_goals WHERE id = ?1", [&goal.id], |r| {
                r.get(0)
            })
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(title, "第一次改名", "过期写入不得覆盖已提交数据");

    // 删除同样受版本保护。
    let stale_delete = delete_goal(&db, &project_id, &goal.id, goal.revision);
    assert!(
        matches!(stale_delete, Err(AppError::Conflict(_))),
        "{stale_delete:?}"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 1);
}

#[test]
fn empty_title_is_rejected_and_source_is_never_rewritten() {
    let db = memdb();
    let project_id = project(&db, "校验项目");

    let blank = create_goal(&db, &project_id, input("   "));
    assert!(matches!(blank, Err(AppError::Validation(_))), "{blank:?}");

    // 模拟创建流程写入的 template 来源：维护命令不得改写它。
    let goal = create_goal(&db, &project_id, input("模板目标")).unwrap();
    db.with_conn(|c| {
        c.execute(
            "UPDATE project_goals SET source = 'template' WHERE id = ?1",
            rusqlite::params![goal.id],
        )?;
        Ok(())
    })
    .unwrap();

    let updated = update_goal(
        &db,
        &project_id,
        &goal.id,
        GoalPatch {
            title: Some("改过的标题".into()),
            ..patch(goal.revision)
        },
    )
    .unwrap();
    assert_eq!(updated.source, "template", "历史来源不可伪造");
}

// ── 第二轮验收：级联删除的项目隔离与脏数据环（2026-12-05）──────────────

#[test]
fn cascade_delete_aborts_when_the_tree_contains_another_project() {
    let db = memdb();
    let a = project(&db, "项目 A");
    let b = project(&db, "项目 B");
    let parent = create_goal(&db, &a, input("A 父目标")).unwrap();
    let foreign = create_goal(&db, &b, input("B 的目标")).unwrap();

    // 直接制造历史脏数据：B 的目标挂在 A 的目标下（正常写入会被拒绝）。
    db.with_conn(|c| {
        c.execute(
            "UPDATE project_goals SET parent_id = ?1 WHERE id = ?2",
            rusqlite::params![parent.id, foreign.id],
        )?;
        Ok(())
    })
    .unwrap();

    let outcome = delete_goal(&db, &a, &parent.id, parent.revision);
    assert!(matches!(outcome, Err(AppError::Conflict(_))), "{outcome:?}");

    // 中止后什么都没删：A 的父目标与 B 的子目标都还在。
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 2);
    let moved: Option<String> = db
        .with_conn(|c| {
            c.query_row(
                "SELECT parent_id FROM project_goals WHERE id = ?1",
                [&foreign.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(moved.as_deref(), Some(parent.id.as_str()));
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM project_events WHERE kind = 'goal_deleted'"),
        0,
        "中止的删除不得写审计记录"
    );
}

#[test]
fn cascade_delete_survives_a_historical_cycle_without_double_counting() {
    let db = memdb();
    let project_id = project(&db, "环项目");
    let a = create_goal(&db, &project_id, input("A")).unwrap();
    let b = create_goal(
        &db,
        &project_id,
        GoalInput {
            parent_id: Some(a.id.clone()),
            ..input("B")
        },
    )
    .unwrap();

    // 历史脏数据环：A 的父目标被写成 B（A → B → A）。
    db.with_conn(|c| {
        c.execute(
            "UPDATE project_goals SET parent_id = ?1 WHERE id = ?2",
            rusqlite::params![b.id, a.id],
        )?;
        Ok(())
    })
    .unwrap();

    let outcome = delete_goal(&db, &project_id, &a.id, a.revision).unwrap();
    assert_eq!(outcome.cascaded_children, 1, "环只计一次，不得重复计数");
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 0);
}

#[test]
fn cascade_count_matches_actual_deletions_and_keeps_unrelated_goals() {
    let db = memdb();
    let project_id = project(&db, "计数项目");
    let parent = create_goal(&db, &project_id, input("父")).unwrap();
    let child_one = create_goal(
        &db,
        &project_id,
        GoalInput { parent_id: Some(parent.id.clone()), ..input("子 1") },
    )
    .unwrap();
    let child_two = create_goal(
        &db,
        &project_id,
        GoalInput { parent_id: Some(parent.id.clone()), ..input("子 2") },
    )
    .unwrap();
    let grand_one = create_goal(
        &db,
        &project_id,
        GoalInput { parent_id: Some(child_one.id.clone()), ..input("孙 1") },
    )
    .unwrap();
    let grand_two = create_goal(
        &db,
        &project_id,
        GoalInput { parent_id: Some(child_two.id.clone()), ..input("孙 2") },
    )
    .unwrap();
    let unrelated = create_goal(&db, &project_id, input("无关目标")).unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 6);

    let outcome = delete_goal(&db, &project_id, &parent.id, parent.revision).unwrap();
    assert_eq!(outcome.removed, 1, "removed 沿用契约：只表示自身一行");
    assert_eq!(outcome.cascaded_children, 4, "2 子 + 2 孙");

    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_goals"), 1);
    let left: String = db
        .with_conn(|c| {
            c.query_row("SELECT id FROM project_goals", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(left, unrelated.id);
    let _ = (grand_one, grand_two);
}
