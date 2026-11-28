//! W6 交接/回执/核验的单元测试，覆盖幂等、过期、返工、归档与备份往返。
use super::store::load_handoff;
use super::*;
use crate::commands::backup::{
    read_bundle, write_bundle, BackupKind, BackupSources, BACKUP_TABLES,
};
use crate::commands::data::{import_parsed_with, validate_bundle, ImportOptions};
use crate::commands::game_content::{
    game_content_design_version_approve_impl, game_content_design_version_create_impl,
    game_content_save_impl, game_content_set_lifecycle_impl, GameContentDesignVersionInput,
    GameContentSaveInput,
};
use crate::commands::project_workspace::{
    workspace_item_save_impl, workspace_project_save_impl, WorkspaceProject,
};
use crate::db::Db;
use crate::error::AppError;
use rusqlite::params;
use serde_json::json;

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn make_project(db: &Db, name: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            "game".to_string(),
            None,
            None,
            None,
        )
        .expect("创建游戏项目")
    }

    fn make_object(db: &Db, project_id: &str) -> crate::commands::game_content::GameContentObject {
        game_content_save_impl(
            db,
            GameContentSaveInput {
                project_id: project_id.to_string(),
                object_type: "mechanic".to_string(),
                name: "闪避机制".to_string(),
                summary: Some("测试交接对象".to_string()),
                ..Default::default()
            },
        )
        .expect("创建对象")
    }

    fn make_item(db: &Db, project_id: &str) -> crate::commands::project_workspace::WorkspaceItem {
        workspace_item_save_impl(
            db,
            None,
            project_id.to_string(),
            None,
            "接入闪避能力".to_string(),
            None,
            None,
            None,
            None,
        )
        .expect("创建事项")
    }

    fn make_design(
        db: &Db,
        project_id: &str,
        object_id: &str,
    ) -> crate::commands::game_content::GameContentDesignVersion {
        let draft = game_content_design_version_create_impl(
            db,
            GameContentDesignVersionInput {
                project_id: project_id.to_string(),
                object_id: object_id.to_string(),
                summary: Some("W6 交接设计".to_string()),
                author: Some("tests".to_string()),
            },
        )
        .expect("创建设计版本");
        game_content_design_version_approve_impl(db, &draft.id).expect("批准设计版本")
    }

    fn handoff_input(
        project_id: &str,
        object_revision: i64,
        task_id: &str,
        design_id: &str,
        request_id: &str,
    ) -> GameHandoffCreateInput {
        GameHandoffCreateInput {
            project_id: project_id.to_string(),
            object_id: String::new(),
            object_revision,
            task_item_id: task_id.to_string(),
            design_version_id: Some(design_id.to_string()),
            target_agent_id: Some("agent:game-dev".to_string()),
            summary: "把闪避参数接入运行时".to_string(),
            goals: vec!["接入无敌帧".to_string()],
            non_goals: vec!["不改动画资源".to_string()],
            allowed_scope: vec!["src/combat/dodge.rs".to_string()],
            authorized_ref_ids: Vec::new(),
            acceptance_criteria: vec!["无敌帧窗口与设计一致".to_string()],
            forbidden_actions: vec!["不得执行引擎或打开任意文件".to_string()],
            context_budget: Some(4000),
            request_id: request_id.to_string(),
            created_by: Some("local".to_string()),
        }
    }

    fn create_handoff(
        db: &Db,
        project_id: &str,
        object_id: &str,
        task_id: &str,
        design_id: &str,
        request_id: &str,
    ) -> GameHandoff {
        let object_revision: i64 = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT revision FROM game_content_objects WHERE id = ?1 AND project_id = ?2",
                    params![object_id, project_id],
                    |r| r.get(0),
                )?)
            })
            .expect("读取对象 revision");
        let mut input = handoff_input(
            project_id,
            object_revision,
            task_id,
            design_id,
            request_id,
        );
        input.object_id = object_id.to_string();
        game_content_handoff_create_impl(db, input).expect("创建交接")
    }

    fn delivery_input(
        project_id: &str,
        handoff: &GameHandoff,
        request_id: &str,
    ) -> GameDeliveryCreateInput {
        GameDeliveryCreateInput {
            project_id: project_id.to_string(),
            handoff_id: handoff.id.clone(),
            expected_handoff_revision: handoff.revision,
            result: "completed".to_string(),
            summary: "已完成闪避运行时接入".to_string(),
            completed_items: vec!["无敌帧窗口".to_string()],
            changed_files: vec!["src/combat/dodge.rs".to_string()],
            commit_refs: vec!["abc1234".to_string()],
            test_commands: vec!["cargo test dodge".to_string()],
            test_results: vec!["12 passed".to_string()],
            evidence: vec!["tmp/acceptance/w6.log".to_string()],
            unverified_scope: "无".to_string(),
            deviations: String::new(),
            risks: String::new(),
            rollback_plan: "回滚提交 abc1234".to_string(),
            submitted_by: "agent:game-dev".to_string(),
            request_id: request_id.to_string(),
        }
    }

    #[test]
    fn migration_v115_and_backup_rules_are_registered() {
        let db = memdb();
        let version: i64 = db
            .with_read(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
            .unwrap();
        assert!(version >= 115, "迁移链应至少到 v115，当前 {version}");
        for table in [
            "game_handoffs",
            "game_delivery_reports",
            "game_delivery_verifications",
        ] {
            let exists: bool = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                        [table],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(exists, "缺少表 {table}");
            assert!(
                BACKUP_TABLES.iter().any(|rule| rule.table == table),
                "备份表未登记 {table}"
            );
        }
    }

    #[test]
    fn handoff_snapshot_is_immutable_idempotent_and_revision_guarded() {
        let db = memdb();
        let project = make_project(&db, "W6 交接项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let mut input = handoff_input(
            &project.id,
            object.revision,
            &item.id,
            &design.id,
            "handoff-1",
        );
        input.object_id = object.id.clone();
        let handoff = game_content_handoff_create_impl(&db, input.clone()).unwrap();
        assert_eq!(handoff.status, "ready");
        assert_eq!(handoff.object_revision, object.revision);
        assert_eq!(handoff.design_version_no, Some(1));
        assert_eq!(handoff.context_budget, 4000);
        assert_eq!(
            handoff.context_snapshot["designVersion"]["versionNo"],
            json!(1)
        );
        assert_eq!(
            handoff.context_snapshot["constraints"]["noEngineExecution"],
            json!(true)
        );
        let again = game_content_handoff_create_impl(&db, input.clone()).unwrap();
        assert_eq!(again.id, handoff.id, "同 requestId 应返回同一交接");
        input.summary = "不同摘要".to_string();
        let conflict = game_content_handoff_create_impl(&db, input.clone()).unwrap_err();
        assert!(matches!(conflict, AppError::Conflict(_)));

        let mut stale = input.clone();
        stale.request_id = "handoff-stale".to_string();
        stale.object_revision = object.revision + 1;
        let conflict = game_content_handoff_create_impl(&db, stale).unwrap_err();
        assert!(matches!(conflict, AppError::Conflict(_)));

        let overview =
            game_content_handoff_overview_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(overview.total, 1);
        assert_eq!(overview.handoffs[0].id, handoff.id);
        assert!(overview.reports.is_empty());
    }

    #[test]
    fn delivery_is_reported_then_independently_verified_and_final() {
        let db = memdb();
        let project = make_project(&db, "W6 核验项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-v",
        );
        let report =
            game_content_delivery_create_impl(&db, delivery_input(&project.id, &handoff, "rep-1"))
                .unwrap();
        assert_eq!(report.source, "reported");
        assert_eq!(report.base_object_revision, object.revision);
        let handoff = db
            .with_read(|conn| load_handoff(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "delivered");
        assert_eq!(handoff.revision, 2);

        let duplicate =
            game_content_delivery_create_impl(&db, delivery_input(&project.id, &handoff, "rep-1"))
                .unwrap();
        assert_eq!(duplicate.id, report.id, "回执重放应幂等");
        let second = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-2"),
        );
        assert!(
            matches!(second, Err(AppError::Conflict(_))),
            "待核验期间不得追加第二条回执"
        );

        let mut verify_input = GameDeliveryVerifyInput {
            project_id: project.id.clone(),
            report_id: report.id.clone(),
            expected_handoff_revision: 2,
            outcome: "verified".to_string(),
            note: "已独立复跑并核对证据".to_string(),
            verified_by: "agent:game-dev".to_string(),
            request_id: "verify-same".to_string(),
        };
        let same = game_content_delivery_verify_impl(&db, verify_input.clone()).unwrap_err();
        assert!(matches!(same, AppError::Validation(_)));
        verify_input.verified_by = "本地验收人".to_string();
        verify_input.request_id = "verify-1".to_string();
        let verification = game_content_delivery_verify_impl(&db, verify_input.clone()).unwrap();
        assert_eq!(verification.outcome, "verified");
        let handoff = db
            .with_read(|conn| get_handoff_context_in_conn(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "verified");
        assert_eq!(handoff.revision, 3);
        assert_eq!(
            handoff.latest_verification_outcome.as_deref(),
            Some("verified")
        );

        let replay = game_content_delivery_verify_impl(&db, verify_input).unwrap();
        assert_eq!(replay.id, verification.id, "核验重放应幂等");
        let mut second_verify = GameDeliveryVerifyInput {
            project_id: project.id.clone(),
            report_id: report.id.clone(),
            expected_handoff_revision: 3,
            outcome: "verified".to_string(),
            note: "重复核验".to_string(),
            verified_by: "本地验收人".to_string(),
            request_id: "verify-2".to_string(),
        };
        assert!(matches!(
            game_content_delivery_verify_impl(&db, second_verify.clone()),
            Err(AppError::Conflict(_))
        ));
        second_verify.request_id = "verify-3".to_string();
        second_verify.note = "对象变化后再核验".to_string();
        assert!(matches!(
            game_content_delivery_verify_impl(&db, second_verify),
            Err(AppError::Conflict(_))
        ));
    }

    #[test]
    fn rejected_delivery_allows_rework_but_stale_or_archived_handoff_does_not() {
        let db = memdb();
        let project = make_project(&db, "W6 返工项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-rework",
        );
        let mut partial = delivery_input(&project.id, &handoff, "rep-reject");
        partial.result = "partial".to_string();
        partial.unverified_scope = "iOS 触屏与主机手柄未验".to_string();
        let report = game_content_delivery_create_impl(&db, partial).unwrap();
        let verify = GameDeliveryVerifyInput {
            project_id: project.id.clone(),
            report_id: report.id.clone(),
            expected_handoff_revision: 2,
            outcome: "rejected".to_string(),
            note: "未验证范围包含发布必需平台".to_string(),
            verified_by: "本地验收人".to_string(),
            request_id: "verify-reject".to_string(),
        };
        game_content_delivery_verify_impl(&db, verify).unwrap();
        let handoff = db
            .with_read(|conn| get_handoff_context_in_conn(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "rejected");
        assert_eq!(handoff.revision, 3);
        let rework = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-rework"),
        )
        .unwrap();
        assert_eq!(rework.result, "completed");

        // 对象 revision 前进后，旧交接进入 stale，不能再回执。
        let stale_handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-stale",
        );
        game_content_save_impl(
            &db,
            GameContentSaveInput {
                project_id: project.id.clone(),
                id: Some(object.id.clone()),
                object_type: "mechanic".to_string(),
                name: "闪避机制".to_string(),
                summary: Some("对象已改动".to_string()),
                expected_revision: Some(object.revision),
                ..Default::default()
            },
        )
        .unwrap();
        let stale_input = delivery_input(&project.id, &stale_handoff, "rep-stale");
        let stale = game_content_delivery_create_impl(&db, stale_input).unwrap_err();
        assert!(matches!(stale, AppError::Conflict(_)));

        // 归档对象后，即使新建交接也会被拒绝。
        let object = make_object(&db, &project.id);
        game_content_set_lifecycle_impl(&db, &object.id, true, object.revision).unwrap();
        let mut archived = handoff_input(
            &project.id,
            object.revision + 1,
            &item.id,
            &design.id,
            "handoff-archived",
        );
        archived.object_id = object.id.clone();
        let err = game_content_handoff_create_impl(&db, archived).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn cancel_keeps_history_and_blocks_writes() {
        let db = memdb();
        let project = make_project(&db, "W6 取消项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-cancel",
        );
        let cancelled = game_content_handoff_cancel_impl(
            &db,
            GameHandoffCancelInput {
                project_id: project.id.clone(),
                handoff_id: handoff.id.clone(),
                expected_revision: 1,
                reason: "需求改走另一分支".to_string(),
            },
        )
        .unwrap();
        assert_eq!(cancelled.status, "cancelled");
        assert_eq!(cancelled.revision, 2);
        let mut report = delivery_input(&project.id, &cancelled, "rep-after-cancel");
        report.expected_handoff_revision = 2;
        let err = game_content_delivery_create_impl(&db, report).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
    }

    #[test]
    fn full_and_quick_backup_roundtrip_keep_handoff_chain() {
        let db = memdb();
        let project = make_project(&db, "W6 备份项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-backup",
        );
        let report = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-backup"),
        )
        .unwrap();
        game_content_delivery_verify_impl(
            &db,
            GameDeliveryVerifyInput {
                project_id: project.id.clone(),
                report_id: report.id.clone(),
                expected_handoff_revision: 2,
                outcome: "verified".to_string(),
                note: "备份前独立核验".to_string(),
                verified_by: "本地验收人".to_string(),
                request_id: "verify-backup".to_string(),
            },
        )
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let dir = std::env::temp_dir().join(format!(
                "taskdock-w6-backup-{:?}-{}",
                kind,
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&dir).unwrap();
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
                game_content_handoff_overview_impl(&dst, &project.id, &object.id, None, None).unwrap();
            assert_eq!(imported.handoffs.len(), 1, "{kind:?} 交接包丢失");
            assert_eq!(imported.reports.len(), 1, "{kind:?} 回执丢失");
            assert_eq!(imported.verifications.len(), 1, "{kind:?} 核验丢失");
            assert_eq!(imported.handoffs[0].status, "verified");
            let violations: i64 = dst
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT COUNT(*) FROM pragma_foreign_key_check",
                        [],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert_eq!(violations, 0, "{kind:?} 恢复后外键存在违例");
            std::fs::remove_dir_all(dir).ok();
        }
    }
