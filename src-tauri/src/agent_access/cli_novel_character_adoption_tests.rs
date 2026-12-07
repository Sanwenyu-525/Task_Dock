//! 人物调研 CLI 的来源真实性、权限、版本和冻结响应回归。
use super::*;
use crate::agent_access::Source;
use crate::commands::{project_workspace, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, Note, UpdateNoteInput};

fn fixture() -> (Db, Principal, String, Note, String) {
    let db = Db::open_in_memory().unwrap();
    let project = project_workspace::workspace_project_save_impl(
        &db,
        None,
        "人物来源项目".into(),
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
            title: Some("私有人物调研".into()),
            content: Some("来源人物资料\n真实原文".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "")
        .unwrap()
        .id;
    let agent =
        crate::mcp::auth::create_agent(&db, "character-adoption-cli", "人物采纳测试").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    crate::mcp::auth::grant_project(&db, &agent.info.id, &project).unwrap();
    (
        db,
        Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli),
        project,
        note,
        link,
    )
}

fn grant_note(db: &Db, principal: &Principal, note: &str) {
    crate::mcp::permissions::grant(
        db,
        principal.agent_row_id.as_deref().unwrap(),
        "notes.read",
        note,
    )
    .unwrap();
}

fn payload(note: &Note, link: &str, id: Option<&str>, revision: i64) -> Value {
    json!({"id":id,"expectedRevision":revision,"draft":{
        "name":"顾青","aliases":"青","intro":"人物档案包含作者判断","appearance":"",
        "background":"","motivation":"","faction":"","status":"unknown","notes":"","tags":[]
    },"adoptions":[{"linkId":link,"noteId":note.id,"noteRevision":note.revision,
        "field":"intro","sourceExcerpts":["真实原文"],"appliedText":"作者判断"}]})
}

fn command(
    db: &Db,
    principal: &Principal,
    project: &str,
    action: &str,
    mut args: Vec<String>,
    request: &str,
) -> AppResult<(Value, Option<Page>)> {
    execute(
        db,
        principal,
        project,
        action,
        &mut args,
        request,
        Some(1),
        Some(0),
        &crate::agent_access::store::NoGuard,
    )
}

fn save(
    db: &Db,
    principal: &Principal,
    project: &str,
    input: Value,
    request: &str,
) -> AppResult<Value> {
    command(
        db,
        principal,
        project,
        "save-with-adoptions",
        vec!["--payload".into(), input.to_string()],
        request,
    )
    .map(|result| result.0)
}

#[test]
fn character_adoption_cli_roundtrip_frozen_replay_and_plain_save_preserve_history() {
    let (db, principal, project, note, link) = fixture();
    grant_note(&db, &principal, &note.id);
    let input = payload(&note, &link, None, 0);
    let first = save(&db, &principal, &project, input.clone(), "create").unwrap();
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["revision"], 1);
    assert_eq!(
        novel::get_character(&db, &principal, &project, id).unwrap(),
        first
    );
    let (history, page) = command(
        &db,
        &principal,
        &project,
        "adoptions",
        vec!["--character-id".into(), id.into()],
        "history",
    )
    .unwrap();
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(history[0]["characterRevision"], 1);
    assert_eq!(history[0]["noteRevision"], note.revision);
    assert_eq!(history[0]["noteTitle"], note.title);
    let adoption = history[0]["id"].as_str().unwrap();
    let (source, _) = command(
        &db,
        &principal,
        &project,
        "adoption-note",
        vec!["--adoption-id".into(), adoption.into()],
        "source",
    )
    .unwrap();
    assert_eq!(source["content"], note.content);
    db.with_read(|conn| {
        let actor: String = conn.query_row(
            "SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.character' AND resource_id=?1",
            [id], |row| row.get(0))?;
        assert_eq!(actor, "cli");
        Ok(())
    }).unwrap();
    let plain = novel::save_character(
        &db,
        &principal,
        &project,
        serde_json::from_value(json!({"id":id,"name":"普通保存的新名字","expectedRevision":1}))
            .unwrap(),
        "plain",
        &crate::agent_access::store::NoGuard,
    )
    .unwrap();
    assert_eq!(plain["revision"], 2);
    assert_eq!(
        save(&db, &principal, &project, input.clone(), "create").unwrap(),
        first
    );
    assert_eq!(
        novel::get_character(&db, &principal, &project, id).unwrap()["name"],
        "普通保存的新名字"
    );
    let rows =
        novel::list_character_adoptions(&db, &principal, &project, Some(id), None, None).unwrap();
    assert_eq!(rows.1.total, 1);
    assert_eq!(rows.0[0].character_name, "顾青");
    let mut changed = input;
    changed["draft"]["name"] = json!("同键不同文字");
    assert!(matches!(
        save(&db, &principal, &project, changed, "create"),
        Err(AppError::Conflict(_))
    ));
    db.with_read(|conn| {
        let count: u32 = conn.query_row(
            "SELECT COUNT(*) FROM agent_operations WHERE action='novel.character.save_with_adoptions' AND status='committed'", [], |row| row.get(0))?;
        assert_eq!(count, 1);
        Ok(())
    }).unwrap();
}

#[test]
fn stale_note_character_or_cross_project_sources_never_append_partial_history() {
    let (db, principal, project, note, link) = fixture();
    grant_note(&db, &principal, &note.id);
    let fresh = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: note.title.clone(),
            content: "真实原文\n新版本".into(),
            expected_revision: Some(note.revision),
            force: false,
        },
    )
    .unwrap();
    assert!(matches!(
        save(
            &db,
            &principal,
            &project,
            payload(&note, &link, None, 0),
            "stale-note"
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        novel::list_character_adoptions(&db, &principal, &project, None, None, None)
            .unwrap()
            .1
            .total,
        0
    );
    let other = project_workspace::workspace_project_save_impl(
        &db,
        None,
        "其他书".into(),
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
        &principal,
        &project,
        payload(&fresh, &other_link, None, 0),
        "wrong-source"
    )
    .is_err());
    assert!(save(
        &db,
        &principal,
        &other,
        payload(&fresh, &other_link, None, 0),
        "wrong-project"
    )
    .is_err());
    crate::mcp::auth::grant_project(&db, principal.agent_row_id.as_deref().unwrap(), &other)
        .unwrap();
    let first = save(
        &db,
        &principal,
        &project,
        payload(&fresh, &link, None, 0),
        "fresh",
    )
    .unwrap();
    let id = first["id"].as_str().unwrap();
    assert!(matches!(
        save(
            &db,
            &principal,
            &project,
            payload(&fresh, &link, Some(id), 0),
            "stale-character"
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(save(
        &db,
        &principal,
        &other,
        payload(&fresh, &other_link, Some(id), 1),
        "wrong-character-project"
    )
    .is_err());
    assert_eq!(
        novel::get_character(&db, &principal, &project, id).unwrap(),
        first
    );
    assert_eq!(
        novel::list_character_adoptions(&db, &principal, &project, Some(id), None, None)
            .unwrap()
            .1
            .total,
        1
    );
    db.with_read(|conn| {
        let count: u32 = conn.query_row(
            "SELECT COUNT(*) FROM novel_characters WHERE project_id=?1",
            [&project],
            |row| row.get(0),
        )?;
        assert_eq!(count, 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn original_note_permission_controls_save_history_and_cached_replay() {
    let (db, principal, project, note, link) = fixture();
    let input = payload(&note, &link, None, 0);
    assert!(save(&db, &principal, &project, input.clone(), "denied").is_err());
    grant_note(&db, &principal, &note.id);
    let first = save(&db, &principal, &project, input.clone(), "allowed").unwrap();
    let id = first["id"].as_str().unwrap();
    let rows = novel::list_character_adoptions(&db, &principal, &project, Some(id), None, None)
        .unwrap()
        .0;
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM mcp_agent_capabilities WHERE agent_row_id=?1 AND capability='notes.read'",
            [principal.agent_row_id.as_deref().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    let (hidden, page) =
        novel::list_character_adoptions(&db, &principal, &project, None, None, None).unwrap();
    assert!(hidden.is_empty());
    assert_eq!(page.total, 0);
    assert!(novel::get_character_adoption_note(&db, &principal, &project, &rows[0].id).is_err());
    assert!(save(&db, &principal, &project, input.clone(), "allowed").is_err());
    db.with_transaction(|conn| {
        crate::mcp::permissions::record_note_owner(
            conn,
            &note.id,
            principal.agent_row_id.as_deref().unwrap(),
        )
    })
    .unwrap();
    assert_eq!(
        save(&db, &principal, &project, input, "allowed").unwrap(),
        first
    );
    assert_eq!(
        novel::list_character_adoptions(&db, &principal, &project, Some(id), None, None)
            .unwrap()
            .1
            .total,
        1
    );
}

#[test]
fn unlink_or_deleted_character_keeps_author_history_but_blocks_source_note() {
    let (db, principal, project, note, link) = fixture();
    let local = Principal::local(Source::Cli);
    let first = save(
        &db,
        &local,
        &project,
        payload(&note, &link, None, 0),
        "first",
    )
    .unwrap();
    let id = first["id"].as_str().unwrap();
    save(
        &db,
        &local,
        &project,
        payload(&note, &link, Some(id), 1),
        "second",
    )
    .unwrap();
    grant_note(&db, &principal, &note.id);
    let (_, page) =
        novel::list_character_adoptions(&db, &principal, &project, Some(id), Some(1), Some(1))
            .unwrap();
    assert_eq!(page.total, 2);
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_resource_links WHERE id=?1", [&link])?;
        conn.execute("DELETE FROM novel_characters WHERE id=?1", [id])?;
        Ok(())
    })
    .unwrap();
    for actor in [&local, &principal] {
        let (history, page) =
            novel::list_character_adoptions(&db, actor, &project, Some(id), None, None).unwrap();
        assert_eq!(page.total, 2);
        assert!(history
            .iter()
            .all(|row| !row.source_available && !row.character_available));
        assert!(novel::get_character_adoption_note(&db, actor, &project, &history[0].id).is_err());
    }
}

#[test]
fn character_adoption_frozen_response_failure_rolls_back_creation_and_history() {
    struct FailResponse;
    impl WriteGuard for FailResponse {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Validation("模拟人物冻结响应失败".into()))
        }
    }
    let (db, principal, project, note, link) = fixture();
    grant_note(&db, &principal, &note.id);
    let input = payload(&note, &link, None, 0);
    assert!(novel::save_character_with_adoptions(
        &db,
        &principal,
        &project,
        serde_json::from_value(input.clone()).unwrap(),
        "response-fail",
        &FailResponse
    )
    .is_err());
    db.with_read(|conn| {
        for table in ["novel_characters", "novel_character_adoptions"] {
            let count: u32 = conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
                [&project],
                |row| row.get(0),
            )?;
            assert_eq!(count, 0);
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(
        save(&db, &principal, &project, input, "response-fail").unwrap()["revision"],
        1
    );
}
