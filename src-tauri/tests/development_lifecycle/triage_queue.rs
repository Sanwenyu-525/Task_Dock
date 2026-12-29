use super::*;
use std::collections::BTreeSet;

fn input() -> LifecycleRequest {
    LifecycleRequest {
        type_filter: Some("triage".into()),
        ..request()
    }
}

fn ids(page: &task_dock_lib::development_lifecycle::LifecyclePage) -> BTreeSet<String> {
    page.items
        .iter()
        .map(|item| item.r#ref.id.clone())
        .collect()
}

fn count(page: &task_dock_lib::development_lifecycle::LifecyclePage, kind: &str) -> Option<i64> {
    page.counts
        .iter()
        .find(|entry| entry.kind == kind)
        .unwrap()
        .total
}

#[test]
fn search_issue_by_id_and_owner_respects_queue_and_project_scope() {
    let db = setup();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_issues SET assignee='研发%_组' WHERE id IN ('i1','iforeign','b1')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let search = |text: &str, req: LifecycleRequest| {
        list_items(
            &db,
            &LifecycleRequest {
                query: Some(text.into()),
                ..req
            },
        )
        .unwrap()
    };
    assert_eq!(ids(&search("i1", input())), BTreeSet::from(["i1".into()]));
    let queue = search("研发%_组", input());
    assert_eq!(ids(&queue), BTreeSet::from(["i1".into()]));
    assert_eq!(count(&queue, "requirement"), Some(1));
    assert_eq!(
        ids(&search("研发%_组", request())),
        BTreeSet::from(["i1".into(), "b1".into()])
    );
    assert!(search("iforeign", request()).items.is_empty());
    assert!(search("研_组", request()).items.is_empty());
}

#[test]
fn triage_queue_reads_every_issue_kind_in_exact_nonarchived_project_plan_scope() {
    let db = setup();
    for kind in task_dock_lib::collab::model::ISSUE_KINDS
        .iter()
        .filter(|kind| **kind != "feature")
    {
        execute(
            &db,
            &format!(
                "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
            VALUES ('kind-{kind}','current','{kind}','待分诊类型','open','2026','2026')"
            ),
        );
    }
    execute(&db, "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
        VALUES ('old-open','old','improvement','旧计划待分诊','open','2026','2026'),
               ('already-triaged','current','feature','已分诊','triaged','2026','2026'),
               ('working','current','bug','处理中','in_progress','2026','2026'),
               ('verified','current','bug','已验证','verified','2026','2026'),
               ('closed','current','feature','已关闭','closed','2026','2026'),
               ('archived','current','bug','已归档','archived','2026','2026');
        INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,status,created_at,updated_at)
        VALUES ('wrong-owner','current','b','feature','兼容归属冲突','open','2026','2026')");
    let before = state(&db);
    let page = list_items(&db, &input()).unwrap();
    assert_eq!(page.coverage.total, Some(9));
    assert_eq!(page.coverage.state, "partial");
    assert_eq!(
        page.coverage.error_code.as_deref(),
        Some("LIFECYCLE_SCOPE_MISMATCH")
    );
    assert_eq!(count(&page, "requirement"), Some(8));
    assert_eq!(count(&page, "bug"), Some(1));
    for kind in ["feature", "task", "collab_plan"] {
        assert_eq!(count(&page, kind), Some(0));
    }
    assert!(page.items.iter().all(|item| item.r#ref.kind == "issue"
        && item.native_status.value == "open"
        && !item.archived));
    assert!(ids(&page).contains("old-open"));
    assert!(!ids(&page).contains("iarch"));
    assert!(!ids(&page).contains("iforeign"));
    assert!(!ids(&page).contains("wrong-owner"));
    let current = list_items(
        &db,
        &LifecycleRequest {
            plan_scope: Some("current".into()),
            ..input()
        },
    )
    .unwrap();
    assert_eq!(current.coverage.total, Some(8));
    let old = list_items(
        &db,
        &LifecycleRequest {
            planning_project_id: Some("old".into()),
            ..input()
        },
    )
    .unwrap();
    assert_eq!(ids(&old), BTreeSet::from(["old-open".into()]));
    let history = list_items(
        &db,
        &LifecycleRequest {
            plan_scope: Some("history".into()),
            ..input()
        },
    )
    .unwrap();
    assert_eq!(history.coverage.total, Some(9));
    let archived = list_items(
        &db,
        &LifecycleRequest {
            planning_project_id: Some("arch".into()),
            ..input()
        },
    )
    .unwrap();
    assert_eq!(archived.coverage.total, Some(0));
    assert!(matches!(
        list_items(
            &db,
            &LifecycleRequest {
                planning_project_id: Some("foreign".into()),
                ..input()
            }
        ),
        Err(AppError::Forbidden(_))
    ));
    let foreign = list_items(
        &db,
        &LifecycleRequest {
            workspace_project_id: "b".into(),
            ..input()
        },
    )
    .unwrap();
    assert_eq!(ids(&foreign), BTreeSet::from(["iforeign".into()]));
    assert_eq!(state(&db), before, "队列查询必须完全只读");
}

#[test]
fn invalid_duplicate_links_keep_the_source_queue_action_and_acceptance_consistent() {
    for (kind, relation, target_id, extra) in [
        ("issue", "duplicate", "missing", ""),
        ("issue", "duplicate", "i1", ""),
        ("issue", "duplicate", "b1", ""),
        ("issue", "duplicate", "iforeign", ""),
        ("issue", "duplicate", "iarch", ""),
        ("plan", "duplicate", "c1", ""),
        ("issue", "related", "b1", ""),
        ("issue", "duplicate", "archived-target", "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at) VALUES ('archived-target','current','bug','归档目标','archived','2026','2026')"),
        ("issue", "duplicate", "wrong-owner-target", "INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,status,created_at,updated_at) VALUES ('wrong-owner-target','current','b','bug','不可读目标','open','2026','2026')"),
    ] {
        let db = setup();
        execute(&db, extra);
        execute(&db, &format!("INSERT INTO collab_issue_links(id,issue_id,target_kind,target_id,relation,created_at)
            VALUES ('legacy-duplicate','i1','{kind}','{target_id}','{relation}','2026')"));
        let page = list_items(&db, &input()).unwrap();
        assert_eq!(ids(&page), BTreeSet::from(["i1".into()]), "{target_id}");
        let detail = get_object(&db, &object("issue", "i1")).unwrap();
        assert!(has_action(&detail.item, "triage"), "{target_id}");
        assert_eq!(write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept()).unwrap().status, "triaged", "{target_id}");
    }
}

#[test]
fn effective_outgoing_duplicate_is_excluded_while_the_original_target_remains_actionable() {
    let db = setup();
    execute(
        &db,
        "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
        VALUES ('original','current','bug','保留原始记录','open','2026','2026')",
    );
    write_issue_for_lifecycle(
        &db,
        &target("a", "current", "i1"),
        1,
        LifecycleIssueAction::Duplicate {
            target: target("a", "current", "original"),
            expected_target_revision: 1,
            reason: "后续在原记录处理".into(),
        },
    )
    .unwrap();
    let page = list_items(&db, &input()).unwrap();
    assert_eq!(page.coverage.total, Some(1));
    assert_eq!(ids(&page), BTreeSet::from(["original".into()]));
    assert_eq!(count(&page, "requirement"), Some(0));
    assert_eq!(count(&page, "bug"), Some(1));
    let source = get_object(&db, &object("issue", "i1")).unwrap();
    let action = source
        .item
        .actions
        .iter()
        .find(|action| action.id == "triage")
        .unwrap();
    assert!(!action.enabled);
    assert_eq!(action.reason_code.as_deref(), Some("DUPLICATE"));
    assert!(has_action(
        &get_object(&db, &object("issue", "original")).unwrap().item,
        "triage"
    ));
    let ordinary = list_items(
        &db,
        &LifecycleRequest {
            type_filter: Some("requirement".into()),
            ..request()
        },
    )
    .unwrap();
    assert!(
        ids(&ordinary).contains("i1"),
        "旧列表保留重复对象的真实身份"
    );
}

#[test]
fn triage_pages_keep_exact_filtered_counts_unique_boundaries_and_bound_cursors() {
    let db = setup();
    execute(
        &db,
        "WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM numbers WHERE n<37)
        INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
        SELECT printf('triage-page-%02d',n),'current',CASE WHEN n%3=0 THEN 'bug' ELSE 'feature' END,
               '分诊分页测试','open','2026-12-08','2026-12-08' FROM numbers",
    );
    let before = state(&db);
    let mut req = LifecycleRequest {
        query: Some("分诊分页测试".into()),
        limit: Some(7),
        ..input()
    };
    let mut seen = BTreeSet::new();
    for index in 0..6 {
        let page = list_items(&db, &req).unwrap();
        assert_eq!(page.coverage.total, Some(37));
        assert_eq!(count(&page, "requirement"), Some(25));
        assert_eq!(count(&page, "bug"), Some(12));
        assert_eq!(page.items.len(), if index == 5 { 2 } else { 7 });
        assert_eq!(page.coverage.truncated, index < 5);
        for item in page.items {
            assert!(seen.insert(item.r#ref.id));
        }
        if index == 0 {
            for changed in [
                LifecycleRequest {
                    type_filter: None,
                    cursor: page.next_cursor.clone(),
                    ..req.clone()
                },
                LifecycleRequest {
                    workspace_project_id: "b".into(),
                    cursor: page.next_cursor.clone(),
                    ..req.clone()
                },
                LifecycleRequest {
                    planning_project_id: Some("old".into()),
                    cursor: page.next_cursor.clone(),
                    ..req.clone()
                },
            ] {
                assert!(matches!(
                    list_items(&db, &changed),
                    Err(AppError::Validation(_))
                ));
            }
        }
        req.cursor = page.next_cursor;
    }
    assert_eq!(seen.len(), 37);
    assert!(req.cursor.is_none());
    assert_eq!(state(&db), before);
    let ordinary = list_items(
        &db,
        &LifecycleRequest {
            query: Some("分诊分页测试".into()),
            limit: Some(50),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(ordinary.coverage.total, Some(37));
    assert_eq!(ids(&ordinary), seen);
}

#[test]
fn persisted_accept_reject_and_reopen_refresh_exact_queue_membership() {
    let db = setup();
    let r = target("a", "current", "i1");
    assert_eq!(list_items(&db, &input()).unwrap().coverage.total, Some(1));
    let accepted = write_issue_for_lifecycle(&db, &r, 1, accept()).unwrap();
    assert_eq!(list_items(&db, &input()).unwrap().coverage.total, Some(0));
    let rejected = write_issue_for_lifecycle(
        &db,
        &r,
        accepted.revision,
        LifecycleIssueAction::Reject {
            reason: "重新评估后不纳入本期".into(),
        },
    )
    .unwrap();
    assert_eq!(list_items(&db, &input()).unwrap().coverage.total, Some(0));
    write_issue_for_lifecycle(
        &db,
        &r,
        rejected.revision,
        LifecycleIssueAction::Reopen {
            reason: "新的证据要求重新分诊".into(),
        },
    )
    .unwrap();
    assert_eq!(
        ids(&list_items(&db, &input()).unwrap()),
        BTreeSet::from(["i1".into()])
    );
}

#[test]
fn triage_ignores_unrelated_decode_failures_but_does_not_report_failed_issue_reads_as_zero() {
    let db = setup();
    execute(
        &db,
        "UPDATE tasks SET title=x'00' WHERE id='t1';
        UPDATE planning_features SET title=x'00' WHERE id='f1';
        UPDATE collab_plans SET title=x'00' WHERE id='c1'",
    );
    let page = list_items(&db, &input()).unwrap();
    assert_eq!(page.coverage.state, "complete");
    assert_eq!(page.coverage.total, Some(1));
    assert!(page.unavailable_sources.is_empty());
    assert_eq!(
        list_items(&db, &request()).unwrap().coverage.state,
        "partial"
    );
    let before = state(&db);
    execute(
        &db,
        "ALTER TABLE collab_issue_links RENAME TO unavailable_collab_issue_links",
    );
    assert!(matches!(list_items(&db, &input()), Err(AppError::Db(_))));
    let detail = get_object(&db, &object("issue", "i1")).unwrap();
    let action = detail
        .item
        .actions
        .iter()
        .find(|entry| entry.id == "triage")
        .unwrap();
    assert!(!action.enabled);
    assert_eq!(action.reason_code.as_deref(), Some("SOURCE_UNAVAILABLE"));
    assert!(write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept()).is_err());
    execute(
        &db,
        "ALTER TABLE unavailable_collab_issue_links RENAME TO collab_issue_links",
    );
    assert_eq!(state(&db), before);
    let db = setup();
    execute(
        &db,
        "ALTER TABLE collab_evidence RENAME TO unavailable_collab_evidence",
    );
    assert!(matches!(list_items(&db, &input()), Err(AppError::Db(_))));
}
