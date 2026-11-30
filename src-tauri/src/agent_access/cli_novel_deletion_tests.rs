//! 注册 Agent 的 CLI 删除闭环：预览、确认、竞态、响应缓存和回滚。
use super::*;
use crate::commands::project_workspace as business;

fn preview(db: &Db, p: &Principal, resource: &str, id: &str) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        vec![
            "novel".into(),
            resource.into(),
            "delete-impact".into(),
            "--project-id".into(),
            "cli-novel".into(),
            format!("--{resource}-id"),
            id.into(),
        ],
        "read-preview",
        &store::NoGuard,
    )
    .map(|r| r.data)
}

fn payload(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"], "expectedRevision":preview["target"]["revision"],
        "previewHash":preview["previewHash"], "confirm":true})
}

fn delete(
    db: &Db,
    p: &Principal,
    resource: &str,
    input: Value,
    request: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        vec![
            "novel".into(),
            resource.into(),
            "delete".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
        guard,
    )
    .map(|r| r.data)
}

fn volume(db: &Db, p: &Principal) -> String {
    save(db, p, "volume", json!({"title":"第一卷"}), "create-volume")
        .unwrap()
        .data["id"]
        .as_str()
        .unwrap()
        .into()
}
fn chapter(db: &Db, p: &Principal, volume: Option<&str>, request: &str) -> String {
    save(
        db,
        p,
        "chapter",
        json!({"title":"章节", "volumeId":volume}),
        request,
    )
    .unwrap()
    .data["id"]
        .as_str()
        .unwrap()
        .into()
}

#[test]
fn registered_volume_delete_is_confirmed_replayable_and_atomic() {
    let (db, p) = fixture("volume-delete");
    let volume = volume(&db, &p);
    let first = chapter(&db, &p, Some(&volume), "chapter-one");
    let second = chapter(&db, &p, Some(&volume), "chapter-two");
    let preview = preview(&db, &p, "volume", &volume).unwrap();
    assert_eq!(preview["impact"]["chapterCount"], 2);
    let mut input = payload(&preview);
    input["confirm"] = json!(false);
    assert!(delete(&db, &p, "volume", input, "not-confirmed", &store::NoGuard).is_err());
    struct ObserveCommit;
    impl store::WriteGuard for ObserveCommit {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, conn: &rusqlite::Connection) -> AppResult<()> {
            let (state, response, hours): (String,String,f64) = conn.query_row(
                "SELECT state,response_json,(julianday(expires_at)-julianday('now'))*24 FROM agent_request_cache WHERE idempotency_key='delete-volume'", [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            assert_eq!(state, "done", "业务事务提交前响应必须已持久化");
            assert_eq!(
                serde_json::from_str::<Value>(&response).unwrap()["deleted"],
                true
            );
            assert!(hours > 23.0, "完成缓存不能沿用5分钟租约");
            Ok(())
        }
    }
    let result = delete(
        &db,
        &p,
        "volume",
        payload(&preview),
        "delete-volume",
        &ObserveCommit,
    )
    .unwrap();
    assert_eq!(result["deleted"], true);
    assert_eq!(
        delete(
            &db,
            &p,
            "volume",
            payload(&preview),
            "delete-volume",
            &store::NoGuard
        )
        .unwrap(),
        result
    );
    db.with_read(|conn| {
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM novel_chapters", [], |r| r.get::<_,i64>(0))?, 0);
        for (kind, id) in [("novel.volume", &volume), ("novel.chapter", &first), ("novel.chapter", &second)] {
            assert_eq!(store::read_revision(conn, kind, id)?.0, 2, "级联对象保留版本记录");
        }
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.volume.delete' AND status='committed'", [], |r| r.get(0))?;
        assert_eq!(count, 1, "跨调用重放不创建新提交");
        Ok(())
    }).unwrap();
    crate::mcp::auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(
        delete(
            &db,
            &p,
            "volume",
            payload(&preview),
            "delete-volume",
            &store::NoGuard
        )
        .is_err(),
        "缓存重放也必须重新授权"
    );
}

#[test]
fn chapter_preview_detects_same_length_ui_edit_and_version_conflict() {
    let (db, p) = fixture("chapter-delete");
    let id = chapter(&db, &p, None, "chapter-one");
    business::novel_chapter_save_content_impl(&db, &id, "甲乙".into()).unwrap();
    let old = preview(&db, &p, "chapter", &id).unwrap();
    business::novel_chapter_save_content_impl(&db, &id, "丙丁".into()).unwrap();
    assert!(matches!(
        delete(
            &db,
            &p,
            "chapter",
            payload(&old),
            "stale-preview",
            &store::NoGuard
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        business::novel_chapter_get_impl(&db, &id).unwrap().content,
        "丙丁"
    );
    let fresh = preview(&db, &p, "chapter", &id).unwrap();
    let result = delete(
        &db,
        &p,
        "chapter",
        payload(&fresh),
        "delete-chapter",
        &store::NoGuard,
    )
    .unwrap();
    assert_eq!(
        delete(
            &db,
            &p,
            "chapter",
            payload(&fresh),
            "delete-chapter",
            &store::NoGuard
        )
        .unwrap(),
        result
    );
    let mut changed = payload(&fresh);
    changed["previewHash"] = json!("different");
    assert!(delete(
        &db,
        &p,
        "chapter",
        changed,
        "delete-chapter",
        &store::NoGuard
    )
    .is_err());
}

#[test]
fn volume_preview_detects_child_replacement_with_unchanged_counts() {
    let (db, p) = fixture("volume-children");
    let volume = volume(&db, &p);
    let original = chapter(&db, &p, Some(&volume), "original-chapter");
    let old = preview(&db, &p, "volume", &volume).unwrap();
    business::novel_chapter_delete_impl(&db, &original).unwrap();
    let replacement = chapter(&db, &p, Some(&volume), "replacement-chapter");
    let new = preview(&db, &p, "volume", &volume).unwrap();
    assert_eq!(old["impact"], new["impact"]);
    assert_eq!(old["target"]["revision"], new["target"]["revision"]);
    assert_ne!(old["previewHash"], new["previewHash"]);
    assert!(delete(
        &db,
        &p,
        "volume",
        payload(&old),
        "stale-members",
        &store::NoGuard
    )
    .is_err());
    assert!(business::novel_chapter_get_impl(&db, &replacement).is_ok());
}

#[test]
fn atomic_response_failure_rolls_back_deletion_revisions_and_operation() {
    let (db, p) = fixture("delete-rollback");
    let id = chapter(&db, &p, None, "chapter-one");
    let preview = preview(&db, &p, "chapter", &id).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch("CREATE TEMP TRIGGER reject_delete_response BEFORE UPDATE OF response_json ON agent_request_cache WHEN length(NEW.response_json)>0 BEGIN SELECT RAISE(ABORT,'test response failure'); END;")?;
        Ok(())
    }).unwrap();
    assert!(delete(
        &db,
        &p,
        "chapter",
        payload(&preview),
        "rollback-delete",
        &store::NoGuard
    )
    .is_err());
    assert!(business::novel_chapter_get_impl(&db, &id).is_ok());
    db.with_read(|conn| {
        assert_eq!(store::read_revision(conn, "novel.chapter", &id)?.0, 1);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.chapter.delete' AND status='committed'", [], |r| r.get::<_,i64>(0))?, 0);
        Ok(())
    }).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch("DROP TRIGGER reject_delete_response")?;
        Ok(())
    })
    .unwrap();
    assert!(delete(
        &db,
        &p,
        "chapter",
        payload(&preview),
        "rollback-delete",
        &store::NoGuard
    )
    .is_ok());
}

#[test]
fn deletion_scope_archive_and_missing_confirmation_are_enforced() {
    let (db, p) = fixture("delete-denied");
    let id = chapter(&db, &p, None, "chapter-one");
    let preview_value = preview(&db, &p, "chapter", &id).unwrap();
    let mut missing = payload(&preview_value);
    missing.as_object_mut().unwrap().remove("confirm");
    assert!(delete(
        &db,
        &p,
        "chapter",
        missing,
        "missing-confirm",
        &store::NoGuard
    )
    .is_err());
    let mut readonly = p.clone();
    readonly.read_only = true;
    assert!(delete(
        &db,
        &readonly,
        "chapter",
        payload(&preview_value),
        "readonly-delete",
        &store::NoGuard
    )
    .is_err());
    assert!(preview(&db, &p, "chapter", "missing-id").is_err());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(preview(&db, &p, "chapter", &id).is_ok());
    assert!(delete(
        &db,
        &p,
        "chapter",
        payload(&preview_value),
        "archived-delete",
        &store::NoGuard
    )
    .is_err());
}

#[test]
fn foreign_and_missing_delete_targets_have_the_same_denial() {
    let (db, p) = fixture("delete-foreign");
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES ('foreign','他人小说','novel','active','','')", [])?;
        Ok(())
    }).unwrap();
    let foreign = business::novel_chapter_save_impl(
        &db,
        None,
        "foreign".into(),
        None,
        "不授权章节".into(),
        None,
    )
    .unwrap();
    let denied = preview(&db, &p, "chapter", &foreign.id).unwrap_err();
    let missing = preview(&db, &p, "chapter", "missing-id").unwrap_err();
    assert!(matches!(denied, AppError::Forbidden(_)));
    assert_eq!(denied.user_message(), missing.user_message());
    assert!(delete(
        &db,
        &p,
        "chapter",
        json!({"id":foreign.id,"expectedRevision":0,"previewHash":"unknown","confirm":true}),
        "foreign-delete",
        &store::NoGuard
    )
    .is_err());
    assert!(business::novel_chapter_get_impl(&db, &foreign.id).is_ok());
}
