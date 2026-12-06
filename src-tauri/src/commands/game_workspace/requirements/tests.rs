use super::*;
use crate::commands::game_workspace::tests::{make_game_project, memdb};
use rusqlite::params;

fn input(project_id: &str) -> GameRequirementInput {
    GameRequirementInput {
        project_id: project_id.into(),
        title: "存档不丢进度".into(),
        problem: "玩家退出后丢失进度".into(),
        goal: "随时继续上一局".into(),
        acceptance_criteria: vec!["退出并重进后，关卡、生命与道具均恢复".into()],
    }
}

fn item(db: &Db, project_id: &str, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_items
             (id, project_id, title, status, stage, metadata_json, created_at, updated_at)
             VALUES (?1, ?2, '实现自动存档', 'doing', 'production',
               '{\"description\":\"离开关卡时保存生命与道具\"}', 'now', 'now')",
            params![id, project_id],
        )?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn requirements_keep_identity_conflict_on_stale_edit_and_archive_read_only() {
    let db = memdb();
    let project = make_game_project(&db, "旧游戏项目", None);
    let created = game_requirement_create_impl(&db, input(&project.id)).unwrap();
    let id = &created.requirement.id;
    assert_eq!(created.requirement.revision, 1);
    assert!(created.links.is_empty());
    let update = GameRequirementUpdateInput {
        project_id: project.id.clone(),
        id: id.clone(),
        expected_revision: 1,
        title: "可恢复的存档".into(),
        problem: created.requirement.problem.clone(),
        goal: created.requirement.goal.clone(),
        acceptance_criteria: created.requirement.acceptance_criteria.clone(),
    };
    let updated = game_requirement_update_impl(&db, update.clone()).unwrap();
    assert_eq!(updated.requirement.id, *id);
    assert_eq!(updated.requirement.revision, 2);
    assert!(matches!(
        game_requirement_update_impl(&db, update),
        Err(AppError::Conflict(_))
    ));
    let mut invalid = input(&project.id);
    invalid.acceptance_criteria.clear();
    assert!(game_requirement_create_impl(&db, invalid).is_err());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
            [&project.id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(
        game_requirement_get_impl(&db, &project.id, id)
            .unwrap()
            .read_only
    );
    assert!(
        game_requirement_list_impl(&db, &project.id, None, None)
            .unwrap()
            .read_only
    );
    assert!(game_requirement_create_impl(&db, input(&project.id)).is_err());
    assert!(game_requirement_unlink_impl(
        &db,
        &project.id,
        id,
        GameRequirementLinkKind::WorkspaceItem,
        "missing"
    )
    .is_err());
}

#[test]
fn explicit_many_to_many_links_are_replayable_project_checked_and_preserve_missing_sources() {
    use GameRequirementLinkKind::*;
    let db = memdb();
    let project = make_game_project(&db, "当前项目", None);
    let other = make_game_project(&db, "其他项目", None);
    item(&db, &project.id, "own-item");
    item(&db, &other.id, "other-item");
    let first = game_requirement_create_impl(&db, input(&project.id))
        .unwrap()
        .requirement;
    let second = game_requirement_create_impl(&db, input(&project.id))
        .unwrap()
        .requirement;
    assert!(game_requirement_get_impl(&db, &project.id, &first.id)
        .unwrap()
        .links
        .is_empty());
    assert!(
        game_requirement_link_impl(&db, &project.id, &first.id, WorkspaceItem, "other-item")
            .is_err()
    );
    assert!(game_requirement_link_impl(&db, &project.id, &first.id, Test, "own-item").is_err());
    assert!(game_requirement_get_impl(&db, &other.id, &first.id).is_err());
    let linked =
        game_requirement_link_impl(&db, &project.id, &first.id, WorkspaceItem, "own-item").unwrap();
    assert_eq!(linked.requirement.revision, 2);
    assert!(linked.links[0]
        .target
        .details
        .iter()
        .any(|field| field.value.contains("离开关卡时保存生命与道具")));
    let replay =
        game_requirement_link_impl(&db, &project.id, &first.id, WorkspaceItem, "own-item").unwrap();
    assert_eq!(replay.requirement.revision, 2);
    assert_eq!(replay.links.len(), 1);
    game_requirement_link_impl(&db, &project.id, &second.id, WorkspaceItem, "own-item").unwrap();
    db.with_conn(|conn| {
        conn.execute("DELETE FROM workspace_items WHERE id = 'own-item'", [])?;
        Ok(())
    })
    .unwrap();
    let missing = game_requirement_get_impl(&db, &project.id, &first.id).unwrap();
    assert_eq!(missing.links[0].target_id, "own-item");
    assert!(!missing.links[0].target.valid);
    assert_eq!(missing.links[0].target.status, "missing");
    let removed =
        game_requirement_unlink_impl(&db, &project.id, &first.id, WorkspaceItem, "own-item")
            .unwrap();
    assert!(removed.links.is_empty());
    assert_eq!(removed.requirement.revision, 3);
    assert_eq!(
        game_requirement_unlink_impl(&db, &project.id, &first.id, WorkspaceItem, "own-item")
            .unwrap()
            .requirement
            .revision,
        3
    );
}

#[test]
fn only_approved_designs_link_and_details_show_the_actual_snapshot() {
    let db = memdb();
    let project = make_game_project(&db, "设计关联", None);
    let requirement = game_requirement_create_impl(&db, input(&project.id))
        .unwrap()
        .requirement;
    let mut snapshot = crate::commands::game_content::GameContentDesignSnapshot::default();
    snapshot.name = "自动存档系统".into();
    snapshot.fields.rules = "进入新关卡前持久化上一关的结果".into();
    let json = serde_json::to_string(&snapshot).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_content_objects (id, project_id, object_type, name, created_at, updated_at)
             VALUES ('object', ?1, 'system', '当前存档系统', 'now', 'now')",
            [&project.id],
        )?;
        conn.execute(
            "INSERT INTO game_design_versions
             (id, project_id, object_id, version_no, status, content_json, content_hash, created_at, updated_at)
             VALUES ('design', ?1, 'object', 1, 'draft', ?2, 'snapshot-hash', 'now', 'now')",
            params![project.id, json],
        )?;
        Ok(())
    }).unwrap();
    assert!(game_requirement_link_impl(
        &db,
        &project.id,
        &requirement.id,
        GameRequirementLinkKind::DesignVersion,
        "design"
    )
    .is_err());
    assert!(game_requirement_targets_impl(
        &db,
        &project.id,
        GameRequirementLinkKind::DesignVersion,
        None,
        None
    )
    .unwrap()
    .targets
    .is_empty());
    db.with_conn(|conn| { conn.execute("UPDATE game_design_versions SET status = 'approved', approved_at = 'now' WHERE id = 'design'", [])?; Ok(()) }).unwrap();
    let linked = game_requirement_link_impl(
        &db,
        &project.id,
        &requirement.id,
        GameRequirementLinkKind::DesignVersion,
        "design",
    )
    .unwrap();
    assert_eq!(linked.links[0].target.object_id.as_deref(), Some("object"));
    assert!(linked.links[0]
        .target
        .details
        .iter()
        .any(|field| field.value.contains("持久化上一关")));
    db.with_conn(|conn| {
        conn.execute("DELETE FROM game_content_objects WHERE id = 'object'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(
        !game_requirement_get_impl(&db, &project.id, &requirement.id)
            .unwrap()
            .links[0]
            .target
            .valid
    );
}

#[test]
fn failed_tests_stay_failed_and_newer_results_invalidate_an_old_pass() {
    let db = memdb();
    let project = make_game_project(&db, "测试关联", None);
    let requirement = game_requirement_create_impl(&db, input(&project.id))
        .unwrap()
        .requirement;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_tests
             (id, project_id, title, result, tested_at, summary, created_at, updated_at)
             VALUES ('pass', ?1, '存档回归', 'passed', '2026-12-01T08:00:00Z', '重进成功', 'now', 'now')",
            [&project.id],
        )?;
        Ok(())
    }).unwrap();
    game_requirement_link_impl(
        &db,
        &project.id,
        &requirement.id,
        GameRequirementLinkKind::Test,
        "pass",
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_tests
             (id, project_id, title, result, tested_at, summary, created_at, updated_at)
             VALUES ('fail', ?1, '存档回归', 'failed', '2026-12-02T08:00:00Z', '道具恢复失败', 'now', 'now')",
            [&project.id],
        )?;
        Ok(())
    }).unwrap();
    let linked = game_requirement_link_impl(
        &db,
        &project.id,
        &requirement.id,
        GameRequirementLinkKind::Test,
        "fail",
    )
    .unwrap();
    let failed = linked
        .links
        .iter()
        .find(|row| row.target_id == "fail")
        .unwrap();
    assert!(failed.target.valid);
    assert_eq!(failed.target.status, "failed");
    assert!(failed
        .target
        .details
        .iter()
        .any(|field| field.value == "道具恢复失败"));
    assert!(
        !linked
            .links
            .iter()
            .find(|row| row.target_id == "pass")
            .unwrap()
            .target
            .valid
    );
}

#[test]
fn release_requires_final_receipt_and_loses_validity_if_its_source_build_fails() {
    let db = memdb();
    let project = make_game_project(&db, "实发关联", None);
    let requirement = game_requirement_create_impl(&db, input(&project.id))
        .unwrap()
        .requirement;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_builds (id, project_id, target, status, built_at, created_at, updated_at)
             VALUES ('build', ?1, 'Windows', 'success', '2026-12-01T08:00:00Z', 'now', 'now')",
            [&project.id],
        )?;
        let plan_revision = crate::commands::game_workspace::lifecycle::game_lifecycle_reference_revision(
            conn,
            &project.id,
            crate::commands::game_workspace::lifecycle::GameLifecycleEvidenceKind::ReleasePlan,
            "build",
        )?;
        for (id, kind, reference_revision) in [("plan", "release_plan", plan_revision.as_deref()), ("receipt", "release_receipt", Some("2"))] {
            conn.execute(
                "INSERT INTO game_lifecycle_evidence
                 (id, project_id, stage, iteration, kind, title, details, source, reference_id,
                  reference_revision, occurred_at, recorded_at, recorded_by, version, channel,
                  artifact_ref, artifact_sha256)
                 VALUES (?1, ?2, 'release', 1, ?3, '存档正式发行', '渠道实发记录 #100',
                   'Steam 后台', 'build', ?4, '2026-12-01T09:00:00Z', 'now', '发行负责人',
                   '1.0.0', 'Steam', 'artifact://1.0.0', ?5)",
                params![id, project.id, kind, reference_revision, "ab".repeat(32)],
            )?;
        }
        conn.execute(
            "INSERT INTO game_lifecycle_activity
             (project_id, revision, type, from_stage, to_stage, iteration, reason, actor, created_at, evidence_id)
             VALUES (?1, 2, 'release_approved', 'release', 'release', 1, '批准候选', '负责人',
               '2026-12-01T08:30:00Z', 'plan'),
               (?1, 3, 'evidence_recorded', 'release', 'release', 1, '', '负责人',
               '2026-12-01T09:00:00Z', 'receipt')",
            [&project.id],
        )?;
        Ok(())
    }).unwrap();
    assert!(game_requirement_link_impl(
        &db,
        &project.id,
        &requirement.id,
        GameRequirementLinkKind::ReleaseReceipt,
        "plan"
    )
    .is_err());
    assert!(game_requirement_link_impl(
        &db,
        &project.id,
        &requirement.id,
        GameRequirementLinkKind::ReleaseReceipt,
        "receipt"
    )
    .is_err());
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_lifecycle_activity
             (project_id, revision, type, from_stage, to_stage, iteration, reason, actor, created_at, evidence_id)
             VALUES (?1, 4, 'stage_approved', 'release', 'live_ops', 1, '渠道上线确认', '负责人',
               '2026-12-01T09:00:00Z', 'receipt')",
            [&project.id],
        )?;
        Ok(())
    }).unwrap();
    let result = game_requirement_link_impl(
        &db,
        &project.id,
        &requirement.id,
        GameRequirementLinkKind::ReleaseReceipt,
        "receipt",
    )
    .unwrap();
    assert_eq!(result.links[0].target.status, "released");
    assert_eq!(
        game_requirement_targets_impl(
            &db,
            &project.id,
            GameRequirementLinkKind::ReleaseReceipt,
            None,
            None
        )
        .unwrap()
        .total,
        1
    );
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE game_builds SET status = 'failed' WHERE id = 'build'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(
        !game_requirement_get_impl(&db, &project.id, &requirement.id)
            .unwrap()
            .links[0]
            .target
            .valid
    );
}
