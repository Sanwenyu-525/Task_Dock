use super::*;
use serde_json::{json, Value};

fn fixture() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_conn(|conn| {
        for (id, kind, status) in [
            ("comic-a", "ai_comic", "active"),
            ("comic-b", "ai_comic", "active"),
            ("ordinary", "novel", "active"),
        ] {
            conn.execute(
                "INSERT INTO workspace_projects
                 (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES (?1, ?1, ?2, ?3, '', NULL, '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                params![id, kind, status],
            )?;
        }
        conn.execute(
            "INSERT INTO comic_media_versions (id, project_id, file_path, created_at, updated_at)
             VALUES ('foreign-asset', 'comic-b', 'not opened', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    db
}

fn graph_payload() -> Value {
    json!({
        "title": "分镜工作流",
        "nodes": [
            { "id": "a", "kind": "storyboard", "label": "分镜", "notes": "一\n二",
              "x": 7.25, "y": -12.0, "assetIds": ["deleted-media"] },
            { "id": "b", "kind": "review", "label": "核对", "notes": "",
              "x": 10.0, "y": 33.0, "assetIds": [] }
        ],
        "edges": [{ "id": "ab", "from": "a", "to": "b" }]
    })
}

fn save(db: &Db, project_id: &str, payload: Value) -> AppResult<ComicWorkflowSaved> {
    comic_workflow_save_impl(db, project_id, serde_json::from_value(payload).unwrap())
}

#[test]
fn persists_only_in_own_project_and_guards_revisions_and_archive() {
    let db = fixture();
    let inserted = save(&db, "comic-a", graph_payload()).unwrap().workflow;
    let id = inserted.id.clone();
    assert_eq!(inserted.revision, 1);
    let dto = serde_json::to_value(comic_workflow_list_impl(&db, "comic-a").unwrap()).unwrap();
    assert_eq!(dto["workflows"][0]["projectId"], "comic-a");
    assert_eq!(dto["workflows"][0]["nodes"], graph_payload()["nodes"]);
    assert_eq!(dto["workflows"][0]["edges"], graph_payload()["edges"]);
    assert!(comic_workflow_list_impl(&db, "comic-b")
        .unwrap()
        .workflows
        .is_empty());

    let mut edit = graph_payload();
    edit["id"] = json!(id);
    edit["title"] = json!("已更新");
    assert!(matches!(
        save(&db, "comic-a", edit.clone()),
        Err(AppError::Conflict(_))
    ));
    edit["expectedRevision"] = json!(1);
    assert!(matches!(
        save(&db, "comic-b", edit.clone()),
        Err(AppError::NotFound(_))
    ));
    let updated = save(&db, "comic-a", edit.clone()).unwrap().workflow;
    assert_eq!(updated.revision, 2);
    assert!(matches!(
        save(&db, "comic-a", edit),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        comic_workflow_list_impl(&db, "comic-a").unwrap().workflows[0].title,
        "已更新"
    );

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived' WHERE id = 'comic-a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        comic_workflow_list_impl(&db, "comic-a")
            .unwrap()
            .workflows
            .len(),
        1
    );
    assert!(matches!(
        save(&db, "comic-a", graph_payload()),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        comic_workflow_list_impl(&db, "ordinary"),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        save(&db, "ordinary", graph_payload()),
        Err(AppError::Validation(_))
    ));
}

#[test]
fn rejects_invalid_edges_and_known_foreign_assets_without_writing() {
    let db = fixture();
    for extra in [
        json!({"id":"aa", "from":"a","to":"a"}),
        json!({"id":"ba", "from":"b","to":"a"}),
        json!({"id":"duplicate", "from":"a","to":"b"}),
        json!({"id":"ab", "from":"b","to":"a"}),
        json!({"id":"unknown", "from":"a","to":"missing"}),
    ] {
        let mut payload = graph_payload();
        payload["edges"].as_array_mut().unwrap().push(extra);
        assert!(matches!(
            save(&db, "comic-a", payload),
            Err(AppError::Validation(_))
        ));
    }
    let mut payload = graph_payload();
    payload["nodes"][0]["assetIds"] = json!(["foreign-asset"]);
    assert!(matches!(
        save(&db, "comic-a", payload),
        Err(AppError::Validation(_))
    ));
    let mut payload = graph_payload();
    payload["nodes"][0]["x"] = json!(MAX_COORD + 1.0);
    assert!(matches!(
        save(&db, "comic-a", payload),
        Err(AppError::Validation(_))
    ));
    assert!(comic_workflow_list_impl(&db, "comic-a")
        .unwrap()
        .workflows
        .is_empty());
}
