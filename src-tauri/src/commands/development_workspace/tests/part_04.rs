//! 开发工作空间 P2-A1 回归：任务来源统一去重、计划阶段归属与作用域。

use super::*;

fn insert_plan(db: &Db, plan_id: &str, name: &str, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO planning_projects (id, name, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?3)",
            rusqlite::params![plan_id, name, now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn insert_phase(db: &Db, id: &str, plan_id: &str, name: &str, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO planning_milestones (id, project_id, name, kind, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'phase', ?4, ?4)",
            rusqlite::params![id, plan_id, name, now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn link_plan_task(db: &Db, id: &str, project_id: &str, task_id: &str, phase_id: &str, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO task_plan_links (id, task_id, project_id, phase_id, milestone_id, created_at)
             VALUES (?1, ?2, ?3, ?4, '', ?5)",
            rusqlite::params![id, task_id, project_id, phase_id, now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn link_manual_task(db: &Db, id: &str, project_id: &str, task_id: &str, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dws_task_links (id, project_id, task_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            rusqlite::params![id, project_id, task_id, now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

#[test]
fn task_refs_merge_three_sources_once_and_validate_active_plan_phase() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    let (pa, _parch, _pg, _dev) = seed_projects(&db, &now);

    insert_plan(&db, "plan-current", "当前计划", &now);
    insert_plan(&db, "plan-old", "旧计划", &now);
    insert_phase(&db, "phase-current", "plan-current", "当前阶段", &now);
    insert_phase(&db, "phase-old", "plan-old", "旧阶段", &now);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET active_plan_id = 'plan-current' WHERE id = 'proj-a'",
            [],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    insert_task(&db, "task-plan", "计划任务", &now);
    insert_task(&db, "task-ws", "工作空间任务", &now);
    insert_task(&db, "task-manual", "手工任务", &now);
    insert_task(&db, "task-dup", "多来源任务", &now);
    insert_task(&db, "task-both", "新旧计划任务", &now);
    link_workspace_task(&db, &pa, "task-ws", &now);
    link_workspace_task(&db, &pa, "task-dup", &now);
    link_manual_task(&db, "manual-1", &pa, "task-manual", &now);
    link_manual_task(&db, "manual-dup", &pa, "task-dup", &now);
    link_manual_task(&db, "manual-missing", &pa, "task-missing", &now);
    link_plan_task(&db, "plan-1", &pa, "task-plan", "phase-current", &now);
    link_plan_task(&db, "plan-dup", &pa, "task-dup", "phase-old", &now);
    link_plan_task(&db, "plan-both-old", &pa, "task-both", "phase-old", &now);
    link_plan_task(
        &db,
        "plan-both-current",
        &pa,
        "task-both",
        "phase-current",
        &now,
    );

    let refs = db.with_read(|conn| task_refs(conn, &pa)).unwrap();
    assert_eq!(refs.len(), 7, "同一 taskId 只能出现一次：{refs:?}");
    let by_id = |id: &str| {
        refs.iter()
            .find(|task| task.task_id == id)
            .unwrap_or_else(|| panic!("缺少任务 {id}"))
    };

    let plan = by_id("task-plan");
    assert_eq!(plan.link_origin, "plan");
    assert_eq!(plan.link_origins, vec!["plan".to_string()]);
    assert_eq!(plan.plan_phase_id.as_deref(), Some("phase-current"));
    assert!(plan.plan_phase_current);

    let dup = by_id("task-dup");
    assert_eq!(dup.link_origin, "plan");
    assert_eq!(
        dup.link_origins,
        vec![
            "plan".to_string(),
            "workspace_link".to_string(),
            "manual".to_string()
        ]
    );
    assert_eq!(dup.plan_phase_id.as_deref(), Some("phase-old"));
    assert!(
        !dup.plan_phase_current,
        "旧计划阶段保留可见但不能冒充当前阶段"
    );

    let both = by_id("task-both");
    assert_eq!(both.plan_phase_id.as_deref(), Some("phase-current"));
    assert!(both.plan_phase_current, "同时挂旧/当前阶段时应优先当前阶段");

    let ws = by_id("task-ws");
    assert_eq!(ws.link_origins, vec!["workspace_link".to_string()]);
    let manual = by_id("task-manual");
    assert_eq!(manual.link_origins, vec!["manual".to_string()]);

    let missing = by_id("task-missing");
    assert_eq!(missing.status, "missing");
    assert_eq!(
        missing.title, "task-missing",
        "弱引用目标删除后保留 ID，不伪造标题"
    );

    assert!(db
        .with_read(|conn| task_in_project_scope(conn, &pa, "task-plan"))
        .unwrap());
    assert!(!db
        .with_read(|conn| task_in_project_scope(conn, &pa, "task-outside"))
        .unwrap());
}

#[test]
fn risk_severity_is_code_driven_not_level_driven() {
    use crate::commands::development_workspace::risk::risk_severity_for_code;

    assert_eq!(risk_severity_for_code("merge_conflict"), "blocker");
    assert_eq!(risk_severity_for_code("public_file_touch"), "high");
    assert_eq!(risk_severity_for_code("task_path_overlap"), "medium");
    assert_eq!(risk_severity_for_code("detached_head"), "medium");
    assert_eq!(risk_severity_for_code("dirty_tree"), "info");
    assert_eq!(risk_severity_for_code("linked_worktree"), "info");
    assert_eq!(risk_severity_for_code("not_a_repo"), "info");
    assert_eq!(risk_severity_for_code("probe_history_unreadable"), "info");
    assert_eq!(risk_severity_for_code("path_missing"), "unknown");
    assert_eq!(risk_severity_for_code("git_unavailable"), "unknown");
    assert_eq!(risk_severity_for_code("git_status_timeout"), "unknown");
    assert_eq!(risk_severity_for_code("git_status_unavailable"), "unknown");
    assert_eq!(risk_severity_for_code("git_status_failed"), "unknown");
    assert_eq!(risk_severity_for_code("unmapped_rule"), "unknown");
}

#[test]
fn build_trace_acceptance_includes_plan_only_tasks_without_crossing_projects() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    for (project, plan, phase) in [
        ("workspace-a", "plan-a", "phase-a"),
        ("workspace-b", "plan-b", "phase-b"),
    ] {
        insert_project(&db, project, project, "active", &now);
        insert_plan(&db, plan, plan, &now);
        insert_phase(&db, phase, plan, phase, &now);
    }
    for (task, project, phase) in [
        ("only-plan", "workspace-a", "phase-a"),
        ("all-sources", "workspace-a", "phase-a"),
        ("other-project", "workspace-b", "phase-b"),
    ] {
        insert_task(&db, task, task, &now);
        link_plan_task(&db, &format!("link-{task}"), project, task, phase, &now);
        dev::dev_acceptance_record_create_impl(
            &db,
            "task".into(),
            task.into(),
            "pass".into(),
            task.into(),
            None,
            None,
            None,
            None,
        )
        .unwrap();
    }
    link_workspace_task(&db, "workspace-a", "all-sources", &now);
    link_manual_task(&db, "manual-all", "workspace-a", "all-sources", &now);
    let trace = dws_build_trace_impl(&db, "workspace-a", None).unwrap();
    assert_eq!(
        (trace.acceptance_tasks_covered, trace.acceptance_tasks_total),
        (2, 2)
    );
    assert!(trace.acceptance_error.is_none());
    let mut summaries: Vec<_> = trace
        .acceptance_records
        .iter()
        .map(|r| r.summary.as_str())
        .collect();
    summaries.sort_unstable();
    assert_eq!(summaries, ["all-sources", "only-plan"]);
    let other = dws_build_trace_impl(&db, "workspace-b", None).unwrap();
    assert_eq!(other.acceptance_records.len(), 1);
    assert_eq!(other.acceptance_records[0].summary, "other-project");
}
