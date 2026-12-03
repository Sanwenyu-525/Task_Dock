//! 小说测试分片 06/06。

/// 删人物清空本项目事件/场景关联；同事件/场景下其他人物关联保留；
/// 跨项目同 entity_id 字面值的行不受影响；主行消失、其他人物保留。
use super::*;

#[test]
fn character_delete_clears_event_and_scene_links_with_project_isolation() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");

    let hero = save_character(&db, &a.id, "林雷", &[]);
    let ally = save_character(&db, &a.id, "同伴", &[]);
    let b_hero = save_character(&db, &b.id, "外项目人物", &[]);

    let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let chapter = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let event_a = insert_test_event(&db, &a.id, "城门开战");
    let scene_a = insert_test_scene(&db, &a.id, &chapter.id, "北门");
    let event_b = insert_test_event(&db, &b.id, "B 事件");

    // A 项目：hero 与 ally 挂到同一事件/场景。
    insert_test_event_link(&db, &a.id, &event_a, "character", &hero.id);
    insert_test_event_link(&db, &a.id, &event_a, "character", &ally.id);
    insert_test_scene_link(&db, &a.id, &scene_a, "character", &hero.id);
    insert_test_scene_link(&db, &a.id, &scene_a, "character", &ally.id);
    // 跨项目：B 项目用同一 entity_id 字面值构造一行。
    insert_test_event_link(&db, &b.id, &event_b, "character", &hero.id);

    novel_character_delete_impl(&db, &hero.id).unwrap();

    // 主行消失；其他人物与外项目人物保留。
    assert!(novel_character_get_impl(&db, &hero.id).is_err());
    assert!(novel_character_get_impl(&db, &ally.id).is_ok());
    assert!(novel_character_get_impl(&db, &b_hero.id).is_ok());

    // hero 在 A 项目的事件/场景关联清空；ally 关联仍在。
    assert_eq!(count_event_links(&db, &a.id, "character", &hero.id), 0);
    assert_eq!(count_scene_links(&db, &a.id, "character", &hero.id), 0);
    assert_eq!(count_event_links(&db, &a.id, "character", &ally.id), 1);
    assert_eq!(count_scene_links(&db, &a.id, "character", &ally.id), 1);

    // 跨项目隔离：B 项目同 entity_id 字面值的行仍在。
    assert_eq!(count_event_links(&db, &b.id, "character", &hero.id), 1);
    assert_eq!(count_scene_links(&db, &b.id, "character", &hero.id), 0);
}

/// 删世界观条目清空本项目事件关联；其他条目关联保留；跨项目同 id 字面值不受影响。
#[test]
fn worldview_delete_clears_event_links_with_project_isolation() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");

    let gate = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "location".into(),
        "青云宗".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    let faction = novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "faction".into(),
        "门派".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    let b_gate = novel_worldview_save_impl(
        &db,
        None,
        b.id.clone(),
        "location".into(),
        "B 地点".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();

    let event_a = insert_test_event(&db, &a.id, "事件 A");
    let event_b = insert_test_event(&db, &b.id, "事件 B");
    insert_test_event_link(&db, &a.id, &event_a, "worldview", &gate.id);
    insert_test_event_link(&db, &a.id, &event_a, "worldview", &faction.id);
    // 跨项目：B 项目用同一 entity_id 字面值构造一行。
    insert_test_event_link(&db, &b.id, &event_b, "worldview", &gate.id);

    novel_worldview_delete_impl(&db, &gate.id).unwrap();

    // 主行消失；其他条目与外项目条目保留。
    assert!(novel_worldview_get_impl(&db, &gate.id).is_err());
    assert!(novel_worldview_get_impl(&db, &faction.id).is_ok());
    assert!(novel_worldview_get_impl(&db, &b_gate.id).is_ok());

    // gate 在 A 项目的事件关联清空；faction 关联仍在；B 项目行仍在。
    assert_eq!(count_event_links(&db, &a.id, "worldview", &gate.id), 0);
    assert_eq!(count_event_links(&db, &a.id, "worldview", &faction.id), 1);
    assert_eq!(count_event_links(&db, &b.id, "worldview", &gate.id), 1);
}

/// 主行删除失败时，事务整体回滚：已执行的关联清理不残留，人物与关联都仍在。
#[test]
fn character_delete_failure_rolls_back_link_cleanup() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let hero = save_character(&db, &a.id, "林雷", &[]);

    let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let chapter = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let event_a = insert_test_event(&db, &a.id, "城门开战");
    let scene_a = insert_test_scene(&db, &a.id, &chapter.id, "北门");
    insert_test_event_link(&db, &a.id, &event_a, "character", &hero.id);
    insert_test_scene_link(&db, &a.id, &scene_a, "character", &hero.id);

    // 临时 trigger：主行删除时强制报错，模拟删除失败。
    db.with_conn(|conn| {
        conn.execute(
            "CREATE TRIGGER rollback_boom BEFORE DELETE ON novel_characters
                 BEGIN SELECT RAISE(ABORT, 'boom'); END",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let result = novel_character_delete_impl(&db, &hero.id);
    assert!(result.is_err());

    // 回滚后：人物主行、事件/场景关联全部仍然存在。
    assert!(novel_character_get_impl(&db, &hero.id).is_ok());
    assert_eq!(count_event_links(&db, &a.id, "character", &hero.id), 1);
    assert_eq!(count_scene_links(&db, &a.id, "character", &hero.id), 1);

    // 清理临时 trigger。
    db.with_conn(|conn| {
        conn.execute("DROP TRIGGER rollback_boom", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

/// StoryThread 弱引用：删人物后链接行保留（target_id 不变），快照把该 link 标为 invalid。
#[test]
fn character_delete_keeps_story_thread_link_as_weak_reference_marked_invalid() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let hero = save_character(&db, &a.id, "林雷", &[]);

    let thread = story_thread_save_impl(
        &db,
        &a.id,
        None,
        NovelStoryThreadDraft {
            thread_kind: "foreshadow".into(),
            title: "断箭伏笔".into(),
            description: String::new(),
            status: "planned".into(),
            importance: 4,
            expected_payoff: String::new(),
            actual_payoff: String::new(),
            status_reason: String::new(),
        },
    )
    .unwrap();

    story_thread_links_set_impl(
        &db,
        &a.id,
        &thread.id,
        vec![NovelStoryThreadLinkDraft {
            role: "related".into(),
            target_type: "character".into(),
            target_id: hero.id.clone(),
            note: String::new(),
        }],
    )
    .unwrap();

    novel_character_delete_impl(&db, &hero.id).unwrap();

    // 弱引用行保留，target_id 不变。
    let kept: Option<String> = db
        .with_read(|conn| {
            Ok(conn
                .query_row(
                    "SELECT target_id FROM novel_story_thread_links
                         WHERE thread_id = ?1 AND target_type = 'character'",
                    params![thread.id],
                    |r| r.get(0),
                )
                .optional()?)
        })
        .unwrap();
    assert_eq!(kept.as_deref(), Some(hero.id.as_str()));

    // 快照把该 link 标为 invalid，并给出 invalid_link 提醒。
    let snapshot = story_thread_snapshot_impl(&db, &a.id).unwrap();
    let link_snap = snapshot
        .links
        .iter()
        .find(|l| l.thread_id == thread.id)
        .expect("伏笔关联应保留在快照中");
    assert!(link_snap.invalid);
    assert!(snapshot.warnings.iter().any(|w| w.kind == "invalid_link"));
}
