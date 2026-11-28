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

    // ---------- W6 补充测试防线：DTO 线契约 / requestId 冲突 / 分页 clamp / 预算边界 / 快照派生字段 ----------

    fn assert_no_snake_case_keys(value: &serde_json::Value) {
        let obj = value
            .as_object()
            .expect("DTO 序列化后顶层应为 JSON 对象");
        for key in obj.keys() {
            assert!(!key.contains('_'), "出现 snake_case 键: {key}");
        }
    }

    fn assert_json_round_trip_stable<T>(original: &T)
    where
        T: serde::Serialize + serde::de::DeserializeOwned,
    {
        let value = serde_json::to_value(original).expect("序列化原始 DTO");
        let back: T = serde_json::from_value(value.clone()).expect("JSON 反序列化往返");
        let value_back = serde_json::to_value(&back).expect("序列化往返后的 DTO");
        assert_eq!(value, value_back, "JSON 往返后值发生漂移");
    }

    fn budget_handoff_input(
        project_id: &str,
        object_id: &str,
        object_revision: i64,
        task_id: &str,
        design_id: &str,
        budget: Option<i64>,
        request_id: &str,
    ) -> GameHandoffCreateInput {
        let mut input = handoff_input(project_id, object_revision, task_id, design_id, request_id);
        input.object_id = object_id.to_string();
        input.context_budget = budget;
        input
    }

    #[test]
    fn dto_handoff_create_input_json_contract() {
        let input = GameHandoffCreateInput {
            project_id: "p-1".to_string(),
            object_id: "o-1".to_string(),
            object_revision: 3,
            task_item_id: "t-1".to_string(),
            design_version_id: Some("dv-1".to_string()),
            target_agent_id: Some("agent:game-dev".to_string()),
            summary: "把闪避参数接入运行时".to_string(),
            goals: vec!["接入无敌帧".to_string()],
            non_goals: vec!["不改动画资源".to_string()],
            allowed_scope: vec!["src/combat/dodge.rs".to_string()],
            authorized_ref_ids: Vec::new(),
            acceptance_criteria: vec!["无敌帧窗口与设计一致".to_string()],
            forbidden_actions: vec!["不得执行引擎".to_string()],
            context_budget: Some(4000),
            request_id: "req-create-1".to_string(),
            created_by: Some("local".to_string()),
        };
        let value = serde_json::to_value(&input).expect("序列化创建输入");
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in [
            "projectId",
            "objectId",
            "objectRevision",
            "taskItemId",
            "designVersionId",
            "targetAgentId",
            "nonGoals",
            "allowedScope",
            "authorizedRefIds",
            "acceptanceCriteria",
            "forbiddenActions",
            "contextBudget",
            "requestId",
            "createdBy",
        ] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("objectRevision"), Some(&json!(3)));
        assert_eq!(obj.get("designVersionId"), Some(&json!("dv-1")));
        assert_eq!(obj.get("contextBudget"), Some(&json!(4000)));
        assert_eq!(obj.get("requestId"), Some(&json!("req-create-1")));

        // Option 字段为 None 时序列化为 null，而不是被省略。
        let null_input = GameHandoffCreateInput {
            design_version_id: None,
            target_agent_id: None,
            context_budget: None,
            created_by: None,
            ..input.clone()
        };
        let null_value = serde_json::to_value(&null_input).unwrap();
        let null_obj = null_value.as_object().unwrap();
        for key in ["designVersionId", "targetAgentId", "contextBudget", "createdBy"] {
            assert_eq!(
                null_obj.get(key),
                Some(&serde_json::Value::Null),
                "{key} 应为 null"
            );
        }

        // 缺省 #[serde(default)] 字段时回填默认值。
        let minimal = json!({
            "projectId": "p-1",
            "objectId": "o-1",
            "objectRevision": 3,
            "taskItemId": "t-1",
            "summary": "最小输入",
            "requestId": "req-minimal-1"
        });
        let back: GameHandoffCreateInput =
            serde_json::from_value(minimal).expect("反序列化最小输入");
        assert_eq!(back.goals, Vec::<String>::new());
        assert_eq!(back.non_goals, Vec::<String>::new());
        assert_eq!(back.allowed_scope, Vec::<String>::new());
        assert_eq!(back.authorized_ref_ids, Vec::<String>::new());
        assert_eq!(back.acceptance_criteria, Vec::<String>::new());
        assert_eq!(back.forbidden_actions, Vec::<String>::new());
        assert_eq!(back.created_by, None);
        assert_eq!(back.design_version_id, None);
        assert_eq!(back.target_agent_id, None);
        assert_eq!(back.context_budget, None);

        assert_json_round_trip_stable(&input);
    }

    #[test]
    fn dto_handoff_cancel_input_json_contract() {
        let input = GameHandoffCancelInput {
            project_id: "p-1".to_string(),
            handoff_id: "h-1".to_string(),
            expected_revision: 2,
            reason: "需求改走另一分支".to_string(),
        };
        let value = serde_json::to_value(&input).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in ["projectId", "handoffId", "expectedRevision", "reason"] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("expectedRevision"), Some(&json!(2)));
        assert_eq!(obj.get("handoffId"), Some(&json!("h-1")));
        assert_json_round_trip_stable(&input);
    }

    #[test]
    fn dto_delivery_create_input_json_contract() {
        let input = GameDeliveryCreateInput {
            project_id: "p-1".to_string(),
            handoff_id: "h-1".to_string(),
            expected_handoff_revision: 2,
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
            request_id: "rep-create-1".to_string(),
        };
        let value = serde_json::to_value(&input).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in [
            "projectId",
            "handoffId",
            "expectedHandoffRevision",
            "completedItems",
            "changedFiles",
            "commitRefs",
            "testCommands",
            "testResults",
            "evidence",
            "unverifiedScope",
            "deviations",
            "risks",
            "rollbackPlan",
            "submittedBy",
            "requestId",
        ] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("expectedHandoffRevision"), Some(&json!(2)));
        assert_eq!(obj.get("unverifiedScope"), Some(&json!("无")));
        assert_eq!(obj.get("requestId"), Some(&json!("rep-create-1")));

        let minimal = json!({
            "projectId": "p-1",
            "handoffId": "h-1",
            "expectedHandoffRevision": 2,
            "result": "completed",
            "summary": "最小回执",
            "submittedBy": "agent:game-dev",
            "requestId": "rep-minimal-1"
        });
        let back: GameDeliveryCreateInput =
            serde_json::from_value(minimal).expect("反序列化最小回执输入");
        assert_eq!(back.completed_items, Vec::<String>::new());
        assert_eq!(back.changed_files, Vec::<String>::new());
        assert_eq!(back.commit_refs, Vec::<String>::new());
        assert_eq!(back.test_commands, Vec::<String>::new());
        assert_eq!(back.test_results, Vec::<String>::new());
        assert_eq!(back.evidence, Vec::<String>::new());
        assert_eq!(back.unverified_scope, String::new());
        assert_eq!(back.deviations, String::new());
        assert_eq!(back.risks, String::new());
        assert_eq!(back.rollback_plan, String::new());

        assert_json_round_trip_stable(&input);
    }

    #[test]
    fn dto_delivery_verify_input_json_contract() {
        let input = GameDeliveryVerifyInput {
            project_id: "p-1".to_string(),
            report_id: "r-1".to_string(),
            expected_handoff_revision: 3,
            outcome: "verified".to_string(),
            note: "已独立复跑并核对证据".to_string(),
            verified_by: "本地验收人".to_string(),
            request_id: "verify-create-1".to_string(),
        };
        let value = serde_json::to_value(&input).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in [
            "projectId",
            "reportId",
            "expectedHandoffRevision",
            "outcome",
            "note",
            "verifiedBy",
            "requestId",
        ] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("expectedHandoffRevision"), Some(&json!(3)));
        assert_eq!(obj.get("verifiedBy"), Some(&json!("本地验收人")));
        assert_json_round_trip_stable(&input);
    }

    #[test]
    fn dto_authorized_ref_output_json_contract() {
        let r = GameHandoffAuthorizedRef {
            link_id: "link-1".to_string(),
            asset_id: "asset-1".to_string(),
            kind: "script".to_string(),
            name: "战斗脚本".to_string(),
            role: "impl:combat".to_string(),
            relative_path: "src/combat/dodge.rs".to_string(),
            note: "主路径".to_string(),
        };
        let value = serde_json::to_value(&r).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in ["linkId", "assetId", "kind", "name", "role", "relativePath", "note"] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("relativePath"), Some(&json!("src/combat/dodge.rs")));
        assert_eq!(obj.get("linkId"), Some(&json!("link-1")));
        assert_json_round_trip_stable(&r);
    }

    #[test]
    fn dto_handoff_output_json_contract() {
        let handoff = GameHandoff {
            id: "h-1".to_string(),
            project_id: "p-1".to_string(),
            object_id: "o-1".to_string(),
            object_name: "闪避机制".to_string(),
            object_type: "mechanic".to_string(),
            object_revision: 3,
            object_current_revision: 3,
            object_archived: false,
            object_revision_stale: false,
            design_version_id: None,
            design_version_no: None,
            task_item_id: None,
            task_title: None,
            task_item_exists: false,
            target_agent_id: "agent:game-dev".to_string(),
            status: "ready".to_string(),
            summary: "交接摘要".to_string(),
            goals: vec!["接入无敌帧".to_string()],
            non_goals: Vec::new(),
            allowed_scope: Vec::new(),
            authorized_refs: Vec::new(),
            acceptance_criteria: vec!["窗口与设计一致".to_string()],
            forbidden_actions: Vec::new(),
            context_budget: 4000,
            context_snapshot: json!({"relations": []}),
            request_id: "req-out-1".to_string(),
            created_by: "local".to_string(),
            revision: 1,
            cancelled_at: None,
            cancel_reason: String::new(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            report_count: 0,
            latest_report_id: None,
            latest_report_result: None,
            latest_verification_outcome: None,
        };
        let value = serde_json::to_value(&handoff).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in [
            "objectRevision",
            "objectCurrentRevision",
            "objectArchived",
            "objectRevisionStale",
            "designVersionNo",
            "taskItemExists",
            "targetAgentId",
            "allowedScope",
            "authorizedRefs",
            "acceptanceCriteria",
            "forbiddenActions",
            "contextBudget",
            "contextSnapshot",
            "requestId",
            "createdBy",
            "cancelledAt",
            "cancelReason",
            "reportCount",
            "latestReportId",
            "latestReportResult",
            "latestVerificationOutcome",
        ] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("objectRevision"), Some(&json!(3)));
        assert_eq!(obj.get("reportCount"), Some(&json!(0)));
        for null_key in [
            "designVersionId",
            "designVersionNo",
            "taskItemId",
            "taskTitle",
            "cancelledAt",
            "latestReportId",
            "latestReportResult",
            "latestVerificationOutcome",
        ] {
            assert_eq!(
                obj.get(null_key),
                Some(&serde_json::Value::Null),
                "{null_key} 应为 null"
            );
        }
        assert_json_round_trip_stable(&handoff);
    }

    #[test]
    fn dto_delivery_report_output_json_contract() {
        let report = GameDeliveryReport {
            id: "r-1".to_string(),
            project_id: "p-1".to_string(),
            handoff_id: "h-1".to_string(),
            object_id: "o-1".to_string(),
            base_object_revision: 3,
            design_version_id: None,
            result: "completed".to_string(),
            summary: "回执摘要".to_string(),
            completed_items: vec!["无敌帧窗口".to_string()],
            changed_files: Vec::new(),
            commit_refs: Vec::new(),
            test_commands: Vec::new(),
            test_results: Vec::new(),
            evidence: Vec::new(),
            unverified_scope: "无".to_string(),
            deviations: String::new(),
            risks: String::new(),
            rollback_plan: String::new(),
            submitted_by: "agent:game-dev".to_string(),
            source: "reported".to_string(),
            request_id: "rep-out-1".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            verification_id: None,
            verification_outcome: None,
            verification_note: None,
            verified_by: None,
            verified_at: None,
        };
        let value = serde_json::to_value(&report).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in [
            "baseObjectRevision",
            "designVersionId",
            "completedItems",
            "changedFiles",
            "commitRefs",
            "testCommands",
            "testResults",
            "unverifiedScope",
            "rollbackPlan",
            "submittedBy",
            "requestId",
            "verificationId",
            "verificationOutcome",
            "verificationNote",
            "verifiedBy",
            "verifiedAt",
        ] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("baseObjectRevision"), Some(&json!(3)));
        assert_eq!(obj.get("unverifiedScope"), Some(&json!("无")));
        for null_key in [
            "designVersionId",
            "verificationId",
            "verificationOutcome",
            "verificationNote",
            "verifiedBy",
            "verifiedAt",
        ] {
            assert_eq!(
                obj.get(null_key),
                Some(&serde_json::Value::Null),
                "{null_key} 应为 null"
            );
        }
        assert_json_round_trip_stable(&report);
    }

    #[test]
    fn dto_delivery_verification_output_json_contract() {
        let verification = GameDeliveryVerification {
            id: "v-1".to_string(),
            project_id: "p-1".to_string(),
            report_id: "r-1".to_string(),
            handoff_id: "h-1".to_string(),
            outcome: "verified".to_string(),
            note: "独立核验通过".to_string(),
            verified_by: "本地验收人".to_string(),
            request_id: "verify-out-1".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };
        let value = serde_json::to_value(&verification).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in ["reportId", "handoffId", "verifiedBy", "requestId", "outcome", "note"] {
            assert!(obj.contains_key(key), "缺少 camelCase 键 {key}");
        }
        assert_eq!(obj.get("reportId"), Some(&json!("r-1")));
        assert_eq!(obj.get("verifiedBy"), Some(&json!("本地验收人")));
        assert_json_round_trip_stable(&verification);
    }

    #[test]
    fn dto_overview_output_json_contract() {
        let overview = GameHandoffOverview {
            handoffs: Vec::new(),
            reports: Vec::new(),
            verifications: Vec::new(),
            total: 0,
            offset: 0,
            limit: 50,
        };
        let value = serde_json::to_value(&overview).unwrap();
        assert_no_snake_case_keys(&value);
        let obj = value.as_object().unwrap();
        for key in ["handoffs", "reports", "verifications", "total", "offset", "limit"] {
            assert!(obj.contains_key(key), "缺少键 {key}");
        }
        assert_eq!(obj.get("total"), Some(&json!(0)));
        assert_eq!(obj.get("offset"), Some(&json!(0)));
        assert_eq!(obj.get("limit"), Some(&json!(50)));
        assert!(obj.get("handoffs").unwrap().is_array());
        assert!(obj.get("reports").unwrap().is_array());
        assert!(obj.get("verifications").unwrap().is_array());
        assert_json_round_trip_stable(&overview);
    }

    #[test]
    fn create_request_id_conflict_does_not_write_second_handoff() {
        let db = memdb();
        let project = make_project(&db, "W6 冲突-装配");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let mut input = handoff_input(
            &project.id,
            object.revision,
            &item.id,
            &design.id,
            "req-conflict-create",
        );
        input.object_id = object.id.clone();
        let first = game_content_handoff_create_impl(&db, input.clone()).unwrap();
        assert_eq!(first.status, "ready");

        // 同 requestId、不同内容 → Conflict；事务内不得写入第二条交接。
        let mut changed = input.clone();
        changed.summary = "另一套交接摘要".to_string();
        let err = game_content_handoff_create_impl(&db, changed).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));

        let overview =
            game_content_handoff_overview_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(overview.total, 1, "冲突提交不应新增交接");
        assert_eq!(overview.handoffs.len(), 1);
        assert_eq!(overview.handoffs[0].id, first.id);
        assert_eq!(overview.handoffs[0].summary, input.summary);
        assert_eq!(overview.handoffs[0].status, "ready");

        // 同 requestId 同内容重放仍幂等返回同一交接。
        let replay = game_content_handoff_create_impl(&db, input.clone()).unwrap();
        assert_eq!(replay.id, first.id);
    }

    #[test]
    fn delivery_request_id_conflict_does_not_write_second_report() {
        let db = memdb();
        let project = make_project(&db, "W6 冲突-回执");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-conflict-delivery",
        );
        let first = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-conflict-1"),
        )
        .unwrap();
        let handoff = db
            .with_read(|conn| load_handoff(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "delivered");
        assert_eq!(handoff.revision, 2);

        // 同 requestId、不同回执内容 → Conflict；不得写入第二条回执。
        let mut changed = delivery_input(&project.id, &handoff, "rep-conflict-1");
        changed.summary = "另一版回执摘要".to_string();
        let err = game_content_delivery_create_impl(&db, changed).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));

        let overview =
            game_content_handoff_overview_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(overview.reports.len(), 1, "冲突提交不应新增回执");
        assert_eq!(overview.reports[0].id, first.id);
        assert_eq!(overview.reports[0].summary, first.summary);
        let handoff = db
            .with_read(|conn| load_handoff(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "delivered");
        assert_eq!(handoff.revision, 2);

        // 同 requestId 同内容重放仍幂等返回同一回执。
        let replay = game_content_delivery_create_impl(&db, delivery_input(
            &project.id,
            &handoff,
            "rep-conflict-1",
        ))
        .unwrap();
        assert_eq!(replay.id, first.id);
    }

    #[test]
    fn verify_request_id_conflict_does_not_write_second_verification() {
        let db = memdb();
        let project = make_project(&db, "W6 冲突-核验");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-conflict-verify",
        );
        let report = game_content_delivery_create_impl(
            &db,
            delivery_input(&project.id, &handoff, "rep-verify-1"),
        )
        .unwrap();
        let verify_input = GameDeliveryVerifyInput {
            project_id: project.id.clone(),
            report_id: report.id.clone(),
            expected_handoff_revision: 2,
            outcome: "verified".to_string(),
            note: "独立核验通过".to_string(),
            verified_by: "本地验收人".to_string(),
            request_id: "verify-conflict-1".to_string(),
        };
        let first = game_content_delivery_verify_impl(&db, verify_input.clone()).unwrap();
        let handoff = db
            .with_read(|conn| load_handoff(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "verified");
        assert_eq!(handoff.revision, 3);

        // 同 requestId、不同核验内容 → Conflict；不得写入第二条核验记录。
        let mut changed = verify_input.clone();
        changed.note = "另一版核验说明".to_string();
        let err = game_content_delivery_verify_impl(&db, changed).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));

        let overview =
            game_content_handoff_overview_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(overview.verifications.len(), 1, "冲突提交不应新增核验");
        assert_eq!(overview.verifications[0].id, first.id);
        assert_eq!(overview.verifications[0].note, first.note);
        let handoff = db
            .with_read(|conn| load_handoff(conn, &project.id, &handoff.id))
            .unwrap();
        assert_eq!(handoff.status, "verified");
        assert_eq!(handoff.revision, 3);

        // 同 requestId 同内容重放仍幂等返回同一核验记录。
        let replay = game_content_delivery_verify_impl(&db, verify_input).unwrap();
        assert_eq!(replay.id, first.id);
    }

    #[test]
    fn overview_limit_and_offset_are_clamped_to_valid_range() {
        let db = memdb();
        let project = make_project(&db, "W6 分页项目");
        let object = make_object(&db, &project.id);

        let cases: [(Option<i64>, Option<i64>, i64, i64); 5] = [
            (Some(0), None, 1, 0),
            (Some(-5), None, 1, 0),
            (Some(201), None, 200, 0),
            (None, None, 50, 0),
            (Some(10), Some(-3), 10, 0),
        ];
        for (limit, offset, expected_limit, expected_offset) in cases {
            let overview = game_content_handoff_overview_impl(
                &db,
                &project.id,
                &object.id,
                limit,
                offset,
            )
            .unwrap();
            assert_eq!(
                overview.limit, expected_limit,
                "limit={limit:?} offset={offset:?} 生效 limit 应为 {expected_limit}"
            );
            assert_eq!(
                overview.offset, expected_offset,
                "limit={limit:?} offset={offset:?} 生效 offset 应为 {expected_offset}"
            );
        }
    }

    #[test]
    fn context_budget_rejects_out_of_range_and_accepts_boundaries() {
        let db = memdb();
        let project = make_project(&db, "W6 预算项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);

        // 区间外：999 与 30001 被拒，且不落库。
        let below = budget_handoff_input(
            &project.id,
            &object.id,
            object.revision,
            &item.id,
            &design.id,
            Some(999),
            "budget-below",
        );
        let err = game_content_handoff_create_impl(&db, below).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));

        let above = budget_handoff_input(
            &project.id,
            &object.id,
            object.revision,
            &item.id,
            &design.id,
            Some(30001),
            "budget-above",
        );
        let err = game_content_handoff_create_impl(&db, above).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));

        let overview =
            game_content_handoff_overview_impl(&db, &project.id, &object.id, None, None).unwrap();
        assert_eq!(overview.total, 0, "预算非法的交接不应写入");

        // 边界值 1000 / 30000 被接受，且读回的 budget 与提交一致。
        let low = budget_handoff_input(
            &project.id,
            &object.id,
            object.revision,
            &item.id,
            &design.id,
            Some(1000),
            "budget-low",
        );
        let low_handoff = game_content_handoff_create_impl(&db, low).unwrap();
        assert_eq!(low_handoff.context_budget, 1000);

        let high = budget_handoff_input(
            &project.id,
            &object.id,
            object.revision,
            &item.id,
            &design.id,
            Some(30000),
            "budget-high",
        );
        let high_handoff = game_content_handoff_create_impl(&db, high).unwrap();
        assert_eq!(high_handoff.context_budget, 30000);

        // 缺省 budget 走应用默认 8000。
        let default = budget_handoff_input(
            &project.id,
            &object.id,
            object.revision,
            &item.id,
            &design.id,
            None,
            "budget-default",
        );
        let default_handoff = game_content_handoff_create_impl(&db, default).unwrap();
        assert_eq!(default_handoff.context_budget, 8000);
    }

    #[test]
    fn snapshot_derived_fields_have_expected_shape() {
        let db = memdb();
        let project = make_project(&db, "W6 快照项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);
        let handoff = create_handoff(
            &db,
            &project.id,
            &object.id,
            &item.id,
            &design.id,
            "handoff-snapshot-shape",
        );
        let snapshot = &handoff.context_snapshot;

        let relations = snapshot
            .get("relations")
            .expect("快照应包含 relations 顶层数组");
        assert!(relations.is_array(), "relations 应为数组");

        let counts = snapshot.get("counts").expect("快照应包含 counts 对象");
        let total_relations = counts.get("relations").expect("counts.relations");
        let returned = counts.get("returnedRelations").expect("counts.returnedRelations");
        let test_cases = counts.get("activeTestCases").expect("counts.activeTestCases");
        let impl_refs = counts.get("implementationRefs").expect("counts.implementationRefs");
        assert!(total_relations.is_i64(), "counts.relations 应为数值");
        assert!(returned.is_i64(), "counts.returnedRelations 应为数值");
        assert!(test_cases.is_i64(), "counts.activeTestCases 应为数值");
        assert!(impl_refs.is_i64(), "counts.implementationRefs 应为数值");
        assert_eq!(
            returned.as_i64().expect("returnedRelations 应为数值"),
            relations.as_array().unwrap().len() as i64,
            "returnedRelations 应等于 relations 数组长度"
        );

        let truncated = snapshot.get("truncated").expect("快照应包含 truncated 对象");
        let truncated_relations = truncated.get("relations").expect("truncated.relations");
        assert!(truncated_relations.is_boolean(), "truncated.relations 应为布尔");
        assert!(
            truncated.get("notes").expect("truncated.notes").is_array(),
            "truncated.notes 应为数组"
        );
    }

    #[test]
    fn snapshot_marks_relations_truncated_when_edges_exceed_budget_limit() {
        let db = memdb();
        let project = make_project(&db, "W6 快照截断项目");
        let object = make_object(&db, &project.id);
        let item = make_item(&db, &project.id);
        let design = make_design(&db, &project.id, &object.id);

        // 构造 5 条一跳关系；budget=1000 时 relation_limit = clamp(1000/500, 4, 40) = 4。
        let mut targets = Vec::new();
        for index in 1..=5 {
            let target = game_content_save_impl(
                &db,
                GameContentSaveInput {
                    project_id: project.id.clone(),
                    object_type: "mechanic".to_string(),
                    name: format!("关联目标 {index}"),
                    summary: Some("快照截断夹具".to_string()),
                    ..Default::default()
                },
            )
            .expect("创建关系目标对象");
            targets.push(target);
        }
        db.with_transaction(|conn| {
            for target in &targets {
                conn.execute(
                    "INSERT INTO game_content_edges
                       (id, project_id, source_object_id, target_object_id, relation_type,
                        note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, 'depends_on', '', ?5, ?5)",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        project.id,
                        object.id,
                        target.id,
                        "2026-01-01T00:00:00Z"
                    ],
                )?;
            }
            Ok(())
        })
        .expect("写入夹具关系");

        // budget=1000 时 relation_limit = clamp(1000/500, 4, 40) = 4，5 条关系超过上限。
        let truncate_input = budget_handoff_input(
            &project.id,
            &object.id,
            object.revision,
            &item.id,
            &design.id,
            Some(1000),
            "handoff-snapshot-truncated",
        );
        let handoff = game_content_handoff_create_impl(&db, truncate_input).unwrap();
        let snapshot = &handoff.context_snapshot;
        let counts = snapshot.get("counts").expect("counts 对象");
        let relations_total = counts
            .get("relations")
            .and_then(|v| v.as_i64())
            .expect("counts.relations 数值");
        let returned = counts
            .get("returnedRelations")
            .and_then(|v| v.as_i64())
            .expect("counts.returnedRelations 数值");
        assert_eq!(relations_total, 5);
        assert_eq!(returned, 4, "LIMIT 4 条关系被返回");
        let truncated = snapshot
            .get("truncated")
            .and_then(|t| t.get("relations"))
            .and_then(|v| v.as_bool())
            .expect("truncated.relations 布尔");
        assert!(truncated, "关系数超过预算上限时 truncated.relations 应为 true");
    }
