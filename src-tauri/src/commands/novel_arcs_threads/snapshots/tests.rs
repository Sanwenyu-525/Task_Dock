use super::*;
use serde_json::{json, Value};

fn fixture() -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        for project in ["own", "foreign"] {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                 VALUES(?1,?1,'novel','active','t','t')",
                [project],
            )?;
        }
        for (id, project) in [
            ("chapter-a", "own"),
            ("chapter-b", "own"),
            ("private", "foreign"),
        ] {
            conn.execute(
                "INSERT INTO novel_chapters(id,project_id,title,created_at,updated_at)
                 VALUES(?1,?2,?1,'t','t')",
                params![id, project],
            )?;
        }
        for (id, project, chapter) in [
            ("scene-a", "own", "chapter-a"),
            ("scene-b", "own", "chapter-b"),
            ("private-scene", "foreign", "private"),
        ] {
            conn.execute(
                "INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at)
                 VALUES(?1,?2,?3,?1,'t','t')", params![id, project, chapter],
            )?;
        }
        conn.execute(
            "INSERT INTO novel_story_threads(id,project_id,thread_kind,title,created_at,updated_at)
            VALUES('thread','own','foreshadow','伏笔甲','t','t')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_characters(id,project_id,name,created_at,updated_at)
            VALUES('character','own','人物甲','t','t')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    db
}

fn link(db: &Db, id: &str, role: &str, target_type: &str, target: &str) {
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_story_thread_links(id,project_id,thread_id,role,target_type,target_id,created_at)
             VALUES(?1,'own','thread',?2,?3,?4,'t')", params![id, role, target_type, target],
        )?;
        Ok(())
    }).unwrap();
}

fn locations(db: &Db, chapter: Option<&str>, link: Option<&str>) -> Value {
    story_thread_scoped_read_impl(db, "own", None, chapter, link).unwrap()
}

#[test]
fn chapter_projection_returns_all_valid_position_roles_in_stable_order_without_reading_bodies() {
    let db = fixture();
    link(&db, "evidence", "evidence", "scene", "scene-a");
    link(&db, "actual", "actual_payoff", "chapter", "chapter-a");
    link(&db, "expected", "expected_payoff", "scene", "scene-a");
    link(&db, "setup", "setup", "chapter", "chapter-a");
    // related 只允许人物、剧情线和事件，不伪造该角色的章节位置。
    link(&db, "related", "related", "character", "character");
    link(&db, "other-chapter", "evidence", "chapter", "chapter-b");
    db.with_transaction(|conn| {
        // 若退回整本聚合/正文读取，BLOB 将让 String 解码失败。
        conn.execute("UPDATE novel_story_threads SET description=x'80'", [])?;
        conn.execute("UPDATE novel_chapters SET content=x'80'", [])?;
        conn.execute("UPDATE novel_scene_plans SET summary=x'80'", [])?;
        conn.execute(
            "INSERT INTO novel_story_thread_status_history
            (id,project_id,thread_id,to_status,reason,changed_at)
            VALUES('history','own','thread','planted',x'80','t')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let first = locations(&db, Some("chapter-a"), None);
    assert_eq!(first, locations(&db, Some("chapter-a"), None));
    assert_eq!(first.as_object().unwrap().len(), 1);
    let rows = first["locations"].as_array().unwrap();
    assert_eq!(
        rows.iter()
            .map(|row| row["linkId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["setup", "expected", "actual", "evidence"]
    );
    assert!(rows.iter().all(|row| row.as_object().unwrap().len() == 10));
    assert!(rows.iter().all(|row| row["chapterId"] == "chapter-a"));
    assert_eq!(rows[1]["targetName"], "scene-a");
    assert_eq!(rows[0]["threadTitle"], "伏笔甲");
    assert_eq!(
        locations(&db, Some("chapter-b"), None)["locations"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn invalid_and_foreign_targets_never_leak_into_chapter_or_link_projection() {
    let db = fixture();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_story_threads(id,project_id,thread_kind,title,created_at,updated_at)
            VALUES('foreign-thread','foreign','foreshadow','私有伏笔','t','t')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_story_thread_links
            (id,project_id,thread_id,role,target_type,target_id,created_at)
            VALUES('foreign-owner','foreign','foreign-thread','setup','chapter','chapter-a','t')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    for (id, target_type, target) in [
        ("missing", "chapter", "deleted"),
        ("missing-scene", "scene", "deleted-scene"),
        ("foreign", "chapter", "private"),
        ("foreign-scene", "scene", "private-scene"),
    ] {
        link(&db, id, "setup", target_type, target);
        assert_eq!(locations(&db, None, Some(id)), json!({"locations":[]}));
    }
    assert_eq!(
        locations(&db, Some("chapter-a"), None),
        json!({"locations":[]})
    );
    assert_eq!(
        locations(&db, None, Some("foreign-owner")),
        json!({"locations":[]})
    );
    assert!(story_thread_scoped_read_impl(&db, "own", None, Some("private"), None).is_err());
    assert!(story_thread_scoped_read_impl(&db, "own", None, Some("deleted"), None).is_err());
}

#[test]
fn link_projection_resolves_current_scene_parent_and_disappears_after_target_deletion() {
    let db = fixture();
    link(&db, "scene-link", "expected_payoff", "scene", "scene-a");
    assert_eq!(
        locations(&db, None, Some("scene-link"))["locations"][0]["chapterId"],
        "chapter-a"
    );
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_scene_plans SET chapter_id='chapter-b' WHERE id='scene-a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        locations(&db, Some("chapter-a"), None),
        json!({"locations":[]})
    );
    assert_eq!(
        locations(&db, None, Some("scene-link"))["locations"][0]["chapterId"],
        "chapter-b"
    );
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM novel_scene_plans WHERE id='scene-a'", [])?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        locations(&db, None, Some("scene-link")),
        json!({"locations":[]})
    );
}

#[test]
fn archived_project_is_readable_and_scope_modes_are_mutually_exclusive() {
    let db = fixture();
    link(&db, "setup", "setup", "chapter", "chapter-a");
    let full = story_thread_read_impl(&db, "own", None).unwrap();
    assert!(full["threads"].is_array());
    assert!(story_thread_read_impl(&db, "own", Some("thread")).unwrap()["previewHash"].is_string());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='own'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        locations(&db, Some("chapter-a"), None)["locations"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    for (delete, chapter, link) in [
        (Some("thread"), Some("chapter-a"), None),
        (Some("thread"), None, Some("setup")),
        (None, Some("chapter-a"), Some("setup")),
    ] {
        assert!(matches!(
            story_thread_scoped_read_impl(&db, "own", delete, chapter, link),
            Err(AppError::Validation(_))
        ));
    }
}

#[test]
fn chapter_merge_relocates_positions_and_keeps_frozen_source_out_of_current_projection() {
    use crate::commands::project_workspace::chapter_merge::{
        novel_chapter_merge_apply_impl, novel_chapter_merge_preview_impl, NovelChapterMergeInput,
    };
    let db = fixture();
    link(&db, "direct", "setup", "chapter", "chapter-a");
    link(&db, "scene", "expected_payoff", "scene", "scene-a");
    let input = NovelChapterMergeInput {
        target_chapter_id: "chapter-b".into(),
        source_chapter_id: "chapter-a".into(),
    };
    let preview = novel_chapter_merge_preview_impl(&db, "own", input.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db, "own", input, &preview.preview_hash).unwrap();
    assert!(story_thread_scoped_read_impl(&db, "own", None, Some("chapter-a"), None).is_err());
    let result = locations(&db, Some("chapter-b"), None);
    assert_eq!(result["locations"].as_array().unwrap().len(), 2);
    assert!(result["locations"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["chapterId"] == "chapter-b"));
    // 模拟历史留下的旧弱关联：冻结来源仍可按原读取 API 查看，但不作为现行位置。
    link(&db, "stale-source", "evidence", "chapter", "chapter-a");
    assert_eq!(
        locations(&db, None, Some("stale-source")),
        json!({"locations":[]})
    );
    assert!(story_thread_read_impl(&db, "own", None).unwrap()["links"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == "stale-source"));
}
