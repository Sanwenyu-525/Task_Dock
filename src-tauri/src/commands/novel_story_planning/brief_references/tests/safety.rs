use super::*;

#[test]
fn validation_rejects_unknown_duplicate_and_invalid_versions_without_writing() {
    let (db, project, node) = fixture();
    let before = outline_version(&db, &project);
    for fields in [
        vec!["updatedAt"],
        vec!["theme", "theme"],
        vec!["pov_strategy"],
        vec![" theme"],
    ] {
        assert!(outline_brief_refs_save_impl(
            &db,
            &project,
            &node,
            fields.into_iter().map(str::to_string).collect(),
            1,
            0,
        )
        .is_err());
    }
    for (brief_version, refs_version) in [(-1, 0), (0, 0), (1, -1)] {
        assert!(outline_brief_refs_save_impl(
            &db,
            &project,
            &node,
            vec!["theme".into()],
            brief_version,
            refs_version,
        )
        .is_err());
    }
    assert_eq!(refs(&db, &project, &node).refs_version, 0);
    assert_eq!(outline_version(&db, &project), before);
}

#[test]
fn archive_and_project_ownership_are_enforced_for_nodes_and_chapters() {
    let (db, own, node) = fixture();
    save(&db, &own, &node, &["theme"], 0);
    let foreign = project(&db, "novel");
    let wrong_kind = project(&db, "game");
    let foreign_chapter = manuscript::novel_chapter_save_impl(
        &db,
        None,
        foreign.clone(),
        None,
        "异项目章节".into(),
        None,
    )
    .unwrap()
    .id;
    assert!(outline_brief_refs_list_impl(&db, &foreign, Some(&node), None).is_err());
    assert!(outline_brief_refs_list_impl(&db, &wrong_kind, None, None).is_err());
    assert!(outline_brief_refs_list_impl(&db, &own, None, Some(&foreign_chapter)).is_err());
    assert!(outline_brief_refs_save_impl(&db, &foreign, &node, vec![], 1, 1).is_err());
    manuscript::workspace_project_set_status_impl(&db, &own, "archived".into()).unwrap();
    assert_eq!(refs(&db, &own, &node).refs_version, 1);
    assert!(outline_brief_refs_save_impl(&db, &own, &node, vec![], 1, 1).is_err());
}

#[test]
fn late_field_insert_failure_rolls_back_relationship_version_fields_and_outline_version() {
    let (db, project, node) = fixture();
    save(&db, &project, &node, &["premise"], 0);
    let before = outline_version(&db, &project);
    db.with_transaction(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_theme_reference BEFORE INSERT
            ON novel_outline_brief_refs WHEN NEW.field='theme'
            BEGIN SELECT RAISE(ABORT,'reference rejected'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(outline_brief_refs_save_impl(
        &db,
        &project,
        &node,
        vec!["audience".into(), "theme".into()],
        1,
        1,
    )
    .is_err());
    let unchanged = refs(&db, &project, &node);
    assert_eq!(unchanged.refs_version, 1);
    assert_eq!(unchanged.fields.len(), 1);
    assert_eq!(unchanged.fields[0].field, "premise");
    assert_eq!(outline_version(&db, &project), before);
}

#[test]
fn node_subtree_and_project_deletes_cascade_both_reference_tables() {
    let (db, project, parent) = fixture();
    let child = node(&db, &project, Some(parent.clone()), None);
    save(&db, &project, &parent, &["theme"], 0);
    save(&db, &project, &child, &["premise"], 0);
    outline_node_delete_impl(&db, &project, &parent, true).unwrap();
    assert!(outline_brief_refs_list_impl(&db, &project, Some(&child), None).is_err());
    assert!(
        outline_brief_refs_save_impl(&db, &project, &child, vec!["theme".into()], 1, 1).is_err()
    );
    db.with_read(|conn| {
        for table in [
            "novel_outline_brief_refs",
            "novel_outline_brief_ref_versions",
        ] {
            let count: i64 =
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            assert_eq!(count, 0);
        }
        Ok(())
    })
    .unwrap();
    let remaining = node(&db, &project, None, None);
    save(&db, &project, &remaining, &["theme"], 0);
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&project])?;
        for table in [
            "novel_outline_brief_refs",
            "novel_outline_brief_ref_versions",
        ] {
            let count: i64 =
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            assert_eq!(count, 0);
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn field_rows_enforce_white_list_uniqueness_and_composite_project_ownership() {
    let (db, own, node) = fixture();
    save(&db, &own, &node, &["theme"], 0);
    let foreign = project(&db, "novel");
    story_brief_save_impl(&db, &foreign, brief()).unwrap();
    db.with_transaction(|conn| {
        for (project, key) in [(&own, "unknown"), (&own, "theme"), (&foreign, "premise")] {
            assert!(conn
                .execute(
                    "INSERT INTO novel_outline_brief_refs
                (node_id,project_id,field,captured_value,captured_brief_revision)
                VALUES (?1,?2,?3,'\"原值\"',1)",
                    params![node, project, key]
                )
                .is_err());
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn array_and_null_values_are_compared_as_real_values_and_can_be_explicitly_reconfirmed() {
    let (db, project, node) = fixture();
    save(&db, &project, &node, &["genre", "plannedDeadline"], 0);
    let mut changed = brief();
    changed.genre.reverse();
    changed.planned_deadline = Some("2027-01-01".into());
    story_brief_save_checked_impl(&db, &project, changed.clone(), Some(1)).unwrap();
    assert!(refs(&db, &project, &node)
        .fields
        .iter()
        .all(|field| field.stale));
    changed.genre.clear();
    changed.planned_deadline = None;
    story_brief_save_checked_impl(&db, &project, changed, Some(2)).unwrap();
    assert!(!field(&refs(&db, &project, &node), "plannedDeadline").stale);
    let result = save(&db, &project, &node, &["genre", "plannedDeadline"], 1);
    assert_eq!(field(&result, "genre").captured_value, json!([]));
    assert_eq!(
        field(&result, "plannedDeadline").captured_value,
        Value::Null
    );
    assert!(result.fields.iter().all(|field| !field.stale));
}
