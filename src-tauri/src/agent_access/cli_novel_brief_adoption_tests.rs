//! 企划来源 CLI 的真实输入、权限、并发版本与冻结响应契约。
use super::*;
use crate::agent_access::{Identity, Source};
use crate::commands::{novel_story_planning as business, project_workspace, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, Note, UpdateNoteInput};

fn fixture() -> (Db, Principal, String, Note, String) {
    let db = Db::open_in_memory().unwrap();
    let project = project_workspace::workspace_project_save_impl(
        &db,
        None,
        "来源项目".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("私有调研原题".into()),
            content: Some("真实资料\n第二段".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "")
        .unwrap()
        .id;
    let agent = crate::mcp::auth::create_agent(&db, "brief-adoption-cli", "采纳测试").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    crate::mcp::auth::grant_project(&db, &agent.info.id, &project).unwrap();
    let principal = Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli);
    (db, principal, project, note, link)
}

fn grant_note(db: &Db, p: &Principal, note: &str) {
    crate::mcp::permissions::grant(db, p.agent_row_id.as_deref().unwrap(), "notes.read", note)
        .unwrap();
}

fn payload(note: &Note, link: &str, expected: i64) -> Value {
    json!({"expectedRevision":expected,"draft":{"title":"真实企划","status":"draft",
        "synopsis":"采用资料后形成作者结论"},"adoptions":[{
        "linkId":link,"noteId":note.id,"noteRevision":note.revision,"field":"synopsis",
        "sourceExcerpts":["真实资料"],"appliedText":"作者结论"
    }]})
}

fn command(
    db: &Db,
    p: &Principal,
    project: &str,
    action: &str,
    mut args: Vec<String>,
    request: &str,
) -> AppResult<(Value, Option<Page>)> {
    execute(
        db,
        p,
        project,
        action,
        &mut args,
        request,
        Some(1),
        Some(0),
        &crate::agent_access::store::NoGuard,
    )
}

fn save(db: &Db, p: &Principal, project: &str, input: Value, request: &str) -> AppResult<Value> {
    command(
        db,
        p,
        project,
        "save-with-adoptions",
        vec!["--payload".into(), input.to_string()],
        request,
    )
    .map(|out| out.0)
}

#[test]
fn brief_sources_supply_real_versions_and_frozen_save_keeps_history_on_ordinary_updates() {
    let (db, p, project, note, link) = fixture();
    grant_note(&db, &p, &note.id);
    let (sources, page) = command(&db, &p, &project, "source-notes", vec![], "list").unwrap();
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(sources[0]["linkId"], link);
    assert_eq!(sources[0]["noteId"], note.id);
    assert_eq!(sources[0]["revision"], note.revision);
    let (source, _) = command(
        &db,
        &p,
        &project,
        "source-note",
        vec!["--link-id".into(), link.clone()],
        "read",
    )
    .unwrap();
    assert_eq!(source["note"]["content"], note.content);
    assert_eq!(source["note"]["revision"], note.revision);
    let input = payload(&note, &link, 0);
    let first = save(&db, &p, &project, input.clone(), "first").unwrap();
    assert_eq!(first["revision"], 1);
    db.with_read(|conn| {
        let actor: String = conn.query_row(
            "SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.story_brief' AND resource_id=?1",
            [&project], |row| row.get(0))?;
        assert_eq!(actor, "cli");
        Ok(())
    }).unwrap();
    business::story_brief_save_checked_impl(
        &db,
        &project,
        serde_json::from_value(json!({"title":"作者普通保存","status":"draft"})).unwrap(),
        Some(1),
    )
    .unwrap();
    assert_eq!(
        save(&db, &p, &project, input.clone(), "first").unwrap(),
        first
    );
    let (history, page) = command(&db, &p, &project, "adoptions", vec![], "history").unwrap();
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(history[0]["briefRevision"], 1);
    assert_eq!(history[0]["noteRevision"], 1);
    let fresh_note = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: note.title.clone(),
            content: "当前笔记正文".into(),
            expected_revision: Some(note.revision),
            force: false,
        },
    )
    .unwrap();
    let (current_note, _) = command(
        &db,
        &p,
        &project,
        "adoption-note",
        vec![
            "--adoption-id".into(),
            history[0]["id"].as_str().unwrap().into(),
        ],
        "origin",
    )
    .unwrap();
    assert_eq!(current_note["content"], fresh_note.content);
    assert_eq!(current_note["revision"], fresh_note.revision);
    assert_eq!(
        save(&db, &p, &project, input.clone(), "first").unwrap(),
        first
    );
    let mut changed = input;
    changed["draft"]["title"] = json!("同键不同文字");
    assert!(matches!(
        save(&db, &p, &project, changed, "first"),
        Err(AppError::Conflict(_))
    ));
    db.with_read(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.story_brief.save_with_adoptions' AND status='committed'", [], |row| row.get(0))?;
        assert_eq!(count, 1);
        Ok(())
    }).unwrap();
}

#[test]
fn stale_note_or_brief_and_cross_project_sources_roll_back_everything() {
    let (db, p, project, note, link) = fixture();
    grant_note(&db, &p, &note.id);
    let fresh = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: note.title.clone(),
            content: "真实资料\n更新内容".into(),
            expected_revision: Some(note.revision),
            force: false,
        },
    )
    .unwrap();
    assert!(matches!(
        save(&db, &p, &project, payload(&note, &link, 0), "stale-note"),
        Err(AppError::Conflict(_))
    ));
    let other = project_workspace::workspace_project_save_impl(
        &db,
        None,
        "其他项目".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let other_link = workspace_resources::save_impl(&db, &other, "note", &note.id, "", "")
        .unwrap()
        .id;
    assert!(save(
        &db,
        &p,
        &project,
        payload(&fresh, &other_link, 0),
        "wrong-link"
    )
    .is_err());
    assert!(novel::get_brief_source_note(&db, &p, &project, &other_link).is_err());
    assert!(novel::list_brief_source_notes(&db, &p, &other, None, None).is_err());
    assert_eq!(
        novel::list_brief_adoptions(&db, &p, &project, None, None)
            .unwrap()
            .1
            .total,
        0
    );
    assert!(novel::get_brief(&db, &p, &project).is_err());
    save(&db, &p, &project, payload(&fresh, &link, 0), "fresh").unwrap();
    assert!(matches!(
        save(&db, &p, &project, payload(&fresh, &link, 0), "stale-brief"),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(novel::get_brief(&db, &p, &project).unwrap()["revision"], 1);
    assert_eq!(
        novel::list_brief_adoptions(&db, &p, &project, None, None)
            .unwrap()
            .1
            .total,
        1
    );
}

#[test]
fn project_access_never_grants_private_notes_and_revocation_hides_history_and_replay() {
    let (db, p, project, note, link) = fixture();
    assert_eq!(p.identity, Identity::RegisteredAgent);
    let (sources, page) = novel::list_brief_source_notes(&db, &p, &project, None, None).unwrap();
    assert!(sources.is_empty());
    assert_eq!(page.total, 0);
    assert!(novel::get_brief_source_note(&db, &p, &project, &link).is_err());
    let input = payload(&note, &link, 0);
    assert!(save(&db, &p, &project, input.clone(), "denied").is_err());
    grant_note(&db, &p, &note.id);
    let first = save(&db, &p, &project, input.clone(), "allowed").unwrap();
    let history = novel::list_brief_adoptions(&db, &p, &project, None, None)
        .unwrap()
        .0;
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM mcp_agent_capabilities WHERE agent_row_id=?1 AND capability='notes.read'",
            [p.agent_row_id.as_deref().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    let (hidden, page) = novel::list_brief_adoptions(&db, &p, &project, None, None).unwrap();
    assert!(hidden.is_empty());
    assert_eq!(page.total, 0);
    assert!(novel::get_brief_adoption_note(&db, &p, &project, &history[0].id).is_err());
    assert!(save(&db, &p, &project, input.clone(), "allowed").is_err());
    db.with_transaction(|conn| {
        crate::mcp::permissions::record_note_owner(
            conn,
            &note.id,
            p.agent_row_id.as_deref().unwrap(),
        )
    })
    .unwrap();
    assert_eq!(save(&db, &p, &project, input, "allowed").unwrap(), first);
    assert_eq!(
        novel::list_brief_source_notes(&db, &p, &project, None, None)
            .unwrap()
            .1
            .total,
        1
    );
}

#[test]
fn authorized_history_survives_unlink_and_pages_after_permission_filtering() {
    let (db, p, project, note, link) = fixture();
    let local = Principal::local(Source::Cli);
    for revision in 0..3 {
        save(
            &db,
            &local,
            &project,
            payload(&note, &link, revision),
            &format!("local-{revision}"),
        )
        .unwrap();
    }
    grant_note(&db, &p, &note.id);
    let (rows, page) = novel::list_brief_adoptions(&db, &p, &project, Some(1), Some(1)).unwrap();
    assert_eq!(page.total, 3);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].brief_revision, 2);
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        Ok(())
    })
    .unwrap();
    for principal in [&local, &p] {
        let (history, page) =
            novel::list_brief_adoptions(&db, principal, &project, None, None).unwrap();
        assert_eq!(page.total, 3);
        assert!(history.iter().all(|row| !row.source_available));
        assert!(novel::get_brief_adoption_note(&db, principal, &project, &history[0].id).is_err());
    }
    assert_eq!(
        novel::list_brief_source_notes(&db, &p, &project, None, None)
            .unwrap()
            .1
            .total,
        0
    );
}

#[test]
fn adoption_response_failure_rolls_back_brief_revision_and_history() {
    struct FailResponse;
    impl WriteGuard for FailResponse {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Validation("模拟冻结响应失败".into()))
        }
    }
    let (db, p, project, note, link) = fixture();
    grant_note(&db, &p, &note.id);
    let input = payload(&note, &link, 0);
    assert!(novel::save_brief_with_adoptions(
        &db,
        &p,
        &project,
        serde_json::from_value(input.clone()).unwrap(),
        "response-fail",
        &FailResponse
    )
    .is_err());
    assert!(novel::get_brief(&db, &p, &project).is_err());
    assert_eq!(
        novel::list_brief_adoptions(&db, &p, &project, None, None)
            .unwrap()
            .1
            .total,
        0
    );
    assert_eq!(
        db.with_read(|conn| business::story_brief_revision_in_conn(conn, &project))
            .unwrap(),
        0
    );
    assert_eq!(
        save(&db, &p, &project, input, "response-fail").unwrap()["revision"],
        1
    );
}
