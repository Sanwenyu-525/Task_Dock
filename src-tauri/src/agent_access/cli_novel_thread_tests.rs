//! 故事线正文、状态历史、关联及版本/幂等/权限回归。
use super::*;
use crate::agent_access::domains::novel;
use crate::commands::novel_arcs_threads as business;

pub(super) fn setup(suffix: &str) -> (Db, Principal, String, String) {
    let (db, p) = fixture(suffix);
    let row = save(
        &db,
        &p,
        "thread",
        json!({"draft":{
            "threadKind":"foreshadow","title":"旧钥匙","status":"planned",
        }}),
        "thread-create",
    )
    .unwrap()
    .data;
    let chapter = save(
        &db,
        &p,
        "chapter",
        json!({"title":"回收位置"}),
        "thread-chapter",
    )
    .unwrap()
    .data;
    (
        db,
        p,
        row["id"].as_str().unwrap().into(),
        chapter["id"].as_str().unwrap().into(),
    )
}
pub(super) fn get(db: &Db, p: &Principal, id: &str) -> Value {
    novel::get_thread(db, p, "cli-novel", id).unwrap()
}
pub(super) fn links_input(id: &str, revision: i64, chapter: &str) -> Value {
    json!({"id":id,"expectedRevision":revision,"links":[{
        "role":"expected_payoff","targetType":"chapter","targetId":chapter,"note":"第一条备注",
    }]})
}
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
            "thread".into(),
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

#[test]
fn desktop_thread_confirmation_rejects_changed_link_target_at_same_revision() {
    let (db, principal, id, chapter) = setup("thread-ui-delete-preview");
    command(&db, &principal, "links-set", links_input(&id, 1, &chapter), "link-for-ui-delete")
        .unwrap();
    let preview = business::story_thread_read_impl(&db, "cli-novel", Some(&id)).unwrap();
    assert_eq!(preview, novel::preview_thread_deletion(&db, &principal, "cli-novel", &id).unwrap());
    assert_eq!(preview["impact"]["links"], 1);
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_chapters SET title='章节外部改名' WHERE id=?1", [&chapter])?;
        Ok(())
    }).unwrap();
    let fresh = business::story_thread_read_impl(&db, "cli-novel", Some(&id)).unwrap();
    let revision = preview["target"]["revision"].as_i64();
    assert_eq!(fresh["target"]["revision"].as_i64(), revision);
    assert_ne!(fresh["previewHash"], preview["previewHash"]);
    assert!(matches!(
        business::story_thread_delete_checked_impl(&db, "cli-novel", &id, revision, preview["previewHash"].as_str()),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(get(&db, &principal, &id), fresh["target"]);
    business::story_thread_delete_checked_impl(&db, "cli-novel", &id, revision, fresh["previewHash"].as_str()).unwrap();
    assert!(novel::get_thread(&db, &principal, "cli-novel", &id).is_err());
    db.with_read(|conn| {
        let title: String = conn.query_row("SELECT title FROM novel_chapters WHERE id=?1", [&chapter], |row| row.get(0))?;
        assert_eq!(title, "章节外部改名");
        Ok(())
    }).unwrap();
}

#[test]
fn thread_history_shared_revision_and_frozen_replay_protect_both_forms() {
    let (db, p, id, chapter) = setup("thread-shared");
    let first = get(&db, &p, &id);
    assert_eq!(first["revision"], 1);
    assert_eq!(first["statusHistory"].as_array().unwrap().len(), 1);
    let input = links_input(&id, 1, &chapter);
    let linked = command(&db, &p, "links-set", input.clone(), "thread-links").unwrap();
    assert_eq!(linked["revision"], 2);
    assert_eq!(linked["status"], "planned", "关联不会替作者确认回收");
    assert_eq!(linked["statusHistory"], first["statusHistory"]);
    let draft = json!({"threadKind":"foreshadow","title":"旧稿","status":"resolved","statusReason":"证据确认"});
    assert!(matches!(
        save(
            &db,
            &p,
            "thread",
            json!({"id":id,"expectedRevision":1,"draft":draft}),
            "thread-stale"
        ),
        Err(AppError::Conflict(_))
    ));
    let updated = save(
        &db,
        &p,
        "thread",
        json!({"id":id,"expectedRevision":2,"draft":draft}),
        "thread-update",
    )
    .unwrap()
    .data;
    assert_eq!(updated["revision"], 3);
    assert_eq!(updated["statusHistory"].as_array().unwrap().len(), 2);
    assert!(updated["statusHistory"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["reason"] == "证据确认"));
    let cleared = command(
        &db,
        &p,
        "links-set",
        json!({"id":id,"expectedRevision":3,"links":[]}),
        "thread-clear",
    )
    .unwrap();
    assert_eq!(cleared["revision"], 4);
    assert_eq!(
        command(&db, &p, "links-set", input, "thread-links").unwrap(),
        linked
    );
    assert_eq!(get(&db, &p, &id), cleared);
    assert!(matches!(
        business::story_thread_delete_checked_impl(&db, "cli-novel", &id, Some(3), None),
        Err(AppError::Conflict(_))
    ));
    let ui = business::story_thread_save_checked_impl(
        &db,
        "cli-novel",
        Some(id.clone()),
        serde_json::from_value(draft.clone()).unwrap(),
        Some(4),
    )
    .unwrap();
    assert_eq!(ui.revision, 5);
    assert_eq!(
        get(&db, &p, &id)["statusHistory"].as_array().unwrap().len(),
        2
    );
    assert!(matches!(
        command(
            &db,
            &p,
            "links-set",
            json!({"id":id,"expectedRevision":4,"links":[]}),
            "after-ui"
        ),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn thread_replacement_validates_all_targets_before_mutating_and_rejects_unknown_fields() {
    let (db, p, id, chapter) = setup("thread-invalid");
    let linked = command(
        &db,
        &p,
        "links-set",
        links_input(&id, 1, &chapter),
        "thread-initial-links",
    )
    .unwrap();
    for links in [
        json!([{"role":"related","targetType":"chapter","targetId":chapter}]),
        json!([{"role":"evidence","targetType":"chapter","targetId":"missing"}]),
        json!([{"role":"setup","targetType":"chapter","targetId":chapter,"typo":true}]),
        json!([{"role":"setup","targetType":"chapter","targetId":chapter},{"role":"evidence","targetType":"chapter","targetId":"missing"}]),
    ] {
        assert!(command(
            &db,
            &p,
            "links-set",
            json!({"id":id,"expectedRevision":2,"links":links}),
            "bad-links"
        )
        .is_err());
        assert_eq!(get(&db, &p, &id), linked);
    }
    for input in [
        json!({"id":id,"draft":{"threadKind":"clue","title":"无版本"}}),
        json!({"expectedRevision":0,"draft":{"threadKind":"clue","title":"创建版本"}}),
        json!({"draft":{"threadKind":"clue","title":"错字段","tittle":"错"}}),
    ] {
        assert!(save(&db, &p, "thread", input, "bad-thread").is_err());
    }
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('private-thread','私有','novel','active','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_story_threads(id,project_id,thread_kind,title,created_at,updated_at) VALUES('foreign-thread','private-thread','clue','保密','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_chapters(id,project_id,title,created_at,updated_at) VALUES('foreign-chapter','private-thread','保密章节','2026-01-01','2026-01-01')",[])?; Ok(())
    }).unwrap();
    let foreign = novel::get_thread(&db, &p, "cli-novel", "foreign-thread").unwrap_err();
    let missing = novel::get_thread(&db, &p, "cli-novel", "missing").unwrap_err();
    assert_eq!(foreign.user_message(), missing.user_message());
    assert_eq!(crate::agent_access::error_code(&foreign), "FORBIDDEN");
    assert!(command(
        &db,
        &p,
        "links-set",
        links_input(&id, 2, "foreign-chapter"),
        "foreign-target"
    )
    .is_err());
    assert_eq!(get(&db, &p, &id), linked);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(novel::get_thread(&db, &p, "cli-novel", &id).is_ok());
    assert!(command(
        &db,
        &p,
        "links-set",
        links_input(&id, 2, &chapter),
        "archived-thread"
    )
    .is_err());
}

pub(super) struct Fail;
impl store::WriteGuard for Fail {
    fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
        Ok(())
    }
    fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
        Ok(())
    }
    fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
        Err(AppError::Conflict("模拟响应保存失败".into()))
    }
}
#[test]
fn thread_response_failure_rolls_back_body_history_links_version_and_operation() {
    let (db, p, id, chapter) = setup("thread-rollback");
    let before = get(&db, &p, &id);
    let input = json!({"id":id,"expectedRevision":1,"draft":{"threadKind":"clue","title":"不落库","status":"resolved"}});
    assert!(novel::save_thread(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input).unwrap(),
        "thread-fail-save",
        &Fail
    )
    .is_err());
    assert_eq!(get(&db, &p, &id), before);
    assert!(novel::set_thread_links(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(links_input(&id, 1, &chapter)).unwrap(),
        "thread-fail-links",
        &Fail
    )
    .is_err());
    assert_eq!(get(&db, &p, &id), before);
    db.with_read(|conn| {
        let count:i64=conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE status='committed' AND action IN ('novel.story_thread.links_set')",[],|r|r.get(0))?;
        assert_eq!(count,0);Ok(())
    }).unwrap();
    assert!(command(
        &db,
        &p,
        "links-set",
        links_input(&id, 1, &chapter),
        "thread-fail-links"
    )
    .is_ok());
}

#[test]
fn thread_exact_read_does_not_deserialize_other_threads_or_foreign_titles() {
    let (db, p, id, _) = setup("thread-scoped-read");
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_story_threads(id,project_id,thread_kind,title,description,created_at,updated_at) VALUES('malformed-thread','cli-novel','clue','另一个',X'ff','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_story_thread_links(id,project_id,thread_id,role,target_type,target_id,note,created_at) VALUES('malformed-link','cli-novel','malformed-thread','evidence','chapter','missing',X'ff','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_story_thread_status_history(id,project_id,thread_id,from_status,to_status,reason,changed_at) VALUES('malformed-history','cli-novel','malformed-thread','','planned',X'ff','2026-01-01')",[])?;Ok(())
    }).unwrap();
    assert_eq!(get(&db, &p, &id)["title"], "旧钥匙");
}
