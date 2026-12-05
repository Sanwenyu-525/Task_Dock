use super::*;

fn preview(db: &Db, principal: &Principal, id: &str) -> Value {
    read(db, principal, "n", "delete-impact", &["--item-id", id])
        .unwrap()
        .data
}

fn confirmation(preview: &Value, cascade: bool) -> Value {
    json!({
        "id": preview["target"]["id"], "expectedRevision": preview["target"]["revision"],
        "previewHash": preview["previewHash"], "confirm": true, "cascadeChildren": cascade
    })
}

fn delete_args(project: &str, input: &Value) -> Vec<String> {
    [
        "project",
        "item",
        "delete",
        "--project-id",
        project,
        "--payload",
    ]
    .into_iter()
    .map(str::to_string)
    .chain(std::iter::once(input.to_string()))
    .collect()
}

#[test]
fn deletion_rechecks_descendants_and_replays_the_confirmed_result() {
    let (db, p) = fixture();
    let root = save(&db, &p, "n", json!({"title":"父事项"}), "root").unwrap();
    let root_id = root["id"].as_str().unwrap();
    let child = save(
        &db,
        &p,
        "n",
        json!({"title":"子事项","parent_id":root_id}),
        "child",
    )
    .unwrap();
    let child_id = child["id"].as_str().unwrap();
    let leaf = save(
        &db,
        &p,
        "n",
        json!({"title":"孙事项","parent_id":child_id}),
        "leaf",
    )
    .unwrap();
    let leaf_id = leaf["id"].as_str().unwrap();
    let first = preview(&db, &p, root_id);
    assert_eq!(first["impact"]["descendantsDeleted"], 2);
    assert!(matches!(
        run(
            &db,
            &p,
            delete_args("n", &confirmation(&first, false)),
            "no-cascade"
        ),
        Err(AppError::Validation(_))
    ));

    // Changing a descendant without changing its timestamp still invalidates the preview.
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_items SET title='修改后的孙事项' WHERE id=?1",
            [leaf_id],
        )?;
        Ok(())
    })
    .unwrap();
    let second = preview(&db, &p, root_id);
    assert_eq!(first["target"]["revision"], second["target"]["revision"]);
    assert_ne!(first["previewHash"], second["previewHash"]);
    assert!(matches!(
        run(
            &db,
            &p,
            delete_args("n", &confirmation(&first, true)),
            "stale-delete"
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(workspace_item_list_impl(&db, "n").unwrap().len(), 3);

    let accepted = confirmation(&second, true);
    let deleted = run(&db, &p, delete_args("n", &accepted), "confirmed-delete")
        .unwrap()
        .data;
    assert_eq!(deleted["revision"], 2);
    assert_eq!(deleted["impact"]["descendantsDeleted"], 2);
    assert_eq!(
        run(&db, &p, delete_args("n", &accepted), "confirmed-delete")
            .unwrap()
            .data,
        deleted
    );
    assert!(workspace_item_list_impl(&db, "n").unwrap().is_empty());
    db.with_read(|conn| {
        let ops: i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE request_id='confirmed-delete' AND project_id='n' AND resource_id=?1 AND revision=2 AND status='committed'", [root_id], |r| r.get(0))?;
        let child_revision = super::store::read_revision(conn, "development.item", child_id)?.0;
        assert_eq!((ops, child_revision), (1, 2));
        Ok(())
    }).unwrap();
    crate::mcp::auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "n").unwrap();
    assert!(run(&db, &p, delete_args("n", &accepted), "confirmed-delete").is_err());
}

#[test]
fn malformed_cross_project_cascade_is_blocked_before_disclosing_impact() {
    let (db, p) = fixture();
    let root = save(&db, &p, "n", json!({"title":"父事项"}), "root").unwrap();
    let other = save(&db, &p, "d", json!({"title":"其他项目事项"}), "foreign").unwrap();
    let root_id = root["id"].as_str().unwrap();
    let other_id = other["id"].as_str().unwrap();
    let prior = preview(&db, &p, root_id);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_items SET parent_id=?1 WHERE id=?2",
            [root_id, other_id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        read(&db, &p, "n", "delete-impact", &["--item-id", root_id]),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        run(
            &db,
            &p,
            delete_args("n", &confirmation(&prior, true)),
            "foreign-delete"
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(workspace_item_list_impl(&db, "d").unwrap().len(), 1);
    assert_eq!(workspace_item_list_impl(&db, "n").unwrap().len(), 1);
}

#[test]
fn game_association_changes_invalidate_the_preview_and_preserve_the_game_object() {
    let (db, p) = fixture();
    let item = save(&db, &p, "g", json!({"title":"游戏事项"}), "game-item").unwrap();
    let id = item["id"].as_str().unwrap();
    let impact = || {
        read(&db, &p, "g", "delete-impact", &["--item-id", id])
            .unwrap()
            .data
    };
    let old = impact();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO game_content_objects (id,project_id,object_type,name,created_at,updated_at)
             VALUES ('obj','g','system','游戏系统','t','t')", [],
        )?;
        conn.execute(
            "INSERT INTO game_content_item_links (id,project_id,object_id,item_id,created_at,updated_at)
             VALUES ('link','g','obj',?1,'t','t')", [id],
        )?;
        Ok(())
    }).unwrap();
    assert_eq!(old["impact"]["gameLinksDeleted"], 0);
    let linked = impact();
    assert_eq!(linked["impact"]["gameLinksDeleted"], 1);
    assert_eq!(linked["target"]["revision"], old["target"]["revision"]);
    assert!(matches!(
        run(
            &db,
            &p,
            delete_args("g", &confirmation(&old, false)),
            "game-stale"
        ),
        Err(AppError::Conflict(_))
    ));

    let deleted = run(
        &db,
        &p,
        delete_args("g", &confirmation(&linked, false)),
        "game-delete",
    )
    .unwrap()
    .data;
    assert_eq!(deleted["impact"]["gameLinksDeleted"], 1);
    db.with_read(|conn| {
        let objects: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_content_objects WHERE id='obj'",
            [],
            |r| r.get(0),
        )?;
        let links: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_content_item_links WHERE id='link'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!((objects, links), (1, 0));
        Ok(())
    })
    .unwrap();
}

#[test]
fn failing_to_store_delete_response_rolls_back_rows_versions_and_audit() {
    struct RejectResponse;
    impl store::WriteGuard for RejectResponse {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Conflict("response test".into()))
        }
    }

    let (db, p) = fixture();
    let root = save(&db, &p, "n", json!({"title":"原事项"}), "root").unwrap();
    let id = root["id"].as_str().unwrap();
    let input = serde_json::from_value(confirmation(&preview(&db, &p, id), false)).unwrap();
    assert!(service::workspace_items::delete_with_request(
        &db,
        &p,
        "n",
        &input,
        "bad-response",
        &RejectResponse
    )
    .is_err());
    assert_eq!(preview(&db, &p, id)["target"]["revision"], 1);
    db.with_read(|conn| {
        let commits: i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE request_id='bad-response' AND status='committed'", [], |r| r.get(0))?;
        assert_eq!(commits, 0);
        Ok(())
    }).unwrap();
}
