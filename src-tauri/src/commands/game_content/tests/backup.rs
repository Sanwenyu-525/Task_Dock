use super::*;

#[test]
fn content_links_roundtrip_in_full_and_quick_backup() {
    let db = memdb();
    let project = make_project(&db, "关联备份项目", "game");
    let object = game_content_save_impl(
        &db,
        GameContentSaveInput {
            parameter_rows: Some(vec![parameter_input(
                "cooldown",
                "格挡冷却",
                "seconds",
                "s",
                "8",
                "2",
                "20",
            )]),
            ..save_input(&project.id, "mechanic", "格挡机制")
        },
    )
    .unwrap();
    let item = make_item(&db, &project.id, "动画：格挡姿态");
    let path =
        std::env::temp_dir().join(format!("task-dock-w1-backup-{}.png", uuid::Uuid::new_v4()));
    let asset = make_asset(&db, &project.id, &path);
    game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "item", &item.id, Some("动画")),
    )
    .unwrap();
    game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "asset", &asset.id, None),
    )
    .unwrap();
    let source_path =
        std::env::temp_dir().join(format!("task-dock-w3-backup-{}.cs", uuid::Uuid::new_v4()));
    std::fs::write(&source_path, "class Dodge {}").unwrap();
    let source_asset = game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "other".into(),
        "Dodge.cs".into(),
        source_path.to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();
    let _source_ref = game_content_implementation_create_impl(
        &db,
        GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "source".into(),
            asset_id: source_asset.id,
            role: Some("闪避状态机".into()),
        },
    )
    .unwrap();

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let dir = temp_dir("links");
        let target = dir.join("backup.json");
        write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
        let read = read_bundle(&target, &dir.join("staging")).unwrap();
        let dst = memdb();
        let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
        import_parsed_with(
            &dst,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();

        let restored =
            game_content_link_list_impl(&dst, &project.id, &object.id, None, None).unwrap();
        assert_eq!(restored.total, 2, "{kind:?} 关联丢失");
        let restored_item = restored
            .links
            .iter()
            .find(|row| row.target_kind == "item")
            .expect("事项关联");
        assert_eq!(restored_item.target_title, "动画：格挡姿态");
        assert_eq!(restored_item.role, "动画");
        assert!(restored.links.iter().any(|row| row.target_kind == "asset"));
        let restored_impl =
            game_content_implementation_list_impl(&dst, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(restored_impl.total, 1, "{kind:?} 实现引用丢失");
        assert_eq!(restored_impl.refs[0].kind, "source");
        assert_eq!(restored_impl.refs[0].role, "闪避状态机");
        assert_eq!(restored_impl.refs[0].target_status, "available");
        let restored_detail = game_content_get_impl(&dst, &object.id).unwrap();
        assert_eq!(restored_detail.parameters.len(), 1, "{kind:?} 参数行丢失");
        assert_eq!(restored_detail.parameters[0].unit, "s");

        let violations: i64 = dst
            .with_read(|conn| {
                Ok(
                    conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                        r.get(0)
                    })?,
                )
            })
            .unwrap();
        assert_eq!(violations, 0, "{kind:?} 恢复后外键存在违例");
        std::fs::remove_dir_all(dir).ok();
    }

    // 删除项目只级联两张关联表，不残留外部文件引用之外的业务数据。
    workspace_project_delete_impl(&db, &project.id).unwrap();
    let counts: (i64, i64, i64) = db
        .with_read(|conn| {
            Ok((
                conn.query_row("SELECT COUNT(*) FROM game_content_item_links", [], |r| {
                    r.get(0)
                })?,
                conn.query_row("SELECT COUNT(*) FROM game_content_asset_links", [], |r| {
                    r.get(0)
                })?,
                conn.query_row("SELECT COUNT(*) FROM game_mechanic_parameters", [], |r| {
                    r.get(0)
                })?,
            ))
        })
        .unwrap();
    assert_eq!(counts, (0, 0, 0));
}

#[test]
fn migration_v114_creates_acceptance_tables_and_backup_roundtrip() {
    let db = memdb();
    let version: i64 = db
        .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .unwrap();
    assert!(
        version >= 114,
        "迁移链应至少执行到 v114，当前 user_version={version}"
    );
    for table in [
        "game_acceptance_decisions",
        "game_acceptance_blockers",
        "game_acceptance_waivers",
        "game_release_refs",
    ] {
        let exists: bool = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master
                         WHERE type='table' AND name=?1)",
                    params![table],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(exists, "表 {table} 未创建");
        assert!(
            BACKUP_TABLES.iter().any(|rule| rule.table == table),
            "表 {table} 未登记 BACKUP_TABLES"
        );
    }

    let project = make_project(&db, "验收备份项目", "game");
    let object = game_content_save_impl(&db, save_input(&project.id, "mechanic", "冲刺")).unwrap();
    let draft = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            summary: Some("冲刺基线".into()),
            author: None,
        },
    )
    .unwrap();
    let approved = game_content_design_version_approve_impl(&db, &draft.id).unwrap();
    let blocker = game_content_acceptance_blocker_save_impl(
        &db,
        GameAcceptanceBlockerInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            severity: "P2".into(),
            title: "冲刺残影略糊".into(),
            detail: "P2 不阻断发布".into(),
            status: "open".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let waiver = game_content_acceptance_waiver_create_impl(
        &db,
        GameAcceptanceWaiverInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            target_type: "blocker".into(),
            target_id: blocker.id.clone(),
            reason: "P2 不阻断，但仍登记豁免示例".into(),
            approved_by: "制作人".into(),
            expires_at: "2027-01-31T18:00:00+08:00".into(),
        },
    );
    // P2 不是门禁阻断项，不开放豁免；这里验证 P2 拒绝而不是绕过 P1 规则。
    assert!(matches!(waiver, Err(AppError::Validation(_))));

    let decision = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: String::new(),
            conclusion: "rejected".into(),
            rationale: "无可用构建，先记录拒绝结论".into(),
            decided_by: "制作人".into(),
            ..Default::default()
        },
    );
    assert!(decision.is_err());

    let build = game_build_save_impl(
        &db,
        None,
        project.id.clone(),
        "Windows".into(),
        Some("unity".into()),
        Some("dev".into()),
        "success".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let case = game_content_test_case_save_impl(
        &db,
        GameContentTestCaseInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: Some(approved.id.clone()),
            title: "冲刺无敌帧".into(),
            steps: "冲刺穿过攻击判定".into(),
            expected: "不受伤".into(),
            mandatory: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let dir = temp_dir("w5b-backup");
    let evidence_path = dir.join("冲刺证据.png");
    std::fs::write(&evidence_path, b"png").unwrap();
    let evidence = make_asset(&db, &project.id, &evidence_path);
    game_content_test_run_create_impl(
        &db,
        GameContentTestRunInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            case_id: case.id.clone(),
            expected_case_revision: Some(1),
            build_id: build.id.clone(),
            result: "passed".into(),
            actual_result: "穿过攻击判定无伤".into(),
            evidence_asset_id: Some(evidence.id),
            executed_by: "QA".into(),
            executed_at: "2026-11-28T12:00:00+08:00".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let decision = game_content_acceptance_decision_create_impl(
        &db,
        GameAcceptanceDecisionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            design_version_id: approved.id.clone(),
            build_id: build.id.clone(),
            conclusion: "approved".into(),
            rationale: "冲刺强制用例通过".into(),
            decided_by: "制作人".into(),
            decided_at: "2026-11-28T12:10:00+08:00".into(),
            ..Default::default()
        },
    )
    .unwrap();
    game_release_ref_create_impl(
        &db,
        GameReleaseRefInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            decision_id: decision.id.clone(),
            release_name: "冲刺验收构建".into(),
            channel: "internal".into(),
            ..Default::default()
        },
    )
    .unwrap();

    for kind in [BackupKind::Full, BackupKind::Quick] {
        let dir = temp_dir("w5b-backup-bundle");
        let target = dir.join("backup.json");
        write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
        let read = read_bundle(&target, &dir.join("staging")).unwrap();
        let dst = memdb();
        let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
        import_parsed_with(
            &dst,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();
        let imported =
            game_content_acceptance_overview_impl(&dst, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(imported.decisions.len(), 1, "{kind:?} 验收决定丢失");
        assert_eq!(imported.blockers.len(), 1, "{kind:?} 阻断项丢失");
        assert_eq!(imported.release_refs.len(), 1, "{kind:?} 发布引用丢失");
        let violations: i64 = dst
            .with_read(|conn| {
                Ok(
                    conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                        r.get(0)
                    })?,
                )
            })
            .unwrap();
        assert_eq!(violations, 0, "{kind:?} 恢复后外键存在违例");
        std::fs::remove_dir_all(dir).ok();
    }
    std::fs::remove_dir_all(dir).ok();
}
