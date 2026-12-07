//! 正文调研 CLI：真实 SHA/UTF16 定位、权限、冻结响应及正文不变性。
use super::*;
use crate::agent_access::Source;
use crate::commands::{project_workspace as projects, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, Note, UpdateNoteInput};

fn fixture() -> (Db, Principal, String, String, Note, String) {
    let db = Db::open_in_memory().unwrap();
    let project = projects::workspace_project_save_impl(
        &db,
        None,
        "正文调研项目".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let chapter = projects::novel_chapter_save_impl(
        &db,
        None,
        project.clone(),
        None,
        "正文第一章".into(),
        None,
    )
    .unwrap()
    .id;
    projects::novel_chapter_save_content_impl(&db, &chapter, "首😀段\r\n尾".into()).unwrap();
    let note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("章节私有调研".into()),
            content: Some("真实调研原文\n补充".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "")
        .unwrap()
        .id;
    let agent =
        crate::mcp::auth::create_agent(&db, "chapter-research-cli", "正文调研测试").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    crate::mcp::auth::grant_project(&db, &agent.info.id, &project).unwrap();
    (
        db,
        Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli),
        project,
        chapter,
        note,
        link,
    )
}

fn grant_note(db: &Db, p: &Principal, note: &str) {
    crate::mcp::permissions::grant(db, p.agent_row_id.as_deref().unwrap(), "notes.read", note)
        .unwrap();
}

fn body(db: &Db, p: &Principal, project: &str, chapter: &str) -> Value {
    serde_json::to_value(novel::read_chapter_content(db, p, project, chapter).unwrap()).unwrap()
}

fn payload(chapter: &str, sha: &str, note: &Note, link: &str, anchor: Value) -> Value {
    json!({"chapterId":chapter,"expectedContentSha256":sha,"source":{
        "linkId":link,"noteId":note.id,"noteRevision":note.revision,
        "sourceExcerpts":["真实调研原文"],"appliedText":"作者对章节的调研结论"
    },"anchor":anchor})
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
        "research-save",
        vec!["--payload".into(), input.to_string()],
        request,
    )
    .map(|row| row.0)
}

#[test]
fn research_cli_reads_sha_saves_utf16_anchor_and_freezes_without_editing_body() {
    let (db, p, project, chapter, note, link) = fixture();
    grant_note(&db, &p, &note.id);
    let before = body(&db, &p, &project, &chapter);
    assert_eq!(
        before["contentSha256"],
        projects::content_sha256("首😀段\r\n尾")
    );
    let input = payload(
        &chapter,
        before["contentSha256"].as_str().unwrap(),
        &note,
        &link,
        json!({"start":1,"end":4,"text":"😀段"}),
    );
    let first = save(&db, &p, &project, input.clone(), "record").unwrap();
    assert_eq!(first["anchor"], json!({"start":1,"end":4,"text":"😀段"}));
    assert_eq!(first["contentSha256"], before["contentSha256"]);
    assert_eq!(first["noteRevision"], note.revision);
    assert_eq!(first["noteTitle"], note.title);
    assert_eq!(first["locationCurrent"], true);
    assert_eq!(first["sourceAvailable"], true);
    assert_eq!(body(&db, &p, &project, &chapter), before);
    assert_eq!(
        save(&db, &p, &project, input.clone(), "record").unwrap(),
        first
    );
    let (history, page) = command(
        &db,
        &p,
        &project,
        "research-list",
        vec!["--chapter-id".into(), chapter.clone()],
        "list",
    )
    .unwrap();
    assert_eq!(page.unwrap().total, 1);
    assert_eq!(history[0], first);
    let (origin, _) = command(
        &db,
        &p,
        &project,
        "research-note",
        vec!["--record-id".into(), first["id"].as_str().unwrap().into()],
        "note",
    )
    .unwrap();
    assert_eq!(origin["content"], note.content);
    db.with_read(|conn| {
        let actor: String = conn.query_row("SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.chapter_research' AND resource_id=?1",
            [first["id"].as_str().unwrap()], |row| row.get(0))?;
        assert_eq!(actor, "cli");
        let count: u32 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.chapter_research.save' AND status='committed'", [], |row| row.get(0))?;
        assert_eq!(count, 1);
        Ok(())
    }).unwrap();
    let mut changed = input;
    changed["source"]["appliedText"] = json!("同键不同结论");
    assert!(matches!(
        save(&db, &p, &project, changed, "record"),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn stale_sha_note_or_foreign_source_rejects_without_creating_research() {
    let (db, p, project, chapter, note, link) = fixture();
    grant_note(&db, &p, &note.id);
    let old = body(&db, &p, &project, &chapter);
    let stale = payload(
        &chapter,
        old["contentSha256"].as_str().unwrap(),
        &note,
        &link,
        Value::Null,
    );
    projects::novel_chapter_save_content_impl(&db, &chapter, "新正文".into()).unwrap();
    assert!(matches!(
        save(&db, &p, &project, stale, "stale-sha"),
        Err(AppError::Conflict(_))
    ));
    let current = body(&db, &p, &project, &chapter);
    let fresh_note = notes::update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: note.title.clone(),
            content: "真实调研原文\n新版本".into(),
            expected_revision: Some(note.revision),
            force: false,
        },
    )
    .unwrap();
    assert!(matches!(
        save(
            &db,
            &p,
            &project,
            payload(
                &chapter,
                current["contentSha256"].as_str().unwrap(),
                &note,
                &link,
                Value::Null
            ),
            "stale-note"
        ),
        Err(AppError::Conflict(_))
    ));
    let other = projects::workspace_project_save_impl(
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
    let foreign =
        projects::novel_chapter_save_impl(&db, None, other.clone(), None, "私有章".into(), None)
            .unwrap()
            .id;
    let foreign_link = workspace_resources::save_impl(&db, &other, "note", &note.id, "", "")
        .unwrap()
        .id;
    assert!(save(
        &db,
        &p,
        &project,
        payload(
            &chapter,
            current["contentSha256"].as_str().unwrap(),
            &fresh_note,
            &foreign_link,
            Value::Null
        ),
        "wrong-link"
    )
    .is_err());
    assert!(save(
        &db,
        &p,
        &other,
        payload(
            &foreign,
            &projects::content_sha256(""),
            &fresh_note,
            &foreign_link,
            Value::Null
        ),
        "wrong-project"
    )
    .is_err());
    assert!(save(
        &db,
        &p,
        &project,
        payload(
            &foreign,
            &projects::content_sha256(""),
            &fresh_note,
            &link,
            Value::Null
        ),
        "wrong-chapter"
    )
    .is_err());
    assert_eq!(
        novel::list_chapter_research(&db, &p, &project, None, None, None)
            .unwrap()
            .1
            .total,
        0
    );
    assert_eq!(body(&db, &p, &project, &chapter), current);
}

#[test]
fn utf16_surrogate_or_text_mismatch_rejects_and_payload_file_accepts_whole_chapter() {
    let (db, p, project, chapter, note, link) = fixture();
    grant_note(&db, &p, &note.id);
    let before = body(&db, &p, &project, &chapter);
    let sha = before["contentSha256"].as_str().unwrap();
    for anchor in [
        json!({"start":2,"end":4,"text":"😀段"}),
        json!({"start":1,"end":4,"text":"错选区"}),
    ] {
        assert!(save(
            &db,
            &p,
            &project,
            payload(&chapter, sha, &note, &link, anchor),
            "invalid-anchor"
        )
        .is_err());
    }
    let mut input = payload(&chapter, sha, &note, &link, Value::Null);
    input["source"]["appliedText"] = json!("章".repeat(4000));
    let file = std::env::temp_dir().join(format!(
        "taskdock-chapter-research-{}.json",
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&file, input.to_string()).unwrap();
    let result = command(
        &db,
        &p,
        &project,
        "research-save",
        vec![
            "--payload-file".into(),
            file.to_string_lossy().into(),
            "--chapter-id".into(),
            chapter.clone(),
        ],
        "whole-chapter",
    );
    std::fs::remove_file(&file).unwrap();
    let saved = result.unwrap().0;
    assert!(saved["anchor"].is_null());
    assert_eq!(saved["appliedText"], "章".repeat(4000));
    assert_eq!(body(&db, &p, &project, &chapter), before);
    assert!(command(
        &db,
        &p,
        &project,
        "research-save",
        vec![
            "--chapter-id".into(),
            "different".into(),
            "--payload".into(),
            input.to_string()
        ],
        "flag-mismatch"
    )
    .is_err());
}

#[path = "cli_novel_chapter_research_policy_tests.rs"]
mod policy_tests;
