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

fn phase_weak_ref_fixture() -> Db {
    let db = memdb();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                 VALUES ('weak-root','Dev','development','active','t0','t0'),('weak-other','Other','development','active','t0','t0');
             INSERT INTO planning_projects(id,name,workspace_project_id,created_at,updated_at)
                 VALUES ('weak-plan','Plan','weak-root','t0','t0'),('weak-other-plan','Other plan','weak-other','t0','t0');
             INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at)
                 VALUES ('weak-phase','weak-plan','Deleted stage','phase','t0','t0'),
                        ('weak-keep','weak-plan','Retained stage','phase','t0','t0'),
                        ('weak-outside','weak-other-plan','Other stage','phase','t0','t0');
             INSERT INTO project_capabilities(id,name,created_at,updated_at)
                 VALUES ('weak-cap','Capability','t0','t0'),('weak-keep-cap','Other','t0','t0'),('weak-legacy-cap','Legacy','t0','t0');
             INSERT INTO project_capability_requirements(id,project_id,capability_id,phase_id,status,impact,alternative,created_at,updated_at,revision)
                 VALUES ('weak-req','weak-root','weak-cap','weak-phase','resolved','Impact','Alternative','t0','t0',3),
                        ('weak-keep-req','weak-root','weak-keep-cap','weak-keep','open','Keep','Keep','t0','t0',5),
                        ('weak-outside-req','weak-other','weak-cap','weak-outside','resolved','Outside','Outside','t0','t0',7),
                        ('weak-legacy-req','weak-other','weak-legacy-cap','weak-phase','open','Legacy','Legacy','t0','t0',9);
             INSERT INTO project_deliverables(id,project_id,phase_id,title,target_path,status,evidence,produced_at,accepted_at,created_at,updated_at,revision,submitted_at,review_note)
                 VALUES ('weak-del','weak-root','weak-phase','Accepted','artifact','accepted','Proof','t0','t0','t0','t0',4,'t0','Reviewer note'),
                        ('weak-keep-del','weak-root','weak-keep','Keep','other','planned','Keep',NULL,NULL,'t0','t0',6,NULL,''),
                        ('weak-outside-del','weak-other','weak-outside','Outside','outside','planned','Outside',NULL,NULL,'t0','t0',8,NULL,''),
                        ('weak-legacy-del','weak-other','weak-phase','Legacy','legacy','planned','Legacy',NULL,NULL,'t0','t0',10,NULL,'');
             INSERT INTO project_events(id,project_id,kind,summary,payload_json,created_at)
                 VALUES ('weak-event','weak-root','deliverable_accepted','Accepted proof','{}','t0');"
        )?;
        Ok(())
    }).unwrap();
    db
}

/// Full persisted row values, captured without depending on DTO ordering.
fn phase_weak_ref_row(db: &Db, table: &str, id: &str) -> Vec<rusqlite::types::Value> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {table} WHERE id=?1"))?;
        let columns = stmt.column_count();
        Ok(stmt.query_row([id], |row| {
            (0..columns)
                .map(|i| row.get(i))
                .collect::<rusqlite::Result<Vec<_>>>()
        })?)
    })
    .unwrap()
}

fn phase_weak_ref_snapshot(db: &Db) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    db.with_read(|conn| {
        let mut snapshots = Vec::new();
        for table in [
            "workspace_projects",
            "planning_projects",
            "planning_milestones",
            "project_capabilities",
            "project_capability_requirements",
            "project_deliverables",
            "project_events",
            "task_plan_links",
            "workspace_task_links",
            "plan_dependencies",
        ] {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY 1,2"))?;
            let columns = stmt.column_count();
            let rows = stmt.query_map([], |row| {
                (0..columns)
                    .map(|i| row.get(i))
                    .collect::<rusqlite::Result<Vec<_>>>()
            })?;
            snapshots.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
        }
        Ok(snapshots)
    })
    .unwrap()
}

#[test]
fn delete_phase_detaches_owned_capabilities_and_deliverables_with_revision() {
    let db = phase_weak_ref_fixture();
    let keys = [
        ("project_capability_requirements", "weak-keep-req"),
        ("project_capability_requirements", "weak-outside-req"),
        ("project_capability_requirements", "weak-legacy-req"),
        ("project_deliverables", "weak-keep-del"),
        ("project_deliverables", "weak-outside-del"),
        ("project_deliverables", "weak-legacy-del"),
        ("project_events", "weak-event"),
        ("project_capabilities", "weak-cap"),
        ("planning_milestones", "weak-keep"),
        ("planning_milestones", "weak-outside"),
    ];
    let before = keys
        .iter()
        .map(|(table, id)| phase_weak_ref_row(&db, table, id))
        .collect::<Vec<_>>();
    let req_before = phase_weak_ref_row(&db, "project_capability_requirements", "weak-req");
    let deliverable_before = phase_weak_ref_row(&db, "project_deliverables", "weak-del");

    delete_milestone_checked_impl(&db, "weak-phase".into(), Some(1)).unwrap();
    assert_eq!(
        before,
        keys.iter()
            .map(|(table, id)| phase_weak_ref_row(&db, table, id))
            .collect::<Vec<_>>()
    );
    for (table, id, rev, old) in [
        ("project_capability_requirements", "weak-req", 4, req_before),
        ("project_deliverables", "weak-del", 5, deliverable_before),
    ] {
        let new = phase_weak_ref_row(&db, table, id);
        db.with_read(|conn| {
            let state: (Option<String>, i64, String) = conn.query_row(
                &format!("SELECT phase_id,revision,updated_at FROM {table} WHERE id=?1"),
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
            assert_eq!(state.0, None);
            assert_eq!(state.1, rev);
            assert_ne!(state.2, "t0");
            let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
            let columns = stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert_eq!(columns.len(), old.len());
            assert_eq!(columns.len(), new.len());
            for (i, name) in columns.iter().enumerate() {
                if !["phase_id", "revision", "updated_at"].contains(&name.as_str()) {
                    assert_eq!(
                        old[i], new[i],
                        "unexpected persisted change: {table}.{name}"
                    );
                }
            }
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM planning_milestones WHERE id='weak-phase'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(count, 0);
            Ok(())
        })
        .unwrap();
    }
}

#[test]
fn delete_phase_weak_reference_cleanup_is_atomic_on_failure() {
    let db = phase_weak_ref_fixture();
    let before = phase_weak_ref_snapshot(&db);
    assert!(matches!(
        delete_milestone_checked_impl(&db, "weak-phase".into(), Some(99)),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(before, phase_weak_ref_snapshot(&db));
    db.with_transaction(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER weak_ref_fail_delete BEFORE DELETE ON planning_milestones
            WHEN OLD.id='weak-phase' BEGIN SELECT RAISE(ABORT,'injected delete failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(delete_milestone_checked_impl(&db, "weak-phase".into(), Some(1)).is_err());
    assert_eq!(before, phase_weak_ref_snapshot(&db));
}

fn milestone_feature_cas_fixture() -> Db {
    let db = memdb();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                 VALUES ('feature-cas-root','Dev','development','active','t0','t0'),
                        ('feature-cas-outside','Other','development','active','t0','t0');
             INSERT INTO planning_projects(id,name,workspace_project_id,created_at,updated_at)
                 VALUES ('feature-cas-plan','Plan','feature-cas-root','t0','t0'),
                        ('feature-cas-other','Other','feature-cas-outside','t0','t0');
             INSERT INTO planning_milestones(id,project_id,name,kind,phase_id,created_at,updated_at)
                 VALUES ('feature-cas-phase','feature-cas-plan','Phase','phase',NULL,'t0','t0'),
                        ('feature-cas-milestone','feature-cas-plan','Milestone','milestone','feature-cas-phase','t0','t0'),
                        ('feature-cas-keep','feature-cas-plan','Keep','milestone',NULL,'t0','t0'),
                        ('feature-cas-external','feature-cas-other','Outside','milestone',NULL,'t0','t0');
             INSERT INTO planning_features(id,project_id,title,description,acceptance_criteria,status,milestone_id,completed_at,created_at,updated_at,revision)
                 VALUES ('feature-cas-f','feature-cas-plan','Original','Description','Criterion','planned','feature-cas-milestone',NULL,'t0','t0',3),
                        ('feature-cas-phase-f','feature-cas-plan','Phase feature','Phase notes','Phase criterion','planned','feature-cas-phase',NULL,'t0','t0',4),
                        ('feature-cas-done','feature-cas-plan','Complete','Keep description','Keep criterion','completed','feature-cas-milestone','t0','t0','t0',7),
                        ('feature-cas-untouched','feature-cas-plan','Keep','Keep','Keep','planned','feature-cas-keep',NULL,'t0','t0',11),
                        ('feature-cas-outside-f','feature-cas-other','Outside','Outside','Outside','planned','feature-cas-external',NULL,'t0','t0',12);
             INSERT INTO planning_feature_steps(id,feature_id,title,done,completed_at,created_at,updated_at)
                 VALUES ('feature-cas-step','feature-cas-done','Keep step',1,'t0','t0','t0');
             INSERT INTO planning_activity(id,project_id,feature_id,kind,old_status,new_status,message,created_at)
                 VALUES ('feature-cas-history','feature-cas-plan','feature-cas-done','status_change','review','completed','Keep history','t0');"
        )?;
        Ok(())
    }).unwrap();
    db
}

fn milestone_feature_row(db: &Db, id: &str) -> PlanningFeature {
    db.with_read(|conn| load_feature_tx(conn, id)).unwrap()
}

fn milestone_feature_patch(expected: i64, milestone: &str) -> FeaturePatch {
    FeaturePatch {
        title: Some("Edited title".into()),
        description: None,
        acceptance_criteria: None,
        status: None,
        priority: None,
        milestone_id: Some(Some(milestone.into())),
        target_date: None,
        sort_order: None,
        expected_revision: Some(expected),
    }
}

#[test]
fn deleting_milestone_invalidates_related_feature_revision_for_stale_edits() {
    let db = milestone_feature_cas_fixture();
    let before = milestone_feature_row(&db, "feature-cas-f");
    let completed_before = milestone_feature_row(&db, "feature-cas-done");
    let unaffected_before = [
        milestone_feature_row(&db, "feature-cas-untouched"),
        milestone_feature_row(&db, "feature-cas-outside-f"),
    ];
    delete_milestone_checked_impl(&db, "feature-cas-milestone".into(), Some(1)).unwrap();
    let detached = milestone_feature_row(&db, "feature-cas-f");
    let before_stale = serde_json::to_value(&detached).unwrap();
    assert!(matches!(
        update_feature_impl(
            &db,
            "feature-cas-f".into(),
            milestone_feature_patch(before.revision, "feature-cas-keep")
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        serde_json::to_value(milestone_feature_row(&db, "feature-cas-f")).unwrap(),
        before_stale
    );
    assert_eq!(detached.milestone_id, None);
    assert_eq!(detached.revision, before.revision + 1);
    assert_ne!(detached.updated_at, before.updated_at);
    let done = milestone_feature_row(&db, "feature-cas-done");
    assert_eq!(done.revision, completed_before.revision + 1);
    assert_eq!(done.status, completed_before.status);
    assert_eq!(done.completed_at, completed_before.completed_at);
    assert_eq!(
        done.acceptance_criteria,
        completed_before.acceptance_criteria
    );
    assert_eq!(
        serde_json::to_value(done.steps).unwrap(),
        serde_json::to_value(completed_before.steps).unwrap()
    );
    let history = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT message FROM planning_activity WHERE id='feature-cas-history'",
                [],
                |row| row.get::<_, String>(0),
            )?)
        })
        .unwrap();
    assert_eq!(history, "Keep history");
    assert_eq!(
        serde_json::to_value([
            milestone_feature_row(&db, "feature-cas-untouched"),
            milestone_feature_row(&db, "feature-cas-outside-f")
        ])
        .unwrap(),
        serde_json::to_value(unaffected_before).unwrap()
    );
    assert!(matches!(
        update_feature_impl(
            &db,
            "feature-cas-f".into(),
            milestone_feature_patch(detached.revision, "feature-cas-milestone")
        ),
        Err(AppError::Validation(_))
    ));
    let fresh = update_feature_impl(
        &db,
        "feature-cas-f".into(),
        milestone_feature_patch(detached.revision, "feature-cas-keep"),
    )
    .unwrap();
    assert_eq!(fresh.milestone_id.as_deref(), Some("feature-cas-keep"));
    assert_eq!(fresh.revision, detached.revision + 1);
}

#[test]
fn deleting_phase_preserves_child_milestone_feature_and_invalidates_direct_ref() {
    let db = milestone_feature_cas_fixture();
    let child_before = serde_json::to_value(milestone_feature_row(&db, "feature-cas-f")).unwrap();
    let direct_before = milestone_feature_row(&db, "feature-cas-phase-f");
    delete_milestone_checked_impl(&db, "feature-cas-phase".into(), Some(1)).unwrap();
    assert_eq!(
        child_before,
        serde_json::to_value(milestone_feature_row(&db, "feature-cas-f")).unwrap()
    );
    let direct = milestone_feature_row(&db, "feature-cas-phase-f");
    assert_eq!(direct.milestone_id, None);
    assert_eq!(direct.revision, direct_before.revision + 1);
    assert!(matches!(
        update_feature_impl(
            &db,
            "feature-cas-phase-f".into(),
            milestone_feature_patch(direct_before.revision, "feature-cas-keep")
        ),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn deleting_milestone_feature_detach_rolls_back_when_delete_fails() {
    let db = milestone_feature_cas_fixture();
    db.with_transaction(|conn| {
        conn.execute_batch("CREATE TRIGGER feature_cas_reject_delete BEFORE DELETE ON planning_milestones WHEN OLD.id='feature-cas-milestone' BEGIN SELECT RAISE(ABORT,'Injected failure'); END;")?;
        Ok(())
    }).unwrap();
    let before = serde_json::to_value([
        milestone_feature_row(&db, "feature-cas-f"),
        milestone_feature_row(&db, "feature-cas-done"),
    ])
    .unwrap();
    assert!(delete_milestone_checked_impl(&db, "feature-cas-milestone".into(), Some(1)).is_err());
    assert_eq!(
        before,
        serde_json::to_value([
            milestone_feature_row(&db, "feature-cas-f"),
            milestone_feature_row(&db, "feature-cas-done")
        ])
        .unwrap()
    );
}
