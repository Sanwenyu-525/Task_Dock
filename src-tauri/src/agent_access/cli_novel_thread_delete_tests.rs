//! 故事线删除需完整预览；失败可回滚，重放不再次删除或改写引用目标。
use super::thread_tests::{command, get, links_input, setup, Fail};
use super::*;
use crate::agent_access::domains::novel;

fn payload(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],
        "previewHash":preview["previewHash"],"confirm":true})
}
#[test]
fn thread_delete_hashes_full_links_and_history_then_preserves_referenced_targets() {
    let (db, p, id, chapter) = setup("thread-delete");
    command(
        &db,
        &p,
        "links-set",
        links_input(&id, 1, &chapter),
        "delete-linked",
    )
    .unwrap();
    let first = novel::preview_thread_deletion(&db, &p, "cli-novel", &id).unwrap();
    assert_eq!(first["impact"]["links"], 1);
    let mut unconfirmed = payload(&first);
    unconfirmed["confirm"] = json!(false);
    assert!(matches!(
        command(&db, &p, "delete", unconfirmed, "delete-unconfirmed"),
        Err(AppError::Validation(_))
    ));
    for sql in [
        "UPDATE novel_story_thread_links SET note='改备注' WHERE thread_id=?1",
        "UPDATE novel_story_thread_status_history SET reason='改原因' WHERE thread_id=?1",
    ] {
        let before = novel::preview_thread_deletion(&db, &p, "cli-novel", &id).unwrap();
        db.with_transaction(|conn| {
            conn.execute(sql, [&id])?;
            Ok(())
        })
        .unwrap();
        assert!(matches!(
            command(&db, &p, "delete", payload(&before), "delete-stale"),
            Err(AppError::Conflict(_))
        ));
        let after = novel::preview_thread_deletion(&db, &p, "cli-novel", &id).unwrap();
        assert_eq!(before["target"]["revision"], after["target"]["revision"]);
        assert_ne!(before["previewHash"], after["previewHash"]);
    }
    let before = get(&db, &p, &id);
    let preview = novel::preview_thread_deletion(&db, &p, "cli-novel", &id).unwrap();
    let input = payload(&preview);
    assert!(novel::delete_thread(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input.clone()).unwrap(),
        "delete-rollback",
        &Fail
    )
    .is_err());
    assert_eq!(get(&db, &p, &id), before);
    let deleted = command(&db, &p, "delete", input.clone(), "delete-rollback").unwrap();
    assert_eq!(deleted["revision"], 3);
    assert_eq!(
        command(&db, &p, "delete", input, "delete-rollback").unwrap(),
        deleted
    );
    assert!(novel::get_thread(&db, &p, "cli-novel", &id).is_err());
    db.with_read(|conn| {
        for table in [
            "novel_story_thread_links",
            "novel_story_thread_status_history",
        ] {
            let count: i64 = conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE thread_id=?1"),
                [&id],
                |r| r.get(0),
            )?;
            assert_eq!(count, 0);
        }
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_chapters WHERE id=?1",
            [&chapter],
            |r| r.get(0),
        )?;
        assert_eq!(count, 1);
        Ok(())
    })
    .unwrap();
}
