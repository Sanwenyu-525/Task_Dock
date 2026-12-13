//! 文件工作空间测试分片 02/02。

use super::*;

#[test]
fn target_date_tri_state_semantics() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let f = create_feature_impl(&db, p.id.clone(), feat_input("F")).unwrap();
    // 设置
    let f = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: None,
            priority: None,
            milestone_id: None,
            target_date: Some(Some("2026-11-20".into())),
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap();
    assert_eq!(f.target_date.as_deref(), Some("2026-11-20"));
    // 未提及 → 保持；只改标题不影响日期
    let f = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: Some("改名".into()),
            description: None,
            acceptance_criteria: None,
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap();
    assert_eq!(f.target_date.as_deref(), Some("2026-11-20"));
    assert_eq!(f.title, "改名");
    // null → 清除
    let f = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: None,
            description: None,
            acceptance_criteria: None,
            status: None,
            priority: None,
            milestone_id: None,
            target_date: Some(None),
            sort_order: None,
            expected_revision: None,
        },
    )
    .unwrap();
    assert!(f.target_date.is_none());
}

#[test]
fn expected_revision_guards_against_lost_updates() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let f = create_feature_impl(&db, p.id.clone(), feat_input("F")).unwrap();
    assert_eq!(p.revision, 1, "新建实体 revision 从 1 起步");
    assert_eq!(p.project_revision, Some(1), "新建项目根 revision 从 1 起步");
    assert_eq!(f.revision, 1);

    // 项目根：期望匹配 → 成功，根 revision +1，计划 revision 不变
    let outcome = update_project_root_impl(
        &db,
        p.id.clone(),
        crate::project_hub::service::ProjectRootPatch {
            name: Some("改名".into()),
            expected_project_revision: Some(1),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(outcome.project.revision, 2);
    assert_eq!(outcome.plan.revision, 1, "根写不消耗计划 revision");

    // 根 revision 过期 → Conflict，内容不被覆盖
    let err = update_project_root_impl(
        &db,
        p.id.clone(),
        crate::project_hub::service::ProjectRootPatch {
            name: Some("迟到写入".into()),
            expected_project_revision: Some(1),
            ..Default::default()
        },
    )
    .unwrap_err();
    match err {
        AppError::Conflict(msg) => {
            assert!(msg.contains("当前 2"), "冲突消息应带当前 revision: {msg}");
        }
        other => panic!("应返回 Conflict，实际: {other:?}"),
    }
    let current_name = db.with_read(|c| load_project_tx(c, &p.id)).unwrap().name;
    assert_eq!(current_name, "改名", "迟到的旧版本写入不得生效");

    // 项目根通用入口不传 expectedProjectRevision → Validation（不允许跳过检查）
    assert!(matches!(
        update_project_root_impl(
            &db,
            p.id.clone(),
            crate::project_hub::service::ProjectRootPatch {
                name: Some("无令牌".into()),
                ..Default::default()
            },
        )
        .unwrap_err(),
        AppError::Validation(_)
    ));

    // 计划聚合：计划 revision 独立，项目根 revision 不受影响
    let plan1 = update_plan_impl(
        &db,
        p.id.clone(),
        PlanPatch {
            execution_status: Some("in_progress".into()),
            sort_order: None,
            expected_plan_revision: Some(1),
        },
    )
    .unwrap();
    assert_eq!(plan1.revision, 2);
    let root_rev_after_plan: i64 = db
            .with_read(|c| {
                Ok(c.query_row(
                    "SELECT revision FROM workspace_projects WHERE id = (SELECT workspace_project_id FROM planning_projects WHERE id = ?1)",
                    rusqlite::params![p.id],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
    assert_eq!(root_rev_after_plan, 2, "计划写不消耗项目根 revision");
    // 计划 revision 过期 → Conflict
    assert!(matches!(
        update_plan_impl(
            &db,
            p.id.clone(),
            PlanPatch {
                execution_status: Some("paused".into()),
                sort_order: None,
                expected_plan_revision: Some(1),
            },
        )
        .unwrap_err(),
        AppError::Conflict(_)
    ));
    // 空计划补丁 → Validation，且 revision 不变
    assert!(matches!(
        update_plan_impl(
            &db,
            p.id.clone(),
            PlanPatch {
                execution_status: None,
                sort_order: None,
                expected_plan_revision: Some(2),
            },
        )
        .unwrap_err(),
        AppError::Validation(_)
    ));
    assert_eq!(
        db.with_read(|c| load_project_tx(c, &p.id))
            .unwrap()
            .revision,
        2,
        "空补丁不得推进 revision"
    );

    // 功能更新同样受 revision 保护
    let f2 = update_feature_impl(
        &db,
        f.id.clone(),
        FeaturePatch {
            title: Some("F2".into()),
            description: None,
            acceptance_criteria: None,
            status: None,
            priority: None,
            milestone_id: None,
            target_date: None,
            sort_order: None,
            expected_revision: Some(1),
        },
    )
    .unwrap();
    assert_eq!(f2.revision, 2);
    assert!(matches!(
        update_feature_impl(
            &db,
            f.id.clone(),
            FeaturePatch {
                title: Some("过期".into()),
                description: None,
                acceptance_criteria: None,
                status: None,
                priority: None,
                milestone_id: None,
                target_date: None,
                sort_order: None,
                expected_revision: Some(1),
            },
        )
        .unwrap_err(),
        AppError::Conflict(_)
    ));

    // 步骤新增/更新走功能 revision：新增成功后 revision +1，旧期望冲突
    let s = add_step_impl(&db, f.id.clone(), "步骤".into(), Some(2)).unwrap();
    assert_eq!(s.revision, 3);
    let step_id = s.steps[0].id.clone();
    assert!(matches!(
        add_step_impl(&db, f.id.clone(), "过期步骤".into(), Some(2)).unwrap_err(),
        AppError::Conflict(_)
    ));
    let s2 = update_step_impl(
        &db,
        step_id.clone(),
        StepPatch {
            title: None,
            done: Some(true),
            expected_revision: Some(3),
        },
    )
    .unwrap();
    assert_eq!(s2.revision, 4);
    assert!(matches!(
        update_step_impl(
            &db,
            step_id,
            StepPatch {
                title: None,
                done: Some(false),
                expected_revision: Some(3)
            },
        )
        .unwrap_err(),
        AppError::Conflict(_)
    ));

    // 不存在的对象按 Validation/NotFound 报错（非 Conflict）
    assert!(matches!(
        update_project_root_impl(
            &db,
            "ghost".into(),
            crate::project_hub::service::ProjectRootPatch {
                name: Some("x".into()),
                expected_project_revision: Some(1),
                ..Default::default()
            },
        )
        .unwrap_err(),
        AppError::Validation(_) | AppError::NotFound(_)
    ));
}

/// 组合更新（桌面编辑器一次改两个聚合）：两个 revision 各自校验，
/// 任一冲突整个事务回滚，不留「名称已改、状态未改」。
#[test]
fn combined_update_is_atomic_and_checks_both_aggregates() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("组合项目")).unwrap();
    assert_eq!((p.revision, p.project_revision), (1, Some(1)));

    // 两边都匹配 → 两个 revision 各自 +1，镜像同步。
    let outcome = update_project_and_plan_impl(
        &db,
        p.id.clone(),
        crate::project_hub::service::ProjectRootPatch {
            name: Some("组合改名".into()),
            description: Some("组合描述".into()),
            expected_project_revision: Some(1),
            ..Default::default()
        },
        PlanPatch {
            execution_status: Some("in_progress".into()),
            sort_order: None,
            expected_plan_revision: Some(1),
        },
    )
    .unwrap();
    assert_eq!(outcome.project.revision, 2, "根 revision +1");
    assert_eq!(outcome.plan.revision, 2, "计划 revision +1");
    assert_eq!(outcome.plan.name, "组合改名", "计划镜像同步");

    // 根令牌过期 + 计划令牌正确 → Conflict；计划字段也不得变化。
    let err = update_project_and_plan_impl(
        &db,
        p.id.clone(),
        crate::project_hub::service::ProjectRootPatch {
            name: Some("半提交".into()),
            expected_project_revision: Some(1),
            ..Default::default()
        },
        PlanPatch {
            execution_status: Some("paused".into()),
            sort_order: None,
            expected_plan_revision: Some(2),
        },
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    let after = db.with_read(|c| load_project_tx(c, &p.id)).unwrap();
    assert_eq!(after.name, "组合改名", "根字段不得被半提交");
    assert_eq!(after.status, "in_progress", "计划字段不得被半提交");
    assert_eq!((after.revision, after.project_revision), (2, Some(2)));

    // 计划令牌过期 + 根令牌正确 → Conflict；根字段也不得变化（整体回滚）。
    let err = update_project_and_plan_impl(
        &db,
        p.id.clone(),
        crate::project_hub::service::ProjectRootPatch {
            name: Some("另一根".into()),
            expected_project_revision: Some(2),
            ..Default::default()
        },
        PlanPatch {
            execution_status: Some("completed".into()),
            sort_order: None,
            expected_plan_revision: Some(1),
        },
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    let after = db.with_read(|c| load_project_tx(c, &p.id)).unwrap();
    assert_eq!(after.name, "组合改名", "计划冲突不得提交根字段");
    assert_eq!(after.status, "in_progress", "计划冲突不得提交计划字段");
    assert_eq!((after.revision, after.project_revision), (2, Some(2)));

    // 空组合补丁 → Validation（不推进任何 revision）。
    assert!(matches!(
        update_project_and_plan_impl(
            &db,
            p.id.clone(),
            Default::default(),
            PlanPatch {
                execution_status: None,
                sort_order: None,
                expected_plan_revision: None,
            },
        )
        .unwrap_err(),
        AppError::Validation(_)
    ));
}

#[test]
fn submit_for_review_updates_feature_and_note_together() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let project_id = p.id.clone();
    let mut input = feat_input("F");
    input.status = Some("in_progress".into());
    let f = create_feature_impl(&db, project_id.clone(), input).unwrap();

    let submitted = db
        .with_transaction(|conn| {
            submit_for_review_tx(
                conn,
                f.id.clone(),
                Some(f.revision),
                Some("请验收边界行为".into()),
            )
        })
        .unwrap();
    assert_eq!(submitted.status, "review");
    assert_eq!(submitted.revision, f.revision + 1);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM planning_activity WHERE kind = 'note'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM planning_activity WHERE kind = 'status_change'"
        ),
        2
    );
    assert!(matches!(
        db.with_transaction(|conn| {
            submit_for_review_tx(
                conn,
                f.id.clone(),
                Some(f.revision),
                Some("重复提交".into()),
            )
        })
        .unwrap_err(),
        AppError::Conflict(_)
    ));
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM planning_activity WHERE kind = 'note'"
        ),
        1
    );

    let mut empty_note_input = feat_input("空说明");
    empty_note_input.status = Some("in_progress".into());
    let empty_note_feature = create_feature_impl(&db, project_id, empty_note_input).unwrap();
    db.with_transaction(|conn| {
        submit_for_review_tx(
            conn,
            empty_note_feature.id.clone(),
            Some(empty_note_feature.revision),
            Some("   ".into()),
        )
    })
    .unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM planning_activity WHERE kind = 'note'"
        ),
        1
    );
}

#[test]
fn submit_for_review_rolls_back_when_note_write_fails() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let mut input = feat_input("F");
    input.status = Some("in_progress".into());
    let f = create_feature_impl(&db, p.id, input).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER fail_review_note BEFORE INSERT ON planning_activity
                 WHEN NEW.kind = 'note' BEGIN SELECT RAISE(ABORT, 'note write failed'); END;",
        )?;
        Ok(())
    })
    .unwrap();

    let result = db.with_transaction(|conn| {
        submit_for_review_tx(conn, f.id.clone(), Some(f.revision), Some("有说明".into()))
    });
    assert!(result.is_err());
    let current = db.with_read(|conn| load_feature_tx(conn, &f.id)).unwrap();
    assert_eq!(current.status, "in_progress");
    assert_eq!(current.revision, f.revision);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM planning_activity WHERE kind = 'status_change'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM planning_activity WHERE kind = 'note'"
        ),
        0
    );
}

#[test]
fn feature_agent_links_use_real_session_state_and_unlink_in_place() {
    let db = memdb();
    let project = create_project_impl(&db, proj_input("P")).unwrap();
    let feature = create_feature_impl(&db, project.id.clone(), feat_input("F")).unwrap();
    let run_started = "2026-11-06T10:11:12Z";
    db.with_transaction(|conn| {
            // `codex` 由数据库迁移预置（v2 INSERT OR IGNORE），这里直接复用，
            // 重复插入会触发 agent_sources.id 唯一约束。
            conn.execute(
                "INSERT INTO agent_sessions
                 (id, source_id, external_id, title, status, first_seen_at, last_seen_at, origin)
                 VALUES ('session-row', 'codex', 'external-session', '会话', 'waiting', ?1, ?1, 'real')",
                rusqlite::params![now_iso()],
            )?;
            conn.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, status, started_at, updated_at)
                 VALUES ('run-row', 'session-row', 'codex', 'waiting', ?1, ?1)",
                rusqlite::params![run_started],
            )?;
            conn.execute(
                "INSERT INTO feature_agent_links
                 (id, feature_id, agent_source, session_id, status, last_event_at, created_at)
                 VALUES ('known-link', ?1, 'codex', 'external-session', 'linked', ?2, '1')",
                rusqlite::params![feature.id, now_iso()],
            )?;
            conn.execute(
                "INSERT INTO feature_agent_links
                 (id, feature_id, agent_source, session_id, status, last_event_at, created_at)
                 VALUES ('unknown-link', ?1, 'missing-source', 'unknown-session', 'linked', ?2, '2')",
                rusqlite::params![feature.id, now_iso()],
            )?;
            Ok(())
        })
        .unwrap();

    let links = list_feature_agent_links_impl(&db, &feature.id).unwrap();
    assert_eq!(links.len(), 2);
    let known = links.iter().find(|link| link.id == "known-link").unwrap();
    // 来源显示名来自迁移预置的 agent_sources（id='codex'，display_name='Codex'）。
    assert_eq!(known.agent_name.as_deref(), Some("Codex"));
    assert_eq!(known.agent_status.as_deref(), Some("waiting"));
    assert_eq!(known.agent_session_id.as_deref(), Some("session-row"));
    assert_eq!(known.last_execution_at.as_deref(), Some(run_started));
    let unknown = links.iter().find(|link| link.id == "unknown-link").unwrap();
    assert!(unknown.agent_name.is_none());
    assert!(unknown.agent_status.is_none());
    assert!(unknown.agent_session_id.is_none());
    assert!(unknown.last_execution_at.is_none());

    let session_links = db
        .with_read(|conn| list_agent_feature_links_inner(conn, "codex", "external-session"))
        .unwrap();
    assert_eq!(session_links.len(), 1);
    assert_eq!(session_links[0].feature_id, feature.id);

    let project_id =
        unlink_agent_session_impl(&db, &feature.id, "codex", "external-session").unwrap();
    assert_eq!(project_id, project.id);
    let links = list_feature_agent_links_impl(&db, &feature.id).unwrap();
    assert_eq!(
        links
            .iter()
            .find(|link| link.id == "known-link")
            .unwrap()
            .status,
        "unlinked"
    );
    assert!(db
        .with_read(|conn| list_agent_feature_links_inner(conn, "codex", "external-session"))
        .unwrap()
        .is_empty());
    assert!(unlink_agent_session_impl(&db, &feature.id, "codex", "external-session").is_err());
}

#[test]
fn reorder_steps_requires_the_complete_unique_feature_order() {
    let db = memdb();
    let p = create_project_impl(&db, proj_input("P")).unwrap();
    let f = create_feature_impl(&db, p.id.clone(), feat_input("Steps")).unwrap();
    let empty = reorder_steps_impl(&db, f.id.clone(), vec![]).unwrap();
    assert!(empty.steps.is_empty());
    assert_eq!(empty.updated_at, f.updated_at);
    assert!(matches!(
        reorder_steps_impl(&db, "missing-feature".into(), vec![]),
        Err(AppError::Validation(_))
    ));

    let other = create_feature_impl(&db, p.id, feat_input("Other")).unwrap();
    let other = add_step_impl(&db, other.id, "Other step".into(), None).unwrap();
    let foreign = other.steps[0].id.clone();
    for title in ["A", "B", "C"] {
        add_step_impl(&db, f.id.clone(), title.into(), None).unwrap();
    }
    let read = || db.with_read(|conn| load_feature_tx(conn, &f.id)).unwrap();
    let original = read();
    let [a, b, c] = std::array::from_fn(|i| original.steps[i].id.clone());
    let before = serde_json::to_value(&original).unwrap();
    let invalid_cases = [
        vec![c.clone(), c.clone(), a.clone()],
        vec![c.clone(), foreign, a.clone()],
        vec![c.clone(), "missing-step".into(), a.clone()],
    ];
    for invalid in invalid_cases {
        assert!(matches!(
            reorder_steps_impl(&db, f.id.clone(), invalid),
            Err(AppError::Validation(_))
        ));
        assert_eq!(serde_json::to_value(read()).unwrap(), before);
    }
    for incomplete in [vec![c.clone(), a.clone()], vec![]] {
        assert!(matches!(
            reorder_steps_impl(&db, f.id.clone(), incomplete),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(serde_json::to_value(read()).unwrap(), before);
    }
    let expected = vec![c, a, b];
    let saved = reorder_steps_impl(&db, f.id.clone(), expected.clone()).unwrap();
    let ids = |feature: PlanningFeature| feature.steps.into_iter().map(|step| step.id).collect::<Vec<_>>();
    assert_eq!(ids(saved), expected);
    assert_eq!(ids(read()), expected);
}
