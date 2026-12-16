//! FLOW-03 扩展：能力需求作为研发需求来源的行为边界。
//!
//! 四件事必须成立：① 关系固定 `sourced_from`，能力需求只作来源；② 归属按项目根判定；
//! ③ 关系不改写能力需求或研发需求的状态；④ 转需求在事务内同时创建需求与来源关联，
//! 预览绑定能力需求当前版本，过期或不可写时整体不落库。

use super::*;
use serde_json::json;
use task_dock_lib::collab::actor::Actor;
use task_dock_lib::collab::model::IssueInput;
use task_dock_lib::development_lifecycle::capability_issue::{
    create_capability_issue, preview_capability_issue,
};
use task_dock_lib::development_lifecycle::capability_links::{
    capability_links, CapabilityLinksRequest,
};
use task_dock_lib::development_lifecycle::intake::LifecycleIssueConfirmation;
use task_dock_lib::development_lifecycle::links;

fn seed(db: &Db) {
    db.with_transaction(|conn| {
        conn.execute_batch(
            r#"
            INSERT INTO project_capabilities(id,name,category,description,mastery,mastery_note,created_at,updated_at)
              VALUES ('c1','性能压测','tool','','unknown','','2026-12-05','2026-12-05'),
                     ('c2','真机回归','human','','unknown','','2026-12-05','2026-12-05'),
                     ('c3','外项目能力','tool','','unknown','','2026-12-05','2026-12-05');
            INSERT INTO project_capability_requirements(id,project_id,capability_id,necessity,target_level,
                status,impact,alternative,source,sort_order,revision,created_at,updated_at)
              VALUES ('req1','a','c1','required','proficient','open','压测缺环境','','user',0,3,'2026-12-05','2026-12-05'),
                     ('req2','a','c2','required','basic','resolved','','','user',1,1,'2026-12-05','2026-12-05'),
                     ('reqb','b','c3','required','basic','open','外项目','','user',0,1,'2026-12-05','2026-12-05');
            "#,
        )?;
        Ok(())
    })
    .unwrap();
}

fn count(db: &Db, table: &str) -> i64 {
    db.with_read(|c| Ok(c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?))
        .unwrap()
}

fn capability_ref(root: &str, id: &str) -> EntityRef {
    EntityRef {
        workspace_project_id: root.into(),
        kind: "capability".into(),
        id: id.into(),
        planning_project_id: None,
    }
}

fn link_request(
    issue: &str,
    requirement: &str,
    relation: &str,
    target_revision: i64,
    operation: &str,
) -> links::LinkRequest {
    serde_json::from_value(json!({
        "workspaceProjectId":"a","issueId":issue,"targetKind":"capability","targetId":requirement,
        "relation":relation,"expectedIssueRevision":1,"expectedTargetRevision":target_revision,
        "operationId":operation
    }))
    .unwrap()
}

fn issue_input(kind: &str, title: &str, request: &str) -> IssueInput {
    serde_json::from_value(json!({
        "kind": kind, "title": title, "description": "来源：能力需求「性能压测」",
        "priority": "P2", "clientRequestId": request
    }))
    .unwrap()
}

fn confirm(token: &str) -> LifecycleIssueConfirmation {
    LifecycleIssueConfirmation {
        preview_token: token.into(),
        confirmed: true,
    }
}

#[test]
fn capability_link_is_source_only_and_readable_from_both_sides() {
    let db = setup();
    seed(&db);
    let actor = Actor::ui();
    let created = links::link(
        &db,
        &actor,
        &link_request("i1", "req1", "sourced_from", 3, "op-cap-1"),
    )
    .unwrap();
    assert!(created.changed);
    assert_eq!(created.link.target.kind, "capability");
    assert_eq!(created.link.target.id, "req1");
    assert_eq!(created.link.relation, "sourced_from");
    // 能力需求不属于任何计划：planning_project_id 必须为 NULL。
    assert_eq!(created.link.target.planning_project_id, None);

    let from_capability = links::list_links(
        &db,
        &actor,
        &links::LinksRequest {
            r#ref: capability_ref("a", "req1"),
            limit: None,
        },
    )
    .unwrap();
    assert_eq!(from_capability.links.len(), 1);
    assert_eq!(from_capability.links[0].issue.id, "i1");

    let page = capability_links(
        &db,
        &actor,
        &serde_json::from_value::<CapabilityLinksRequest>(json!({
            "workspaceProjectId":"a","capabilityRequirementId":"req1","limit":null
        }))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(page.links.len(), 1);
    assert_eq!(page.links[0].issue_id, "i1");
    assert_eq!(page.links[0].issue_kind, "feature");
    assert_eq!(page.links[0].planning_project_id, "current");
    assert_eq!(page.links[0].title, "预览 100%_test");
    assert_eq!(page.links[0].status, "open");
    assert_eq!(page.links[0].issue_revision, 1);
    assert_eq!(page.links[0].requirement_status, "open");
    assert_eq!(page.links[0].requirement_revision, 3);
    assert_eq!(page.links[0].relation, "sourced_from");
    assert!(!page.truncated);

    // 需求详情的关系清单能给出能力需求名称（不是 UUID）。
    let detail = get_object(&db, &object("issue", "i1")).unwrap();
    let capabilities = detail
        .relations
        .iter()
        .filter(|relation| relation.r#ref.kind == "capability")
        .map(|relation| {
            (
                relation.r#ref.id.as_str(),
                relation.title.as_str(),
                relation.relation.as_str(),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(capabilities, vec![("req1", "性能压测", "sourced_from")]);

    // 关系不改写任何一端的状态。
    let issue = get_object(&db, &object("issue", "i1")).unwrap();
    assert_eq!(issue.item.native_status.value, "open");
    let requirement_status: String = db
        .with_read(|c| {
            Ok(c.query_row(
                "SELECT status FROM project_capability_requirements WHERE id='req1'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(requirement_status, "open");

    // 解除关联只删关系行，不删除能力需求或研发需求本身。
    let removed = links::unlink(
        &db,
        &actor,
        &serde_json::from_value(json!({
            "workspaceProjectId":"a","linkId":created.link.id,
            "expectedIssueRevision":1,"operationId":"op-cap-unlink"
        }))
        .unwrap(),
    )
    .unwrap();
    assert!(removed.changed);
    assert_eq!(count(&db, "collab_issue_capability_links"), 0);
    assert_eq!(count(&db, "collab_issues"), 4);
    assert_eq!(count(&db, "project_capability_requirements"), 3);
}

#[test]
fn capability_link_rejects_foreign_targets_wrong_relations_and_stale_revisions() {
    let db = setup();
    seed(&db);
    let actor = Actor::ui();
    let foreign = links::link(
        &db,
        &actor,
        &link_request("i1", "reqb", "sourced_from", 1, "op-cap-foreign"),
    )
    .unwrap_err();
    assert!(matches!(foreign, AppError::Forbidden(_)), "{foreign:?}");
    let wrong_relation = links::link(
        &db,
        &actor,
        &link_request("i1", "req1", "implemented_by", 3, "op-cap-rel"),
    )
    .unwrap_err();
    assert!(
        matches!(wrong_relation, AppError::Validation(_)),
        "{wrong_relation:?}"
    );
    let stale = links::link(
        &db,
        &actor,
        &link_request("i1", "req1", "sourced_from", 99, "op-cap-stale"),
    )
    .unwrap_err();
    assert!(matches!(stale, AppError::Conflict(_)), "{stale:?}");
    assert_eq!(count(&db, "collab_issue_capability_links"), 0);

    // 外项目根不能读取本项目的来源需求清单。
    let foreign_read = capability_links(
        &db,
        &actor,
        &serde_json::from_value::<CapabilityLinksRequest>(json!({
            "workspaceProjectId":"b","capabilityRequirementId":"req1","limit":null
        }))
        .unwrap(),
    )
    .unwrap_err();
    assert!(matches!(foreign_read, AppError::Forbidden(_)), "{foreign_read:?}");
}

#[test]
fn converting_capability_requirement_creates_issue_and_source_link_atomically() {
    let db = setup();
    seed(&db);
    let input = issue_input("feature", "补齐能力：性能压测", "cap-req-create-1");
    let preview = preview_capability_issue(&db, "a", "req1", "current", &input).unwrap();
    assert_eq!(preview.workspace_project_id, "a");
    assert_eq!(preview.planning_project_id, "current");

    let issues_before = count(&db, "collab_issues");
    let created = create_capability_issue(
        &db,
        "a",
        "req1",
        "current",
        &input,
        &confirm(&preview.preview_token),
    )
    .unwrap();
    assert!(!created.idempotent_replay);
    assert_eq!(created.issue.kind, "feature");
    assert_eq!(created.issue.title, "补齐能力：性能压测");
    assert_eq!(count(&db, "collab_issues"), issues_before + 1);
    assert_eq!(count(&db, "collab_issue_capability_links"), 1);

    let page = capability_links(
        &db,
        &Actor::ui(),
        &serde_json::from_value::<CapabilityLinksRequest>(json!({
            "workspaceProjectId":"a","capabilityRequirementId":"req1","limit":null
        }))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(page.links.len(), 1);
    assert_eq!(page.links[0].issue_id, created.issue.id);
    assert_eq!(page.links[0].title, "补齐能力：性能压测");
    assert_eq!(page.links[0].planning_project_id, "current");
    assert_eq!(page.links[0].relation, "sourced_from");
    // 转需求不改写能力需求状态。
    assert_eq!(page.links[0].requirement_status, "open");
    assert_eq!(page.links[0].requirement_revision, 3);

    // 同一幂等键重放返回同一需求，不重复建需求或关系。
    let replay = create_capability_issue(
        &db,
        "a",
        "req1",
        "current",
        &input,
        &confirm(&preview.preview_token),
    )
    .unwrap();
    assert!(replay.idempotent_replay);
    assert_eq!(replay.issue.id, created.issue.id);
    assert_eq!(count(&db, "collab_issues"), issues_before + 1);
    assert_eq!(count(&db, "collab_issue_capability_links"), 1);
}

#[test]
fn converting_capability_requirement_rejects_bugs_closed_requirements_and_stale_previews() {
    let db = setup();
    seed(&db);
    // 能力需求只能转成需求，不能登记为 Bug。
    let bug_input = issue_input("bug", "能力缺口 Bug", "cap-req-bug");
    let bug_preview = preview_capability_issue(&db, "a", "req1", "current", &bug_input).unwrap_err();
    assert!(matches!(bug_preview, AppError::Validation(_)), "{bug_preview:?}");

    // 已解决的能力需求只能查看/解除历史关联，不能转为研发需求。
    let resolved_input = issue_input("feature", "补齐能力：真机回归", "cap-req-resolved");
    let resolved_preview =
        preview_capability_issue(&db, "a", "req2", "current", &resolved_input).unwrap_err();
    assert!(
        matches!(resolved_preview, AppError::Validation(_)),
        "{resolved_preview:?}"
    );

    // 外项目能力需求不可转。
    let foreign_input = issue_input("feature", "外项目能力", "cap-req-foreign");
    let foreign = preview_capability_issue(&db, "a", "reqb", "current", &foreign_input).unwrap_err();
    assert!(matches!(foreign, AppError::Forbidden(_)), "{foreign:?}");

    // 预览之后能力需求版本变化：确认创建被拒绝，且不落任何 Issue 或关系。
    let input = issue_input("feature", "补齐能力：性能压测", "cap-req-stale");
    let preview = preview_capability_issue(&db, "a", "req1", "current", &input).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE project_capability_requirements SET revision=revision+1 WHERE id='req1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let issues_before = count(&db, "collab_issues");
    let stale = create_capability_issue(
        &db,
        "a",
        "req1",
        "current",
        &input,
        &confirm(&preview.preview_token),
    )
    .unwrap_err();
    assert!(matches!(stale, AppError::Conflict(_)), "{stale:?}");
    assert_eq!(count(&db, "collab_issues"), issues_before);
    assert_eq!(count(&db, "collab_issue_capability_links"), 0);
}