//! 三类对象调研的真实 CLI 分发、来源版本和目标不变性。
use super::*;
use crate::agent_access::Source;
use crate::commands::{project_workspace as projects, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, Note, UpdateNoteInput};

struct Fixture {
    db: Db,
    principal: Principal,
    project: String,
    chapter: String,
    note: Note,
    link: String,
    targets: Vec<(&'static str, String)>,
}

fn targets(db: &Db, p: &Principal, project: &str) -> (String, Vec<(&'static str, String)>) {
    let guard = crate::agent_access::store::NoGuard;
    let worldview = novel::save_worldview(
        db,
        p,
        project,
        serde_json::from_value(
            json!({"kind":"location","name":"山城","description":"原有设定内容"}),
        )
        .unwrap(),
        "worldview",
        &guard,
    )
    .unwrap();
    let event = novel::save_timeline_event(db, p, project,
        serde_json::from_value(json!({"expectedRevision":0,"draft":{"title":"城门之变","summary":"原事件摘要","timeKind":"unknown","startValue":"","endValue":"","timePrecision":"unknown","calendarRef":"","relativeAnchorEventId":null,"relativeOffset":"","locationId":null,"status":"planned"}})).unwrap(), "event", &guard).unwrap();
    let chapter =
        projects::novel_chapter_save_impl(db, None, project.into(), None, "第一章".into(), None)
            .unwrap()
            .id;
    let scene = novel::save_scene(db,p,project,
        serde_json::from_value(json!({"expectedRevision":0,"draft":{"chapterId":chapter,"title":"抵达山城","summary":"原场景摘要","sortOrder":0,"sceneGoal":"目的","conflict":"冲突","outcome":"结果","povCharacterId":null,"locationId":null,"storyTimeRef":"未知","targetWordCount":500,"emotionalStart":"平静","emotionalEnd":"惊讶","status":"planned"}})).unwrap(),"scene",&guard).unwrap();
    (
        chapter,
        vec![
            ("worldview", worldview["id"].as_str().unwrap().into()),
            ("timeline_event", event["id"].as_str().unwrap().into()),
            ("scene", scene["id"].as_str().unwrap().into()),
        ],
    )
}

fn fixture() -> Fixture {
    let db = Db::open_in_memory().unwrap();
    let project = projects::workspace_project_save_impl(
        &db,
        None,
        "对象调研项目".into(),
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
            title: Some("私有对象调研".into()),
            content: Some("真实调研原文\n补充".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "")
        .unwrap()
        .id;
    let agent =
        crate::mcp::auth::create_agent(&db, "object-research-cli", "三对象调研测试").unwrap();
    crate::mcp::auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
    for capability in ["projects.read", "projects.write"] {
        crate::mcp::permissions::grant(&db, &agent.info.id, capability, "").unwrap();
    }
    crate::mcp::auth::grant_project(&db, &agent.info.id, &project).unwrap();
    let principal = Principal::agent(agent.info.id, agent.info.agent_id, Source::Cli);
    let (chapter, targets) = targets(&db, &principal, &project);
    Fixture {
        db,
        principal,
        project,
        chapter,
        note,
        link,
        targets,
    }
}

fn grant_note(f: &Fixture) {
    crate::mcp::permissions::grant(
        &f.db,
        f.principal.agent_row_id.as_deref().unwrap(),
        "notes.read",
        &f.note.id,
    )
    .unwrap();
}

fn payload(kind: &str, id: &str, note: &Note, link: &str) -> Value {
    json!({"targetKind":kind,"targetId":id,"source":{"linkId":link,"noteId":note.id,
        "noteRevision":note.revision,"sourceExcerpts":["真实调研原文"],"appliedText":"作者对对象的调研结论"}})
}

fn command(
    f: &Fixture,
    p: &Principal,
    action: &str,
    flags: Vec<String>,
    request: &str,
) -> AppResult<(Value, Option<Page>)> {
    let mut args = vec![action.into(), "--project-id".into(), f.project.clone()];
    args.extend(flags);
    crate::agent_access::domain_cli::execute(
        &f.db,
        p,
        "novel",
        "research",
        &mut args,
        request,
        Some(2),
        Some(0),
        &crate::agent_access::store::NoGuard,
    )
}

fn save(f: &Fixture, p: &Principal, input: Value, request: &str) -> AppResult<Value> {
    command(
        f,
        p,
        "save",
        vec!["--payload".into(), input.to_string()],
        request,
    )
    .map(|value| value.0)
}

fn target_value(f: &Fixture, kind: &str, id: &str) -> Value {
    match kind {
        "worldview" => novel::get_worldview(&f.db, &f.principal, &f.project, id).unwrap(),
        "timeline_event" => novel::get_timeline_resource(
            &f.db,
            &f.principal,
            &f.project,
            novel::TimelineResourceKind::Event,
            id,
        )
        .unwrap(),
        "scene" => novel::get_scene(&f.db, &f.principal, &f.project, id).unwrap(),
        _ => unreachable!(),
    }
}

#[test]
fn research_cli_covers_three_targets_freezes_results_and_preserves_object_versions() {
    let f = fixture();
    grant_note(&f);
    for (kind, id) in &f.targets {
        let before = target_value(&f, kind, id);
        let input = payload(kind, id, &f.note, &f.link);
        let request = format!("record-{kind}");
        let first = save(&f, &f.principal, input.clone(), &request).unwrap();
        assert_eq!(first["targetKind"], *kind);
        assert_eq!(first["targetId"], *id);
        assert_eq!(first["noteRevision"], f.note.revision);
        assert_eq!(first["noteTitle"], f.note.title);
        assert_eq!(first["targetAvailable"], true);
        assert_eq!(first["sourceAvailable"], true);
        assert_eq!(target_value(&f, kind, id), before);
        assert_eq!(
            save(&f, &f.principal, input.clone(), &request).unwrap(),
            first
        );
        let (rows, page) = command(
            &f,
            &f.principal,
            "list",
            vec![
                "--target-kind".into(),
                (*kind).into(),
                "--target-id".into(),
                id.clone(),
            ],
            "list",
        )
        .unwrap();
        assert_eq!(page.unwrap().total, 1);
        assert_eq!(rows[0], first);
        let (note, _) = command(
            &f,
            &f.principal,
            "note",
            vec!["--record-id".into(), first["id"].as_str().unwrap().into()],
            "note",
        )
        .unwrap();
        assert_eq!(note["content"], f.note.content);
        let mut changed = input;
        changed["source"]["appliedText"] = json!("不同结论");
        assert!(matches!(
            save(&f, &f.principal, changed, &request),
            Err(AppError::Conflict(_))
        ));
        f.db.with_read(|conn|{let actor:String=conn.query_row("SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.object_research' AND resource_id=?1",[first["id"].as_str().unwrap()],|row|row.get(0))?;assert_eq!(actor,"cli");Ok(())}).unwrap();
    }
    let (rows, page) = command(&f, &f.principal, "list", vec![], "all").unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(page.unwrap().total, 3);
    let (rows, page) = command(
        &f,
        &f.principal,
        "list",
        vec!["--target-kind".into(), "scene".into()],
        "kind",
    )
    .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(page.unwrap().total, 1);
    assert!(command(
        &f,
        &f.principal,
        "list",
        vec!["--target-id".into(), f.targets[0].1.clone()],
        "invalid-filter"
    )
    .is_err());
    f.db.with_read(|conn|{let count:u32=conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.object_research.save' AND status='committed'",[],|row|row.get(0))?;assert_eq!(count,3);Ok(())}).unwrap();
}

#[test]
fn stale_note_foreign_targets_and_foreign_links_never_append_history_or_edit_objects() {
    let f = fixture();
    grant_note(&f);
    let fresh = notes::update(
        &f.db,
        &f.note.id,
        UpdateNoteInput {
            title: f.note.title.clone(),
            content: "真实调研原文\n新版本".into(),
            expected_revision: Some(f.note.revision),
            force: false,
        },
    )
    .unwrap();
    let other = projects::workspace_project_save_impl(
        &f.db,
        None,
        "其他书".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let (_, foreign) = targets(&f.db, &Principal::local(Source::Cli), &other);
    let foreign_link = workspace_resources::save_impl(&f.db, &other, "note", &f.note.id, "", "")
        .unwrap()
        .id;
    assert!(novel::save_object_research(
        &f.db,
        &f.principal,
        &other,
        serde_json::from_value(payload("worldview", &foreign[0].1, &fresh, &foreign_link)).unwrap(),
        "ungranted-project",
        &crate::agent_access::store::NoGuard
    )
    .is_err());
    for ((kind, id), (_, foreign_id)) in f.targets.iter().zip(&foreign) {
        let before = target_value(&f, kind, id);
        assert!(matches!(
            save(
                &f,
                &f.principal,
                payload(kind, id, &f.note, &f.link),
                &format!("stale-{kind}")
            ),
            Err(AppError::Conflict(_))
        ));
        assert!(save(
            &f,
            &f.principal,
            payload(kind, foreign_id, &fresh, &f.link),
            &format!("foreign-{kind}")
        )
        .is_err());
        assert!(save(
            &f,
            &f.principal,
            payload(kind, id, &fresh, &foreign_link),
            &format!("wrong-link-{kind}")
        )
        .is_err());
        assert_eq!(target_value(&f, kind, id), before);
    }
    assert!(save(
        &f,
        &f.principal,
        payload("character", &f.targets[0].1, &fresh, &f.link),
        "invalid-kind"
    )
    .is_err());
    assert_eq!(
        novel::list_object_research(&f.db, &f.principal, &f.project, None, None, None, None)
            .unwrap()
            .1
            .total,
        0
    );
}

#[path = "cli_novel_object_research_policy_tests.rs"]
mod policy_tests;
