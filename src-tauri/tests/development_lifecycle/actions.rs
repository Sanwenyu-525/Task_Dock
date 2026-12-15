use super::*;
#[path = "dispositions.rs"]
mod dispositions;
use task_dock_lib::collab::{
    issue::load_issue,
    model::{IssueInput, IssuePatch},
};
use task_dock_lib::commands::development_lifecycle_actions::{
    create_issue_for_lifecycle as signed_create,
    legacy_create_issue_for_lifecycle as create_issue_for_lifecycle,
    legacy_preview_issue_for_lifecycle as preview_issue_for_lifecycle, write_issue_for_lifecycle,
    LifecycleIssueAction, LifecycleIssuePreviews, LifecycleWriteRef,
};
use task_dock_lib::commands::project_workspace::{
    workspace_task_link_add_impl, workspace_task_unlink_impl,
};

#[test]
fn archived_task_source_projects_only_explicitly_linked_sessions_and_rechecks_access() {
    use task_dock_lib::commands::context::lifecycle_task_source;
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch(r#"
          INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES ('b','t1','2026-12-06');
          INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at)
            VALUES ('arch-phase','arch','归档阶段','phase','2026-12-05','2026-12-05');
          INSERT INTO task_plan_links(id,task_id,project_id,phase_id,created_at)
            VALUES ('arch-t1','t1','a','arch-phase','2026-12-05');
          INSERT INTO agent_sources(id,display_name,created_at,updated_at)
            VALUES ('source','Sessions','2026-12-05','2026-12-05');
          INSERT INTO agent_sessions(id,source_id,external_id,title,first_seen_at,last_seen_at)
            VALUES ('sa','source','a-only','Project A','2026-12-05','2026-12-05'),
                   ('sb','source','b-only','Project B','2026-12-05','2026-12-05'),
                   ('sg','source','global-only','Global','2026-12-05','2026-12-05');
          INSERT INTO task_agent_links(id,task_id,source_id,session_external_id,created_at)
            VALUES ('global','t1','source','global-only','2026-12-05');
          INSERT INTO dev_handoff_packs(id,task_id,title,version,content_md,created_at,agent_source_id,agent_session_external_id)
            VALUES ('ha','t1','A handoff',1,'','2026-12-05','source','a-only');
          INSERT INTO dev_acceptance_records(id,subject_kind,subject_id,verdict,created_at,agent_source_id,agent_session_external_id)
            VALUES ('ab','task','t1','not_verified','2026-12-05','source','b-only');
          UPDATE dws_task_links SET handoff_pack_id='ha' WHERE id='d1';
          INSERT INTO dws_task_links(id,project_id,task_id,acceptance_record_id,created_at,updated_at)
            VALUES ('d-b','b','t1','ab','2026-12-05','2026-12-05');
        "#)?;
        Ok(())
    }).unwrap();

    let mut a = object("task", "t1").r#ref;
    a.planning_project_id = Some("arch".into());
    let mut b = a.clone();
    b.workspace_project_id = "b".into();
    b.planning_project_id = None;
    let read = |target: &EntityRef| serde_json::to_value(lifecycle_task_source(&db, "t1", target).unwrap()).unwrap();
    let from_a = read(&a);
    let from_b = read(&b);
    assert_eq!(from_a["scope"]["planningProjectId"], "arch");
    assert_eq!(from_a["task"], from_b["task"]);
    assert_eq!(from_a["agents"].as_array().unwrap().len(), 1);
    assert_eq!(from_a["agents"][0]["session_external_id"], "a-only");
    assert_eq!(from_b["agents"].as_array().unwrap().len(), 1);
    assert_eq!(from_b["agents"][0]["session_external_id"], "b-only");
    let detail = |target: &EntityRef| {
        serde_json::to_value(get_object(&db, &LifecycleObjectRequest { r#ref: target.clone() }).unwrap()).unwrap()
    };
    assert_eq!(detail(&a)["fields"]["projectAgentCount"], 1);
    assert_eq!(detail(&b)["fields"]["task"]["linked_agents"], 1);
    for field in ["clipboard", "navigation", "snapshots", "actions"] {
        assert!(from_a.get(field).is_none());
    }
    b.planning_project_id = Some("arch".into());
    assert!(lifecycle_task_source(&db, "t1", &b).is_err());
    assert!(lifecycle_task_source(&db, "t2", &a).is_err());

    db.with_transaction(|conn| {
        conn.execute_batch("DELETE FROM workspace_task_links WHERE project_id='a' AND task_id='t1';
            DELETE FROM task_plan_links WHERE project_id='a' AND task_id='t1';")?;
        Ok(())
    }).unwrap();
    assert!(lifecycle_task_source(&db, "t1", &a).is_err());
    a.planning_project_id = None;
    assert!(read(&a)["agents"].as_array().unwrap().is_empty());
    assert_eq!(read(&a)["task"]["linked_agents"], 0);
    assert_eq!(detail(&a)["fields"]["projectAgentCount"], 0);
    b.planning_project_id = None;
    assert_eq!(read(&b)["agents"][0]["session_external_id"], "b-only");
}

fn target(id: &str, plan: &str) -> LifecycleWriteRef {
    serde_json::from_value(serde_json::json!({
        "workspaceProjectId": "a", "planningProjectId": plan, "kind": "issue", "id": id,
    }))
    .unwrap()
}

fn issue_input(title: &str) -> IssueInput {
    IssueInput {
        kind: "feature".into(),
        title: title.into(),
        description: "正文草稿".into(),
        ..Default::default()
    }
}

fn issue_and_audit_counts(db: &Db) -> (i64, i64) {
    db.with_conn(|conn| {
        Ok(conn.query_row(
            "SELECT (SELECT count(*) FROM collab_issues), (SELECT count(*) FROM collab_audit)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    })
    .unwrap()
}

#[test]
fn issue_preview_is_read_only_and_confirmation_is_bound_to_scope_and_draft() {
    let db = setup();
    let previews = LifecycleIssuePreviews::new(std::time::Duration::from_secs(120));
    let input = issue_input("预览 100%_test");
    db.with_transaction(|conn| {
        conn.execute("UPDATE collab_issues SET title=?1, kind=?2 WHERE id IN ('iforeign','b1','iarch')", [&input.title, &input.kind])?;
        conn.execute("INSERT INTO collab_issues(id, project_id, workspace_project_id, kind, title, created_at, updated_at)
          VALUES ('owner-mismatch', 'current', 'b', ?1, ?2, '2026-12-05', '2026-12-05')", [&input.kind, &input.title])?;
        Ok(())
    }).unwrap();
    let before = issue_and_audit_counts(&db);
    let preview = preview_issue_for_lifecycle(&db, &previews, "a", "current", &input).unwrap();
    assert!(!preview.preview_id.is_empty());
    assert_eq!(preview.workspace_project_id, "a");
    assert_eq!(preview.planning_project_id, "current");
    assert_eq!(
        preview
            .duplicate_candidates
            .iter()
            .map(|candidate| (candidate.candidate.id.as_str(), candidate.revision))
            .collect::<Vec<_>>(),
        vec![("i1", 1)]
    );
    assert_eq!(issue_and_audit_counts(&db), before);
    assert!(matches!(
        preview_issue_for_lifecycle(&db, &previews, "a", "foreign", &input),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        preview_issue_for_lifecycle(&db, &previews, "a", "arch", &input),
        Err(AppError::Forbidden(_))
    ));

    let changed = IssueInput {
        description: "不同的提交正文".into(),
        ..input.clone()
    };
    for (root, plan, draft, confirmed) in [
        ("a", "current", &input, false),
        ("a", "current", &changed, true),
        ("a", "old", &input, true),
        ("b", "foreign", &input, true),
    ] {
        let error = create_issue_for_lifecycle(
            &db,
            &previews,
            root,
            plan,
            draft,
            "scope-draft",
            &preview.preview_id,
            confirmed,
        )
        .unwrap_err();
        if confirmed {
            assert!(matches!(error, AppError::Conflict(_)));
        } else {
            assert!(matches!(error, AppError::Validation(_)));
        }
        assert_eq!(issue_and_audit_counts(&db), before);
    }

    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE planning_projects SET archived=1 WHERE id='current'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        create_issue_for_lifecycle(
            &db,
            &previews,
            "a",
            "current",
            &input,
            "scope-draft",
            &preview.preview_id,
            true
        ),
        Err(AppError::Forbidden(_))
    ));
    assert_eq!(issue_and_audit_counts(&db), before);
}

#[test]
fn expired_issue_preview_cannot_create_an_issue_or_write_audit() {
    let db = setup();
    let previews = LifecycleIssuePreviews::new(std::time::Duration::ZERO);
    let input = issue_input("已过期的预览");
    let before = issue_and_audit_counts(&db);
    let preview = preview_issue_for_lifecycle(&db, &previews, "a", "current", &input).unwrap();
    assert!(matches!(
        create_issue_for_lifecycle(
            &db,
            &previews,
            "a",
            "current",
            &input,
            "expired",
            &preview.preview_id,
            true
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(issue_and_audit_counts(&db), before);
}

#[test]
fn issue_preview_requires_reconfirmation_after_candidate_revision_or_id_changes() {
    let db = setup();
    let previews = LifecycleIssuePreviews::new(std::time::Duration::from_secs(120));
    let input = issue_input("预览 100%_test");
    let preview = || preview_issue_for_lifecycle(&db, &previews, "a", "current", &input).unwrap();
    let confirm = |preview_id: &str| {
        create_issue_for_lifecycle(
            &db,
            &previews,
            "a",
            "current",
            &input,
            "candidate-changed",
            preview_id,
            true,
        )
    };
    let original = preview();
    // 仅版本号改变，状态、标题、相似度均保持不变。
    db.with_transaction(|conn| {
        conn.execute("UPDATE collab_issues SET revision=2 WHERE id='i1'", [])?;
        Ok(())
    })
    .unwrap();
    let after_revision = issue_and_audit_counts(&db);
    assert!(matches!(
        confirm(&original.preview_id),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(issue_and_audit_counts(&db), after_revision);

    let refreshed = preview();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO collab_issues(id, project_id, kind, title, created_at, updated_at)
            VALUES ('new-candidate', 'current', ?1, ?2, '2026-12-05', '2026-12-05')",
            [&input.kind, &input.title],
        )?;
        Ok(())
    })
    .unwrap();
    let after_candidate = issue_and_audit_counts(&db);
    assert!(matches!(
        confirm(&refreshed.preview_id),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(issue_and_audit_counts(&db), after_candidate);

    let ready = preview();
    let created = confirm(&ready.preview_id).unwrap().issue;
    assert_ne!(created.id, "i1");
    assert_ne!(created.id, "new-candidate");
    assert_eq!(created.description, input.description);
    db.with_conn(|conn| {
        let existing = load_issue(conn, "i1")?;
        assert_eq!(
            (existing.revision, existing.description.as_str()),
            (2, "需求正文")
        );
        let second_candidate = load_issue(conn, "new-candidate")?;
        assert_eq!(
            (
                second_candidate.revision,
                second_candidate.description.as_str()
            ),
            (1, "")
        );
        Ok(())
    })
    .unwrap();
    assert_eq!(
        issue_and_audit_counts(&db),
        (after_candidate.0 + 1, after_candidate.1 + 1)
    );
}

#[test]
fn issue_confirmation_serializes_concurrent_creates_and_durably_replays_the_winner() {
    use std::sync::Barrier;
    let db = setup();
    let previews = LifecycleIssuePreviews::new(std::time::Duration::from_secs(120));
    let input = issue_input("并发确认回归场景");
    let before = issue_and_audit_counts(&db);
    let a = preview_issue_for_lifecycle(&db, &previews, "a", "current", &input).unwrap();
    let b = preview_issue_for_lifecycle(&db, &previews, "a", "current", &input).unwrap();
    let barrier = Barrier::new(2);
    let confirm = |id: &str, preview_id: &str| {
        barrier.wait();
        create_issue_for_lifecycle(&db, &previews, "a", "current", &input, id, preview_id, true)
    };
    let (a_result, b_result) = std::thread::scope(|scope| {
        let first = scope.spawn(|| confirm("concurrent-a", &a.preview_id));
        let second = scope.spawn(|| confirm("concurrent-b", &b.preview_id));
        (first.join().unwrap(), second.join().unwrap())
    });
    let (id, preview_id, winning_issue) = match (a_result, b_result) {
        (Ok(result), Err(AppError::Conflict(_))) => {
            ("concurrent-a", &a.preview_id, result.issue.id)
        }
        (Err(AppError::Conflict(_)), Ok(result)) => {
            ("concurrent-b", &b.preview_id, result.issue.id)
        }
        other => panic!("必须只有首笔确认建立需求，实际结果：{other:?}"),
    };
    assert_eq!(issue_and_audit_counts(&db), (before.0 + 1, before.1 + 1));

    // 换一个全新的内存预览仓库，模拟预览令牌已丢失、但原提交实际已落库。
    let restarted = LifecycleIssuePreviews::new(std::time::Duration::ZERO);
    let replayed = create_issue_for_lifecycle(
        &db, &restarted, "a", "current", &input, id, preview_id, true,
    )
    .unwrap();
    assert_eq!(replayed.issue.id, winning_issue);
    assert!(replayed.idempotent_replay);
    assert_eq!(issue_and_audit_counts(&db), (before.0 + 1, before.1 + 1));
    let changed = IssueInput {
        description: "不是幂等重试".into(),
        ..input.clone()
    };
    assert!(matches!(
        create_issue_for_lifecycle(&db, &restarted, "a", "current", &changed, id, preview_id, true),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(issue_and_audit_counts(&db), (before.0 + 1, before.1 + 1));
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
    let previews = LifecycleIssuePreviews::new(std::time::Duration::from_secs(120));
    let source = IssueInput {
        title: "归档写入测试".into(),
        kind: "feature".into(),
        ..Default::default()
    };
    assert!(matches!(
        signed_create(&db, "a", "arch", &source, None),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        signed_create(&db, "a", "foreign", &source, None),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        create_issue_for_lifecycle(&db, &previews, "a", "arch", &source, "arch-create", &uuid::Uuid::new_v4().to_string(), true),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        create_issue_for_lifecycle(&db, &previews, "a", "foreign", &source, "foreign-create", &uuid::Uuid::new_v4().to_string(), true),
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
    let previews = LifecycleIssuePreviews::new(std::time::Duration::from_secs(120));
    let preview = preview_issue_for_lifecycle(&db, &previews, "a", "old", &input).unwrap();
    let bug = create_issue_for_lifecycle(&db, &previews, "a", "old", &input, "verify-existing-flow", &preview.preview_id, true)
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
