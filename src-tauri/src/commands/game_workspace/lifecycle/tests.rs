use super::GameLifecycleEvidenceKind::*;
use super::GameLifecycleStage::*;
use super::*;
use crate::commands::project_workspace::workspace_project_save_impl;
use rusqlite::params;

#[path = "tests/release_evidence.rs"]
mod release_evidence;

fn project(db: &Db, name: &str, kind: &str) -> String {
    workspace_project_save_impl(db, None, name.into(), kind.into(), None, None, None)
        .unwrap()
        .id
}

fn evidence(kind: GameLifecycleEvidenceKind, reference: Option<&str>) -> GameLifecycleAction {
    GameLifecycleAction::RecordEvidence {
        kind,
        title: "阶段证据".into(),
        details: "具体结果\n含责任人与跟进行动。".into(),
        source: "制作组".into(),
        reference_id: reference.map(String::from),
        occurred_at: None,
        version: (kind == ReleasePlan).then(|| "1.0.0".into()),
        channel: (kind == ReleasePlan).then(|| "Windows 正式渠道".into()),
        rollback_plan: (kind == ReleasePlan).then(|| "恢复上个稳定构建".into()),
        artifact_ref: (kind == ReleasePlan).then(|| "ci://artifacts/windows/rc-17.zip".into()),
        artifact_sha256: matches!(kind, ReleasePlan | ReleaseReceipt).then(|| "ad".repeat(32)),
    }
}

fn approve() -> GameLifecycleAction {
    GameLifecycleAction::ReviewStage {
        decision: GameLifecycleReviewDecision::Approve,
        reason: "核对了阶段证据".into(),
    }
}

fn transition(db: &Db, project_id: &str, action: GameLifecycleAction) -> GameLifecycleState {
    let current = get(db, project_id).unwrap();
    apply(db, project_id, current.revision, action).unwrap()
}

fn create_build(db: &Db, project_id: &str, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_builds
            (id, project_id, target, status, built_at, created_at, updated_at)
            VALUES (?1, ?2, 'Windows', 'success', '2026-12-01T08:00:00Z', 'initial', 'initial')",
            params![id, project_id],
        )?;
        Ok(())
    })
    .unwrap();
}

fn create_test(db: &Db, project_id: &str, id: &str, build: &str, result: &str) {
    db.with_conn(|conn| {
        conn.execute("INSERT INTO game_tests
            (id, project_id, build_id, title, scope, result, tested_at, created_at, updated_at)
            VALUES (?1, ?2, ?3, '存档回归', 'Windows', ?4, '2026-12-01T09:00:00Z', 'initial', 'initial')",
            params![id, project_id, build, result])?;
        Ok(())
    }).unwrap();
}

fn record_tested_build(db: &Db, id: &str) {
    transition(db, id, evidence(Build, Some("main-build")));
    transition(db, id, evidence(Test, Some("main-test")));
}

#[test]
fn concept_review_tracks_the_selected_requirements_content_and_project() {
    use crate::commands::game_workspace::requirements::{
        game_requirement_create_impl, game_requirement_update_impl, GameRequirementInput,
        GameRequirementUpdateInput,
    };
    let db = Db::open_in_memory().unwrap();
    let project_id = project(&db, "港口", "game");
    let other = project(&db, "另一游戏", "game");
    let input = GameRequirementInput {
        project_id: project_id.clone(),
        title: "港门提示".into(),
        problem: "无法判断还缺几盏灯".into(),
        goal: "显示剩余数量".into(),
        acceptance_criteria: vec!["两盏时提示还差一盏".into()],
    };
    let record = game_requirement_create_impl(&db, input.clone())
        .unwrap()
        .requirement;
    assert!(apply(&db, &other, 0, evidence(Brief, Some(&record.id))).is_err());
    assert!(
        transition(&db, &project_id, evidence(Brief, Some(&record.id)))
            .gate
            .ready
    );
    game_requirement_update_impl(
        &db,
        GameRequirementUpdateInput {
            id: record.id.clone(),
            project_id: project_id.clone(),
            expected_revision: record.revision,
            title: input.title,
            goal: input.goal,
            problem: input.problem,
            acceptance_criteria: vec!["收齐时提示可入港".into()],
        },
    )
    .unwrap();
    assert!(!get(&db, &project_id).unwrap().gate.ready);
    assert!(apply(&db, &project_id, 1, approve()).is_err());
    assert!(
        transition(&db, &project_id, evidence(Brief, Some(&record.id)))
            .gate
            .ready
    );
}

#[test]
fn goes_from_concept_to_live_ops_and_routes_feedback_into_a_new_iteration() {
    let db = Db::open_in_memory().unwrap();
    let id = project(&db, "全生命周期", "game");
    create_build(&db, &id, "main-build");
    create_build(&db, &id, "other-build");
    create_test(&db, &id, "main-test", "main-build", "passed");
    create_test(&db, &id, "other-test", "other-build", "passed");

    let initial = get(&db, &id).unwrap();
    assert_eq!(
        (initial.stage, initial.iteration, initial.revision),
        (Concept, 1, 0)
    );
    assert!(!initial.gate.ready);
    assert!(matches!(
        apply(&db, &id, 0, approve()),
        Err(AppError::Validation(_))
    ));
    assert_eq!(transition(&db, &id, evidence(Brief, None)).revision, 1);
    assert_eq!(transition(&db, &id, approve()).stage, PreProduction);
    transition(&db, &id, evidence(Design, None));
    assert_eq!(transition(&db, &id, approve()).stage, Prototype);

    transition(&db, &id, evidence(Build, Some("main-build")));
    let mismatch = transition(&db, &id, evidence(Test, Some("other-test")));
    assert!(!mismatch.gate.ready);
    assert!(apply(&db, &id, mismatch.revision, approve()).is_err());
    transition(&db, &id, evidence(Test, Some("main-test")));
    assert_eq!(transition(&db, &id, approve()).stage, VerticalSlice);

    transition(&db, &id, evidence(Design, None));
    for next in [Production, Alpha, Beta, Release] {
        record_tested_build(&db, &id);
        assert_eq!(transition(&db, &id, approve()).stage, next);
    }

    let _scope_fixture =
        super::super::release_scope::tests::make_approved_scope(&db, &id, "main-build");
    transition(&db, &id, evidence(ReleasePlan, Some("main-build")));
    let candidate = transition(&db, &id, evidence(Test, Some("main-test")));
    assert!(candidate.gate.ready);
    assert!(apply(
        &db,
        &id,
        candidate.revision,
        evidence(ReleaseReceipt, Some("main-build"))
    )
    .is_err());
    let approved = transition(&db, &id, approve());
    assert_eq!(approved.stage, Release);
    assert_eq!(approved.activity[0].kind, "release_approved");
    assert!(!approved.gate.ready);
    release_evidence::assert_approval_facts_remain_historical(&db, &id, &approved);
    // 旧预发审批快照没有 blockers 字段，仍可登记这个候选对应的发布回执。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE game_lifecycle_activity SET gate_json = json_remove(gate_json, '$.requirements[3].blockers')
             WHERE project_id = ?1 AND revision = ?2",
            params![id, approved.revision],
        )?;
        Ok(())
    })
    .unwrap();
    let legacy = get(&db, &id).unwrap();
    assert_eq!(legacy.gate.next_stage, Some(LiveOps));
    assert!(legacy.activity[0]
        .gate
        .as_ref()
        .unwrap()
        .requirements
        .iter()
        .any(|row| row.kind == "quality_blockers" && row.blockers.is_none()));
    let mut wrong_package = evidence(ReleaseReceipt, Some("main-build"));
    if let GameLifecycleAction::RecordEvidence {
        artifact_sha256, ..
    } = &mut wrong_package
    {
        *artifact_sha256 = Some("bc".repeat(32));
    }
    assert!(matches!(apply(&db, &id, approved.revision, wrong_package),
        Err(AppError::Validation(message)) if message.contains("SHA-256")));
    assert_eq!(get(&db, &id).unwrap().revision, approved.revision);
    assert!(apply(
        &db,
        &id,
        approved.revision,
        evidence(ReleaseReceipt, Some("other-build"))
    )
    .is_err());

    create_test(&db, &id, "new-failure", "main-build", "failed");
    assert!(!get(&db, &id).unwrap().gate.ready);
    assert!(apply(
        &db,
        &id,
        approved.revision,
        evidence(ReleaseReceipt, Some("main-build"))
    )
    .is_err());
    create_test(&db, &id, "retest", "main-build", "passed");
    // 新证据需要独立批准，旧预发审批快照还在历史中。
    let rechecked = transition(&db, &id, evidence(Test, Some("retest")));
    assert!(apply(
        &db,
        &id,
        rechecked.revision,
        evidence(ReleaseReceipt, Some("main-build"))
    )
    .is_err());
    transition(&db, &id, approve());
    let receipt = transition(&db, &id, evidence(ReleaseReceipt, Some("main-build")));
    assert_eq!(receipt.evidence[0].version.as_deref(), Some("1.0.0"));
    assert_eq!(
        receipt.evidence[0].channel.as_deref(),
        Some("Windows 正式渠道")
    );
    let live = transition(&db, &id, approve());
    assert_eq!(live.stage, LiveOps);
    assert_ne!(live.gate.next_stage, Some(Production));

    let feedback = transition(&db, &id, evidence(Feedback, None)).evidence[0]
        .id
        .clone();
    let looped = transition(
        &db,
        &id,
        GameLifecycleAction::StartIteration {
            target_stage: Prototype,
            reason: "按线上反馈复验核心循环".into(),
            feedback_id: Some(feedback.clone()),
            item_id: None,
        },
    );
    assert_eq!((looped.stage, looped.iteration), (Prototype, 2));
    assert!(!looped.gate.ready);
    assert_eq!(
        looped.activity[0].feedback_id.as_deref(),
        Some(feedback.as_str())
    );
    assert!(looped
        .activity
        .iter()
        .any(|entry| entry.kind == "release_approved" && entry.gate.is_some()));
}

#[test]
fn gate_lists_only_effective_project_blockers_with_object_context() {
    let db = Db::open_in_memory().unwrap();
    let id = project(&db, "质量门禁", "game");
    let other = project(&db, "其他游戏", "game");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_lifecycle_activity
             (project_id, revision, type, from_stage, to_stage, iteration, reason, actor, created_at)
             VALUES (?1, 1, 'stage_approved', 'production', 'alpha', 1, '进入 Alpha', 'desktop', 'initial')",
            [&id],
        )?;
        conn.execute(
            "INSERT INTO game_content_objects
             (id, project_id, object_type, name, lifecycle_status, created_at, updated_at) VALUES
             ('gameplay', ?1, 'system', '核心玩法', 'active', 'initial', 'initial'),
             ('deprecated', ?1, 'system', '旧系统', 'deprecated', 'initial', 'initial'),
             ('archived', ?1, 'system', '归档玩法', 'archived', 'initial', 'initial'),
             ('outside', ?2, 'system', '其他玩法', 'active', 'initial', 'initial')",
            params![id, other],
        )?;
        conn.execute(
            "INSERT INTO game_acceptance_blockers
             (id, project_id, object_id, severity, title, status, created_at, updated_at) VALUES
             ('p1-active', ?1, 'gameplay', 'P1', '已豁免', 'open', 'initial', 'initial'),
             ('p1-expired', ?1, 'gameplay', 'P1', '豁免已过期', 'open', 'initial', 'initial'),
             ('p1-revoked', ?1, 'gameplay', 'P1', '豁免已撤销', 'open', 'initial', 'initial'),
             ('p0-b', ?1, 'gameplay', 'P0', '存档损坏', 'open', 'initial', 'initial'),
             ('p0-a', ?1, 'gameplay', 'P0', '主菜单无法打开', 'open', 'initial', 'initial'),
             ('resolved', ?1, 'gameplay', 'P0', '已解决', 'resolved', 'initial', 'initial'),
             ('p2', ?1, 'gameplay', 'P2', '非阶段阻断', 'open', 'initial', 'initial'),
             ('old', ?1, 'deprecated', 'P0', '停用对象', 'open', 'initial', 'initial'),
             ('frozen', ?1, 'archived', 'P0', '归档对象', 'open', 'initial', 'initial'),
             ('outside-p0', ?2, 'outside', 'P0', '其他项目', 'open', 'initial', 'initial')",
            params![id, other],
        )?;
        conn.execute(
            "INSERT INTO game_acceptance_waivers
             (id, project_id, object_id, target_type, target_id, reason, approved_by, expires_at, revoked_at, created_at) VALUES
             ('active', ?1, 'gameplay', 'blocker', 'p1-active', '已复核', 'desktop', '2999-01-01T00:00:00Z', NULL, 'initial'),
             ('expired', ?1, 'gameplay', 'blocker', 'p1-expired', '已复核', 'desktop', '2000-01-01T00:00:00Z', NULL, 'initial'),
             ('revoked', ?1, 'gameplay', 'blocker', 'p1-revoked', '已复核', 'desktop', '2999-01-01T00:00:00Z', 'initial', 'initial'),
             ('p0', ?1, 'gameplay', 'blocker', 'p0-b', '不可豁免', 'desktop', '2999-01-01T00:00:00Z', NULL, 'initial')",
            [&id],
        )?;
        Ok(())
    })
    .unwrap();

    let state = get(&db, &id).unwrap();
    assert_eq!(state.stage, Alpha);
    assert!(!state.gate.ready);
    let quality = state
        .gate
        .requirements
        .iter()
        .find(|row| row.kind == "quality_blockers")
        .unwrap();
    assert!(!quality.met);
    let blockers = quality.blockers.as_deref().unwrap();
    assert_eq!(
        blockers
            .iter()
            .map(|row| row.id.as_str())
            .collect::<Vec<_>>(),
        ["p0-a", "p0-b", "p1-expired", "p1-revoked"]
    );
    assert_eq!(
        serde_json::to_value(&blockers[0]).unwrap(),
        serde_json::json!({
            "id": "p0-a", "objectId": "gameplay", "objectTitle": "核心玩法", "title": "主菜单无法打开", "severity": "P0"
        })
    );
}

#[test]
fn scoped_conflicts_paging_and_backup_contract() {
    let db = Db::open_in_memory().unwrap();
    let id = project(&db, "作用域", "game");
    let unrelated = project(&db, "其他工作空间", "development");
    assert!(matches!(get(&db, &unrelated), Err(AppError::Validation(_))));
    transition(&db, &id, evidence(Brief, None));
    assert!(matches!(
        apply(&db, &id, 0, approve()),
        Err(AppError::Conflict(_))
    ));
    assert!(
        serde_json::from_value::<GameLifecycleAction>(serde_json::json!({
            "type": "review_stage", "decision": "approve", "reason": "检查", "actor": "伪造"
        }))
        .is_err()
    );

    for revision in 1..102 {
        db.with_transaction(|conn| {
            game_lifecycle_apply_in_conn(
                conn,
                &id,
                revision,
                evidence(Feedback, None),
                "local-cli-test",
            )
        })
        .unwrap();
    }
    db.with_read(|conn| {
        let first = game_lifecycle_history_in_conn(conn, &id, None)?;
        assert_eq!(first.activity.len(), 100);
        assert_eq!(first.activity[0].actor, "local-cli-test");
        let second = game_lifecycle_history_in_conn(conn, &id, first.next_before_revision)?;
        assert_eq!(second.activity.len(), 2);
        assert_eq!(second.evidence[1].kind, Brief);
        assert!(second.next_before_revision.is_none());
        Ok(())
    })
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
            [&id],
        )?;
        Ok(())
    })
    .unwrap();
    let archived = get(&db, &id).unwrap();
    assert!(archived.read_only);
    assert!(apply(&db, &id, archived.revision, approve()).is_err());
    for table in ["game_lifecycle_evidence", "game_lifecycle_activity"] {
        assert!(crate::commands::backup::BACKUP_TABLES
            .iter()
            .any(|rule| rule.table == table));
    }
}

#[test]
fn restores_evidence_and_approved_snapshot_from_full_and_quick_backups() {
    use crate::commands::backup::{read_bundle, write_bundle, BackupKind, BackupSources};
    use crate::commands::data::{import_parsed_with, validate_bundle, ImportOptions};

    let db = Db::open_in_memory().unwrap();
    let id = project(&db, "备份中的游戏项目", "game");
    transition(&db, &id, evidence(Brief, None));
    let expected = transition(&db, &id, approve());
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_cli_local_requests
             (request_id, project_id, request_hash, response_json, expires_at)
             VALUES ('local-only', ?1, 'digest', '{}', unixepoch() + 86400)",
            [&id],
        )?;
        Ok(())
    })
    .unwrap();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let temp = std::env::temp_dir().join(format!("td-game-lifecycle-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp).unwrap();
        let file = temp.join("backup.json");
        write_bundle(&db, BackupSources::default(), &file, kind).unwrap();
        let read = read_bundle(&file, &temp.join("staging")).unwrap();
        let restored = Db::open_in_memory().unwrap();
        let parsed = validate_bundle(&restored, &read.data, &read.rows_dir).unwrap();
        import_parsed_with(
            &restored,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();
        let actual = get(&restored, &id).unwrap();
        restored
            .with_read(|conn| {
                let count: i64 =
                    conn.query_row("SELECT COUNT(*) FROM game_cli_local_requests", [], |row| {
                        row.get(0)
                    })?;
                assert_eq!(count, 0);
                Ok(())
            })
            .unwrap();
        assert_eq!(
            (actual.stage, actual.revision),
            (expected.stage, expected.revision)
        );
        assert_eq!(actual.evidence[0].id, expected.evidence[0].id);
        let gate = actual.activity[0]
            .gate
            .as_ref()
            .expect("已审核阶段保留门禁快照");
        assert_eq!(
            gate.requirements[0].evidence_ids,
            vec![actual.evidence[0].id.clone()]
        );
        std::fs::remove_dir_all(temp).unwrap();
    }
}
