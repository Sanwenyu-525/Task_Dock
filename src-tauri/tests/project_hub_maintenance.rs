//! 项目管理业务闭环集成测试（v126，真实 SQLite）。
//!
//! 覆盖任务要求的 15 项中的后端部分：
//! 2 新增能力需求 / 3 编辑能力需求 / 4 删除能力需求 / 5 不同项目的能力隔离 /
//! 6 资源关联与解除关联 / 7 共享资源保护 / 8 资源失效 /
//! 9 交付物新增 / 10 交付物状态流转 / 11 验收通过 / 12 驳回与重新提交 /
//! 13 项目归档后的写入保护 / 14 并发修改冲突。
//!
//! 结构化目标的 CRUD 另有 `project_hub_goals.rs`；本文件聚焦能力、资源与交付。

use task_dock_lib::db::Db;
use task_dock_lib::error::AppError;
use task_dock_lib::project_hub::resources::{self, ResourceLinkInput};
use task_dock_lib::project_hub::service::{
    create_capability_requirement, create_deliverable, create_project, create_project_root,
    delete_capability_requirement, delete_deliverable, deliverable_history, get_snapshot,
    transition_deliverable, update_capability_requirement, update_deliverable,
    CapabilityRequirementInput, CapabilityRequirementPatch, CreateProjectInput,
    CreateProjectRootInput, DeliverableAction, DeliverableInput, DeliverablePatch,
    DeliverableTransitionInput,
};

fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

fn count(db: &Db, sql: &str) -> i64 {
    db.with_conn(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
        .unwrap()
}

fn text(db: &Db, sql: &str) -> String {
    db.with_conn(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
        .unwrap()
}

fn root_input(name: &str) -> CreateProjectRootInput {
    CreateProjectRootInput {
        name: name.into(),
        kind: "general".into(),
        description: "描述".into(),
        goal: "目标".into(),
        target_date: None,
        root_path: None,
        dev_project_id: None,
        note: None,
        template_id: None,
        plan_name: None,
        plan_description: None,
        plan_status: None,
        plan_sort_order: None,
    }
}

fn empty_project(db: &Db, name: &str) -> String {
    create_project_root(db, root_input(name)).unwrap().id
}

fn requirement_input(name: &str) -> CapabilityRequirementInput {
    CapabilityRequirementInput {
        name: name.into(),
        category: "human".into(),
        description: String::new(),
        necessity: "required".into(),
        target_level: "basic".into(),
        assessment_level: None,
        status: None,
        impact: String::new(),
        alternative: String::new(),
        phase_id: None,
        sort_order: None,
    }
}

fn deliverable_input(title: &str) -> DeliverableInput {
    DeliverableInput {
        title: title.into(),
        kind: "document".into(),
        phase_id: None,
        target_path: "docs/outline.md".into(),
        external_url: String::new(),
        evidence: String::new(),
        sort_order: None,
    }
}

fn empty_patch(expected_revision: i64) -> CapabilityRequirementPatch {
    CapabilityRequirementPatch {
        expected_revision,
        necessity: None,
        target_level: None,
        assessment_level: None,
        status: None,
        impact: None,
        alternative: None,
        phase_id: None,
        sort_order: None,
    }
}

fn deliverable_patch(expected_revision: i64) -> DeliverablePatch {
    DeliverablePatch {
        expected_revision,
        title: None,
        kind: None,
        phase_id: None,
        target_path: None,
        external_url: None,
        evidence: None,
        sort_order: None,
    }
}

fn seed_knowledge(db: &Db, id: &str, name: &str, project_id: Option<&str>) {
    let now = "2026-12-04T00:00:00Z";
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO knowledge_bases (id, name, kind, project_id, created_at, updated_at)
             VALUES (?1, ?2, 'project', ?3, ?4, ?4)",
            rusqlite::params![id, name, project_id, now],
        )?;
        Ok(())
    })
    .unwrap();
}

// ── 2 / 3 / 4 / 5：能力需求 CRUD 与隔离 ─────────────────────────────

#[test]
fn creating_a_requirement_reuses_the_shared_capability_definition() {
    let db = memdb();
    let project = empty_project(&db, "能力项目");

    let first = create_capability_requirement(&db, &project, requirement_input("长篇叙事"))
        .expect("创建能力需求");
    assert_eq!(first.name, "长篇叙事");
    assert_eq!(first.necessity, "required");
    assert_eq!(first.revision, 1);

    // 能力定义只有一行：两个项目引用同一能力是常态。
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_capabilities"), 1);

    // 同一项目重复需求 → Conflict（UNIQUE(project_id, capability_id)）。
    let again = create_capability_requirement(&db, &project, requirement_input("长篇叙事"));
    assert!(matches!(again, Err(AppError::Conflict(_))), "{again:?}");
}

#[test]
fn editing_a_requirement_updates_necessity_assessment_and_bumps_revision() {
    let db = memdb();
    let project = empty_project(&db, "能力项目");
    let created = create_capability_requirement(&db, &project, requirement_input("结构设计"))
        .expect("创建能力需求");

    let patch = CapabilityRequirementPatch {
        necessity: Some("optional".into()),
        assessment_level: Some(Some("proficient".into())),
        impact: Some("影响主线节奏".into()),
        ..empty_patch(created.revision)
    };
    let updated = update_capability_requirement(&db, &project, &created.id, patch)
        .expect("修改能力需求");
    assert_eq!(updated.necessity, "optional");
    assert_eq!(updated.assessment_level.as_deref(), Some("proficient"));
    assert_eq!(updated.impact, "影响主线节奏");
    assert_eq!(updated.revision, created.revision + 1);

    // 评估等级可以显式清空为「未评估」（与 unknown 语义不同）。
    let cleared = update_capability_requirement(
        &db,
        &project,
        &created.id,
        CapabilityRequirementPatch {
            assessment_level: Some(None),
            ..empty_patch(updated.revision)
        },
    )
    .expect("清空评估等级");
    assert_eq!(cleared.assessment_level, None);

    // 非法枚举值被拒绝。
    let invalid = update_capability_requirement(
        &db,
        &project,
        &created.id,
        CapabilityRequirementPatch {
            necessity: Some("must-have".into()),
            ..empty_patch(cleared.revision)
        },
    );
    assert!(matches!(invalid, Err(AppError::Validation(_))), "{invalid:?}");
}

#[test]
fn deleting_a_requirement_keeps_the_capability_definition_and_shared_links() {
    let db = memdb();
    let owner = empty_project(&db, "归属项目");
    let other = empty_project(&db, "其他项目");

    let requirement =
        create_capability_requirement(&db, &owner, requirement_input("共享能力")).unwrap();
    // 另一个项目引用同一能力定义。
    create_capability_requirement(&db, &other, requirement_input("共享能力")).unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_capabilities"), 1);

    seed_knowledge(&db, "kb-owner", "归属私有库", Some(&owner));
    seed_knowledge(&db, "kb-global", "全局库", None);

    resources::link(
        &db,
        &owner,
        ResourceLinkInput {
            capability_id: requirement.capability_id.clone(),
            resource_kind: "knowledge".into(),
            resource_id: "kb-owner".into(),
        },
    )
    .unwrap();
    // 全局资源 → scope='global'，跨项目共享一条关联。
    let shared = resources::link(
        &db,
        &owner,
        ResourceLinkInput {
            capability_id: requirement.capability_id.clone(),
            resource_kind: "knowledge".into(),
            resource_id: "kb-global".into(),
        },
    )
    .unwrap();
    assert_eq!(shared.scope, "global");

    let outcome =
        delete_capability_requirement(&db, &owner, &requirement.id, requirement.revision)
            .expect("删除能力需求");
    assert_eq!(outcome.removed, 1);
    assert_eq!(outcome.removed_project_links, 1, "本项目私有关联被清理");
    assert!(outcome.capability_definition_kept, "能力定义必须保留");

    // 能力定义仍在（其他项目还在引用）。
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_capabilities"), 1);
    // 其他项目的需求不受影响。
    assert_eq!(
        count(
            &db,
            &format!(
                "SELECT COUNT(*) FROM project_capability_requirements WHERE project_id = '{other}'"
            )
        ),
        1
    );
    // 共享关联仍在（对其他项目可见）。
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM capability_resource_links WHERE scope = 'global'"
        ),
        1
    );
    // 资源本体一个都没删。
    assert_eq!(count(&db, "SELECT COUNT(*) FROM knowledge_bases"), 2);
}

#[test]
fn requirements_are_isolated_between_projects() {
    let db = memdb();
    let a = empty_project(&db, "项目 A");
    let b = empty_project(&db, "项目 B");
    let requirement = create_capability_requirement(&db, &a, requirement_input("隔离能力"))
        .expect("创建能力需求");

    // B 不能编辑 A 的需求。
    let edit = update_capability_requirement(
        &db,
        &b,
        &requirement.id,
        CapabilityRequirementPatch {
            necessity: Some("optional".into()),
            ..empty_patch(requirement.revision)
        },
    );
    assert!(matches!(edit, Err(AppError::Forbidden(_))), "{edit:?}");

    // B 也不能删除 A 的需求。
    let delete = delete_capability_requirement(&db, &b, &requirement.id, requirement.revision);
    assert!(matches!(delete, Err(AppError::Forbidden(_))), "{delete:?}");

    // A 的需求行仍在，B 的快照里看不到它。
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM project_capability_requirements"),
        1
    );
    let snapshot_b = get_snapshot(&db, &b).unwrap();
    assert!(snapshot_b.capabilities.is_empty(), "B 不得看到 A 的能力需求");
}

// ── 6 / 7 / 8：资源关联、共享保护与失效 ─────────────────────────────

#[test]
fn linking_is_idempotent_and_unlinking_keeps_the_resource_body() {
    let db = memdb();
    let project = empty_project(&db, "资源项目");
    let requirement =
        create_capability_requirement(&db, &project, requirement_input("资源能力")).unwrap();
    seed_knowledge(&db, "kb-1", "写作手册", Some(&project));

    let input = ResourceLinkInput {
        capability_id: requirement.capability_id.clone(),
        resource_kind: "knowledge".into(),
        resource_id: "kb-1".into(),
    };
    let first = resources::link(&db, &project, input.clone()).unwrap();
    let second = resources::link(&db, &project, input).unwrap();
    assert_eq!(first.id, second.id, "重复绑定必须幂等，不新增行");
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM capability_resource_links"),
        1
    );

    resources::unlink(&db, &project, &first.id).unwrap();
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM capability_resource_links"),
        0,
        "只删关联行"
    );
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM knowledge_bases"),
        1,
        "资源本体必须保留"
    );
}

#[test]
fn shared_links_cannot_be_removed_by_other_projects() {
    let db = memdb();
    let owner = empty_project(&db, "创建者");
    let viewer = empty_project(&db, "观察者");
    let requirement =
        create_capability_requirement(&db, &owner, requirement_input("共享能力")).unwrap();
    create_capability_requirement(&db, &viewer, requirement_input("共享能力")).unwrap();
    seed_knowledge(&db, "kb-global", "全局库", None);

    let shared = resources::link(
        &db,
        &owner,
        ResourceLinkInput {
            capability_id: requirement.capability_id.clone(),
            resource_kind: "knowledge".into(),
            resource_id: "kb-global".into(),
        },
    )
    .unwrap();
    assert_eq!(shared.scope, "global");

    // 观察者可见、可校验。
    let visible = resources::links(&db, &viewer).unwrap();
    assert_eq!(visible.len(), 1);
    resources::validate(&db, &viewer, &shared.id).expect("共享关联允许校验");

    // 但不能解除。
    let unlink = resources::unlink(&db, &viewer, &shared.id);
    assert!(matches!(unlink, Err(AppError::Forbidden(_))), "{unlink:?}");
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM capability_resource_links"),
        1
    );
}

#[test]
fn validating_a_vanished_resource_reports_unavailable_with_the_reason() {
    let db = memdb();
    let project = empty_project(&db, "失效项目");
    let requirement =
        create_capability_requirement(&db, &project, requirement_input("失效能力")).unwrap();
    seed_knowledge(&db, "kb-gone", "即将消失的库", Some(&project));

    let link = resources::link(
        &db,
        &project,
        ResourceLinkInput {
            capability_id: requirement.capability_id.clone(),
            resource_kind: "knowledge".into(),
            resource_id: "kb-gone".into(),
        },
    )
    .unwrap();
    assert_eq!(link.availability, "available");

    // 资源本体被删除（模拟作用域变化 / 资源被删）。
    db.with_conn(|c| {
        c.execute("DELETE FROM knowledge_bases WHERE id = 'kb-gone'", [])?;
        Ok(())
    })
    .unwrap();

    let validated = resources::validate(&db, &project, &link.id).unwrap();
    assert_eq!(validated.availability, "unavailable");
    assert!(
        validated.detail.contains("不在当前项目可见范围"),
        "必须说明失效依据，实际：{}",
        validated.detail
    );
    assert!(validated.last_checked_at.is_some());
}

// ── 9 / 10 / 11 / 12：交付物登记、状态机与验收记录 ──────────────────

#[test]
fn registering_a_deliverable_starts_planned_and_rejects_unknown_kinds() {
    let db = memdb();
    let project = empty_project(&db, "交付项目");

    let created = create_deliverable(&db, &project, deliverable_input("卷一大纲")).unwrap();
    assert_eq!(created.status, "planned");
    assert_eq!(created.kind, "document");
    assert_eq!(created.revision, 1);
    assert!(created.produced_at.is_none());
    assert!(created.accepted_at.is_none());

    // 审计记录已写入。
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM project_events WHERE kind = 'deliverable_created'"
        ),
        1
    );

    // 非法类型被表 CHECK 之前的应用层校验拒绝。
    let invalid = create_deliverable(
        &db,
        &project,
        DeliverableInput {
            kind: "outline".into(),
            ..deliverable_input("非法类型")
        },
    );
    assert!(matches!(invalid, Err(AppError::Validation(_))), "{invalid:?}");

    // 外部链接协议白名单。
    let bad_url = create_deliverable(
        &db,
        &project,
        DeliverableInput {
            external_url: "ftp://example.com/a".into(),
            ..deliverable_input("非法链接")
        },
    );
    assert!(matches!(bad_url, Err(AppError::Validation(_))), "{bad_url:?}");
}

#[test]
fn only_the_four_documented_transitions_are_accepted() {
    let db = memdb();
    let project = empty_project(&db, "状态机项目");

    // planned → produced
    let planned = create_deliverable(&db, &project, deliverable_input("A")).unwrap();
    let produced = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Submit,
        planned.revision,
        DeliverableTransitionInput::default(),
    )
    .unwrap();
    assert_eq!(produced.status, "produced");
    assert!(produced.produced_at.is_some());
    assert!(produced.submitted_at.is_some());

    // produced → produced（自环）非法
    let again = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Submit,
        produced.revision,
        DeliverableTransitionInput::default(),
    );
    assert!(matches!(again, Err(AppError::Conflict(_))), "{again:?}");

    // planned → accepted 非法（必须先提交）
    let direct = create_deliverable(&db, &project, deliverable_input("B")).unwrap();
    let skip = transition_deliverable(
        &db,
        &project,
        &direct.id,
        DeliverableAction::Accept,
        direct.revision,
        DeliverableTransitionInput::default(),
    );
    assert!(matches!(skip, Err(AppError::Conflict(_))), "{skip:?}");

    // planned → rejected 非法
    let skip_reject = transition_deliverable(
        &db,
        &project,
        &direct.id,
        DeliverableAction::Reject,
        direct.revision,
        DeliverableTransitionInput {
            reject_reason: Some("理由".into()),
            ..Default::default()
        },
    );
    assert!(
        matches!(skip_reject, Err(AppError::Conflict(_))),
        "{skip_reject:?}"
    );
}

#[test]
fn accepting_records_the_acceptance_time_and_makes_content_read_only() {
    let db = memdb();
    let project = empty_project(&db, "验收项目");
    let planned = create_deliverable(&db, &project, deliverable_input("验收对象")).unwrap();
    let produced = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Submit,
        planned.revision,
        DeliverableTransitionInput::default(),
    )
    .unwrap();

    let accepted = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Accept,
        produced.revision,
        DeliverableTransitionInput {
            review_note: Some("评审通过".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(accepted.status, "accepted");
    assert!(accepted.accepted_at.is_some(), "通过验收必须记录验收时间");
    assert_eq!(accepted.review_note, "评审通过");
    assert!(accepted.rejected_at.is_none());
    assert_eq!(accepted.reject_reason, "");

    // 已验收交付物内容只读。
    let edit = update_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverablePatch {
            title: Some("改名".into()),
            ..deliverable_patch(accepted.revision)
        },
    );
    assert!(matches!(edit, Err(AppError::Conflict(_))), "{edit:?}");

    // 已验收不能再流转。
    let after = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Submit,
        accepted.revision,
        DeliverableTransitionInput::default(),
    );
    assert!(matches!(after, Err(AppError::Conflict(_))), "{after:?}");

    // 验收记录可查。
    let history = deliverable_history(&db, &project, &planned.id).unwrap();
    assert!(history.iter().any(|item| item.kind == "deliverable_accepted"));
    assert!(history
        .iter()
        .any(|item| item.kind == "deliverable_submitted"));
}

#[test]
fn rejecting_requires_a_reason_and_resubmitting_returns_to_produced() {
    let db = memdb();
    let project = empty_project(&db, "驳回项目");
    let planned = create_deliverable(&db, &project, deliverable_input("待驳回")).unwrap();
    let produced = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Submit,
        planned.revision,
        DeliverableTransitionInput::default(),
    )
    .unwrap();

    // 驳回缺原因 → Validation。
    let no_reason = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Reject,
        produced.revision,
        DeliverableTransitionInput::default(),
    );
    assert!(
        matches!(no_reason, Err(AppError::Validation(_))),
        "{no_reason:?}"
    );

    let rejected = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Reject,
        produced.revision,
        DeliverableTransitionInput {
            reject_reason: Some("证据不足".into()),
            review_note: Some("需要补充截图".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(rejected.status, "rejected");
    assert_eq!(rejected.reject_reason, "证据不足");
    assert!(rejected.rejected_at.is_some());
    assert!(rejected.accepted_at.is_none(), "驳回不得留验收时间");

    // 重新提交回 produced，首次产出时间保留。
    let resubmitted = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Submit,
        rejected.revision,
        DeliverableTransitionInput {
            evidence: Some("已补充截图".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(resubmitted.status, "produced");
    assert_eq!(resubmitted.evidence, "已补充截图");
    assert_eq!(
        resubmitted.produced_at, produced.produced_at,
        "重新提交不覆盖首次产出时间"
    );

    // 驳回事件在历史里，且历史只增不改。
    let history = deliverable_history(&db, &project, &planned.id).unwrap();
    assert!(history.iter().any(|item| item.kind == "deliverable_rejected"));
    assert_eq!(
        history
            .iter()
            .filter(|item| item.kind == "deliverable_submitted")
            .count(),
        2,
        "两次提交各留一条记录"
    );
}

#[test]
fn deleting_a_registration_keeps_the_original_file_and_the_audit_trail() {
    let db = memdb();
    let project = empty_project(&db, "删除登记项目");
    let created = create_deliverable(&db, &project, deliverable_input("待删除")).unwrap();

    // 用真实临时文件验证「只建引用」：删除登记不得删 OS 文件。
    let dir = std::env::temp_dir().join(format!("td-deliverable-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("artifact.md");
    std::fs::write(&file, b"x").unwrap();
    let updated = update_deliverable(
        &db,
        &project,
        &created.id,
        DeliverablePatch {
            target_path: Some(file.to_string_lossy().into_owned()),
            ..deliverable_patch(created.revision)
        },
    )
    .unwrap();

    delete_deliverable(&db, &project, &created.id, updated.revision).unwrap();
    assert!(file.exists(), "删除交付物登记绝不删除原始文件");
    let _ = std::fs::remove_dir_all(&dir);

    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_deliverables"), 0);
    // 审计历史保留。
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM project_events WHERE kind = 'deliverable_deleted'"
        ),
        1
    );
    // 不写 workspace_resource_links。
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM workspace_resource_links"),
        0
    );
}

// ── 13：归档保护 ────────────────────────────────────────────────────

#[test]
fn archived_projects_reject_every_write_in_the_closed_loop() {
    let db = memdb();
    let project = empty_project(&db, "归档项目");
    let requirement =
        create_capability_requirement(&db, &project, requirement_input("归档前能力")).unwrap();
    let deliverable = create_deliverable(&db, &project, deliverable_input("归档前交付物")).unwrap();

    db.with_conn(|c| {
        c.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
            rusqlite::params![project],
        )?;
        Ok(())
    })
    .unwrap();

    let create_requirement =
        create_capability_requirement(&db, &project, requirement_input("归档后能力"));
    assert!(
        matches!(create_requirement, Err(AppError::Validation(_))),
        "{create_requirement:?}"
    );

    let edit_requirement = update_capability_requirement(
        &db,
        &project,
        &requirement.id,
        CapabilityRequirementPatch {
            necessity: Some("optional".into()),
            ..empty_patch(requirement.revision)
        },
    );
    assert!(
        matches!(edit_requirement, Err(AppError::Validation(_))),
        "{edit_requirement:?}"
    );

    let delete_requirement =
        delete_capability_requirement(&db, &project, &requirement.id, requirement.revision);
    assert!(
        matches!(delete_requirement, Err(AppError::Validation(_))),
        "{delete_requirement:?}"
    );

    let create_deliverable = create_deliverable(&db, &project, deliverable_input("归档后交付物"));
    assert!(
        matches!(create_deliverable, Err(AppError::Validation(_))),
        "{create_deliverable:?}"
    );

    let submit = transition_deliverable(
        &db,
        &project,
        &deliverable.id,
        DeliverableAction::Submit,
        deliverable.revision,
        DeliverableTransitionInput::default(),
    );
    assert!(matches!(submit, Err(AppError::Validation(_))), "{submit:?}");

    // 数据未被改动。
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM project_capability_requirements"),
        1
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM project_deliverables"), 1);
    assert_eq!(
        text(&db, "SELECT status FROM project_deliverables"),
        "planned"
    );
}

// ── 14：并发冲突 ────────────────────────────────────────────────────

#[test]
fn stale_expected_revision_is_rejected_without_overwriting() {
    let db = memdb();
    let project = empty_project(&db, "并发项目");
    let requirement =
        create_capability_requirement(&db, &project, requirement_input("并发能力")).unwrap();
    let deliverable = create_deliverable(&db, &project, deliverable_input("并发交付物")).unwrap();

    // 第一次写入成功，revision 递增。
    let updated = update_capability_requirement(
        &db,
        &project,
        &requirement.id,
        CapabilityRequirementPatch {
            necessity: Some("recommended".into()),
            ..empty_patch(requirement.revision)
        },
    )
    .unwrap();

    // 用过期 revision 再写：必须 Conflict，且不覆盖已提交的值。
    let stale = update_capability_requirement(
        &db,
        &project,
        &requirement.id,
        CapabilityRequirementPatch {
            necessity: Some("optional".into()),
            ..empty_patch(requirement.revision)
        },
    );
    assert!(matches!(stale, Err(AppError::Conflict(_))), "{stale:?}");
    assert_eq!(
        text(
            &db,
            "SELECT necessity FROM project_capability_requirements WHERE id = (SELECT id FROM project_capability_requirements LIMIT 1)"
        ),
        "recommended",
        "过期写入不得覆盖已提交数据"
    );
    assert_eq!(updated.revision, requirement.revision + 1);

    // 交付物状态流转同样受行级版本保护。
    let submitted = transition_deliverable(
        &db,
        &project,
        &deliverable.id,
        DeliverableAction::Submit,
        deliverable.revision,
        DeliverableTransitionInput::default(),
    )
    .unwrap();
    let stale_transition = transition_deliverable(
        &db,
        &project,
        &deliverable.id,
        DeliverableAction::Accept,
        deliverable.revision,
        DeliverableTransitionInput::default(),
    );
    assert!(
        matches!(stale_transition, Err(AppError::Conflict(_))),
        "{stale_transition:?}"
    );
    assert_eq!(
        text(&db, "SELECT status FROM project_deliverables"),
        "produced"
    );
    assert_eq!(submitted.revision, deliverable.revision + 1);
}

// ── 快照读模型包含新列 ──────────────────────────────────────────────

#[test]
fn snapshot_exposes_row_revisions_and_acceptance_columns() {
    let db = memdb();
    let project = empty_project(&db, "快照项目");
    create_capability_requirement(&db, &project, requirement_input("快照能力")).unwrap();
    let planned = create_deliverable(&db, &project, deliverable_input("快照交付物")).unwrap();
    let produced = transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Submit,
        planned.revision,
        DeliverableTransitionInput::default(),
    )
    .unwrap();
    transition_deliverable(
        &db,
        &project,
        &planned.id,
        DeliverableAction::Reject,
        produced.revision,
        DeliverableTransitionInput {
            reject_reason: Some("缺证据".into()),
            ..Default::default()
        },
    )
    .unwrap();

    let snapshot = get_snapshot(&db, &project).unwrap();
    assert_eq!(snapshot.capabilities.len(), 1);
    assert_eq!(snapshot.capabilities[0].revision, 1);
    assert_eq!(snapshot.deliverables.len(), 1);
    let item = &snapshot.deliverables[0];
    assert_eq!(item.status, "rejected");
    assert_eq!(item.reject_reason, "缺证据");
    assert!(item.rejected_at.is_some());
    assert!(item.submitted_at.is_some());
    assert!(item.revision >= 3, "三次写入后版本递增");
}

// ── 复用既有创建流程的能力需求，不产生第二套数据 ────────────────────

#[test]
fn creation_time_capabilities_and_maintained_requirements_share_one_table() {
    let db = memdb();
    let input = CreateProjectInput {
        name: "创建流程项目".into(),
        kind: "general".into(),
        description: String::new(),
        goal: "目标".into(),
        target_date: None,
        root_path: None,
        template_id: None,
        client_request_id: Some("req-1".into()),
        goals: vec![],
        phases: vec![],
        features: vec![],
        tasks: vec![],
        capabilities: vec![task_dock_lib::project_hub::service::CreateCapabilityInput {
            name: "创建时能力".into(),
            category: "human".into(),
            necessity: "required".into(),
            target_level: "basic".into(),
            impact: String::new(),
            alternative: String::new(),
            phase_index: None,
        }],
    };
    let snapshot = create_project(&db, input).unwrap();
    let project = snapshot.project.id.clone();
    assert_eq!(snapshot.capabilities.len(), 1);
    assert_eq!(snapshot.capabilities[0].revision, 1, "迁移后既有行从 1 起步");

    // 用维护命令再改这条创建时写入的需求：同一行，不是第二套表。
    let updated = update_capability_requirement(
        &db,
        &project,
        &snapshot.capabilities[0].id,
        CapabilityRequirementPatch {
            assessment_level: Some(Some("expert".into())),
            ..empty_patch(snapshot.capabilities[0].revision)
        },
    )
    .unwrap();
    assert_eq!(updated.assessment_level.as_deref(), Some("expert"));
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM project_capability_requirements"),
        1
    );
}

// ── 第二轮验收：删除后历史、意见生命周期、共享定义、缺口计数（2026-12-05）──

#[test]
fn deleted_deliverables_keep_their_acceptance_history() {
    let db = memdb();
    let project = empty_project(&db, "删除历史项目");
    let other = empty_project(&db, "另一个项目");

    let created = create_deliverable(&db, &project, deliverable_input("旧稿")).unwrap();
    let produced = transition_deliverable(
        &db,
        &project,
        &created.id,
        DeliverableAction::Submit,
        created.revision,
        DeliverableTransitionInput::default(),
    )
    .unwrap();
    let rejected = transition_deliverable(
        &db,
        &project,
        &created.id,
        DeliverableAction::Reject,
        produced.revision,
        DeliverableTransitionInput {
            reject_reason: Some("证据不足".into()),
            review_note: Some("需要补充截图".into()),
            ..Default::default()
        },
    )
    .unwrap();
    delete_deliverable(&db, &project, &created.id, rejected.revision).unwrap();

    // 行已删除，但历史仍可读，且包含登记 / 提交 / 驳回 / 删除全部事件。
    let remaining: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM project_deliverables WHERE id = ?1",
                rusqlite::params![created.id],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(remaining, 0);
    let history = deliverable_history(&db, &project, &created.id)
        .expect("删除后历史必须仍可访问");
    for kind in [
        "deliverable_created",
        "deliverable_submitted",
        "deliverable_rejected",
        "deliverable_deleted",
    ] {
        assert!(history.iter().any(|item| item.kind == kind), "缺少 {kind}");
    }
    let reject_event = history
        .iter()
        .find(|item| item.kind == "deliverable_rejected")
        .unwrap();
    assert_eq!(
        reject_event.payload.as_ref().unwrap()["rejectReason"],
        serde_json::json!("证据不足")
    );

    // 已删除登记有只读入口，并如实带出标题 / 状态。
    let deleted = task_dock_lib::project_hub::service::deleted_deliverables(&db, &project).unwrap();
    assert_eq!(deleted.len(), 1);
    assert_eq!(deleted[0].deliverable_id, created.id);
    assert_eq!(deleted[0].title, "旧稿");
    assert_eq!(deleted[0].status, "rejected");

    // 对象不存在且本项目没有任何记录 → NotFound，不伪造空历史。
    let missing = deliverable_history(&db, &project, "no-such-deliverable");
    assert!(matches!(missing, Err(AppError::NotFound(_))), "{missing:?}");

    // 跨项目：他项目仍有行时拒绝；已删除的他项目对象也不得读取。
    let foreign = create_deliverable(&db, &other, deliverable_input("他项目交付物")).unwrap();
    let cross = deliverable_history(&db, &project, &foreign.id);
    assert!(matches!(cross, Err(AppError::Forbidden(_))), "{cross:?}");
    delete_deliverable(&db, &other, &foreign.id, foreign.revision).unwrap();
    let cross_deleted = deliverable_history(&db, &project, &foreign.id);
    assert!(matches!(cross_deleted, Err(AppError::NotFound(_))), "{cross_deleted:?}");
    // 本项目的已删除清单不得出现其他项目的数据。
    let mine = task_dock_lib::project_hub::service::deleted_deliverables(&db, &project).unwrap();
    assert!(mine.iter().all(|item| item.deliverable_id != foreign.id));
}

#[test]
fn resubmitting_clears_the_current_note_and_accept_clears_the_previous_rejection() {
    let db = memdb();
    let project = empty_project(&db, "意见生命周期项目");
    let created = create_deliverable(&db, &project, deliverable_input("复审物")).unwrap();
    let produced = transition_deliverable(
        &db,
        &project,
        &created.id,
        DeliverableAction::Submit,
        created.revision,
        DeliverableTransitionInput::default(),
    )
    .unwrap();
    let rejected = transition_deliverable(
        &db,
        &project,
        &created.id,
        DeliverableAction::Reject,
        produced.revision,
        DeliverableTransitionInput {
            reject_reason: Some("证据不足".into()),
            review_note: Some("需要补充截图".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(rejected.review_note, "需要补充截图");

    // 重新提交：当前验收意见清空；首次产出时间不变；上一轮驳回保留为「上次驳回」。
    let resubmitted = transition_deliverable(
        &db,
        &project,
        &created.id,
        DeliverableAction::Submit,
        rejected.revision,
        DeliverableTransitionInput {
            review_note: Some("这次总要保留吧".into()),
            evidence: Some("已补充截图".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(resubmitted.status, "produced");
    assert_eq!(resubmitted.review_note, "", "重新提交必须清空当前验收意见");
    assert_eq!(resubmitted.reject_reason, "证据不足", "上一轮驳回原因保留");
    assert_eq!(resubmitted.rejected_at, rejected.rejected_at, "上次驳回时间保留");
    assert_eq!(resubmitted.produced_at, produced.produced_at, "首次产出时间不变");

    // 历史驳回原因只在事件里保留，且不因重新提交而删除。
    let history = deliverable_history(&db, &project, &created.id).unwrap();
    let rejects = history
        .iter()
        .filter(|item| item.kind == "deliverable_rejected")
        .count();
    assert_eq!(rejects, 1, "重新提交不得删除历史驳回事件");

    // 新一轮通过：清空上一轮驳回字段；成功时只显示本轮意见。
    let accepted = transition_deliverable(
        &db,
        &project,
        &created.id,
        DeliverableAction::Accept,
        resubmitted.revision,
        DeliverableTransitionInput {
            review_note: Some("复审通过".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(accepted.review_note, "复审通过");
    assert_eq!(accepted.reject_reason, "");
    assert!(accepted.rejected_at.is_none(), "通过后不得继续显示上一轮驳回");
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM project_events WHERE kind = 'deliverable_rejected'"),
        1,
        "通过不得删除历史驳回事件"
    );
}

#[test]
fn reusing_a_capability_definition_never_silently_drops_the_description() {
    let db = memdb();
    let a = empty_project(&db, "能力项目 A");
    let b = empty_project(&db, "能力项目 B");

    let first = create_capability_requirement(
        &db,
        &a,
        CapabilityRequirementInput {
            description: "共享说明".into(),
            ..requirement_input("分镜设计")
        },
    )
    .unwrap();
    assert!(!first.capability_reused, "首次定义是新写的");
    assert_eq!(first.description, "共享说明");

    // 复用但输入了不同说明：必须显式拒绝并回显现有说明，不能静默丢弃。
    let mismatch = create_capability_requirement(
        &db,
        &b,
        CapabilityRequirementInput {
            description: "项目 B 想写的说明".into(),
            ..requirement_input("分镜设计")
        },
    );
    match mismatch {
        Err(AppError::Validation(message)) => {
            assert!(message.contains("共享定义"), "{message}");
            assert!(message.contains("共享说明"), "{message}");
        }
        other => panic!("应当拒绝静默覆盖，实际 {other:?}"),
    }

    // 留空说明：复用既有定义，返回 capabilityReused=true，说明仍是共享说明。
    let reused = create_capability_requirement(&db, &b, requirement_input("分镜设计")).unwrap();
    assert!(reused.capability_reused, "复用必须明确告诉调用方");
    assert_eq!(reused.description, "共享说明");
    // 全局定义未被项目局部输入污染。
    assert_eq!(
        text(&db, "SELECT description FROM project_capabilities WHERE name = '分镜设计'"),
        "共享说明"
    );

    // 说明与现有定义一致：允许复用（第三个项目，避免同项目重复需求）。
    let c = empty_project(&db, "能力项目 C");
    let same = create_capability_requirement(
        &db,
        &c,
        CapabilityRequirementInput {
            description: "共享说明".into(),
            ..requirement_input("分镜设计")
        },
    );
    let same = same.expect("相同说明应允许复用");
    assert!(same.capability_reused);
    assert_eq!(same.description, "共享说明");
}

#[test]
fn project_gap_count_only_counts_real_gaps() {
    let db = memdb();
    let project = empty_project(&db, "缺口计数项目");

    // unknown 已评估但无法判定：不是缺口。
    create_capability_requirement(
        &db,
        &project,
        CapabilityRequirementInput {
            name: "无法判定".into(),
            target_level: "expert".into(),
            assessment_level: Some("unknown".into()),
            ..requirement_input("无法判定")
        },
    )
    .unwrap();
    // 未评估：也不是缺口。
    create_capability_requirement(
        &db,
        &project,
        CapabilityRequirementInput {
            name: "待评估".into(),
            target_level: "expert".into(),
            assessment_level: None,
            ..requirement_input("待评估")
        },
    )
    .unwrap();
    // none → expert：真实缺口。
    create_capability_requirement(
        &db,
        &project,
        CapabilityRequirementInput {
            name: "真实缺口".into(),
            target_level: "expert".into(),
            assessment_level: Some("none".into()),
            ..requirement_input("真实缺口")
        },
    )
    .unwrap();
    // expert → basic：已达标。
    create_capability_requirement(
        &db,
        &project,
        CapabilityRequirementInput {
            name: "已达标".into(),
            target_level: "basic".into(),
            assessment_level: Some("expert".into()),
            ..requirement_input("已达标")
        },
    )
    .unwrap();

    let snapshot = get_snapshot(&db, &project).unwrap();
    assert_eq!(snapshot.project.capability_count, 4);
    assert_eq!(snapshot.project.capability_gap_count, 1, "只计真实缺口");
}
