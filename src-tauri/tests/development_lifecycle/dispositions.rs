use super::*;
use task_dock_lib::collab::{
    actor::{Actor, ActorKind},
    service::Core,
};

#[test]
fn failed_bug_regression_reopens_then_can_resolve_verify_close_and_reopen_again() {
    let db = setup();
    let r = target("b1", "old");
    db.with_transaction(|c| {
        c.execute("UPDATE collab_issues SET resolution='原修复说明' WHERE id='b1'", [])?;
        c.execute("INSERT INTO collab_evidence(id,project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,created_at)
            VALUES ('regression','old','issue','b1','test','回归证据','fixture.txt','fixture',1,'2026-12-05')", [])?;
        Ok(())
    }).unwrap();
    assert!(write_issue_for_lifecycle(
        &db,
        &r,
        1,
        LifecycleIssueAction::Close {
            reason: "尚未验证".into()
        }
    )
    .is_err());
    let opened = write_issue_for_lifecycle(
        &db,
        &r,
        1,
        LifecycleIssueAction::Reopen {
            reason: "复现仍然失败".into(),
        },
    )
    .unwrap();
    assert_eq!(opened.status, "open");
    assert!(opened.resolution.contains("原修复说明"));
    assert!(get_object(&db, &object("issue", "b1"))
        .unwrap()
        .item
        .actions
        .iter()
        .any(|a| a.id == "start"));
    let started =
        write_issue_for_lifecycle(&db, &r, opened.revision, LifecycleIssueAction::Start).unwrap();
    let fixed = write_issue_for_lifecycle(
        &db,
        &r,
        started.revision,
        LifecycleIssueAction::Resolve {
            resolution: "再次修复".into(),
        },
    )
    .unwrap();
    for text in ["原修复说明", "复现仍然失败", "再次修复"] {
        assert!(fixed.resolution.contains(text));
    }
    let verified = write_issue_for_lifecycle(
        &db,
        &r,
        fixed.revision,
        LifecycleIssueAction::Verify {
            evidence_id: "regression".into(),
        },
    )
    .unwrap();
    let closed = write_issue_for_lifecycle(
        &db,
        &r,
        verified.revision,
        LifecycleIssueAction::Close {
            reason: "人工确认无需继续处理".into(),
        },
    )
    .unwrap();
    assert_eq!(closed.status, "closed");
    assert_eq!(
        write_issue_for_lifecycle(
            &db,
            &r,
            closed.revision,
            LifecycleIssueAction::Reopen {
                reason: "用户报告回归".into()
            }
        )
        .unwrap()
        .status,
        "open"
    );
    let reopened = db
        .with_read(|c| Core::new(c).get_issue(&Actor::ui(), "b1"))
        .unwrap();
    assert_eq!(reopened.superseded_evidence_ids, ["regression"]);
    assert_eq!(reopened.evidence.len(), 1);
    let repaired = write_issue_for_lifecycle(
        &db,
        &r,
        reopened.issue.revision,
        LifecycleIssueAction::Resolve {
            resolution: "第三次修复".into(),
        },
    )
    .unwrap();
    for text in [
        "原修复说明",
        "再次修复",
        "人工确认无需继续处理",
        "用户报告回归",
        "第三次修复",
    ] {
        assert!(repaired.resolution.contains(text));
    }
    let verify = |evidence_id: &str| {
        write_issue_for_lifecycle(
            &db,
            &r,
            repaired.revision,
            LifecycleIssueAction::Verify {
                evidence_id: evidence_id.into(),
            },
        )
    };
    assert!(matches!(verify("regression"), Err(AppError::Validation(_))));
    db.with_transaction(|c| {
        c.execute("INSERT INTO collab_evidence(id,project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,created_at)
            VALUES ('fresh','old','bug','b1','test','本轮复测','fresh.txt','fresh',1,'2026-12-05')", [])?;
        Ok(())
    }).unwrap();
    assert_eq!(verify("fresh").unwrap().status, "verified");
}

#[test]
fn rejection_is_a_reasoned_triage_decision_and_requirements_close_only_after_resolution() {
    let db = setup();
    let r = target("i1", "current");
    assert!(write_issue_for_lifecycle(
        &db,
        &r,
        1,
        LifecycleIssueAction::Close {
            reason: "未处理".into()
        }
    )
    .is_err());
    assert!(write_issue_for_lifecycle(
        &db,
        &r,
        1,
        LifecycleIssueAction::Reject { reason: " ".into() }
    )
    .is_err());
    let rejected = write_issue_for_lifecycle(
        &db,
        &r,
        1,
        LifecycleIssueAction::Reject {
            reason: "本期不采用，保留原需求".into(),
        },
    )
    .unwrap();
    assert_eq!(rejected.status, "closed");
    assert!(rejected.resolution.contains("分诊拒绝"));
    let opened = write_issue_for_lifecycle(
        &db,
        &r,
        rejected.revision,
        LifecycleIssueAction::Reopen {
            reason: "重新评估".into(),
        },
    )
    .unwrap();
    let resolved = write_issue_for_lifecycle(
        &db,
        &r,
        opened.revision,
        LifecycleIssueAction::Resolve {
            resolution: "需求已实现并核对".into(),
        },
    )
    .unwrap();
    assert!(matches!(
        write_issue_for_lifecycle(
            &db,
            &r,
            opened.revision,
            LifecycleIssueAction::Close {
                reason: "旧输入".into()
            }
        ),
        Err(AppError::Conflict(_))
    ));
    let closed = write_issue_for_lifecycle(
        &db,
        &r,
        resolved.revision,
        LifecycleIssueAction::Close {
            reason: "负责人确认结束".into(),
        },
    )
    .unwrap();
    assert_eq!(closed.status, "closed");
    assert!(closed.resolution.contains("分诊拒绝"));
    assert!(closed.resolution.contains("处理结果"));
    assert!(db
        .with_transaction(|c| Core::new(c).update_issue(
            &Actor::ui(),
            "i1",
            closed.revision,
            &IssuePatch {
                status: Some("closed".into()),
                ..Default::default()
            }
        ))
        .is_err());
}

#[test]
fn disposition_requires_human_review_and_rejects_revision_and_archived_boundaries() {
    let db = setup();
    let mut agent = Actor::ui();
    agent.kind = ActorKind::Agent;
    for actor in [agent, {
        let mut a = Actor::ui();
        a.can_review = false;
        a
    }] {
        assert!(matches!(
            db.with_transaction(|c| Core::new(c).reject_issue(&actor, "i1", 1, "拒绝理由")),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            db.with_transaction(|c| Core::new(c).reopen_issue(&actor, "b1", 1, "回归失败")),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            db.with_transaction(|c| Core::new(c).close_issue(&actor, "b1", 1, "关闭理由")),
            Err(AppError::Forbidden(_))
        ));
    }
    db.with_transaction(|c| {
        c.execute("UPDATE planning_projects SET archived=1 WHERE id='old'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        write_issue_for_lifecycle(
            &db,
            &target("b1", "old"),
            1,
            LifecycleIssueAction::Reopen {
                reason: "拒绝归档写入".into()
            }
        ),
        Err(AppError::Forbidden(_))
    ));
    db.with_transaction(|c| {
        c.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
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
            LifecycleIssueAction::Reject {
                reason: "归档不可拒绝".into()
            }
        ),
        Err(AppError::Forbidden(_))
    ));
}

#[test]
fn duplicate_requires_another_same_plan_exact_target_and_both_revisions_without_closing() {
    let db = setup();
    db.with_transaction(|c| {
        c.execute(
            "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
        VALUES ('same-plan','current','bug','同名需求','open','2026','2026')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let duplicate = |id: &str, plan: &str, expected: i64| LifecycleIssueAction::Duplicate {
        target: target(id, plan),
        expected_target_revision: expected,
        reason: "与明确原始记录重复".into(),
    };
    for action in [
        duplicate("i1", "current", 1),
        duplicate("b1", "old", 1),
        duplicate("iforeign", "foreign", 1),
        duplicate("same-plan", "current", 99),
    ] {
        assert!(write_issue_for_lifecycle(&db, &target("i1", "current"), 1, action).is_err());
    }
    let marked = write_issue_for_lifecycle(
        &db,
        &target("i1", "current"),
        1,
        duplicate("same-plan", "current", 1),
    )
    .unwrap();
    assert_eq!(marked.status, "open");
    assert_eq!(marked.revision, 2);
    let detail = get_object(&db, &object("issue", "i1")).unwrap();
    assert!(detail
        .relations
        .iter()
        .any(|r| r.relation == "duplicate" && r.r#ref.id == "same-plan"));
    assert!(write_issue_for_lifecycle(
        &db,
        &target("i1", "current"),
        1,
        duplicate("same-plan", "current", 1)
    )
    .is_err());
}
