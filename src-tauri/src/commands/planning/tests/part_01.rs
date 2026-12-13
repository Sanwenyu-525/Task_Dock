//! 文件工作空间测试分片 01/02。

use super::*;

#[test]
fn project_crud_archive_and_delete_cascades() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("示例项目")).unwrap();
    assert_eq!(p.status, "planning");
    assert!(!p.archived);
    assert!(!p.stats.has_features, "空项目不得宣称 0% 进度");
    assert_eq!(p.stats.progress_percent, 0);

    let f = create_feature_impl(&db, p.id.clone(), feat_input("功能A")).unwrap();
    let s = add_step_impl(&db, f.id.clone(), "步骤1".into(), None).unwrap();
    add_note_impl(&db, p.id.clone(), Some(f.id.clone()), "开始开发".into()).unwrap();

    // 归档 → 列表默认仍返回（前端分组展示），排除归档时不返回。
    // 计划生命周期不变量（509a527）：归档唯一 active 计划必须先有未归档继任者。
    let successor_conflict = archive_project_impl(&db, p.id.clone(), true).unwrap_err();
    assert!(
        matches!(successor_conflict, AppError::Conflict(_)),
        "唯一 active 计划归档必须被拒绝，实际: {successor_conflict:?}"
    );
    let successor = crate::project_hub::service::create_project_plan(
        &db,
        crate::project_hub::service::CreatePlanInput {
            project_id: {
                let pid: String = db
                    .with_conn(|c| {
                        c.query_row(
                            "SELECT workspace_project_id FROM planning_projects WHERE id = ?1",
                            rusqlite::params![p.id],
                            |r| r.get(0),
                        )
                        .map_err(AppError::from)
                    })
                    .unwrap();
                pid
            },
            name: None,
            description: None,
            target_date: None,
            status: None,
            template_id: None,
            make_active: false,
        },
    )
    .unwrap();
    let archived = archive_project_impl(&db, p.id.clone(), true).unwrap();
    assert!(archived.archived);
    // 该列表是「每项目一行 active 计划」视图：归档当前计划后切换到继任计划，
    // 归档计划不再出现在任何视图（active 视图），项目始终有未归档计划。
    let visible = list_projects_impl(&db, Some(false)).unwrap();
    assert_eq!(visible.len(), 1, "未归档列表只剩继任计划");
    assert_ne!(visible[0].id, p.id, "归档计划不得出现在 active 视图");
    assert_eq!(list_projects_impl(&db, Some(true)).unwrap().len(), 1);
    let plan1_archived: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT archived FROM planning_projects WHERE id = ?1",
                rusqlite::params![p.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(plan1_archived, 1);
    // 恢复只清 archived、不自动激活（激活仍需显式调用）。
    archive_project_impl(&db, p.id.clone(), false).unwrap();
    let plan1_archived: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT archived FROM planning_projects WHERE id = ?1",
                rusqlite::params![p.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(plan1_archived, 0);
    // 归档期创建的继任计划用完即删（active 指针回落），让后续
    // 「最后一个计划受保护」的删除回归单计划现场。
    delete_project_impl(&db, successor).unwrap();

    // 更新项目根字段（名称/描述/目标日期）：只推进项目根 revision
    let current = db.with_read(|conn| load_project_tx(conn, &p.id)).unwrap();
    let root_rev = current.project_revision.expect("计划应带项目根 revision");
    let plan_rev = current.revision;
    assert!(
        root_rev > p.project_revision.unwrap(),
        "切换当前计划应推进根版本"
    );
    assert!(plan_rev > p.revision, "归档和恢复应推进计划版本");
    let outcome = update_project_root_impl(
        &db,
        p.id.clone(),
        crate::project_hub::service::ProjectRootPatch {
            name: Some("改名".into()),
            description: Some("描述".into()),
            target_date: Some(Some("2026-12-01".into())),
            expected_project_revision: Some(root_rev),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(outcome.project.name, "改名");
    assert_eq!(outcome.plan.name, "改名", "计划镜像同步项目根名称");
    assert_eq!(outcome.plan.target_date.as_deref(), Some("2026-12-01"));
    assert_eq!(outcome.project.revision, root_rev + 1, "根 revision +1");
    assert_eq!(outcome.plan.revision, plan_rev, "根写不得推进计划 revision");

    // 计划执行状态：只推进计划 revision
    let updated = update_plan_impl(
        &db,
        p.id.clone(),
        PlanPatch {
            execution_status: Some("in_progress".into()),
            sort_order: None,
            expected_plan_revision: Some(plan_rev),
        },
    )
    .unwrap();
    assert_eq!(updated.status, "in_progress");
    assert_eq!(updated.revision, plan_rev + 1);
    assert_eq!(updated.name, "改名", "计划写不得回滚项目根镜像");

    // 归档计划不修改项目根生命周期状态
    let project_id: String = db
        .with_conn(|c| {
            c.query_row(
                "SELECT workspace_project_id FROM planning_projects WHERE id = ?1",
                rusqlite::params![p.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    let root_status: String = db
        .with_conn(|c| {
            c.query_row(
                "SELECT status FROM workspace_projects WHERE id = ?1",
                rusqlite::params![project_id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(root_status, "active", "计划归档不得改写项目根状态");

    // 删除计划：最后一个计划受保护，项目根保留
    let err = delete_project_impl(&db, p.id.clone()).unwrap_err();
    assert!(
        matches!(err, AppError::Conflict(_)),
        "最后一个计划必须拒绝删除，实际: {err:?}"
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM workspace_projects"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM planning_projects"), 1);

    // 新增第二个计划后允许删除原计划；功能/步骤/历史级联清除，项目根仍在
    let second = crate::project_hub::service::create_project_plan(
        &db,
        crate::project_hub::service::CreatePlanInput {
            project_id: project_id.clone(),
            // 计划名称是项目名称的镜像：不传即取项目名。
            name: None,
            description: None,
            target_date: None,
            status: None,
            template_id: None,
            make_active: false,
        },
    )
    .unwrap();
    delete_project_impl(&db, p.id.clone()).unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM planning_projects"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM planning_features"), 0);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM planning_feature_steps"), 0);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM planning_activity"), 0);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM workspace_projects"), 1);
    let active: String = db
        .with_conn(|c| {
            c.query_row(
                "SELECT active_plan_id FROM workspace_projects WHERE id = ?1",
                rusqlite::params![project_id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(active, second, "删除 active 计划后应自动选继任计划");
    let _ = s;
}

#[test]
fn feature_status_changes_write_activity_and_completed_at() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let f = create_feature_impl(&db, p.id.clone(), feat_input("功能")).unwrap();
    // 创建即写入 status_change 历史
    let kinds: Vec<String> = db
        .with_conn(|c| {
            let mut st = c.prepare("SELECT kind FROM planning_activity ORDER BY rowid")?;
            let rows = st.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(kinds, vec!["status_change"]);

    let done = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: Some("completed".into()),
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap();
    assert!(
        done.completed_at.is_some(),
        "进入 completed 应记 completed_at"
    );

    // 固定一个旧时间，避免测试依赖两次更新之间的时钟精度。
    let first_completed_at = "2000-01-01T00:00:00Z";
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE planning_features SET completed_at = ?1 WHERE id = ?2",
            rusqlite::params![first_completed_at, f.id],
        )?;
        Ok(())
    })
    .unwrap();
    let retried = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: Some("completed".into()),
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: Some(done.revision),
        },
    )
    .unwrap();
    assert_eq!(retried.completed_at.as_deref(), Some(first_completed_at));
    let persisted_completed_at: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT completed_at FROM planning_features WHERE id = ?1",
                rusqlite::params![f.id],
                |row| row.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(persisted_completed_at, first_completed_at);

    let back = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: Some("review".into()),
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap();
    assert!(
        back.completed_at.is_none(),
        "离开 completed 应清除 completed_at"
    );

    // 三次状态事件：创建 + 完成 + 离开
    let n: i64 = count(
        &db,
        "SELECT COUNT(*) FROM planning_activity WHERE kind = 'status_change'",
    );
    assert_eq!(n, 3);

    // 状态非法值被拒绝
    let err = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: Some("done".into()),
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
}

#[test]
fn acceptance_criteria_roundtrip_and_status_stats() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();

    // 验收标准与步骤相互独立：创建/更新都能持久化，空串代表未填写
    let mut input = feat_input("登录系统");
    input.acceptance_criteria = "登录成功后 3 秒内进入工作台".into();
    let f = create_feature_impl(&db, p.id.clone(), input).unwrap();
    assert_eq!(f.acceptance_criteria, "登录成功后 3 秒内进入工作台");
    assert_eq!(f.step_total, 0, "验收标准不会生成开发步骤");

    let updated = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: Some("错误密码连续 5 次触发限流".into()),
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap();
    assert_eq!(updated.acceptance_criteria, "错误密码连续 5 次触发限流");

    // 项目统计补充 planned / review / paused 三类计数
    for (title, status) in [
        ("待开发", "planned"),
        ("待验收", "review"),
        ("已暂停", "paused"),
        ("已完成", "completed"),
    ] {
        let mut next = feat_input(title);
        next.status = Some(status.into());
        create_feature_impl(&db, p.id.clone(), next).unwrap();
    }
    let listed = list_projects_impl(&db, None).unwrap();
    let stats = &listed[0].stats;
    assert_eq!(stats.feature_total, 5);
    assert_eq!(stats.feature_planned, 2);
    assert_eq!(stats.feature_review, 1);
    assert_eq!(stats.feature_paused, 1);
    assert_eq!(stats.feature_completed, 1);
    assert_eq!(stats.progress_percent, 20);
}

#[test]
fn step_delete_rolls_back_when_receipt_cannot_be_read() {
    let db = memdb();
    let project = create_project_impl(&db, proj_input("P")).unwrap();
    let feature = create_feature_impl(&db, project.id, feat_input("功能")).unwrap();
    add_step_impl(&db, feature.id.clone(), "步骤 A".into(), None).unwrap();
    let before = add_step_impl(&db, feature.id.clone(), "步骤 B".into(), None).unwrap();
    let deleted_step_id = before.steps[0].id.clone();

    // Only in this in-memory DB: make the remaining row fail integer decoding after DELETE.
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_step_delete_receipt AFTER DELETE ON planning_feature_steps
             BEGIN
                 UPDATE planning_feature_steps SET done = 'not-an-integer'
                 WHERE feature_id = OLD.feature_id;
             END;",
        )?;
        Ok(())
    })
    .unwrap();

    assert!(delete_step_impl(&db, deleted_step_id).is_err());

    // Failing to assemble the response must roll back the delete, trigger and parent revision.
    let after = db
        .with_read(|conn| load_feature_tx(conn, &feature.id))
        .unwrap();
    assert_eq!(after.revision, before.revision);
    assert_eq!(after.updated_at, before.updated_at);
    assert_eq!(after.step_total, before.step_total);
    assert_eq!(after.steps[0].id, before.steps[0].id);
    assert_eq!(after.steps[1].id, before.steps[1].id);
    assert_eq!(after.step_done, before.step_done);
}

#[test]
fn step_progress_and_stats() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let f = create_feature_impl(&db, p.id.clone(), feat_input("登录系统")).unwrap();
    let s1 = add_step_impl(&db, f.id.clone(), "设计数据库".into(), None).unwrap();
    let s2 = add_step_impl(&db, f.id.clone(), "实现接口".into(), None).unwrap();
    add_step_impl(&db, f.id.clone(), "实现界面".into(), None).unwrap();

    update_step_impl(
        &db,
        s1.steps[0].id.clone(),
        StepPatch {
            title: None,
            done: Some(true),
            expected_revision: None,
        },
    )
    .unwrap();
    let f = update_step_impl(
        &db,
        s2.steps[1].id.clone(),
        StepPatch {
            title: None,
            done: Some(true),
            expected_revision: None,
        },
    )
    .unwrap();
    assert_eq!((f.step_done, f.step_total), (2, 3), "2/3 步骤完成");

    // 完成事件在历史里
    let step_events: i64 = count(
        &db,
        "SELECT COUNT(*) FROM planning_activity WHERE kind = 'step_done'",
    );
    assert_eq!(step_events, 2);

    let first_completed_at = "2000-01-01T00:00:00Z";
    let step_id = &s1.steps[0].id;
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE planning_feature_steps SET completed_at = ?1 WHERE id = ?2",
            rusqlite::params![first_completed_at, step_id],
        )?;
        Ok(())
    })
    .unwrap();
    let retried = update_step_impl(
        &db,
        step_id.clone(),
        StepPatch {
            title: None,
            done: Some(true),
            expected_revision: Some(f.revision),
        },
    )
    .unwrap();
    assert_eq!(retried.revision, f.revision + 1);
    assert_eq!(retried.steps[0].completed_at.as_deref(), Some(first_completed_at));
    let persisted: String = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT completed_at FROM planning_feature_steps WHERE id = ?1",
                rusqlite::params![step_id],
                |row| row.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(persisted, first_completed_at);
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM planning_activity WHERE kind = 'step_done'"),
        2,
        "重复标记已完成不得新增完成历史"
    );

    // 功能未完成 → 项目进度按功能算，不按步骤加权
    let listed = list_projects_impl(&db, None).unwrap();
    assert_eq!(listed[0].stats.feature_total, 1);
    assert_eq!(listed[0].stats.feature_completed, 0);
    assert_eq!(listed[0].stats.progress_percent, 0);
    assert!(listed[0].stats.has_features);

    // 功能标记完成（仍有未完成步骤）：允许，但历史如实记录
    let done = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: Some("completed".into()),
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap();
    assert_eq!(done.step_done, 2, "标记完成绝不静默改步骤");
    let msg: String = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT message FROM planning_activity WHERE kind='status_change' AND new_status='completed' ORDER BY rowid DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
    assert!(
        msg.contains("1 个未完成步骤"),
        "历史应记录未完成数：{}",
        msg
    );
    let listed = list_projects_impl(&db, None).unwrap();
    assert_eq!(listed[0].stats.progress_percent, 100);

    // 重开步骤：记一次事件；重复同值不再记
    update_step_impl(
        &db,
        s1.steps[0].id.clone(),
        StepPatch {
            title: None,
            done: Some(false),
            expected_revision: None,
        },
    )
    .unwrap();
    update_step_impl(
        &db,
        s1.steps[0].id.clone(),
        StepPatch {
            title: None,
            done: Some(false),
            expected_revision: None,
        },
    )
    .unwrap();
    let step_events: i64 = count(
        &db,
        "SELECT COUNT(*) FROM planning_activity WHERE kind = 'step_done'",
    );
    assert_eq!(step_events, 3, "重开记一次，重复同值不记");
}

#[test]
fn milestone_flow_and_cross_project_guard() {
    let db = memdb();
    let p1 = create_project_impl(&db, proj_input("P1")).unwrap();
    let p2 = create_project_impl(&db, proj_input("P2")).unwrap();
    let m = create_milestone_impl(
        &db,
        p1.id.clone(),
        MilestoneInput {
            name: "v0.1".into(),
            description: "首个可用版本".into(),
            target_date: None,
            kind: None,
            phase_id: None,
            start_date: None,
        },
    )
    .unwrap();
    let f = create_feature_impl(
        &db,
        p1.id.clone(),
        FeatureInput {
            title: "功能".into(),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: Some(m.id.clone()),
            target_date: None,
        },
    )
    .unwrap();
    assert_eq!(f.milestone_name.as_deref(), Some("v0.1"));

    // 里程碑统计
    let ms = list_milestones_impl(&db, p1.id.clone()).unwrap();
    assert_eq!((ms[0].feature_total, ms[0].feature_completed), (1, 0));

    // 跨项目里程碑被拒绝
    let err = create_feature_impl(
        &db,
        p2.id.clone(),
        FeatureInput {
            title: "功能".into(),
            description: String::new(),
            acceptance_criteria: String::new(),
            status: None,
            priority: None,
            milestone_id: Some(m.id.clone()),
            target_date: None,
        },
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));

    // 删除里程碑 → 功能关联置空，功能不丢
    delete_milestone_impl(&db, m.id.clone()).unwrap();
    let fs = list_features_impl(&db, p1.id.clone()).unwrap();
    assert_eq!(fs.len(), 1);
    assert!(fs[0].milestone_id.is_none());
}

#[test]
fn activity_pagination_is_time_desc_with_has_more() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    for i in 0..5 {
        add_note_impl(&db, p.id.clone(), None, format!("日志{}", i)).unwrap();
    }
    let page1 = activity_page_impl(&db, p.id.clone(), None, Some(2), Some(0)).unwrap();
    assert_eq!(page1.items.len(), 2);
    assert!(page1.has_more);
    let page3 = activity_page_impl(&db, p.id.clone(), None, Some(2), Some(4)).unwrap();
    assert_eq!(page3.items.len(), 1);
    assert!(!page3.has_more);
    // 时间倒序：第一页第一条是最新写入的
    assert_eq!(page1.items[0].message, "日志4");
    // 按功能过滤
    let f = create_feature_impl(&db, p.id.clone(), feat_input("F")).unwrap();
    add_note_impl(&db, p.id.clone(), Some(f.id.clone()), "功能日志".into()).unwrap();
    let filtered = activity_page_impl(&db, p.id.clone(), Some(f.id.clone()), None, None).unwrap();
    // 创建功能的 status_change + 功能日志
    assert_eq!(filtered.items.len(), 2);
    assert_eq!(filtered.items[0].kind, "note");
    assert_eq!(filtered.items[0].feature_title.as_deref(), Some("F"));
}

#[test]
fn validation_rejects_bad_input() {
    let db = memdb();
    // 空名称
    assert!(create_project_impl(&db, proj_input("  ")).is_err());
    // 非法日期
    let err = create_project_impl(
        &db,
        ProjectInput {
            name: "P".into(),
            description: String::new(),
            status: None,
            target_date: Some("2026/12/01".into()),
        },
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    // 空日志
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    assert!(add_note_impl(&db, p.id.clone(), None, "   ".into()).is_err());
    // 空步骤标题
    let f = create_feature_impl(&db, p.id.clone(), feat_input("F")).unwrap();
    assert!(add_step_impl(&db, f.id.clone(), "".into(), None).is_err());
    // 不存在的功能
    assert!(add_step_impl(&db, "nope".into(), "x".into(), None).is_err());
}
