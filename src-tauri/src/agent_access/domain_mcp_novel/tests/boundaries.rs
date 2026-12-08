use super::*;

#[test]
fn bridge_mcp_requires_confirmation_versions_exact_selector_and_write_connection() {
    let f = Fixture::new();
    let preview = f.preview();
    for field in [
        "requestId",
        "expected_finding_revision",
        "expected_round_revision",
        "preview_hash",
        "confirm",
    ] {
        let mut args = f.input(&preview, &format!("missing-{field}"));
        args.as_object_mut().unwrap().remove(field);
        business_error(&f.ctx, CONVERT, args);
    }
    let mut args = f.input(&preview, "false-confirm");
    args["confirm"] = json!(false);
    business_error(&f.ctx, CONVERT, args);
    let mut args = f.input(&preview, "unknown-field");
    args["findingId"] = json!(f.finding);
    business_error(&f.ctx, CONVERT, args);
    for args in [
        json!({"project_id":f.project}),
        json!({"project_id":f.project,"issue_id":"x","finding_id":f.finding}),
        json!({"project_id":f.project,"finding_id":null}),
    ] {
        business_error(&f.ctx, SOURCE, args);
    }
    assert!(matches!(
        call(&f.ctx, CONVERT, &f.input(&preview, "no-connection"), None),
        Some(Err(ToolError::Failed(AppError::Unavailable(_))))
    ));
    assert_eq!(f.count("novel_review_issues"), 0);
    assert_eq!(f.count("novel_continuity_review_links"), 0);
    assert!(f.events.lock().unwrap().is_empty());
}

#[test]
fn bridge_mcp_rejects_stale_body_and_cross_project_resource_without_writes() {
    let f = Fixture::new();
    let preview = f.preview();
    projects::novel_chapter_save_content_impl(&f.db, &f.chapter, "预览后的正文变化".into())
        .unwrap();
    business_error(&f.ctx, CONVERT, f.input(&preview, "stale-baseline"));
    let other = projects::workspace_project_save_impl(
        &f.db,
        None,
        "其他小说".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    auth::grant_project(&f.db, &f.ctx.agent.row_id, &other).unwrap();
    let mut args = f.input(&preview, "wrong-project");
    args["project_id"] = json!(other);
    assert!(run_tool_call(&f.ctx, CONVERT, &args).is_err());
    assert_eq!(f.count("novel_review_issues"), 0);
    assert_eq!(f.count("novel_continuity_review_links"), 0);
    assert!(f.events.lock().unwrap().is_empty());
}

#[test]
fn bridge_mcp_read_and_replay_recheck_grants_and_readonly_still_cannot_convert() {
    let f = Fixture::new();
    let preview = f.preview();
    let args = f.input(&preview, "grant-replay");
    ok(&f.ctx, CONVERT, args.clone());
    auth::revoke_project(&f.db, &f.ctx.agent.row_id, &f.project).unwrap();
    assert!(run_tool_call(&f.ctx, CONVERT, &args).is_err());
    assert!(run_tool_call(
        &f.ctx,
        PREVIEW,
        &json!({"project_id":f.project,"finding_id":f.finding,"review_round_id":f.round})
    )
    .is_err());
    assert!(run_tool_call(
        &f.ctx,
        SOURCE,
        &json!({"project_id":f.project,"finding_id":f.finding})
    )
    .is_err());
    auth::grant_project(&f.db, &f.ctx.agent.row_id, &f.project).unwrap();
    auth::set_agent_scope(&f.db, &f.ctx.agent.row_id, "readonly").unwrap();
    assert_eq!(f.preview()["projectId"], f.project);
    let mut next = args;
    next["requestId"] = json!("readonly-convert");
    assert!(run_tool_call(&f.ctx, CONVERT, &next).is_err());
    assert_eq!(f.count("novel_review_issues"), 1);
    assert_eq!(f.events.lock().unwrap().len(), 1);
}

#[test]
fn bridge_mcp_archived_projects_allow_reads_and_reject_conversion() {
    let f = Fixture::new();
    let preview = f.preview();
    projects::workspace_project_set_status_impl(&f.db, &f.project, "archived".into()).unwrap();
    assert_eq!(f.preview()["canConvert"], false);
    assert!(ok(
        &f.ctx,
        SOURCE,
        json!({"project_id":f.project,"finding_id":f.finding})
    )
    .is_null());
    assert!(run_tool_call(&f.ctx, CONVERT, &f.input(&preview, "archived-write")).is_err());
    assert_eq!(f.count("novel_review_issues"), 0);
    assert!(f.events.lock().unwrap().is_empty());
}

#[test]
fn bridge_mcp_success_audit_failure_rolls_back_issue_snapshot_and_source() {
    let f = Fixture::new();
    let preview = f.preview();
    let before = f.count("novel_manuscript_revisions");
    f.db.with_transaction(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_bridge_audit BEFORE INSERT ON mcp_audit_log
         WHEN NEW.success=1 AND NEW.action='taskdock_novel_convert_continuity_review'
         BEGIN SELECT RAISE(ABORT,'reject success audit'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(run_tool_call(&f.ctx, CONVERT, &f.input(&preview, "audit-rollback")).is_err());
    assert_eq!(f.count("novel_review_issues"), 0);
    assert_eq!(f.count("novel_continuity_review_links"), 0);
    assert_eq!(f.count("novel_manuscript_revisions"), before);
    assert!(f.events.lock().unwrap().is_empty());
}
