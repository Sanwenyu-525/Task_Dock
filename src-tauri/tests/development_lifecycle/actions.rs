use super::*;
#[path = "dispositions.rs"]
mod dispositions;
use task_dock_lib::collab::{
    issue::load_issue,
    model::{IssueInput, IssuePatch},
};
use task_dock_lib::commands::development_lifecycle_actions::{
    create_issue_for_lifecycle, write_issue_for_lifecycle, LifecycleIssueAction, LifecycleWriteRef,
};
use task_dock_lib::commands::project_workspace::{
    workspace_task_link_add_impl, workspace_task_unlink_impl,
};

fn target(id: &str, plan: &str) -> LifecycleWriteRef {
    serde_json::from_value(serde_json::json!({
        "workspaceProjectId": "a", "planningProjectId": plan, "kind": "issue", "id": id,
    }))
    .unwrap()
}

#[test]
fn issue_task_unlink_blockers_have_a_stable_code_and_exact_scoped_history_refs() {
    use task_dock_lib::collab::actor::Actor;
    use task_dock_lib::development_lifecycle::links;
    let db = setup();
    let actor = Actor::ui();
    let input = serde_json::from_value(serde_json::json!({
        "workspaceProjectId":"a", "issueId":"i1", "targetKind":"task", "targetId":"t2",
        "relation":"handled_by", "expectedIssueRevision":1, "expectedTargetRevision":"2026-12-05",
        "operationId":"recovery-issue-task"
    }))
    .unwrap();
    let relation = links::link(&db, &actor, &input).unwrap().link;
    let error = workspace_task_unlink_impl(&db, "a", "t2").unwrap_err();
    assert!(matches!(error, AppError::TaskLinkBlockedByIssue(_)));
    assert_eq!(
        serde_json::to_value(&error).unwrap()["code"],
        "TASK_LINK_BLOCKED_BY_ISSUE"
    );
    assert_eq!(
        task_dock_lib::agent_access::error_code(&error),
        "VALIDATION"
    );
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE planning_projects SET archived=1 WHERE id='current'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let task = get_object(&db, &object("task", "t2")).unwrap();
    let blocker = task
        .relations
        .iter()
        .find(|entry| entry.relation == "reverse:handled_by")
        .unwrap();
    assert_eq!(blocker.r#ref.id, relation.issue.id);
    assert_eq!(blocker.r#ref.workspace_project_id, "a");
    assert_eq!(
        blocker.r#ref.planning_project_id.as_deref(),
        Some("current")
    );
    assert_eq!(blocker.title, "预览 100%_test");
    let archived = get_object(
        &db,
        &LifecycleObjectRequest {
            r#ref: blocker.r#ref.clone(),
        },
    )
    .unwrap();
    assert!(archived.item.archived);
    assert!(archived.item.actions.is_empty());
    let mut foreign = object("task", "t2");
    foreign.r#ref.workspace_project_id = "b".into();
    assert!(get_object(&db, &foreign).is_err());
    let mut wrong_plan = blocker.r#ref.clone();
    wrong_plan.planning_project_id = Some("foreign".into());
    assert!(get_object(&db, &LifecycleObjectRequest { r#ref: wrong_plan }).is_err());
}

#[test]
fn archive_and_mismatched_compatibility_owner_block_writes() {
    let db = setup();
    let source = IssueInput {
        title: "归档写入测试".into(),
        kind: "feature".into(),
        ..Default::default()
    };
    assert!(matches!(
        create_issue_for_lifecycle(&db, "a", "arch", &source),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        create_issue_for_lifecycle(&db, "a", "foreign", &source),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        write_issue_for_lifecycle(
            &db,
            &target("iarch", "arch"),
            1,
            LifecycleIssueAction::Start
        ),
        Err(AppError::Forbidden(_))
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE collab_issues SET workspace_project_id='b' WHERE id='i1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        write_issue_for_lifecycle(
            &db,
            &target("i1", "current"),
            1,
            LifecycleIssueAction::Start
        ),
        Err(AppError::NotFound(_))
    ));
}

#[test]
fn edit_cannot_set_status_and_stale_revision_preserves_update() {
    let db = setup();
    let target = target("i1", "current");
    let patch = IssuePatch {
        status: Some("verified".into()),
        ..Default::default()
    };
    let edit = LifecycleIssueAction::Edit {
        patch: Box::new(patch),
    };
    assert!(matches!(
        write_issue_for_lifecycle(&db, &target, 1, edit),
        Err(AppError::Conflict(_))
    ));
    let updated = write_issue_for_lifecycle(&db, &target, 1, LifecycleIssueAction::Start).unwrap();
    assert_eq!(
        (updated.status.as_str(), updated.revision),
        ("in_progress", 2)
    );
    assert!(matches!(
        write_issue_for_lifecycle(&db, &target, 1, LifecycleIssueAction::Triage),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        db.with_conn(|conn| load_issue(conn, "i1"))
            .unwrap()
            .revision,
        2
    );
}

#[test]
fn verification_requires_real_evidence_for_this_bug() {
    let db = setup();
    let input = IssueInput {
        title: "预览回归 Bug".into(),
        kind: "bug".into(),
        ..Default::default()
    };
    let bug = create_issue_for_lifecycle(&db, "a", "old", &input)
        .unwrap()
        .issue;
    let target = target(&bug.id, "old");
    let bug = write_issue_for_lifecycle(
        &db,
        &target,
        bug.revision,
        LifecycleIssueAction::Resolve {
            resolution: "预览切换后校验当前对象".into(),
        },
    )
    .unwrap();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO collab_evidence (id,project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,created_at)
            VALUES ('other-proof','old','issue','b1','test','另一 Bug 证据','example.txt','sha-other',1,'2026-12-05'),
                   ('actual-proof','old','issue',?1,'test','此 Bug 证据','example.txt','sha-actual',1,'2026-12-05')", [&bug.id])?;
        Ok(())
    }).unwrap();
    let verify = |id: &str| {
        write_issue_for_lifecycle(
            &db,
            &target,
            bug.revision,
            LifecycleIssueAction::Verify {
                evidence_id: id.into(),
            },
        )
    };
    assert!(matches!(
        verify("other-proof"),
        Err(AppError::Validation(_))
    ));
    assert_eq!(verify("actual-proof").unwrap().status, "verified");
}

#[test]
fn existing_feature_relation_keeps_last_task_scope_and_archived_project_rejects_add() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM task_plan_links WHERE id='tp'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        workspace_task_unlink_impl(&db, "a", "t1"),
        Err(AppError::TaskLinkBlockedByFeature(_))
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(workspace_task_link_add_impl(&db, "a", "unlinked").is_err());
    let task_count: i64 = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM workspace_task_links WHERE project_id='a' AND task_id='t1'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(task_count, 1);
}
