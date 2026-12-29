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

#[test]
fn pending_design_blocks_new_handoffs_and_claims_but_not_cancellation() {
    use task_dock_lib::development_lifecycle::feature_design::review;
    let db = fixture();
    let scope = json!({"workspaceProjectId":"a","planningProjectId":"current","featureId":"f1"});
    let change = |action: &str, solution: &str| {
        let state = review::read(&db, &from_value(scope.clone()).unwrap()).unwrap();
        review::write(
            &db,
            &from_value(json!({
                "scope":scope,"operationId":uuid::Uuid::new_v4().to_string(),
                "expectedSequence":state.sequence,"scopeVersion":state.scope_version,
                "action":action,"solution":solution
            }))
            .unwrap(),
        )
        .unwrap();
    };
    change("submit", "接口与故障恢复");
    assert!(submit(&db, &request(&page(&db), "blocked-design", assign("row"))).is_err());
    change("approve", "");
    submit(&db, &request(&page(&db), "approved-design", assign("row"))).unwrap();
    change("submit", "接口与新的故障恢复策略");
    let after = page(&db);
    assert!(submit(
        &db,
        &request(&after, "blocked-claim", transition(&after, "accept"))
    )
    .is_err());
    submit(
        &db,
        &request(&after, "cancel-design", transition(&after, "cancel")),
    )
    .unwrap();
}

#[test]
fn lost_report_response_replays_serialized_original_but_new_id_appends() {
    let db = fixture();
    submit(&db, &request(&page(&db), "lost-assign", assign("row"))).unwrap();
    submit(&db, &request(&page(&db), "lost-accept", transition(&page(&db), "accept"))).unwrap();
    let original = report(&page(&db), "partial");
    // Client persisted this exact input before dispatch, then lost the response.
    let serialized = serde_json::to_string(&original).unwrap();
    let committed = submit(&db, &original).unwrap();
    let recovered: Value = serde_json::from_str(&serialized).unwrap();
    assert_eq!(page(&db)["reportTotal"], 1);
    let replay = submit(&db, &recovered).unwrap();
    assert_eq!(replay["replayed"], true);
    assert_eq!(replay["reportId"], committed["reportId"]);
    let mut changed = recovered.clone();
    changed["action"]["summary"] = json!("篡改恢复内容");
    assert!(submit(&db, &changed).is_err());
    assert_eq!(page(&db)["reportTotal"], 1);
    // A genuinely new operation is intentionally append-only, even for identical content.
    // This proves losing the client operation ID is not safe to treat as a new write.
    let mut fresh = recovered;
    fresh["operationId"] = json!("new-report-operation");
    let second = submit(&db, &fresh).unwrap();
    assert_ne!(second["reportId"], committed["reportId"]);
    assert_eq!(page(&db)["reportTotal"], 2);
}

fn historical_receipt(db: &Db, actor: &task_dock_lib::collab::actor::Actor, original: &Value) -> AppResult<Value> {
    use task_dock_lib::development_lifecycle::task_execution::read_receipt;
    Ok(to_value(read_receipt(db, actor, &from_value(original.clone()).unwrap())?).unwrap())
}

fn execution_snapshot(db: &Db) -> Vec<String> {
    db.with_read(|conn| {
        // The observation must not add or mutate execution data, events or receipts.
        [
            "SELECT json_group_array(json_array(id,project_id,task_id,revision,status,updated_at)) FROM (SELECT * FROM agent_handoffs ORDER BY id)",
            "SELECT json_group_array(json_array(id,project_id,task_id,handoff_id,summary,result)) FROM (SELECT * FROM agent_work_reports ORDER BY id)",
            "SELECT json_group_array(json_array(id,kind,payload_json)) FROM (SELECT * FROM project_events ORDER BY id)",
            "SELECT json_group_array(json_array(id,actor_kind,action,success)) FROM (SELECT * FROM agent_activity_logs ORDER BY id)",
            "SELECT json_group_array(json_array(workspace_project_id,actor_id,operation_id,action,request_digest,result_json)) FROM (SELECT * FROM development_lifecycle_operations ORDER BY workspace_project_id,actor_id,operation_id)",
        ].into_iter().map(|statement| Ok(conn.query_row(statement, [], |r| r.get(0))?)).collect()
    }).unwrap()
}

#[test]
fn archived_lost_report_response_has_exact_historical_receipt_without_live_record() {
    use task_dock_lib::collab::actor::Actor;
    let db = fixture();
    submit(&db, &request(&page(&db), "history-assign", assign("row"))).unwrap();
    submit(&db, &request(&page(&db), "history-accept", transition(&page(&db), "accept"))).unwrap();
    let original = report(&page(&db), "partial");
    let serialized = serde_json::to_string(&original).unwrap();
    let saved = submit(&db, &original).unwrap(); // response is lost
    let recovered: Value = serde_json::from_str(&serialized).unwrap();
    sql(&db, "UPDATE workspace_projects SET status='archived' WHERE id='a'; UPDATE tasks SET updated_at='2026-12-28' WHERE id='t1'");
    assert_eq!(page(&db)["readOnly"], true);
    let before = execution_snapshot(&db);
    let expected = json!({"state":"committed","historicalReceipt":{
        "workspaceProjectId":"a","taskId":"t1","operationId":original["operationId"],
        "handoffId":saved["handoffId"],"reportId":saved["reportId"]}});
    assert_eq!(historical_receipt(&db, &Actor::ui(), &recovered).unwrap(), expected);
    let mut changed = recovered.clone();
    changed["action"]["summary"] = json!("不是原报告");
    assert!(historical_receipt(&db, &Actor::ui(), &changed).is_err());
    changed = recovered.clone(); changed["expectedTaskRevision"] = json!("new-revision");
    assert!(historical_receipt(&db, &Actor::ui(), &changed).is_err());
    changed = recovered.clone(); changed["taskId"] = json!("t2");
    assert!(historical_receipt(&db, &Actor::ui(), &changed).is_err());
    changed = recovered.clone(); changed["workspaceProjectId"] = json!("b");
    assert_eq!(historical_receipt(&db, &Actor::ui(), &changed).unwrap(), json!({"state":"notObserved"}));
    changed = recovered.clone(); changed["operationId"] = json!("not-observed");
    assert_eq!(historical_receipt(&db, &Actor::ui(), &changed).unwrap(), json!({"state":"notObserved"}));
    let mut other_actor = Actor::ui(); other_actor.id = "mcp:row".into();
    assert!(historical_receipt(&db, &other_actor, &recovered).is_err());
    let mut denied = Actor::ui(); denied.can_read = false;
    assert!(historical_receipt(&db, &denied, &recovered).is_err());
    assert_eq!(execution_snapshot(&db), before);

    // A deleted legacy payload is not the current proof. A historical receipt
    // still identifies the original operation, even when the mutating replay rejects it.
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM agent_work_reports WHERE id=?1", [saved["reportId"].as_str().unwrap()])?;
        Ok(())
    }).unwrap();
    let after_delete = execution_snapshot(&db);
    assert!(submit(&db, &recovered).is_err());
    assert_eq!(historical_receipt(&db, &Actor::ui(), &recovered).unwrap(), expected);
    assert_eq!(execution_snapshot(&db), after_delete);
    db.with_transaction(|conn| {
        conn.execute("UPDATE development_lifecycle_operations SET result_json=json_set(result_json,'$.taskId','t2') WHERE workspace_project_id='a' AND actor_id='local-user' AND operation_id=?1", [original["operationId"].as_str().unwrap()])?;
        Ok(())
    }).unwrap();
    let corrupt = execution_snapshot(&db);
    assert!(historical_receipt(&db, &Actor::ui(), &recovered).is_err());
    assert_eq!(execution_snapshot(&db), corrupt);
}

#[test]
fn ipc_task_execution_receipt_rejects_id_only_and_untrusted_origins() {
    use std::sync::Arc;
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
    let db=Arc::new(fixture());
    let original=request(&page(&db), "receipt-origin", assign("row"));
    let assigned=submit(&db, &original).unwrap();
    let before=execution_snapshot(&db);
    let mut context=mock_context::<MockRuntime,_>(noop_assets());
    context.config_mut().build.dev_url=Some("http://localhost:1420".parse().unwrap());
    let app=mock_builder().manage(db.clone())
        .register_uri_scheme_protocol("taskdock-preview", |_,_| tauri::http::Response::new(Vec::<u8>::new()))
        .invoke_handler(tauri::generate_handler![task_dock_lib::development_lifecycle::task_execution::development_lifecycle_task_execution_receipt])
        .build(context).unwrap();
    let main=tauri::WebviewWindowBuilder::new(&app,"main",tauri::WebviewUrl::App("index.html".into())).build().unwrap();
    let other=tauri::WebviewWindowBuilder::new(&app,"preview-fixture",tauri::WebviewUrl::App("index.html".into())).build().unwrap();
    let app_url:tauri::Url=if cfg!(any(windows,target_os="android")){"http://tauri.localhost/index.html"}else{"tauri://localhost/index.html"}.parse().unwrap();
    let call=|window:&tauri::WebviewWindow<MockRuntime>,args:Value,url:tauri::Url| -> Result<Value,Value> {
        window.navigate(url.clone()).unwrap();
        assert_eq!(window.url().unwrap(),url);
        get_ipc_response(window,tauri::webview::InvokeRequest{
            cmd:"development_lifecycle_task_execution_receipt".into(),callback:tauri::ipc::CallbackFn(0),error:tauri::ipc::CallbackFn(1),
            url,body:tauri::ipc::InvokeBody::Json(args),headers:Default::default(),invoke_key:INVOKE_KEY.into(),
        }).map(|body|body.deserialize().unwrap())
    };
    let valid=json!({"original":original});
    assert_eq!(call(&main,valid.clone(),app_url.clone()).unwrap()["historicalReceipt"]["handoffId"],assigned["handoffId"]);
    assert!(call(&main,json!({"original":{"operationId":"receipt-origin"}}),app_url.clone()).is_err());
    let mut spoof=valid.clone();spoof["original"]["actorId"]=json!("mcp:row");
    assert!(call(&main,spoof,app_url.clone()).is_err());
    assert!(call(&other,valid.clone(),app_url.clone()).is_err());
    let preview=if cfg!(any(windows,target_os="android")){"http://taskdock-preview.localhost/test-token"}else{"taskdock-preview://localhost/test-token"};
    assert_eq!(call(&main,valid.clone(),preview.parse().unwrap()).unwrap_err()["code"],"PERMISSION_DENIED");
    assert!(call(&main,valid.clone(),"http://localhost:1421/index.html".parse().unwrap()).is_err());
    let dev=call(&main,valid.clone(),"http://localhost:1420/workspace.html".parse().unwrap());
    if tauri::is_dev(){assert_eq!(dev.unwrap()["historicalReceipt"]["handoffId"],assigned["handoffId"]);}else{assert!(dev.is_err());}
    assert_eq!(call(&main,valid,app_url).unwrap()["state"],"committed");
    assert_eq!(execution_snapshot(&db),before);
}

#[test]
fn ipc_task_execution_page_and_write_require_trusted_workbench_webview() {
    use std::sync::Arc;
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
    use tauri::{LogicalPosition, LogicalSize, WebviewUrl};

    struct ChildView(tauri::Webview<MockRuntime>);
    impl AsRef<tauri::Webview<MockRuntime>> for ChildView {
        fn as_ref(&self) -> &tauri::Webview<MockRuntime> {
            &self.0
        }
    }

    fn call<W: AsRef<tauri::Webview<MockRuntime>>>(
        view: &W, cmd: &str, args: Value, url: tauri::Url,
    ) -> Result<Value, Value> {
        let webview = view.as_ref();
        webview.navigate(url.clone()).unwrap();
        assert_eq!(webview.url().unwrap(), url);
        get_ipc_response(view, tauri::webview::InvokeRequest {
            cmd: cmd.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url, body: tauri::ipc::InvokeBody::Json(args), headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        }).map(|body| body.deserialize().unwrap())
    }

    const READ: &str = "development_lifecycle_task_execution";
    const WRITE: &str = "development_lifecycle_write_task_execution";
    let db = Arc::new(fixture());
    let original = request(&page(&db), "trusted-origin-assignment", assign("row"));
    let read_args = json!({"request":{"workspaceProjectId":"a","taskId":"t1"}});
    let write_args = json!({"request":original});
    let before = execution_snapshot(&db);
    let mut context = mock_context::<MockRuntime, _>(noop_assets());
    context.config_mut().build.dev_url = Some("http://localhost:1420".parse().unwrap());
    let app = mock_builder().manage(db.clone())
        .register_uri_scheme_protocol("taskdock-preview", |_, _| tauri::http::Response::new(Vec::<u8>::new()))
        .invoke_handler(tauri::generate_handler![
            task_dock_lib::development_lifecycle::task_execution::development_lifecycle_task_execution,
            task_dock_lib::development_lifecycle::task_execution::development_lifecycle_write_task_execution,
        ])
        .build(context).unwrap();
    let main = tauri::WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into())).build().unwrap();
    let workspace = tauri::WebviewWindowBuilder::new(&app, "workspace", WebviewUrl::App("workspace.html".into())).build().unwrap();
    let other = tauri::WebviewWindowBuilder::new(&app, "preview-fixture", WebviewUrl::App("index.html".into())).build().unwrap();
    let child = ChildView(workspace.as_ref().window().add_child(
        tauri::WebviewBuilder::new("browser-tab-fixture", WebviewUrl::App("index.html".into())),
        LogicalPosition::new(0.0, 0.0), LogicalSize::new(100.0, 100.0),
    ).unwrap());
    // The child really shares the trusted OS window. Its own WebView label must
    // nevertheless reject it, even when Tauri considers the URL local.
    assert_eq!(child.0.window().label(), "workspace");
    let packaged: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    }.parse().unwrap();
    let preview: tauri::Url = if cfg!(any(windows, target_os = "android")) {
        "http://taskdock-preview.localhost/test-token"
    } else {
        "taskdock-preview://localhost/test-token"
    }.parse().unwrap();

    for (cmd, args) in [(READ, &read_args), (WRITE, &write_args)] {
        assert_eq!(call(&main, cmd, args.clone(), preview.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert_eq!(call(&workspace, cmd, args.clone(), preview.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert_eq!(call(&other, cmd, args.clone(), packaged.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert_eq!(call(&child, cmd, args.clone(), packaged.clone()).unwrap_err()["code"], "PERMISSION_DENIED");
        assert!(call(&main, cmd, args.clone(), "http://localhost:1421/index.html".parse().unwrap()).is_err());
    }
    assert_eq!(execution_snapshot(&db), before, "untrusted reads/writes have no side effects");

    // Main and workspace remain legitimate with a real child WebView present.
    for view in [&main, &workspace] {
        assert_eq!(call(view, READ, read_args.clone(), packaged.clone()).unwrap()["taskId"], "t1");
    }
    let saved = call(&main, WRITE, write_args.clone(), packaged.clone()).unwrap();
    assert_eq!(saved["replayed"], false);
    let committed = execution_snapshot(&db);
    let replay = call(&workspace, WRITE, write_args.clone(), packaged.clone()).unwrap();
    assert_eq!(replay["replayed"], true);
    assert_eq!(replay["handoffId"], saved["handoffId"]);
    assert_eq!(page(&db)["total"], 1);

    let dev: tauri::Url = "http://localhost:1420/workspace.html".parse().unwrap();
    for view in [&main, &workspace] {
        let result = call(view, READ, read_args.clone(), dev.clone());
        let retry = call(view, WRITE, write_args.clone(), dev.clone());
        if tauri::is_dev() {
            assert_eq!(result.unwrap()["taskId"], "t1");
            assert_eq!(retry.unwrap()["handoffId"], saved["handoffId"]);
        } else {
            assert!(result.is_err());
            assert!(retry.is_err());
        }
    }
    assert_eq!(execution_snapshot(&db), committed, "replay does not duplicate the committed assignment");
}
