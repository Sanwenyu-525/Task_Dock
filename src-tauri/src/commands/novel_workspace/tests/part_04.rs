//! 小说测试分片 04/06。

/// 小说概览统计（第三轮）：整表聚合口径、近 7 天窗口、目标有无时的展示前提。
use super::*;

#[test]
fn overview_stats_aggregate_and_hide_rate_without_goal() {
    use crate::commands::project_workspace::{
        novel_chapter_list_impl, novel_chapter_save_content_impl,
    };

    let db = memdb();
    let a = novel_project(&db, "小说统计");
    // 概览只服务小说项目：用项目类型把「别的领域」挡在外面。
    let other = other_project(&db, "非小说项目", "game");
    let v1 = novel_volume_save_impl(&db, None, a.id.clone(), "第一卷".into(), None).unwrap();
    let v2 = novel_volume_save_impl(&db, None, a.id.clone(), "第二卷".into(), None).unwrap();
    let ch1 = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(v1.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    let ch2 = novel_chapter_save_impl(
        &db,
        None,
        a.id.clone(),
        Some(v2.id.clone()),
        "第二章".into(),
        None,
    )
    .unwrap();
    novel_chapter_save_content_impl(&db, &ch1.id, "林雷走进了山门。".into()).unwrap();
    novel_chapter_save_content_impl(&db, &ch2.id, "后山的风很冷，他把斗篷拉紧。".into()).unwrap();
    let hero = save_character(&db, &a.id, "林雷", &[]);
    save_character(&db, &a.id, "艾米", &[]);
    novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "location".into(),
        "青云宗山门".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "location".into(),
        "后山禁地".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    novel_worldview_save_impl(
        &db,
        None,
        a.id.clone(),
        "faction".into(),
        "青云宗".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();

    let words_of = |chapter_id: &str| -> i64 {
        novel_chapter_list_impl(&db, &a.id)
            .unwrap()
            .into_iter()
            .find(|row| row.id == chapter_id)
            .map(|row| row.word_count)
            .unwrap_or(0)
    };
    let ch1_words = words_of(&ch1.id);
    let ch2_words = words_of(&ch2.id);
    assert!(
        ch1_words > 0 && ch2_words > 0,
        "正文保存必须维护 word_count"
    );

    let stats = novel_overview_stats_impl(&db, &a.id).unwrap();
    assert_eq!(stats.volumes, 2);
    assert_eq!(stats.chapters, 2);
    assert_eq!(
        stats.words,
        ch1_words + ch2_words,
        "总字数只做 word_count 汇总"
    );
    assert_eq!(stats.characters, 2);
    assert_eq!(stats.locations, 2);
    assert_eq!(stats.worldviews, 3);
    let last = stats.last_chapter.as_ref().expect("应能取到最近编辑章节");
    assert_eq!(last.title, "第二章");
    assert_eq!(last.volume_title, "第二卷");
    assert_eq!(stats.recent_chapters, 2);
    assert_eq!(stats.recent_words, ch1_words + ch2_words);
    // 未设置目标：不给完成率（`None` 会被前端渲染成「未设置目标」）。
    assert!(stats.target_words.is_none());
    assert!(stats.target_updated_at.is_none());

    // 目标设置 / 更新 / 清除；设置后概览给出目标值，清除后回到未设置。
    novel_project_goal_save_impl(&db, &a.id, 100_000).unwrap();
    let with_goal = novel_overview_stats_impl(&db, &a.id).unwrap();
    assert_eq!(with_goal.target_words, Some(100_000));
    assert!(with_goal.target_updated_at.is_some());
    novel_project_goal_save_impl(&db, &a.id, 0).unwrap();
    assert!(novel_overview_stats_impl(&db, &a.id)
        .unwrap()
        .target_words
        .is_none());
    // 越界目标被拒绝，不写入任何行。
    assert!(novel_project_goal_save_impl(&db, &a.id, -1).is_err());
    assert!(novel_project_goal_save_impl(&db, &a.id, 50_000_001).is_err());

    // 近 7 天窗口：把第二章的 updated_at 推到 30 天前，它就不该再计入。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET updated_at = '2026-01-01T08:00:00+08:00' WHERE id = ?1",
            params![ch2.id],
        )?;
        Ok(())
    })
    .unwrap();
    let windowed = novel_overview_stats_impl(&db, &a.id).unwrap();
    assert_eq!(windowed.recent_chapters, 1);
    assert_eq!(windowed.recent_words, ch1_words);
    assert_eq!(
        windowed.words,
        ch1_words + ch2_words,
        "总字数不受时间窗口影响"
    );

    // 归档项目仍然可读概览，但不能再改目标。
    workspace_project_set_status_impl(&db, &a.id, "archived".into()).unwrap();
    assert!(novel_overview_stats_impl(&db, &a.id).is_ok());
    assert!(novel_project_goal_save_impl(&db, &a.id, 200_000).is_err());
    workspace_project_set_status_impl(&db, &a.id, "active".into()).unwrap();

    // 非小说项目、空 ID 一律拒绝：概览不能读到别的领域数据。
    assert!(novel_overview_stats_impl(&db, &other.id).is_err());
    assert!(novel_overview_stats_impl(&db, "  ").is_err());

    // 空项目：所有计数为 0、没有最近章节，但不报错（前端据此显示空状态）。
    let empty = novel_project(&db, "空小说");
    let empty_stats = novel_overview_stats_impl(&db, &empty.id).unwrap();
    assert_eq!(empty_stats.chapters, 0);
    assert_eq!(empty_stats.words, 0);
    assert!(empty_stats.last_chapter.is_none());
    assert!(empty_stats.target_words.is_none());
    let _ = hero.id;
}

/// v95 迁移：v94 库升级后历史引用完整保留，人物回填 on_stage、世界观回填空串，
/// 唯一约束、CHECK 白名单与外键完整性不变。
#[test]
fn v95_migration_preserves_entity_refs_and_backfills_appearance() {
    use crate::db::{apply_migrations, MIGRATIONS};

    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    let idx95 = MIGRATIONS
        .iter()
        .position(|(v, _)| *v == 95)
        .expect("v95 必须登记进 MIGRATIONS");
    apply_migrations(&conn, 0, &MIGRATIONS[..idx95]).unwrap();
    let before: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert!(before < 95, "升级前版本应低于 95，实际 {before}");

    let now = "2026-11-23T00:00:00+08:00";
    conn.execute(
        "INSERT INTO workspace_projects (id, name, kind, created_at, updated_at)
             VALUES ('p1','小说 A','novel',?1,?1)",
        params![now],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at)
             VALUES ('v1','p1','第一卷',0,?1,?1)",
        params![now],
    )
    .unwrap();
    conn.execute(
            "INSERT INTO novel_chapters
             (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES ('c1','p1','v1','第一章','',0,0,?1,?1)",
            params![now],
        )
        .unwrap();
    conn.execute(
        "INSERT INTO novel_characters (id, project_id, name, created_at, updated_at)
             VALUES ('ch1','p1','林雷',?1,?1)",
        params![now],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO novel_worldview_entries (id, project_id, kind, name, created_at, updated_at)
             VALUES ('w1','p1','location','山门',?1,?1)",
        params![now],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO novel_entity_refs
             (id, project_id, entity_type, entity_id, chapter_id, note, created_at)
             VALUES ('r1','p1','character','ch1','c1','旧备注',?1)",
        params![now],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO novel_entity_refs
             (id, project_id, entity_type, entity_id, chapter_id, note, created_at)
             VALUES ('r2','p1','worldview','w1','c1','山门',?1)",
        params![now],
    )
    .unwrap();

    apply_migrations(&conn, before, MIGRATIONS.as_slice()).unwrap();
    let after: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    // 其他领域会继续追加迁移号（如 v96），这里只要求本迁移已生效且不被回退。
    assert!(after >= 95, "v95 必须已应用，实际 user_version = {after}");

    let (appearance, order, note): (String, i64, String) = conn
        .query_row(
            "SELECT appearance_type, sort_order, note FROM novel_entity_refs WHERE id = 'r1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(appearance, "on_stage", "历史人物引用回填为实际出场");
    assert_eq!(order, 0);
    assert_eq!(note, "旧备注", "历史备注不得被迁移改写");
    let world_appearance: String = conn
        .query_row(
            "SELECT appearance_type FROM novel_entity_refs WHERE id = 'r2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(world_appearance, "", "世界观引用不使用人物出现类型");

    // 唯一约束仍然生效。
    assert!(conn
        .execute(
            "INSERT INTO novel_entity_refs
                 (id, project_id, entity_type, entity_id, chapter_id, note, created_at,
                  appearance_type, sort_order)
                 VALUES ('r3','p1','character','ch1','c1','',?1,'on_stage',1)",
            params![now],
        )
        .is_err());
    // CHECK 白名单生效。
    assert!(conn
        .execute(
            "INSERT INTO novel_entity_refs
                 (id, project_id, entity_type, entity_id, chapter_id, note, created_at,
                  appearance_type, sort_order)
                 VALUES ('r4','p1','character','ch1','c1','',?1,'ghost',1)",
            params![now],
        )
        .is_err());
    // 外键完整性。
    let violations: i64 = conn
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(violations, 0, "迁移后不得产生外键违例");
    // 新索引已建立。
    let index_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name = 'idx_novel_refs_chapter_order'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(index_count, 1);
}
