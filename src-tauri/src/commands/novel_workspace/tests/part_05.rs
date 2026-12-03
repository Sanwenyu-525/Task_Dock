//! 小说测试分片 05/06。

use super::*;

#[test]
fn character_pagination_exposes_total_offset_truncated() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    for i in 0..205 {
        save_character(&db, &a.id, &format!("角色{i}"), &[]);
    }

    let page1 = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
    assert_eq!(page1.characters.len(), 200);
    assert_eq!(page1.total, 205);
    assert_eq!(page1.limit, 200);
    assert_eq!(page1.offset, 0);
    assert!(page1.truncated);

    let page2 = novel_character_list_impl(&db, &a.id, None, None, None, (200, 200)).unwrap();
    assert_eq!(page2.characters.len(), 5);
    assert_eq!(page2.total, 205);
    assert!(!page2.truncated);
}

/// 阵营过滤是精确相等匹配（非前缀/LIKE），且 trim 后生效；空白视为不过滤。
#[test]
fn character_faction_filter_is_exact_and_trims() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let make = |faction: &str, name: &str| {
        novel_character_save_impl(
            &db,
            None,
            a.id.clone(),
            name.into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            faction.into(),
            "active".into(),
            "".into(),
            vec![],
            None,
        )
        .unwrap()
    };
    make("江城篮球队", "林雷");
    make("江城篮球队二队", "贝贝");

    let exact =
        novel_character_list_impl(&db, &a.id, None, Some("江城篮球队"), None, (200, 0)).unwrap();
    assert_eq!(exact.characters.len(), 1);
    assert_eq!(exact.characters[0].name, "林雷");

    let trimmed =
        novel_character_list_impl(&db, &a.id, None, Some(" 江城篮球队 "), None, (200, 0)).unwrap();
    assert_eq!(trimmed.characters.len(), 1);

    let blank = novel_character_list_impl(&db, &a.id, None, Some("   "), None, (200, 0)).unwrap();
    assert_eq!(blank.characters.len(), 2, "空白阵营视为不过滤");
}

/// 世界观 kindCounts 由服务端 GROUP BY 聚合；六类 + 全量口径正确，过滤不影响全量计数。
#[test]
fn worldview_kind_counts_aggregated_server_side() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let kinds = ["location", "faction", "item", "ability", "event", "custom"];
    for kind in kinds {
        for j in 0..36 {
            save_worldview(&db, &a.id, kind, &format!("{kind}-{j}"));
        }
    }

    let all = novel_worldview_list_impl(&db, &a.id, None, None, None, true, (200, 0)).unwrap();
    assert_eq!(all.total, 216);
    assert_eq!(all.filtered_total, 216);
    let counts = &all.kind_counts;
    assert_eq!(counts.total, 216);
    assert_eq!(counts.location, 36);
    assert_eq!(counts.faction, 36);
    assert_eq!(counts.item, 36);
    assert_eq!(counts.ability, 36);
    assert_eq!(counts.event, 36);
    assert_eq!(counts.custom, 36);

    let filtered =
        novel_worldview_list_impl(&db, &a.id, Some("faction"), None, None, true, (200, 0)).unwrap();
    assert_eq!(filtered.filtered_total, 36);
    assert_eq!(filtered.total, 216, "total 保持全项目口径");
    assert_eq!(filtered.kind_counts.faction, 36);

    let no_counts =
        novel_worldview_list_impl(&db, &a.id, None, None, None, false, (200, 0)).unwrap();
    assert_eq!(no_counts.kind_counts, NovelWorldviewKindCounts::default());
}

/// `order = "updated"`：较早创建但较晚更新的人物排在首位。
#[test]
fn character_order_updated_pins_latest_edited_first() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let old = save_character(&db, &a.id, "老人物", &[]);
    let recent = save_character(&db, &a.id, "新人物", &[]);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_characters SET created_at = ?2, updated_at = ?3 WHERE id = ?1",
            params![
                old.id,
                "2026-01-01T00:00:00+08:00",
                "2026-11-01T00:00:00+08:00"
            ],
        )?;
        conn.execute(
            "UPDATE novel_characters SET created_at = ?2, updated_at = ?3 WHERE id = ?1",
            params![
                recent.id,
                "2026-06-01T00:00:00+08:00",
                "2026-06-01T00:00:00+08:00"
            ],
        )?;
        Ok(())
    })
    .unwrap();

    let updated =
        novel_character_list_impl(&db, &a.id, None, None, Some("updated"), (200, 0)).unwrap();
    assert_eq!(
        updated.characters[0].id, old.id,
        "较早创建但较晚更新的排首位"
    );

    let manual = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
    assert_eq!(manual.characters[0].id, old.id, "manual 按 created_at 升序");
}

/// `limit = 0`：条目为空，但 total/filteredTotal/kindCounts 照常返回。
#[test]
fn limit_zero_returns_stats_only() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    for i in 0..5 {
        save_character(&db, &a.id, &format!("角色{i}"), &[]);
    }
    for j in 0..3 {
        save_worldview(&db, &a.id, "location", &format!("地点{j}"));
    }

    let chars = novel_character_list_impl(&db, &a.id, None, None, None, (0, 0)).unwrap();
    assert!(chars.characters.is_empty());
    assert_eq!(chars.total, 5);
    // limit=0 不取条目，但仍有未取条目，truncated 按口径为 true。
    assert!(chars.truncated);

    let worlds = novel_worldview_list_impl(&db, &a.id, None, None, None, true, (0, 0)).unwrap();
    assert!(worlds.entries.is_empty());
    assert_eq!(worlds.total, 3);
    assert_eq!(worlds.filtered_total, 3);
    assert_eq!(worlds.kind_counts.location, 3);
}

/// 项目隔离：另一项目的人物/设定不出现在条目与计数里。
#[test]
fn list_counts_and_entries_are_project_scoped() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");
    for i in 0..3 {
        save_character(&db, &a.id, &format!("A人物{i}"), &[]);
    }
    for i in 0..2 {
        save_character(&db, &b.id, &format!("B人物{i}"), &[]);
    }
    save_worldview(&db, &a.id, "location", "A地点");
    save_worldview(&db, &b.id, "faction", "B势力");

    let ca = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
    assert_eq!(ca.total, 3);
    assert_eq!(ca.characters.len(), 3);
    let cb = novel_character_list_impl(&db, &b.id, None, None, None, (200, 0)).unwrap();
    assert_eq!(cb.total, 2);

    let wa = novel_worldview_list_impl(&db, &a.id, None, None, None, true, (200, 0)).unwrap();
    assert_eq!(wa.total, 1);
    assert_eq!(wa.filtered_total, 1);
    assert_eq!(wa.kind_counts.location, 1);
    let wb = novel_worldview_list_impl(&db, &b.id, None, None, None, true, (200, 0)).unwrap();
    assert_eq!(wb.total, 1);
    assert_eq!(wb.kind_counts.faction, 1);
}

/// 归档项目：分页列表可读，写操作仍被拒绝。
#[test]
fn archived_project_list_readable_writes_still_rejected() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let hero = save_character(&db, &a.id, "林雷", &[]);
    let kingdom = save_worldview(&db, &a.id, "faction", "艾尔王国");

    workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();

    let chars = novel_character_list_impl(&db, &a.id, None, None, None, (200, 0)).unwrap();
    assert_eq!(chars.total, 1);
    let worlds = novel_worldview_list_impl(&db, &a.id, None, None, None, true, (200, 0)).unwrap();
    assert_eq!(worlds.total, 1);

    assert!(novel_character_save_impl(
        &db,
        Some(hero.id.clone()),
        a.id.clone(),
        "改名".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "".into(),
        "active".into(),
        "".into(),
        vec![],
        None,
    )
    .is_err());
    assert!(novel_character_delete_impl(&db, &hero.id).is_err());
    assert!(novel_worldview_save_impl(
        &db,
        Some(kingdom.id.clone()),
        a.id.clone(),
        "faction".into(),
        "改名".into(),
        "".into(),
        vec![],
        None,
    )
    .is_err());
    assert!(novel_worldview_delete_impl(&db, &kingdom.id).is_err());
}

/// limit clamp：1000 压到 500；offset 超界返回空行集且不报错。
#[test]
fn limit_is_clamped_and_offset_beyond_range_returns_empty() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    for i in 0..10 {
        save_character(&db, &a.id, &format!("角色{i}"), &[]);
    }

    let clamped = novel_character_list_impl(&db, &a.id, None, None, None, (1000, 0)).unwrap();
    assert_eq!(clamped.limit, 500);
    assert_eq!(clamped.characters.len(), 10);
    assert_eq!(clamped.total, 10);

    let beyond = novel_character_list_impl(&db, &a.id, None, None, None, (200, 500)).unwrap();
    assert!(beyond.characters.is_empty());
    assert_eq!(beyond.total, 10);
    assert!(!beyond.truncated);
}

/// 引用带出章节/卷顺序事实；指向失效章节时 `chapterExists=false`，字段为空且不 panic。
#[test]
fn ref_exposes_chapter_volume_order_facts_and_missing_chapter_flag() {
    let db = memdb();
    let a = novel_project(&db, "小说 A");
    let b = novel_project(&db, "小说 B");
    let volume = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let ch1 = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let ch2 = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(volume.id.clone()),
        "第二章".into(),
        None,
    )
    .unwrap();
    let hero = save_character(&db, &a.id, "林雷", &[]);
    let b_volume = novel_volume_save_impl(&db, None, b.id.clone(), "B卷".into(), None).unwrap();
    let b_chapter = novel_chapter_save_impl(
        &db,
        None,
        b.id.clone(),
        Some(b_volume.id.clone()),
        "B章".into(),
        None,
    )
    .unwrap();

    let r1 = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        ch1.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();
    let r2 = novel_entity_ref_add_impl(
        &db,
        a.id.clone(),
        "character".into(),
        hero.id.clone(),
        ch2.id.clone(),
        None,
        None,
        None,
    )
    .unwrap();

    assert_eq!(r1.volume_id, Some(volume.id.clone()));
    assert_eq!(r1.volume_sort_order, Some(0));
    assert!(r1.volume_created_at.is_some());
    assert_eq!(r1.chapter_sort_order, Some(0));
    assert!(r1.chapter_created_at.is_some());
    assert!(r1.chapter_exists);
    assert_ne!(r1.chapter_sort_order, r2.chapter_sort_order);

    // 脏数据：引用指向他项目章节（外键满足，但 join 按项目落空）→ 章节事实为空、不 panic。
    let now = now_iso();
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_entity_refs
                 (id, project_id, entity_type, entity_id, chapter_id, note,
                  appearance_type, sort_order, created_at)
                 VALUES ('ref-dangling', ?1, 'character', ?2, ?3, '', 'on_stage', 0, ?4)",
            params![a.id, hero.id, b_chapter.id, now],
        )?;
        Ok(())
    })
    .unwrap();
    let dangling = novel_entity_ref_list_impl(&db, &a.id, Some("character"), Some(&hero.id), None)
        .unwrap()
        .into_iter()
        .find(|r| r.id == "ref-dangling")
        .expect("悬空引用");
    assert!(!dangling.chapter_exists);
    assert!(dangling.volume_id.is_none());
    assert!(dangling.volume_sort_order.is_none());
    assert!(dangling.volume_created_at.is_none());
    assert!(dangling.chapter_sort_order.is_none());
    assert!(dangling.chapter_created_at.is_none());
}

// ── 删除实体后关联残留回归：测试夹具 ─────────────────────────────────
