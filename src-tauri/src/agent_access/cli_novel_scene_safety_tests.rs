//! 场景并发、权限、输入上限及章节级联版本。
use super::scene_tests::{chapter, create, get, input, revision};
use super::*;
use crate::{agent_access::domains::novel, commands::project_workspace};
#[test]
fn scene_concurrent_same_version_has_one_winner_and_project_operation_pointer() {
    let (db, p) = fixture("scene-race");
    let ch = chapter(&db, &p, "章");
    let s = create(&db, &p, &ch, "场景");
    let id = s["id"].as_str().unwrap();
    let results = std::thread::scope(|scope| {
        (0..2)
            .map(|i| {
                scope.spawn({
                    let db = &db;
                    let p = &p;
                    let ch = &ch;
                    move || {
                        let mut v = input(ch, &format!("写入{i}"), 1);
                        v["id"] = json!(id);
                        save(db, p, "scene", v, &format!("scene-race-{i}"))
                    }
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(revision(&db), 2);
    db.with_read(|conn| {
        let mut stmt=conn.prepare("SELECT resource_kind,resource_id,project_id,status,revision FROM agent_operations WHERE request_id LIKE 'scene-race-%'")?;
        let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<i64>>(4)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(rows.len(),2);for (kind,id,project,status,revision) in rows {assert_eq!((kind.as_str(),id.as_str(),project.as_str()),("novel.scene","cli-novel","cli-novel"));if status=="committed" {assert_eq!(revision,Some(2));}}Ok(())
    }).unwrap();
}
#[test]
fn scene_strict_fields_unicode_limits_and_archive_revoked_replay() {
    let (db, p) = fixture("scene-policy");
    let ch = chapter(&db, &p, "章");
    for (i, field) in ["id", "povCharacterId", "locationId"]
        .into_iter()
        .enumerate()
    {
        let mut v = input(&ch, "空引用", 0);
        if field == "id" {
            v["id"] = json!(" ");
        } else {
            v["draft"][field] = json!(" ");
        }
        assert!(save(&db, &p, "scene", v, &format!("scene-blank-{i}")).is_err());
    }
    let mut v = input(&ch, "额外字段", 0);
    v["draft"]["unknown"] = json!(true);
    assert!(save(&db, &p, "scene", v, "scene-unknown").is_err());
    assert!(save(
        &db,
        &p,
        "scene",
        input(&ch, &"🙂".repeat(161), 0),
        "scene-too-long"
    )
    .is_err());
    assert_eq!(revision(&db), 0);
    let mut v = input(&ch, &"🙂".repeat(160), 0);
    v["draft"]["summary"] = json!("🙂".repeat(4000));
    let first = save(&db, &p, "scene", v.clone(), "scene-policy-create")
        .unwrap()
        .data;
    let id = first["id"].as_str().unwrap();
    db.with_transaction(|conn|{conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('scene-private','私有','novel','active','t','t')",[])?;conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",[])?;Ok(())}).unwrap();
    assert!(novel::get_scene(&db, &p, "scene-private", id).is_err());
    assert_eq!(get(&db, &p, id), first);
    assert!(save(
        &db,
        &p,
        "scene",
        input(&ch, "归档禁写", 1),
        "scene-archived"
    )
    .is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    mcp_auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(save(&db, &p, "scene", v, "scene-policy-create").is_err());
    assert!(novel::get_scene(&db, &p, "cli-novel", id).is_err());
    assert_eq!(revision(&db), 1);
}
#[test]
fn scene_chapter_cascade_advances_once_and_empty_chapter_does_not_touch_scene_version() {
    let (db, p) = fixture("scene-ch-cascade");
    let a = chapter(&db, &p, "有场景");
    let b = chapter(&db, &p, "空章");
    create(&db, &p, &a, "甲");
    create(&db, &p, &a, "乙");
    project_workspace::novel_chapter_delete_impl(&db, &b).unwrap();
    assert_eq!(revision(&db), 2);
    project_workspace::novel_chapter_delete_impl(&db, &a).unwrap();
    assert_eq!(revision(&db), 3);
}
