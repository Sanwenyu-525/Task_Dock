use super::{setup, Db};
use serde_json::{from_value, json, to_value, Value};
use task_dock_lib::agent_access::{handoff, Principal, Source};
use task_dock_lib::development_lifecycle::task_execution::{query, write};
use task_dock_lib::error::AppResult;

fn sql(db: &Db, statement: &str) {
    db.with_transaction(|conn| Ok(conn.execute_batch(statement)?))
        .unwrap();
}

fn fixture() -> Db {
    let db = setup();
    sql(
        &db,
        "
        INSERT INTO mcp_agents(id,agent_id,display_name,token_hash,scope,created_at,updated_at)
        VALUES ('row','worker','开发助手','test1','project_rw','2026-01-01','2026-01-01'),
               ('other','backup','接替助手','test2','project_rw','2026-01-01','2026-01-01');
        INSERT INTO mcp_agent_grants(id,agent_row_id,project_id,created_at)
        SELECT id,id,'a',created_at FROM mcp_agents;
        INSERT INTO mcp_agent_capabilities(id,agent_row_id,capability,resource_id,created_at)
        SELECT id || cap,id,cap,'a',created_at FROM mcp_agents
        CROSS JOIN (SELECT 'handoffs.read' AS cap UNION ALL SELECT 'handoffs.write');",
    );
    db
}

fn read(db: &Db, options: Value) -> AppResult<Value> {
    let mut req = json!({"workspaceProjectId":"a","taskId":"t1"});
    req.as_object_mut()
        .unwrap()
        .extend(options.as_object().unwrap().clone());
    Ok(to_value(query(db, &from_value(req).unwrap())?).unwrap())
}

fn page(db: &Db) -> Value {
    read(db, json!({})).unwrap()
}

fn request(page: &Value, op: &str, action: Value) -> Value {
    json!({"workspaceProjectId":"a","taskId":"t1","operationId":op,
           "expectedTaskRevision":page["taskRevision"],"action":action})
}

fn submit(db: &Db, req: &Value) -> AppResult<Value> {
    Ok(to_value(write(db, &from_value(req.clone()).unwrap())?).unwrap())
}

fn assign(row: &str) -> Value {
    json!({"kind":"assign","agentRowId":row,"summary":"实现预览","nextSteps":["添加测试"]})
}

fn transition(page: &Value, kind: &str) -> Value {
    let first = &page["handoffs"][0];
    json!({"kind":kind,"handoffId":first["id"],"baseRevision":first["revision"]})
}

fn report(page: &Value, result: &str) -> Value {
    let mut action = transition(page, "report");
    action.as_object_mut().unwrap().extend(
        json!({
            "result":result,"summary":"预览测试","pendingItems":[],"completedItems":["检查边界"],
            "filesChanged":["preview.ts"],"risks":["待复核"]
        })
        .as_object()
        .unwrap()
        .clone(),
    );
    request(page, result, action)
}

#[test]
fn concurrent_assign_replays_only_the_winner_and_checks_both_revisions() {
    let db = fixture();
    let before = page(&db);
    let requests = [
        request(&before, "first", assign("row")),
        request(&before, "second", assign("other")),
    ];
    let start = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        let (db, start) = (&db, &start);
        let handles = requests.each_ref().map(|req| {
            scope.spawn(move || {
                start.wait();
                submit(db, req)
            })
        });
        handles.map(|handle| handle.join().unwrap())
    });
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    let winner = results.iter().position(Result::is_ok).unwrap();
    let receipt = results[winner].as_ref().unwrap();
    assert_eq!(receipt["replayed"], false);
    let retry = submit(&db, &requests[winner]).unwrap();
    assert_eq!(retry["replayed"], true);
    assert_eq!(retry["handoffId"], receipt["handoffId"]);
    let mut changed = requests[winner].clone();
    changed["action"]["summary"] = json!("更换内容");
    assert!(submit(&db, &changed).is_err());

    let pending = page(&db);
    assert_eq!(pending["total"], 1);
    assert_eq!(pending["handoffs"][0]["status"], "pending");
    assert!(pending["handoffs"][0]["claimActor"].is_null());
    assert!(submit(&db, &request(&pending, "duplicate", assign("row"))).is_err());
    assert!(submit(&db, &report(&pending, "blocked")).is_err());
    let accept = request(&pending, "claim", transition(&pending, "accept"));
    sql(
        &db,
        "UPDATE tasks SET updated_at='2026-12-12T12:00:00Z',title='新版预览' WHERE id='t1'",
    );
    assert!(submit(&db, &accept).is_err());
    let fresh = page(&db);
    submit(
        &db,
        &request(&fresh, "new-claim", transition(&fresh, "accept")),
    )
    .unwrap();
    assert!(submit(
        &db,
        &request(&page(&db), "stale", transition(&pending, "cancel"))
    )
    .is_err());
    assert_eq!(page(&db)["handoffs"][0]["status"], "accepted");
}

#[test]
fn local_claim_reports_and_handoff_completion_leave_business_task_unchanged() {
    let db = fixture();
    let before = page(&db);
    let id = submit(&db, &request(&before, "assign", assign("row"))).unwrap()["handoffId"].clone();
    let pending = page(&db);
    submit(
        &db,
        &request(&pending, "accept", transition(&pending, "accept")),
    )
    .unwrap();
    let claimed = page(&db);
    assert_eq!(claimed["claimedHandoffId"], id);
    assert_eq!(claimed["handoffs"][0]["claimActor"], "local");
    for (index, result) in ["blocked", "failed", "partial", "completed"]
        .iter()
        .enumerate()
    {
        let req = report(&page(&db), result);
        let receipt = submit(&db, &req).unwrap();
        let replay = submit(&db, &req).unwrap();
        assert_eq!(replay["replayed"], true);
        assert_eq!(replay["reportId"], receipt["reportId"]);
        let after = page(&db);
        assert_eq!(after["reportTotal"], index + 1);
        assert_eq!(after["handoffs"][0]["status"], "accepted");
        let saved = after["reports"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == receipt["reportId"])
            .unwrap();
        assert_eq!(saved["result"], *result);
        assert_eq!(saved["authorKind"], "local");
        assert_eq!(saved["agent_id"], "local");
        assert_eq!(saved["task_id"], "t1");
        assert_eq!(saved["handoff_id"], id);
        assert_eq!(saved["files_changed"], json!(["preview.ts"]));
    }
    let latest = page(&db);
    submit(
        &db,
        &request(&latest, "finish", transition(&latest, "complete")),
    )
    .unwrap();
    let done = page(&db);
    assert_eq!(done["handoffs"][0]["status"], "completed");
    assert_eq!(done["activeCount"], 0);
    assert_eq!(done["taskStatus"], "pending");
    assert_eq!(done["taskRevision"], before["taskRevision"]);
    assert_eq!(
        task_dock_lib::commands::tasks::get_task(&db, "t1")
            .unwrap()
            .status,
        "pending"
    );
}

#[test]
fn mcp_agent_can_pick_up_desktop_assignment_and_return_materials() {
    use std::sync::Arc;
    use task_dock_lib::mcp::{
        auth,
        tools::{run_tool_call, ToolCtx},
    };

    let db = Arc::new(fixture());
    let assigned = submit(&db, &request(&page(&db), "mcp", assign("row"))).unwrap();
    let id = &assigned["handoffId"];
    let agent = db
        .with_read(|conn| auth::find_active_agent_by_row_id(conn, "row"))
        .unwrap()
        .unwrap();
    let ctx = ToolCtx {
        db: db.clone(),
        agent,
        emit: Arc::new(|_| {}),
    };
    let call = |name: &str, args: Value| -> Value {
        let result = run_tool_call(&ctx, name, &args).unwrap();
        assert_eq!(result["isError"], false, "{result}");
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    };
    let item = call("taskdock_get_handoff", json!({"handoff_id":id}));
    assert_eq!(item["next_steps"], json!(["添加测试"]));
    let claimed = call(
        "taskdock_transition_handoff",
        json!({
            "handoff_id":id, "action":"accept", "base_revision":item["revision"]
        }),
    );
    assert_eq!(claimed["status"], "accepted");
    let material = json!([{"command":"test export","exit_code":1}]);
    call(
        "taskdock_submit_work_report",
        json!({
            "handoff_id":id, "summary":"文件名不匹配", "result":"blocked", "evidence":material
        }),
    );
    let back = page(&db);
    assert_eq!(back["reports"][0]["evidence"], material);
    assert_eq!(back["reports"][0]["authorKind"], "agent");
    assert_eq!(back["handoffs"][0]["claimActor"], "agent");
    assert_eq!(back["taskStatus"], "pending");
}

#[test]
fn external_claim_is_exclusive_across_handoffs_and_reports_inherit_the_task() {
    let db = fixture();
    let worker = Principal::agent("row".into(), "worker".into(), Source::Mcp);
    let other = Principal::agent("other".into(), "backup".into(), Source::Mcp);
    let create = |target: &str| {
        handoff::create_handoff(
            &db,
            &Principal::local(Source::Ui),
            from_value(
                json!({"project_id":"a","task_id":"t1","summary":"实现预览","to_agent_id":target}),
            )
            .unwrap(),
        )
        .unwrap()
        .handoff
    };
    let first = create("worker");
    let second = create("backup");
    let send = |task: Option<&str>| {
        handoff::create_report(
            &db,
            &worker,
            from_value(json!({
                "handoff_id":first.id,"task_id":task,"summary":"测试进展","result":"partial"
            }))
            .unwrap(),
        )
    };
    assert!(send(None).is_err());
    assert!(handoff::accept_handoff(&db, &other, &first.id, first.revision).is_err());
    let accepted = handoff::accept_handoff(&db, &worker, &first.id, first.revision).unwrap();
    assert!(handoff::accept_handoff(&db, &other, &second.id, second.revision).is_err());
    assert!(send(Some("t2")).is_err());
    for _ in 0..11 {
        let saved = send(None).unwrap().report;
        assert_eq!(saved.task_id.as_deref(), Some("t1"));
        assert_eq!(saved.agent_id, "worker");
    }
    let selected = read(&db, json!({"handoffId":first.id})).unwrap();
    assert_eq!(selected["claimedHandoffId"], first.id);
    let claimed = selected["handoffs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|h| h["id"] == first.id)
        .unwrap();
    assert_eq!(claimed["claimActor"], "agent");
    assert_eq!(selected["reportTotal"], 11);
    assert_eq!(selected["reports"][0]["authorKind"], "agent");
    assert_eq!(selected["reports"][0]["source"], "mcp");
    assert_eq!(selected["reports"].as_array().unwrap().len(), 10);
    let tail = read(&db, json!({"handoffId":first.id,"reportOffset":10})).unwrap();
    assert_eq!(tail["reports"].as_array().unwrap().len(), 1);
    assert!(!selected["reports"]
        .as_array()
        .unwrap()
        .contains(&tail["reports"][0]));
    assert_eq!(
        read(&db, json!({"handoffId":second.id})).unwrap()["reportTotal"],
        0
    );
    handoff::complete_handoff(&db, &worker, &first.id, accepted.revision).unwrap();
    assert!(send(None).is_err());
    assert_eq!(page(&db)["selectedHandoffId"], second.id);
}

#[test]
fn assignment_requires_project_membership_and_current_agent_permissions() {
    let db = fixture();
    for options in [
        json!({"workspaceProjectId":"b"}),
        json!({"taskId":"foreign-task"}),
        json!({"taskId":"unlinked"}),
    ] {
        let mut req = request(&page(&db), "cross-project", assign("row"));
        req.as_object_mut()
            .unwrap()
            .extend(options.as_object().unwrap().clone());
        assert!(read(&db, options).is_err());
        assert!(submit(&db, &req).is_err());
    }
    for revoke in [
        "DELETE FROM mcp_agent_grants WHERE agent_row_id='row'",
        "DELETE FROM mcp_agent_capabilities WHERE agent_row_id='row' AND capability='handoffs.read'",
        "DELETE FROM mcp_agent_capabilities WHERE agent_row_id='row' AND capability='handoffs.write'",
        "UPDATE mcp_agents SET scope='readonly' WHERE id='row'",
        "UPDATE mcp_agents SET revoked_at='2026-12-12' WHERE id='row'",
    ] {
        let db = fixture();
        let req = request(&page(&db),"assign",assign("row"));
        sql(&db,revoke);
        assert!(submit(&db,&req).is_err(),"{revoke}");
        let current = page(&db);
        assert_eq!(current["agents"].as_array().unwrap().len(),1);
        assert_eq!(current["agents"][0]["rowId"],"other");
        assert_eq!(current["total"],0);
    }
    let before = page(&db);
    sql(
        &db,
        "UPDATE planning_projects SET archived=1 WHERE id='current'",
    );
    assert_eq!(page(&db)["readOnly"], true);
    assert!(submit(&db, &request(&before, "archived-plan", assign("row"))).is_err());
    sql(
        &db,
        "UPDATE planning_projects SET archived=0 WHERE id='current'",
    );
    sql(
        &db,
        "UPDATE workspace_projects SET status='archived' WHERE id='a'",
    );
    assert!(submit(&db, &request(&before, "archived", assign("row"))).is_err());
    assert_eq!(page(&db)["readOnly"], true);
}

#[test]
fn revoked_target_can_be_cancelled_and_reassigned_with_paginated_history() {
    let db = fixture();
    submit(&db, &request(&page(&db), "assign", assign("row"))).unwrap();
    let pending = page(&db);
    sql(&db, "DELETE FROM mcp_agent_grants WHERE agent_row_id='row'");
    assert!(!page(&db)["handoffs"][0]["targetAvailable"]
        .as_bool()
        .unwrap());
    assert!(submit(
        &db,
        &request(&pending, "claim", transition(&pending, "accept"))
    )
    .is_err());
    for index in 0..10 {
        let current = page(&db);
        submit(
            &db,
            &request(
                &current,
                &format!("cancel-{index}"),
                transition(&current, "cancel"),
            ),
        )
        .unwrap();
        submit(
            &db,
            &request(&page(&db), &format!("reassign-{index}"), assign("other")),
        )
        .unwrap();
    }
    let current = page(&db);
    assert_eq!(current["activeCount"], 1);
    assert_eq!(current["total"], 11);
    assert_eq!(current["handoffs"].as_array().unwrap().len(), 10);
    assert_eq!(current["handoffs"][0]["to_agent_id"], "backup");
    assert_eq!(current["handoffs"][0]["status"], "pending");
    let tail = read(&db, json!({"offset":10})).unwrap();
    assert_eq!(tail["handoffs"].as_array().unwrap().len(), 1);
    assert_eq!(tail["selectedHandoffId"], tail["handoffs"][0]["id"]);
    assert_eq!(tail["handoffs"][0]["status"], "cancelled");
    assert!(!current["handoffs"]
        .as_array()
        .unwrap()
        .contains(&tail["handoffs"][0]));
}

#[test]
fn receipt_failure_rolls_back_handoff_and_allows_retry() {
    let db = fixture();
    let req = request(&page(&db), "assign", assign("row"));
    sql(
        &db,
        "CREATE TRIGGER fail_receipt BEFORE INSERT ON development_lifecycle_operations
             BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END;",
    );
    assert!(submit(&db, &req).is_err());
    assert_eq!(page(&db)["total"], 0);
    sql(&db, "DROP TRIGGER fail_receipt");
    assert_eq!(submit(&db, &req).unwrap()["replayed"], false);
    assert_eq!(page(&db)["total"], 1);
}

#[test]
fn legacy_plan_handoffs_and_reports_resolve_only_to_the_original_root() {
    let db = fixture();
    let worker = Principal::agent("row".into(), "worker".into(), Source::Mcp);
    sql(&db, "INSERT INTO agent_handoffs(id, project_id, project_kind, task_id, to_agent_row_id,
            to_agent_id, status, created_at, updated_at)
          VALUES ('legacy','old','planning','t1','row','worker','completed','2026-01-01','2026-01-01');
        INSERT INTO agent_work_reports(id,project_id,handoff_id,summary,created_at)
          VALUES ('original','old','legacy','历史进展','2026-01-01'),
                 ('mismatch','b','legacy','其他项目','2026-01-01');");
    let discover = || {
        handoff::list_handoffs(&db, &worker, None, Some("a"), 10, 0)
            .unwrap()
            .0
    };
    assert_eq!(discover()[0].id, "legacy");
    let snapshot = page(&db);
    assert_eq!(snapshot["reportTotal"], 1);
    assert_eq!(snapshot["reports"][0]["id"], "original");
    assert_eq!(snapshot["reports"][0]["project_id"], "a");
    sql(
        &db,
        "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
        VALUES ('old','同名项目根','development','active','2026-01-02','2026-01-02')",
    );
    assert!(discover().is_empty());
    assert_eq!(page(&db)["total"], 0);
    assert!(read(&db, json!({"handoffId":"legacy"})).is_err());
}

#[test]
fn only_an_authorized_coordinator_can_cancel_after_the_last_task_source_is_lost() {
    let db = fixture();
    let local = Principal::local(Source::Ui);
    let worker = Principal::agent("row".into(), "worker".into(), Source::Mcp);
    let created = handoff::create_handoff(
        &db,
        &local,
        from_value(json!({
            "project_id":"a","task_id":"manual","summary":"复核导出","to_agent_id":"worker"
        }))
        .unwrap(),
    )
    .unwrap()
    .handoff;
    let id = &created.id;
    let accepted = handoff::accept_handoff(&db, &worker, id, created.revision).unwrap();
    sql(&db, "DELETE FROM dws_task_links WHERE id='d2'");
    assert!(read(&db, json!({"taskId":"manual"})).is_err());
    assert!(handoff::create_report(
        &db,
        &worker,
        from_value(json!({
            "handoff_id":id,"summary":"失联后不再接收报告"
        }))
        .unwrap()
    )
    .is_err());
    assert!(handoff::complete_handoff(&db, &worker, id, accepted.revision).is_err());
    assert!(handoff::cancel_handoff(&db, &worker, id, accepted.revision, "").is_err());
    assert!(handoff::cancel_handoff(&db, &local, id, created.revision, "").is_err());
    sql(
        &db,
        "UPDATE workspace_projects SET status='archived' WHERE id='a'",
    );
    assert!(handoff::cancel_handoff(&db, &local, id, accepted.revision, "").is_err());
    sql(
        &db,
        "UPDATE workspace_projects SET status='active' WHERE id='a'",
    );
    assert_eq!(
        handoff::cancel_handoff(&db, &local, id, accepted.revision, "")
            .unwrap()
            .status,
        "cancelled"
    );
}
