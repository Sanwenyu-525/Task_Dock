use super::*;

#[test]
fn design_versions_are_immutable_after_approval_and_restore_creates_new_draft() {
    let db = memdb();
    let project = make_project(&db, "设计版本项目", "game");
    let object = game_content_save_impl(
        &db,
        GameContentSaveInput {
            summary: Some("第一轮：8 秒冷却".into()),
            fields: GameContentFieldsInput {
                purpose: Some("让闪避成为高风险选择".into()),
                ..Default::default()
            },
            parameter_rows: Some(vec![parameter_input(
                "cooldown",
                "闪避冷却",
                "seconds",
                "s",
                "8",
                "2",
                "20",
            )]),
            ..save_input(&project.id, "mechanic", "闪避机制")
        },
    )
    .unwrap();

    let v1 = game_content_design_version_create_impl(
        &db,
        GameContentDesignVersionInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            summary: Some("第一轮基线".into()),
            author: Some("设计".into()),
        },
    )
    .unwrap();
    assert_eq!(v1.version_no, 1);
    assert_eq!(v1.status, "draft");
    assert_eq!(v1.content.summary, "第一轮：8 秒冷却");
    assert_eq!(v1.content.parameters[0].default_value, "8");

    let approved = game_content_design_version_approve_impl(&db, &v1.id).unwrap();
    assert_eq!(approved.status, "approved");
    assert!(!approved.approved_at.is_empty());

    let edited = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(object.id.clone()),
            summary: Some("第二轮：6 秒冷却".into()),
            fields: GameContentFieldsInput {
                purpose: Some("缩短冷却，观察闪避频率".into()),
                ..Default::default()
            },
            parameter_rows: Some(vec![parameter_input(
                "cooldown",
                "闪避冷却",
                "seconds",
                "s",
                "6",
                "2",
                "20",
            )]),
            expected_revision: Some(object.revision),
            ..save_input(&project.id, "mechanic", "闪避机制")
        },
    )
    .unwrap();
    assert_eq!(edited.fields.purpose, "缩短冷却，观察闪避频率");
    let edited_detail = game_content_get_impl(&db, &object.id).unwrap();
    assert_eq!(edited_detail.parameters[0].default_value, "6");

    let versions =
        game_content_design_version_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(versions.total, 2, "批准后编辑应自动生成新草案");
    assert_eq!(versions.versions[0].version_no, 2);
    assert_eq!(versions.versions[0].status, "draft");
    assert_eq!(versions.versions[0].content.summary, "第二轮：6 秒冷却");
    let v1_after = game_content_design_version_list_impl(&db, &project.id, &object.id, None, None)
        .unwrap()
        .versions
        .into_iter()
        .find(|row| row.version_no == 1)
        .unwrap();
    assert_eq!(v1_after.content_hash, v1.content_hash);
    assert_eq!(v1_after.content.summary, "第一轮：8 秒冷却");

    let compared =
        game_content_design_version_compare_impl(&db, &v1.id, &versions.versions[0].id).unwrap();
    assert_eq!(compared.left.version_no, 1);
    assert_eq!(compared.right.version_no, 2);

    let restored = game_content_design_version_restore_impl(
        &db,
        GameContentDesignRestoreInput {
            id: v1.id.clone(),
            expected_revision: Some(edited.revision),
        },
    )
    .unwrap();
    assert_eq!(restored.object.summary, "第一轮：8 秒冷却");
    assert_eq!(restored.object.design_status, "draft");
    assert_eq!(restored.version.version_no, 3);
    assert_eq!(restored.version.status, "draft");
    assert_eq!(
        restored.version.parent_version_id.as_deref(),
        Some(v1.id.as_str())
    );
    assert_eq!(restored.version.content.parameters[0].default_value, "8");
    let after_restore =
        game_content_design_version_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    assert_eq!(after_restore.total, 3);
    assert_eq!(after_restore.versions[0].version_no, 3);
}

#[test]
fn impact_analysis_reads_existing_items_assets_builds_and_tests() {
    let db = memdb();
    let project = make_project(&db, "影响分析项目", "game");
    let object =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "闪避机制")).unwrap();
    let item = make_item(&db, &project.id, "程序：闪避判定");
    game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "item", &item.id, Some("程序")),
    )
    .unwrap();

    let asset_dir = temp_dir("impact-asset");
    let asset_path = asset_dir.join("dodge.png");
    std::fs::write(&asset_path, b"png").unwrap();
    let asset = make_asset(&db, &project.id, &asset_path);
    game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "asset", &asset.id, Some("参考图")),
    )
    .unwrap();

    let impl_dir = temp_dir("impact-impl");
    let impl_path = impl_dir.join("DodgeState.cs");
    std::fs::write(&impl_path, b"class DodgeState {}").unwrap();
    let impl_asset = crate::commands::game_workspace::game_asset_save_impl(
        &db,
        None,
        project.id.clone(),
        "other".into(),
        "DodgeState.cs".into(),
        impl_path.to_string_lossy().into_owned(),
        None,
        None,
    )
    .unwrap();
    game_content_implementation_create_impl(
        &db,
        GameContentImplementationInput {
            project_id: project.id.clone(),
            object_id: object.id.clone(),
            kind: "source".into(),
            asset_id: impl_asset.id.clone(),
            role: Some("闪避状态机".into()),
        },
    )
    .unwrap();

    let now = now_iso();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO game_builds
                 (id, project_id, target, engine, config, status, built_at, log_path,
                  log_summary, artifact_path, source, item_id, note, created_at, updated_at)
                 VALUES ('b1', ?1, 'Windows', 'unity', 'dev', 'success', ?2, '', '', '',
                         'manual', ?3, '', ?2, ?2)",
            params![project.id, now, item.id],
        )?;
        conn.execute(
            "INSERT INTO game_tests
                 (id, project_id, build_id, title, scope, result, tested_at, summary,
                  defect_count, item_id, note, created_at, updated_at)
                 VALUES ('t1', ?1, 'b1', '闪避冷却回归', '机制', 'failed', ?2, '', 2,
                         ?3, '', ?2, ?2)",
            params![project.id, now, item.id],
        )?;
        Ok(())
    })
    .unwrap();

    let impact = game_content_impact_analysis_impl(&db, &project.id, &object.id, None).unwrap();
    assert_eq!(impact.item_count, 1);
    assert_eq!(impact.asset_count, 1);
    assert_eq!(impact.implementation_count, 1);
    assert_eq!(impact.build_count, 1);
    assert_eq!(impact.test_count, 1);
    assert_eq!(impact.items[0].target_title, "程序：闪避判定");
    assert_eq!(impact.assets[0].target_title, "关联截图");
    assert_eq!(impact.implementations[0].target_title, "DodgeState.cs");
    assert_eq!(impact.builds[0].id, "b1");
    assert_eq!(impact.tests[0].id, "t1");
    assert_eq!(impact.tests[0].defect_count, 2);
}
