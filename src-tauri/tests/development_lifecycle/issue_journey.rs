//! 同一项目中，手动录入的需求和 Bug 经分诊、规划、修复任务与验收后仍可双向追溯。
use super::*;
use serde_json::json;
use task_dock_lib::{
    collab::{actor::Actor, service::Core},
    commands::development_lifecycle_actions::{
        write_issue_for_lifecycle, LifecycleIssueAction as Action, LifecycleWriteRef,
    },
    development_lifecycle::{feature_task_create, item_write, links},
};

#[test]
fn requirement_to_feature_and_bug_to_fix_without_losing_sources() {
    let db = setup();
    let actor = Actor::ui();
    let record = |kind: &str, title: &str| {
        let draft = IssueInput {
            kind: kind.into(),
            title: title.into(),
            client_request_id: Some(format!("new-{kind}")),
            ..input()
        };
        let pre = preview(&db, &draft);
        let issue = create_issue_for_lifecycle_at(
            &db,
            "a",
            "current",
            &draft,
            Some(&confirmation(&pre)),
            now(),
        )
        .unwrap()
        .issue;
        let target:LifecycleWriteRef=serde_json::from_value(json!({"workspaceProjectId":"a","planningProjectId":"current","id":issue.id,"kind":"issue"})).unwrap();
        let triaged = write_issue_for_lifecycle(
            &db,
            &target,
            issue.revision,
            Action::RecordTriage {
                priority: "P1".into(),
                impact: issue.impact,
                reason: "本轮需处理".into(),
            },
        )
        .unwrap();
        assert_eq!(triaged.assignee, "开发者");
        (target, triaged)
    };
    let (requirement, source) = record("feature", "重启保留列表筛选");
    let feature = links::create_feature(
        &db,
        &actor,
        &links::CreateFeatureRequest {
            workspace_project_id: "a".into(),
            planning_project_id: "current".into(),
            issue_id: source.id.clone(),
            expected_issue_revision: source.revision,
            title: source.title.clone(),
            description: Some(source.description.clone()),
            acceptance_criteria: Some(source.acceptance.clone()),
            priority: source.priority.clone(),
            operation_id: "create-filter-feature".into(),
        },
    )
    .unwrap();
    let (bug_ref, bug) = record("bug", "恢复筛选时串到另一个项目");
    let task = feature_task_create::create(
        &db,
        &serde_json::from_value(json!({
            "workspaceProjectId":"a","planningProjectId":"current","featureId":feature.feature_id,
            "expectedFeatureRevision":1,"operationId":"filter-fix","title":"按项目隔离筛选条件",
            "description":"复测跨项目切换","priority":2,"relation":"implements"
        }))
        .unwrap(),
    )
    .unwrap();
    let task_target = object("task", &task.task_id);
    let revision = get_object(&db, &task_target)
        .unwrap()
        .item
        .native_revision
        .unwrap();
    for (kind, id, relation, expected) in [
        ("feature", &feature.feature_id, "affects", json!(1)),
        ("task", &task.task_id, "fixed_by", revision.clone()),
    ] {
        links::link(
            &db,
            &actor,
            &links::LinkRequest {
                workspace_project_id: "a".into(),
                issue_id: bug.id.clone(),
                target_kind: kind.into(),
                target_id: id.clone(),
                relation: relation.into(),
                expected_issue_revision: bug.revision,
                expected_target_revision: expected,
                operation_id: relation.into(),
            },
        )
        .unwrap();
    }
    item_write::write(
        &db,
        &task_target.r#ref,
        &revision,
        serde_json::from_value(json!({"kind":"taskStatus","status":"completed"})).unwrap(),
    )
    .unwrap();
    let fixed = write_issue_for_lifecycle(
        &db,
        &bug_ref,
        bug.revision,
        Action::Resolve {
            resolution: "隔离项目筛选".into(),
        },
    )
    .unwrap();
    assert!(write_issue_for_lifecycle(
        &db,
        &bug_ref,
        fixed.revision,
        Action::Close {
            reason: "跳过验收".into()
        }
    )
    .is_err());
    write_issue_for_lifecycle(
        &db,
        &bug_ref,
        fixed.revision,
        Action::AttachEvidence {
            title: "跨项目验证".into(),
            evidence_text: "A → B → A 筛选恢复正确".into(),
        },
    )
    .unwrap();
    let detail = db
        .with_read(|c| Core::new(c).get_issue(&actor, &bug.id))
        .unwrap();
    use task_dock_lib::development_lifecycle::quality;
    let feature_id = &feature.feature_id;
    let quality_now = || quality::read(&db, "a", feature_id).unwrap();
    let finish = || {
        item_write::write(
            &db,
            &object("feature", feature_id).r#ref,
            &json!(1),
            serde_json::from_value(json!({"kind":"feature","patch":{"status":"completed"}}))
                .unwrap(),
        )
    };
    let accept = |key: &str, proof: &str| {
        let q = quality_now();
        quality::accept(&db,"a",feature_id,&serde_json::from_value(json!({
            "operationId":key,"expectedRevision":q.revision,"criteriaVersion":q.criteria_version,
            "scopeVersion":q.scope_version,"codeSnapshot":"local/filter-1",
            "results":[{"criterion":q.criteria.trim(),"verdict":"pass","evidenceKind":"collab","evidenceId":proof,"note":"跨项目切换验证通过"}]
        })).unwrap())
    };
    assert_eq!(quality_now().pending_bugs, 1);
    assert!(
        matches!(accept("premature",&detail.evidence[0].id),Err(AppError::Validation(message)) if message.contains("Bug"))
    );
    assert!(matches!(finish(),Err(AppError::Validation(message)) if message.contains("Bug")));
    let verified = write_issue_for_lifecycle(
        &db,
        &bug_ref,
        fixed.revision,
        Action::Verify {
            evidence_id: detail.evidence[0].id.clone(),
        },
    )
    .unwrap();
    let closed = write_issue_for_lifecycle(
        &db,
        &bug_ref,
        verified.revision,
        Action::Close {
            reason: "业务复测通过".into(),
        },
    )
    .unwrap();
    assert_eq!(closed.status, "closed");
    assert_eq!(quality_now().pending_bugs, 0);
    assert!(finish().is_err());
    accept("review-filter", &detail.evidence[0].id).unwrap();
    finish().unwrap();
    assert!(quality_now().completed && quality_now().history[0].current);
    let feature_detail = get_object(&db, &object("feature", &feature.feature_id)).unwrap();
    for id in [&source.id, &bug.id, &task.task_id] {
        assert!(feature_detail.relations.iter().any(|r| &r.r#ref.id == id));
    }
    let original = get_object(&db, &object("issue", &source.id)).unwrap();
    assert_eq!(original.item.native_status.value, "triaged");
    assert!(original
        .relations
        .iter()
        .any(|r| r.r#ref.id == feature.feature_id));
    let result = write_issue_for_lifecycle(
        &db,
        &requirement,
        source.revision,
        Action::Resolve {
            resolution: "已按项目保存筛选并回归".into(),
        },
    )
    .unwrap();
    let done = write_issue_for_lifecycle(
        &db,
        &requirement,
        result.revision,
        Action::Close {
            reason: "验收要求已核对".into(),
        },
    )
    .unwrap();
    assert_eq!(done.status, "closed");
    assert!(
        quality_now().history[0].current,
        "需求正常收尾不能使刚通过的验收失效"
    );
    let reopened = write_issue_for_lifecycle(
        &db,
        &bug_ref,
        closed.revision,
        Action::Reopen {
            reason: "跨项目再次复现".into(),
        },
    )
    .unwrap();
    assert!(!quality_now().history[0].current);
    assert_eq!(quality_now().pending_bugs, 1);
    let req_again = write_issue_for_lifecycle(
        &db,
        &requirement,
        done.revision,
        Action::Reopen {
            reason: "重新核对验收范围".into(),
        },
    )
    .unwrap();
    let resolved = write_issue_for_lifecycle(
        &db,
        &requirement,
        req_again.revision,
        Action::Resolve {
            resolution: "核对跨项目空状态".into(),
        },
    )
    .unwrap();
    let close_again = || {
        write_issue_for_lifecycle(
            &db,
            &requirement,
            resolved.revision,
            Action::Close {
                reason: "已复核最新验收".into(),
            },
        )
    };
    assert!(matches!(close_again(),Err(AppError::Validation(message)) if message.contains("Bug")));
    let fixed = write_issue_for_lifecycle(
        &db,
        &bug_ref,
        reopened.revision,
        Action::Resolve {
            resolution: "补充空状态处理".into(),
        },
    )
    .unwrap();
    write_issue_for_lifecycle(
        &db,
        &bug_ref,
        fixed.revision,
        Action::AttachEvidence {
            title: "第二轮回归".into(),
            evidence_text: "重新验证空状态及项目切换".into(),
        },
    )
    .unwrap();
    let latest = db
        .with_read(|c| Core::new(c).get_issue(&actor, &bug.id))
        .unwrap();
    let proof = &latest
        .evidence
        .iter()
        .find(|e| e.id != detail.evidence[0].id)
        .unwrap()
        .id;
    write_issue_for_lifecycle(
        &db,
        &bug_ref,
        fixed.revision,
        Action::Verify {
            evidence_id: proof.clone(),
        },
    )
    .unwrap();
    assert!(
        matches!(accept("old-proof",&detail.evidence[0].id),Err(AppError::Validation(message)) if message.contains("重开前"))
    );
    assert!(close_again().is_err(), "Bug 已复测但功能仍须重新验收");
    accept("retest-filter", proof).unwrap();
    assert_eq!(close_again().unwrap().status, "closed");
    assert!(quality_now().history[0].current);
}
