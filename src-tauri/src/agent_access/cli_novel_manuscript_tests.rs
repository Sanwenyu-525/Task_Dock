//! 正文历史读取、创建、完整性与跨项目隔离回归。
use super::*;
use crate::agent_access::domains::novel;
use crate::commands::novel_revisions as business;

pub(super) fn command(
    db: &Db,
    p: &Principal,
    action: &str,
    input: Value,
    request: &str,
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
            "revision".into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
        &store::NoGuard,
    )
    .map(|out| out.data)
}
pub(super) fn body(db: &Db, p: &Principal, chapter: &str, content: &str, request: &str) {
    let version = novel::chapter_revision(db, p, "cli-novel", chapter)
        .unwrap()
        .revision;
    novel::update_chapter_content_with_request(
        db,
        p,
        "cli-novel",
        chapter,
        content.into(),
        version,
        request,
        &store::NoGuard,
    )
    .unwrap();
}
pub(super) fn create(db: &Db, p: &Principal, chapter: &str, request: &str) -> Value {
    let version = novel::chapter_revision(db, p, "cli-novel", chapter)
        .unwrap()
        .revision;
    command(
        db,
        p,
        "create",
        json!({"chapterId":chapter,"expectedRevision":version,"note":"手工记录"}),
        request,
    )
    .unwrap()
}
pub(super) fn setup(suffix: &str) -> (Db, Principal, String, Value, Value) {
    let (db, p) = fixture(suffix);
    let chapter = save(
        &db,
        &p,
        "chapter",
        json!({"title":"版本章节"}),
        "manuscript-chapter",
    )
    .unwrap()
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    body(&db, &p, &chapter, "A稿\n原始正文", "manuscript-body-a");
    let first = create(&db, &p, &chapter, "manuscript-first");
    body(&db, &p, &chapter, "B稿\n第二稿正文", "manuscript-body-b");
    let second = create(&db, &p, &chapter, "manuscript-second");
    (db, p, chapter, first, second)
}
pub(super) fn list(db: &Db, p: &Principal, chapter: &str) -> Value {
    novel::list_manuscripts(db, p, "cli-novel", chapter, Some(50), Some(0))
        .unwrap()
        .0
}

#[test]
fn manuscript_cli_metadata_pagination_detail_diff_and_creation_replay() {
    let (db, p, chapter, first, second) = setup("manuscript-read");
    let (page, meta) =
        novel::list_manuscripts(&db, &p, "cli-novel", &chapter, Some(1), Some(1)).unwrap();
    assert_eq!(meta.total, 2);
    assert_eq!(page["revisions"].as_array().unwrap().len(), 1);
    assert_eq!(page["revisions"][0]["id"], first["id"]);
    assert!(!page.to_string().contains("第二稿正文"));
    assert_eq!(page["chapter"]["revision"], 3);
    assert_eq!(page["chapter"]["historyRevision"], 2);
    let first_id = first["id"].as_str().unwrap();
    let detail = novel::get_manuscript(&db, &p, "cli-novel", first_id).unwrap();
    assert_eq!(detail["content"], "A稿\n原始正文");
    assert_eq!(detail["matchesCurrent"], false);
    assert_eq!(first["revision"], 1);
    assert_ne!(first["createdBy"], "author");
    let diff = novel::diff_manuscript(&db, &p, "cli-novel", &chapter, first_id, None).unwrap();
    assert!(diff["stats"]["changed"].as_i64().unwrap() > 0);
    let historical = novel::diff_manuscript(
        &db,
        &p,
        "cli-novel",
        &chapter,
        first_id,
        second["id"].as_str(),
    )
    .unwrap();
    assert_eq!(diff["lines"], historical["lines"]);
    let replay = command(
        &db,
        &p,
        "create",
        json!({"chapterId":chapter,"expectedRevision":2,"note":"手工记录"}),
        "manuscript-first",
    )
    .unwrap();
    assert_eq!(replay, first);
    assert_eq!(list(&db, &p, &chapter)["chapter"]["historyRevision"], 2);
    assert!(command(
        &db,
        &p,
        "create",
        json!({"chapterId":chapter,"expectedRevision":3}),
        "duplicate-manuscript"
    )
    .is_err());
    assert!(command(
        &db,
        &p,
        "create",
        json!({"chapterId":chapter,"expectedRevision":2,"source":"pre_restore"}),
        "invalid-source"
    )
    .is_err());
    assert!(command(
        &db,
        &p,
        "create",
        json!({"chapterId":chapter,"expectedRevision":3,"typo":true}),
        "unknown-manuscript-field"
    )
    .is_err());
}

#[test]
fn manuscript_reads_scope_before_content_and_stale_creation_is_rejected() {
    let (db, p, chapter, first, _) = setup("manuscript-isolation");
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('foreign-manuscript','私有','novel','active','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('foreign-manuscript-ch','foreign-manuscript','保密',X'ff','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_manuscript_revisions(id,project_id,chapter_id,revision_no,content,word_count,char_count,content_sha256,created_at) VALUES('foreign-manuscript-rev','foreign-manuscript','foreign-manuscript-ch',1,'私有正文',4,4,'hash','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES('malformed-manuscript-ch','cli-novel','其他',X'ff','2026-01-01','2026-01-01')",[])?;Ok(())
    }).unwrap();
    for id in ["foreign-manuscript-rev", "missing"] {
        let error = novel::get_manuscript(&db, &p, "cli-novel", id).unwrap_err();
        assert_eq!(crate::agent_access::error_code(&error), "FORBIDDEN");
    }
    assert!(
        novel::list_manuscripts(&db, &p, "cli-novel", "foreign-manuscript-ch", None, None).is_err()
    );
    assert!(novel::diff_manuscript(
        &db,
        &p,
        "cli-novel",
        &chapter,
        "foreign-manuscript-rev",
        None
    )
    .is_err());
    assert!(novel::get_manuscript(&db, &p, "cli-novel", first["id"].as_str().unwrap()).is_ok());
    body(&db, &p, &chapter, "新稿 C", "manuscript-c");
    assert!(matches!(
        command(
            &db,
            &p,
            "create",
            json!({"chapterId":chapter,"expectedRevision":3}),
            "stale-create"
        ),
        Err(AppError::Conflict(_))
    ));
    let before = list(&db, &p, &chapter);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(novel::get_manuscript(&db, &p, "cli-novel", first["id"].as_str().unwrap()).is_ok());
    assert!(command(
        &db,
        &p,
        "create",
        json!({"chapterId":chapter,"expectedRevision":4}),
        "archived-manuscript"
    )
    .is_err());
    assert_eq!(list(&db, &p, &chapter), before);
}
