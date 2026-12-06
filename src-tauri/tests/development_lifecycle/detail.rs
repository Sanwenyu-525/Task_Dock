use super::*;

#[test]
fn details_follow_real_relations_and_reject_cross_root_references() {
    let db = setup();
    let detail = get_object(&db, &object("issue", "i1")).unwrap();
    assert_eq!(detail.description, "需求正文");
    assert!(detail
        .relations
        .iter()
        .any(|relation| relation.r#ref.kind == "collab_plan" && relation.r#ref.id == "c1"));
    assert_eq!(
        detail
            .relations
            .iter()
            .filter(|relation| relation.r#ref.id == "c1")
            .count(),
        1
    );
    assert_eq!(detail.relations[0].relation, "issue_plan");
    let plan = get_object(&db, &object("collab_plan", "c1")).unwrap();
    assert_eq!(
        plan.relations
            .iter()
            .filter(|relation| relation.r#ref.id == "i1")
            .count(),
        1
    );
    assert_eq!(plan.relations[0].relation, "plan_issue");
    let feature = get_object(&db, &object("feature", "f1")).unwrap();
    assert!(feature
        .relations
        .iter()
        .any(|relation| relation.r#ref.kind == "task"
            && relation.r#ref.id == "t1"
            && relation.relation == "implements"));
    let task = get_object(&db, &object("task", "t1")).unwrap();
    assert!(task
        .relations
        .iter()
        .any(|relation| relation.r#ref.id == "f1"));
    assert!(matches!(
        get_object(&db, &object("issue", "iforeign")),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        get_object(&db, &object("task", "unlinked")),
        Err(AppError::NotFound(_))
    ));
    let mut wrong_plan = object("feature", "f1");
    wrong_plan.r#ref.planning_project_id = Some("old".into());
    assert!(matches!(
        get_object(&db, &wrong_plan),
        Err(AppError::Forbidden(_))
    ));
    wrong_plan.r#ref.planning_project_id = Some("foreign".into());
    assert!(matches!(
        get_object(&db, &wrong_plan),
        Err(AppError::Forbidden(_))
    ));
}

#[test]
fn verify_requires_matching_issue_subject_and_plan_evidence() {
    let db = setup();
    let bug = get_object(&db, &object("issue", "b1")).unwrap();
    assert!(!has_action(&bug.item, "verify"));
    assert!(has_action(&bug.item, "attachEvidence"));
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO collab_evidence(id,project_id,subject_kind,subject_id,kind,path,sha256,size_bytes,created_at) VALUES ('e1','current','issue','b1','test','test','hash',1,'2026')", [])?;
        Ok(())
    }).unwrap();
    assert!(!has_action(
        &get_object(&db, &object("issue", "b1")).unwrap().item,
        "verify"
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE collab_evidence SET project_id='old',subject_kind='task' WHERE id='e1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(!has_action(
        &get_object(&db, &object("issue", "b1")).unwrap().item,
        "verify"
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE collab_evidence SET subject_kind='bug' WHERE id='e1'",
            [],
        )?;
        let detail = task_dock_lib::collab::service::Core::new(conn)
            .get_issue(&task_dock_lib::collab::actor::Actor::ui(), "b1")?;
        assert_eq!(detail.evidence.len(), 1);
        assert_eq!(detail.evidence[0].id, "e1");
        Ok(())
    })
    .unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE collab_evidence SET subject_kind='issue' WHERE id='e1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(has_action(
        &get_object(&db, &object("issue", "b1")).unwrap().item,
        "verify"
    ));
}

#[test]
fn actions_follow_domain_constraints_and_archived_project_is_read_only() {
    let db = setup();
    let issue = get_object(&db, &object("issue", "i1")).unwrap();
    assert!(
        has_action(&issue.item, "edit")
            && has_action(&issue.item, "triage")
            && has_action(&issue.item, "start")
    );
    assert!(!has_action(&issue.item, "verify") && has_action(&issue.item, "resolve"));
    for (id, action) in [
        ("c1", "submit"),
        ("c2", "review"),
        ("c3", "createTasks"),
        ("ca", "review"),
    ] {
        assert!(has_action(
            &get_object(&db, &object("collab_plan", id)).unwrap().item,
            action
        ));
    }
    db.with_transaction(|conn| {
        conn.execute("UPDATE tasks SET status='pending' WHERE id='t2'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(!has_action(
        &get_object(&db, &object("collab_plan", "ca")).unwrap().item,
        "review"
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let archived = list_items(&db, &request()).unwrap();
    assert!(archived.read_only);
    assert!(archived
        .items
        .iter()
        .all(|item| item.archived && item.actions.is_empty()));
}

#[test]
fn detail_plan_reference_for_task_requires_a_real_membership() {
    let db = setup();
    let mut task = object("task", "t1");
    task.r#ref.planning_project_id = Some("current".into());
    assert!(get_object(&db, &task).is_ok());
    task.r#ref.planning_project_id = Some("old".into());
    assert!(matches!(
        get_object(&db, &task),
        Err(AppError::Forbidden(_))
    ));
}

#[test]
fn origin_is_optional_and_release_feedback_checks_root_plan_and_issue_together() {
    let db = setup();
    let old = serde_json::to_value(get_object(&db, &object("issue", "i1")).unwrap()).unwrap();
    assert!(old.get("origin").is_none());
    db.with_transaction(|conn| {
        conn.execute_batch("INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at)
            VALUES ('own','a','1.0','n','','[]','local-user','2026'),('other','b','secret-version','n','','[]','local-user','2026');
          INSERT INTO development_release_retros(id,release_id,problem,cause,action,issue_id,planning_project_id,actor,created_at)
            VALUES ('foreign-root','other','foreign problem','foreign cause','foreign action','i1','current','local-user','2028'),
              ('foreign-plan','own','foreign plan','foreign cause','foreign action','i1','old','local-user','2027');")?;
        Ok(())
    }).unwrap();
    assert!(get_object(&db, &object("issue", "i1"))
        .unwrap()
        .origin
        .is_none());
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO development_release_retros(id,release_id,problem,cause,action,issue_id,planning_project_id,actor,created_at)
            VALUES ('valid','own','字号太小','缺少可读性检查','补充人工检查','i1','current','local-user','2026')", [])?;
        Ok(())
    }).unwrap();
    let detail = serde_json::to_value(get_object(&db, &object("issue", "i1")).unwrap()).unwrap();
    assert_eq!(
        detail["origin"],
        serde_json::json!({"kind":"release","releaseId":"own","version":"1.0",
        "problem":"字号太小","cause":"缺少可读性检查","action":"补充人工检查"})
    );
}
