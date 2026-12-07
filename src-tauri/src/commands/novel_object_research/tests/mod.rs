use super::*;
use crate::commands::{novel_timeline_scene as timeline, novel_workspace as entities};
use crate::commands::{project_workspace as chapters, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput, UpdateNoteInput};
use serde_json::{json, Value};

mod backup;
mod deletion;
mod lifecycle;
mod save;

const TARGET: &str = "same-stable-id";
const KINDS: [&str; 3] = ["worldview", "timeline_event", "scene"];
const STAMP: &str = "2026-12-07T01:00:00Z";

fn project(db: &Db) -> String {
    chapters::workspace_project_save_impl(
        db,
        None,
        "对象资料测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn fixture() -> (Db, String, String, Note, String) {
    let db = Db::open_in_memory().unwrap();
    let project = project(&db);
    let chapter =
        chapters::novel_chapter_save_impl(&db, None, project.clone(), None, "章".into(), None)
            .unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_worldview_entries(id,project_id,kind,name,created_at,updated_at)
             VALUES (?1,?2,'location','地点原名',?3,?3)",
            params![TARGET, project, STAMP],
        )?;
        conn.execute(
            "INSERT INTO novel_timeline_events(id,project_id,title,created_at,updated_at)
             VALUES (?1,?2,'事件原题',?3,?3)",
            params![TARGET, project, STAMP],
        )?;
        conn.execute(
            "INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at)
             VALUES (?1,?2,?3,'场景原题',?4,?4)",
            params![TARGET, project, chapter.id, STAMP],
        )?;
        Ok(())
    })
    .unwrap();
    let note = notes::create(
        &db,
        CreateNoteInput {
            title: Some("资料原题".into()),
            content: Some("第一段\r\n第二段\r第三段".into()),
            category_id: None,
        },
    )
    .unwrap();
    let link = workspace_resources::save_impl(&db, &project, "note", &note.id, "", "").unwrap();
    (db, project, chapter.id, note, link.id)
}

fn source(note: &Note, link: &str) -> ObjectResearchSourceDraft {
    ObjectResearchSourceDraft {
        link_id: link.into(),
        note_id: note.id.clone(),
        note_revision: note.revision,
        source_excerpts: vec!["第一段\n第二段".into(), "第三段".into()],
        applied_text: "私密作者说明\r\n只保留在调研记录".into(),
    }
}

fn record(db: &Db, project: &str, kind: &str, note: &Note, link: &str) -> ObjectResearchRecord {
    save_object_research_impl(db, project, kind, TARGET, source(note, link)).unwrap()
}

fn history(
    db: &Db,
    project: &str,
    kind: Option<&str>,
    id: Option<&str>,
) -> Vec<ObjectResearchRecord> {
    object_research_list_impl(db, project, kind, id, 200, 0)
        .unwrap()
        .items
}

fn preview(conn: &Connection, project: &str, kind: &str) -> AppResult<Value> {
    match kind {
        "worldview" => entities::entity_delete_impact_in_conn(
            conn,
            project,
            entities::NovelEntityKind::Worldview,
            TARGET,
        ),
        "timeline_event" => timeline::timeline_delete_impact_in_conn(
            conn,
            project,
            timeline::TimelineResourceKind::Event,
            TARGET,
        ),
        "scene" => timeline::scene_delete_impact_in_conn(conn, project, TARGET),
        _ => unreachable!(),
    }
}

fn delete(db: &Db, project: &str, kind: &str, hash: Option<&str>) -> AppResult<()> {
    let actor = Principal::local(Source::Ui);
    db.with_transaction(|conn| match kind {
        "worldview" => {
            let row = entities::novel_worldview_get_in_project(conn, project, TARGET)?;
            entities::entity_delete_in_conn(
                conn,
                project,
                entities::NovelEntityKind::Worldview,
                TARGET,
                Some(row.revision),
                hash,
                &actor,
            )
            .map(|_| ())
        }
        "timeline_event" => timeline::timeline_delete_in_conn(
            conn,
            project,
            timeline::TimelineResourceKind::Event,
            TARGET,
            Some(timeline::timeline_revision_in_conn(conn, project)?),
            hash,
            &actor,
        ),
        "scene" => timeline::scene_delete_checked_in_conn(
            conn,
            project,
            TARGET,
            Some(timeline::scene_revision_in_conn(conn, project)?),
            hash,
            &actor,
        ),
        _ => unreachable!(),
    })
}
