use super::*;
use crate::agent_access::{store::NoGuard, Source};
use crate::commands::project_workspace as projects;

fn new_book(db: &Db, title: &str) -> String {
    projects::workspace_project_save_impl(db, None, title.into(), "novel".into(), None, None, None)
        .unwrap()
        .id
}

fn run(
    db: &Db,
    principal: &Principal,
    project: &str,
    action: &str,
    flags: &[String],
    request_id: &str,
) -> AppResult<Value> {
    let mut args = vec![action.into(), "--project-id".into(), project.into()];
    args.extend_from_slice(flags);
    crate::agent_access::domain_cli::execute(
        db,
        principal,
        "novel",
        "writing-activity",
        &mut args,
        request_id,
        None,
        None,
        &NoGuard,
    )
    .map(|(data, page)| {
        assert!(page.is_none());
        data
    })
}

fn payload(input: Value) -> Vec<String> {
    vec!["--payload".into(), input.to_string()]
}

#[test]
fn config_replay_does_not_reapply_settings() {
    let db = Db::open_in_memory().unwrap();
    let p = Principal::local(Source::Cli);
    let book = new_book(&db, "配置重放");
    let first = payload(json!({"enabled":false,"timezone":"+05:30"}));
    let changed = run(&db, &p, &book, "settings-save", &first, "first").unwrap();
    assert_eq!(changed, json!({"enabled":false,"timezone":"+05:30"}));
    let latest = payload(json!({"enabled":true,"timezone":"system"}));
    run(&db, &p, &book, "settings-save", &latest, "second").unwrap();
    assert_eq!(
        run(&db, &p, &book, "settings-save", &first, "first").unwrap(),
        changed
    );
    assert_eq!(
        run(&db, &p, &book, "get", &[], "").unwrap()["settings"],
        json!({"enabled":true,"timezone":"system"})
    );
    assert!(run(&db, &p, &book, "settings-save", &latest, "first").is_err());
}

#[test]
fn stale_clear_rejects_new_desktop_save_and_replay_does_not_delete_later_records() {
    let db = Db::open_in_memory().unwrap();
    let p = Principal::local(Source::Cli);
    let book = new_book(&db, "清除重放");
    let chapter =
        projects::novel_chapter_save_impl(&db, None, book.clone(), None, "正文".into(), None)
            .unwrap()
            .id;
    let write = |text: &str| {
        projects::novel_chapter_save_content_checked_impl(&db, &chapter, text.into(), None)
            .unwrap();
    };
    let preview = || run(&db, &p, &book, "clear-preview", &[], "").unwrap();
    write("甲乙丙");
    let old = preview();
    assert_eq!(old["count"], 1);
    write("甲乙丙丁");
    let stale = payload(json!({"previewHash":old["previewHash"],"confirm":true}));
    assert!(matches!(
        run(&db, &p, &book, "clear", &stale, "stale"),
        Err(AppError::Conflict(_))
    ));
    let current = preview();
    assert_eq!(current["count"], 2);
    let unconfirmed = payload(json!({"previewHash":current["previewHash"],"confirm":false}));
    assert!(run(&db, &p, &book, "clear", &unconfirmed, "unconfirmed").is_err());
    let approved = payload(json!({"previewHash":current["previewHash"],"confirm":true}));
    let cleared = run(&db, &p, &book, "clear", &approved, "clear").unwrap();
    assert_eq!(cleared["deleted"], 2);
    write("甲乙丙丁戊");
    assert_eq!(
        run(&db, &p, &book, "clear", &approved, "clear").unwrap(),
        cleared
    );
    assert_eq!(preview()["count"], 1);
}

#[test]
fn project_grant_and_archive_rules_apply_at_the_cli_entrypoint() {
    let db = Db::open_in_memory().unwrap();
    let book = new_book(&db, "授权书稿");
    let other = new_book(&db, "另一本书");
    let agent = crate::mcp::auth::create_agent(&db, "calendar-cli", "写作日历权限").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    crate::mcp::auth::grant_project(&db, &agent.info.id, &book).unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    let p = Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli);
    assert!(run(&db, &p, &book, "get", &[], "").is_ok());
    assert!(run(&db, &p, &other, "get", &[], "").is_err());
    projects::workspace_project_set_status_impl(&db, &book, "archived".into()).unwrap();
    let settings = payload(json!({"enabled":false,"timezone":"system"}));
    assert!(run(&db, &p, &book, "get", &[], "").is_ok());
    assert!(run(&db, &p, &book, "settings-save", &settings, "archived").is_err());
}

#[test]
fn usage_rejects_empty_date_and_registration_uses_cli_only() {
    let db = Db::open_in_memory().unwrap();
    let p = Principal::local(Source::Cli);
    let book = new_book(&db, "参数检查");
    assert!(run(&db, &p, &book, "clear-preview", &["--date".into()], "").is_err());
    for action in ["get", "settings_save", "clear_preview", "clear"] {
        let operation =
            registry::find_operation(&format!("novel.writing_activity.{action}")).unwrap();
        assert_eq!(operation.interfaces, &[registry::Interface::Cli]);
        assert_eq!(
            operation.request_id_required,
            matches!(action, "settings_save" | "clear")
        );
    }
}
