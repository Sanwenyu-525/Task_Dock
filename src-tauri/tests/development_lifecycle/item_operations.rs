use super::*;
use serde_json::{json, Value};
use std::sync::Arc;
use task_dock_lib::{
    development_lifecycle::item_write,
    mcp::{
        auth::{McpAgentRow, McpScope},
        tools::{run_tool_call, ToolCtx},
    },
};

#[test]
fn bounded_graph_artifacts_keep_origin_and_never_cross_root() {
    use task_dock_lib::{
        collab::actor::Actor,
        development_lifecycle::graph::{graph, GraphRequest},
    };
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch(r#"INSERT INTO development_feature_reviews(id,workspace_project_id,feature_id,feature_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at)
          VALUES ('review-a','a','f1',1,'h','s','c','[]','local-user','2026-12-07');
          INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at)
          VALUES ('release-a','a','1.0','','','[{"kind":"feature","id":"f1"}]','local-user','2026-12-06');"#)?;
        Ok(())
    }).unwrap();
    let input = |max_nodes| -> GraphRequest {
        serde_json::from_value(json!({
        "workspaceProjectId":"a","center":object("feature","f1").r#ref,"includeArtifacts":true,"maxNodes":max_nodes,
    })).unwrap()
    };
    let page = graph(&db, &Actor::ui(), &input(10)).unwrap();
    assert!(page
        .artifacts
        .iter()
        .any(|row| row.id == "review-a" && row.source_domain == "development_feature_reviews"));
    assert!(page.artifacts.iter().any(|row| row.id == "release-a"));
    let capped = graph(&db, &Actor::ui(), &input(1)).unwrap();
    assert!(capped.artifacts.is_empty() && capped.coverage.truncated);
}

#[test]
fn quality_statistics_use_only_bounded_observed_transitions() {
    use task_dock_lib::development_lifecycle::quality_queue;
    let db = setup();
    let before = quality_queue::read(&db, &request()).unwrap();
    assert_eq!(before.statistics.average_delivery_hours, None);
    assert_eq!(before.statistics.rework_count, None);
    db.with_transaction(|conn| {
        conn.execute_batch("UPDATE planning_features SET status='completed', completed_at='2026-12-05T12:00:00Z' WHERE id='f1';
          INSERT INTO planning_activity(id,project_id,feature_id,kind,old_status,new_status,created_at)
          VALUES ('start','current','f1','status_change','planned','in_progress','2026-12-05T10:00:00Z'),
            ('rework','current','f1','status_change','review','in_progress','2026-12-05T11:00:00Z');")?;
        Ok(())
    }).unwrap();
    let stats = quality_queue::read(&db, &request()).unwrap().statistics;
    assert!((stats.average_delivery_hours.unwrap() - 2.0).abs() < 0.001);
    assert_eq!(stats.delivery_sample, 1);
    assert_eq!((stats.rework_count, stats.rework_sample), (Some(1), 1));
}

fn apply(db: &Db, target: &EntityRef, expected: Value, action: Value) -> Result<(), AppError> {
    item_write::write(
        db,
        target,
        &expected,
        serde_json::from_value(action).unwrap(),
    )
}

#[test]
fn scoped_feature_edit_updates_revision_and_audit_not_quality() {
    let db = setup();
    let req = object("feature", "f1");
    let before = get_object(&db, &req).unwrap().item.native_revision.unwrap();
    apply(&db, &req.r#ref, before.clone(), json!({"kind":"feature","patch":{
        "title":"统一功能","acceptance_criteria":"人工验证列表","target_date":"2026-12-31","milestone_id":"phase","status":"review"
    }})).unwrap();
    let after = get_object(&db, &req).unwrap();
    assert_eq!(after.item.title, "统一功能");
    assert_eq!(after.item.native_status.value, "review");
    assert_eq!(after.item.due_at.as_deref(), Some("2026-12-31"));
    assert_ne!(after.item.native_revision.as_ref(), Some(&before));
    assert_eq!(
        serde_json::to_value(after.fields).unwrap()["acceptanceCriteria"],
        "人工验证列表"
    );
    assert!(matches!(
        apply(
            &db,
            &req.r#ref,
            before,
            json!({"kind":"feature","patch":{"title":"不应写入"}})
        ),
        Err(AppError::Conflict(_))
    ));
    db.with_read(|conn| {
        let audit:i64=conn.query_row("SELECT count(*) FROM planning_activity WHERE feature_id='f1' AND old_status<>new_status AND new_status='review'",[],|r|r.get(0))?;
        let reviews:i64=conn.query_row("SELECT count(*) FROM development_feature_reviews WHERE feature_id='f1'",[],|r|r.get(0))?;
        assert_eq!((audit,reviews),(1,0));
        Ok(())
    }).unwrap();
    let mut wrong = req.r#ref.clone();
    wrong.workspace_project_id = "b".into();
    assert!(apply(
        &db,
        &wrong,
        json!(2),
        json!({"kind":"feature","patch":{"title":"越权"}})
    )
    .is_err());
    let archived = object("feature", "farch");
    let archived_rev = get_object(&db, &archived)
        .unwrap()
        .item
        .native_revision
        .unwrap();
    assert!(matches!(
        apply(
            &db,
            &archived.r#ref,
            archived_rev,
            json!({"kind":"feature","patch":{"title":"只读"}})
        ),
        Err(AppError::Forbidden(_))
    ));
}

#[test]
fn scoped_task_status_preserves_real_source_and_native_completion_events() {
    let db = setup();
    let req = object("task", "t1");
    let before = get_object(&db, &req).unwrap().item.native_revision.unwrap();
    apply(
        &db,
        &req.r#ref,
        before.clone(),
        json!({"kind":"task","patch":{"title":"新任务标题","due_at":"2026-12-31T12:00:00Z"}}),
    )
    .unwrap();
    let edited = get_object(&db, &req).unwrap().item;
    assert_eq!(edited.title, "新任务标题");
    assert!(matches!(
        apply(
            &db,
            &req.r#ref,
            before,
            json!({"kind":"taskStatus","status":"completed"})
        ),
        Err(AppError::Conflict(_))
    ));
    let latest = edited.native_revision.unwrap();
    assert!(matches!(
        apply(
            &db,
            &req.r#ref,
            latest.clone(),
            json!({"kind":"taskStatus","status":"doing"})
        ),
        Err(AppError::Validation(_))
    ));
    apply(
        &db,
        &req.r#ref,
        latest,
        json!({"kind":"taskStatus","status":"completed"}),
    )
    .unwrap();
    let done = get_object(&db, &req).unwrap().item;
    assert_eq!(done.native_status.value, "completed");
    apply(
        &db,
        &req.r#ref,
        done.native_revision.unwrap(),
        json!({"kind":"taskStatus","status":"pending"}),
    )
    .unwrap();
    assert_eq!(
        get_object(&db, &req).unwrap().item.native_status.value,
        "pending"
    );
    let weak = object("task", "manual");
    let weak_rev = get_object(&db, &weak)
        .unwrap()
        .item
        .native_revision
        .unwrap();
    assert!(matches!(
        apply(
            &db,
            &weak.r#ref,
            weak_rev,
            json!({"kind":"taskStatus","status":"completed"})
        ),
        Err(AppError::Forbidden(_))
    ));
    assert_eq!(
        get_object(&db, &weak).unwrap().item.native_status.value,
        "pending"
    );
}

#[test]
fn lifecycle_mcp_trace_dual_revisions_idempotency_and_revocation() {
    let db = Arc::new(setup());
    db.with_transaction(|conn| {
        conn.execute_batch("INSERT INTO mcp_agents (id,agent_id,display_name,token_hash,scope,created_at,updated_at)
          VALUES ('test-row','test-agent','test','hash','project_rw','2026-12-07','2026-12-07');
          INSERT INTO mcp_agent_grants(id,agent_row_id,project_id,created_at) VALUES ('g1','test-row','a','2026-12-07');")?;
        Ok(())
    }).unwrap();
    let ctx = ToolCtx {
        db: db.clone(),
        agent: McpAgentRow {
            row_id: "test-row".into(),
            agent_id: "test-agent".into(),
            display_name: "test".into(),
            scope: McpScope::ProjectRw,
        },
        emit: Arc::new(|_| {}),
    };
    let write = "taskdock_collab_link_lifecycle";
    let feature = get_object(&db, &object("feature", "f1")).unwrap();
    let issue = get_object(&db, &object("issue", "i1")).unwrap();
    let args = json!({"workspace_project_id":"a","planning_project_id":"current","issue_id":"i1","target_id":"f1",
        "target_kind":"feature","expected_revision":issue.item.native_revision,
        "expected_target_revision":feature.item.native_revision,"requestId":"linkOnce"});
    let first = run_tool_call(&ctx, write, &args).unwrap();
    assert_eq!(first["isError"], false);
    assert_eq!(run_tool_call(&ctx, write, &args).unwrap()["isError"], false);
    let trace = run_tool_call(
        &ctx,
        "taskdock_collab_read_requirement_trace",
        &json!({
            "workspace_project_id":"a","planning_project_id":"current","issue_id":"i1"
        }),
    )
    .unwrap();
    let result: Value =
        serde_json::from_str(trace["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(result["links"].as_array().unwrap().len(), 1);
    let outside = run_tool_call(
        &ctx,
        "taskdock_collab_list_release_facts",
        &json!({"workspace_project_id":"b"}),
    );
    assert!(outside.is_err());
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM mcp_agent_grants WHERE id='g1'", [])?;
        Ok(())
    })
    .unwrap();
    assert!(run_tool_call(&ctx, write, &args).is_err());
}

fn recurring_db() -> Db {
    let db = setup();
    db.with_transaction(|c| {
        c.execute_batch(
            "INSERT INTO recurrence_rules(id,freq,created_at) VALUES('rr','daily','2026-12-01');
            UPDATE tasks SET recurrence_rule_id='rr',due_at='2099-06-10T12:00:00Z',
            remind_at='2099-06-10T11:55:00Z',advance_minutes=5 WHERE id='t1';
            INSERT INTO task_reminders(id,task_id,remind_at,occurrence,kind,fired)
            VALUES('original','t1','2099-06-10T12:00:00Z','2099-06-10T12:00:00Z','due',0);",
        )?;
        Ok(())
    })
    .unwrap();
    db
}

#[test]
fn recurring_occurrence_advances_once_and_rebuilds_reminders_without_completing_task() {
    let db = recurring_db();
    let req = object("task", "t1");
    let old = get_object(&db, &req).unwrap().item;
    assert!(has_action(&old, "completeOccurrence"));
    assert!(!has_action(&old, "completed"));
    let before = old.native_revision.unwrap();
    let complete = json!({"kind":"taskStatus","status":"completed"});
    apply(&db, &req.r#ref, before.clone(), complete.clone()).unwrap();
    let next = get_object(&db, &req).unwrap().item;
    assert_eq!(next.native_status.value, "pending");
    assert!(next.due_at.as_deref().unwrap().starts_with("2099-06-11"));
    assert!(has_action(&next, "completeOccurrence") && !has_action(&next, "pending"));
    assert!(matches!(
        apply(&db, &req.r#ref, before, complete),
        Err(AppError::Conflict(_))
    ));
    db.with_read(|c| {
        let audit:i64=c.query_row("SELECT COUNT(*) FROM task_completion_events WHERE task_id='t1' AND kind='recurring' AND due_at='2099-06-10T12:00:00Z'",[],|r|r.get(0))?;
        let reminders:(i64,i64,i64)=c.query_row("SELECT COUNT(*),SUM(r.kind='due' AND r.remind_at=t.due_at),SUM(r.kind='advance' AND r.remind_at=t.remind_at) FROM task_reminders r JOIN tasks t ON t.id=r.task_id WHERE t.id='t1' AND r.fired=0",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        assert_eq!((audit,reminders),(1,(2,1,1)));
        Ok(())
    }).unwrap();
}

#[test]
fn recurring_event_failure_rolls_back_task_and_original_reminder() {
    let db = recurring_db();
    let req = object("task", "t1");
    let before = get_object(&db, &req).unwrap().item;
    db.with_transaction(|c| {
        c.execute_batch("CREATE TRIGGER fail_event BEFORE INSERT ON task_completion_events BEGIN SELECT RAISE(ABORT,'injected event failure'); END;")?; Ok(())
    }).unwrap();
    assert!(apply(
        &db,
        &req.r#ref,
        before.native_revision.clone().unwrap(),
        json!({"kind":"taskStatus","status":"completed"})
    )
    .is_err());
    let after = get_object(&db, &req).unwrap().item;
    assert_eq!(
        (after.native_revision, after.due_at),
        (before.native_revision, before.due_at)
    );
    db.with_read(|c| {
        let n:(i64,i64,i64)=c.query_row("SELECT COUNT(*),SUM(id='original' AND fired=0),(SELECT COUNT(*) FROM task_completion_events WHERE task_id='t1') FROM task_reminders WHERE task_id='t1'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        assert_eq!(n,(1,1,0)); Ok(())
    }).unwrap();
}

#[test]
fn recurring_exhausted_rule_does_not_report_a_successful_completion() {
    let db = recurring_db();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE recurrence_rules SET until='2099-06-10T12:00:00Z' WHERE id='rr'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let req = object("task", "t1");
    let old = get_object(&db, &req).unwrap().item;
    assert!(matches!(
        apply(
            &db,
            &req.r#ref,
            old.native_revision.unwrap(),
            json!({"kind":"taskStatus","status":"completed"})
        ),
        Err(AppError::Validation(_))
    ));
    assert_eq!(get_object(&db, &req).unwrap().item.due_at, old.due_at);
}

#[test]
fn shared_task_edits_preserve_rule_and_independent_reminder_and_reject_invalid_edit() {
    let db = recurring_db();
    db.with_transaction(|c|{c.execute("INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES('b','t1','2026-12-05')",[])?;Ok(())}).unwrap();
    let req = object("task", "t1");
    let mut other = object("task", "t1");
    other.r#ref.workspace_project_id = "b".into();
    let before = get_object(&db, &req).unwrap().item.native_revision.unwrap();
    let write = |rev, patch| apply(&db, &req.r#ref, rev, json!({"kind":"task","patch":patch}));
    write(before.clone(),json!({"title":"shared","description":"written once","priority":1,"due_at":"2099-06-15T09:00:00Z"})).unwrap();
    let b = get_object(&db, &other).unwrap().item;
    assert_eq!(b.title, "shared");
    assert!(matches!(
        write(before, json!({"title":"stale"})),
        Err(AppError::Conflict(_))
    ));
    let ver = b.native_revision.unwrap();
    for patch in [
        json!({"priority":4}),
        json!({"title":"   "}),
        json!({"due_at":"not-a-date"}),
    ] {
        assert!(matches!(
            write(ver.clone(), patch),
            Err(AppError::Validation(_))
        ));
    }
    write(ver, json!({"due_at":null})).unwrap();
    assert!(get_object(&db, &other).unwrap().item.due_at.is_none());
    db.with_read(|c| {
        let row: (String, i64, String, String) = c.query_row(
            "SELECT description,priority,recurrence_rule_id,remind_at FROM tasks WHERE id='t1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        assert_eq!(
            row,
            (
                "written once".into(),
                1,
                "rr".into(),
                "2099-06-10T11:55:00Z".into()
            )
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn archived_project_plan_and_weak_source_never_write_occurrence_or_task_patch() {
    let db = recurring_db();
    let mut current = object("task", "t1");
    current.r#ref.planning_project_id = Some("current".into());
    let expected = get_object(&db, &current)
        .unwrap()
        .item
        .native_revision
        .unwrap();
    let weak = object("task", "manual");
    db.with_transaction(|c| {
        c.execute(
            "UPDATE tasks SET recurrence_rule_id='rr' WHERE id='manual'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let weak_item = get_object(&db, &weak).unwrap().item;
    assert!(!has_action(&weak_item, "completeOccurrence"));
    let reject = |target: &EntityRef, revision: &Value, archived_root: bool| {
        for action in [
            json!({"kind":"taskStatus","status":"completed"}),
            json!({"kind":"task","patch":{"title":"wrong"}}),
        ] {
            let err = apply(&db, target, revision.clone(), action).unwrap_err();
            if archived_root {
                assert!(matches!(err, AppError::Validation(_)));
            } else {
                assert!(matches!(err, AppError::Forbidden(_)));
            }
        }
    };
    reject(&weak.r#ref, &weak_item.native_revision.unwrap(), false);
    db.with_transaction(|c| {
        c.execute(
            "UPDATE planning_projects SET archived=1 WHERE id='current'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    reject(&current.r#ref, &expected, false);
    db.with_transaction(|c|{c.execute_batch("UPDATE planning_projects SET archived=0 WHERE id='current'; UPDATE workspace_projects SET status='archived' WHERE id='a';")?;Ok(())}).unwrap();
    reject(&current.r#ref, &expected, true);
    db.with_read(|c| {
        let n: i64 = c.query_row("SELECT COUNT(*) FROM task_completion_events", [], |r| {
            r.get(0)
        })?;
        assert_eq!(n, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn failure_rebuilding_reminders_rolls_back_task_edit_in_full() {
    let db = recurring_db();
    let req = object("task", "t1");
    let before = get_object(&db, &req).unwrap().item;
    db.with_transaction(|c|{
        c.execute_batch("CREATE TRIGGER fail_reminder BEFORE INSERT ON task_reminders BEGIN SELECT RAISE(ABORT,'injected reminder failure'); END;")?;
        Ok(())
    }).unwrap();
    assert!(apply(&db,&req.r#ref,before.native_revision.clone().unwrap(),json!({"kind":"task","patch":{"title":"wrong","description":"rollback","priority":3,"due_at":"2099-08-31T12:00:00Z"}})).is_err());
    let after = get_object(&db, &req).unwrap().item;
    assert_eq!(
        (before.title, before.due_at, before.native_revision),
        (after.title, after.due_at, after.native_revision)
    );
    db.with_read(|c| {
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM task_reminders WHERE id='original' AND fired=0",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(n, 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn reopening_a_completed_recurring_task_uses_native_reopen_without_advancing() {
    let db = recurring_db();
    db.with_transaction(|c| {
        c.execute_batch("UPDATE tasks SET status='completed',completed_at=updated_at WHERE id='t1';
            UPDATE task_reminders SET fired=1,fired_at=(SELECT completed_at FROM tasks WHERE id='t1') WHERE id='original';")?;
        Ok(())
    }).unwrap();
    let req = object("task", "t1");
    let old = get_object(&db, &req).unwrap().item;
    assert!(has_action(&old, "pending") && !has_action(&old, "completeOccurrence"));
    apply(
        &db,
        &req.r#ref,
        old.native_revision.unwrap(),
        json!({"kind":"taskStatus","status":"pending"}),
    )
    .unwrap();
    let next = get_object(&db, &req).unwrap().item;
    assert_eq!(next.native_status.value, "pending");
    assert_eq!(next.due_at, old.due_at);
    assert!(has_action(&next, "completeOccurrence"));
    db.with_read(|c|{
        let ready: bool=c.query_row("SELECT EXISTS(SELECT 1 FROM task_reminders WHERE id='original' AND fired=0 AND fired_at IS NULL)",[],|r|r.get(0))?;
        assert!(ready);
        Ok(())
    }).unwrap();
}

#[test]
fn completion_requires_current_unanimous_review_and_preserves_only_that_revision() {
    use crate::delivery::{accept, review, seed};
    use task_dock_lib::{
        commands::planning,
        development_lifecycle::{quality, quality_queue},
    };
    let db = setup();
    seed(&db);
    let target = object("feature", "f1");
    let status = |value: &str| {
        let rev = get_object(&db, &target)
            .unwrap()
            .item
            .native_revision
            .unwrap();
        apply(
            &db,
            &target.r#ref,
            rev,
            json!({"kind":"feature","patch":{"status":value}}),
        )
    };
    let complete = || status("completed");
    let direct = |patch: Value| {
        planning::update_feature_impl(&db, "f1".into(), serde_json::from_value(patch).unwrap())
    };
    let current = || quality::read(&db, "a", "f1").unwrap();
    let queue = || {
        quality_queue::read(&db, &request())
            .unwrap()
            .features
            .into_iter()
            .find(|row| row.r#ref.id == "f1")
            .unwrap()
            .quality_state
    };
    assert!(planning::create_feature_impl(
        &db,
        "current".into(),
        serde_json::from_value(json!({"title":"直接完成","status":"completed"})).unwrap()
    )
    .is_err());
    assert!(complete().unwrap_err().to_string().contains("关联任务"));
    let task = object("task", "t1");
    let task_status = |value: &str| {
        let rev = get_object(&db, &task)
            .unwrap()
            .item
            .native_revision
            .unwrap();
        apply(
            &db,
            &task.r#ref,
            rev,
            json!({"kind":"taskStatus","status":value}),
        )
        .unwrap();
    };
    task_status("completed");
    assert!(direct(json!({"status":"completed"})).is_err());
    db.with_transaction(|c| {
        c.execute_batch(
            "UPDATE dev_acceptance_records SET verdict='fail' WHERE id='manual-record'",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(accept(&db, review(&db)).is_err());
    db.with_transaction(|c| {
        c.execute_batch(
            "UPDATE dev_acceptance_records SET verdict='pass' WHERE id='manual-record'",
        )?;
        Ok(())
    })
    .unwrap();
    let submit = |verdict: &str| {
        let mut req = review(&db);
        req["operationId"] = json!(uuid::Uuid::new_v4().to_string());
        req["results"][1]["verdict"] = json!(verdict);
        req["results"][1]["note"] = json!("核对第二项");
        accept(&db, req).unwrap()
    };
    submit("pass");
    for verdict in ["fail", "blocked", "waived"] {
        submit(verdict);
        assert!(complete().is_err());
    }
    let approved = submit("pass");
    let before = current();
    assert!(direct(json!({"status":"completed","title":"绕过复验"})).is_err());
    assert_eq!(current().revision, before.revision);
    db.with_transaction(|c| {
        c.execute_batch("CREATE TEMP TRIGGER reject_completion BEFORE INSERT ON development_lifecycle_operations
            WHEN NEW.action='feature_complete' BEGIN SELECT RAISE(ABORT,'rollback'); END;")?;
        Ok(())
    }).unwrap();
    assert!(complete().is_err());
    assert_eq!(current().revision, before.revision);
    db.with_transaction(|c| {
        c.execute_batch("DROP TRIGGER reject_completion")?;
        Ok(())
    })
    .unwrap();
    complete().unwrap();
    let after = current();
    assert_eq!(after.revision, before.revision + 1);
    assert_eq!(after.history.len(), before.history.len());
    assert_eq!(after.history[0].id, approved);
    assert!(after.history[0].current);
    assert_eq!(queue(), "current");
    let retry = direct(json!({"status":"completed"})).unwrap();
    assert_eq!(retry.revision, after.revision);
    assert!(retry.completed_at.is_some());
    assert!(direct(json!({"acceptance_criteria":"修改验收条件"})).is_err());
    status("in_progress").unwrap();
    assert!(!current().history[0].current);
    assert_eq!(queue(), "stale");
    assert!(complete().is_err());
    submit("pass");
    direct(json!({"status":"completed"})).unwrap();
    let draft = crate::delivery::write(&db, "a", crate::delivery::draft()).unwrap();
    task_status("pending");
    assert!(!current().history[0].current);
    assert_eq!(queue(), "stale");
    assert!(crate::delivery::write(&db, "a", crate::delivery::publish(&draft, 1)).is_err());
}
