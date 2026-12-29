//! 时间线与场景测试。

use super::*;
use crate::commands::novel_story_planning::{
    outline_node_save_impl, plotline_save_impl, NovelOutlineNodeDraft, NovelPlotlineDraft,
};
use crate::commands::project_workspace::{
    novel_chapter_save_impl, novel_volume_save_impl, workspace_project_save_impl,
    workspace_project_set_status_impl, WorkspaceProject,
};

fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

fn novel_project(db: &Db, name: &str) -> WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        "novel".to_string(),
        None,
        None,
        None,
    )
    .expect("创建小说项目")
}

fn make_chapter(db: &Db, project_id: &str, title: &str) -> String {
    let volume = novel_volume_save_impl(
        db,
        None,
        project_id.to_string(),
        "第一卷".to_string(),
        Some(0),
    )
    .unwrap();
    novel_chapter_save_impl(
        db,
        None,
        project_id.to_string(),
        Some(volume.id),
        title.to_string(),
        Some(0),
    )
    .unwrap()
    .id
}

fn insert_character(db: &Db, project_id: &str, id: &str, name: &str) {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_characters
                (id, project_id, name, aliases, intro, appearance, background, motivation,
                 faction, status, notes, tags, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, '', '', '', '', '', '', 'active', '', '[]', 0, ?4, ?4)",
            params![id, project_id, name, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn insert_location(db: &Db, project_id: &str, id: &str, name: &str) {
    insert_worldview(db, project_id, id, "location", name);
}

fn insert_worldview(db: &Db, project_id: &str, id: &str, kind: &str, name: &str) {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_worldview_entries
                (id, project_id, kind, name, description, tags, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, '', '[]', 0, ?5, ?5)",
            params![id, project_id, kind, name, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn event_draft(title: &str, kind: &str) -> NovelTimelineEventDraft {
    match kind {
        "absolute" => NovelTimelineEventDraft {
            title: title.to_string(),
            summary: String::new(),
            time_kind: "absolute".into(),
            start_value: "第三纪元 302 年".into(),
            end_value: String::new(),
            time_precision: "year".into(),
            calendar_ref: "王国历".into(),
            relative_anchor_event_id: None,
            relative_offset: String::new(),
            location_id: None,
            status: "planned".into(),
        },
        "interval" => NovelTimelineEventDraft {
            title: title.to_string(),
            summary: String::new(),
            time_kind: "interval".into(),
            start_value: "302 年春".into(),
            end_value: "302 年秋".into(),
            time_precision: "month".into(),
            calendar_ref: "王国历".into(),
            relative_anchor_event_id: None,
            relative_offset: String::new(),
            location_id: None,
            status: "confirmed".into(),
        },
        _ => NovelTimelineEventDraft {
            title: title.to_string(),
            summary: String::new(),
            time_kind: "unknown".into(),
            start_value: String::new(),
            end_value: String::new(),
            time_precision: "unknown".into(),
            calendar_ref: String::new(),
            relative_anchor_event_id: None,
            relative_offset: String::new(),
            location_id: None,
            status: "planned".into(),
        },
    }
}

fn scene_draft(chapter_id: &str, title: &str, sort: i64) -> NovelScenePlanDraft {
    NovelScenePlanDraft {
        chapter_id: chapter_id.to_string(),
        title: title.to_string(),
        summary: "计划摘要，不是正文".into(),
        sort_order: sort,
        scene_goal: "让主角拿到线索".into(),
        conflict: "守卫盘问".into(),
        outcome: "线索被烧掉一半".into(),
        story_time_ref: "第三纪元 302 年".into(),
        target_word_count: 1200,
        emotional_start: "警惕".into(),
        emotional_end: "愤怒".into(),
        status: "planned".into(),
        ..Default::default()
    }
}

#[test]
fn migration_creates_tables_and_empty_snapshots() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let timeline = timeline_snapshot_impl(&db, &project.id).unwrap();
    assert!(timeline.events.is_empty());
    assert!(timeline.relations.is_empty());
    assert!(timeline.presentations.is_empty());
    assert!(timeline.event_links.is_empty());
    let scenes = scene_planning_snapshot_impl(&db, &project.id).unwrap();
    assert!(scenes.scenes.is_empty());
    assert!(scenes.links.is_empty());
}

#[test]
fn event_time_kinds_persist_and_unknown_is_allowed() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let absolute =
        timeline_event_save_impl(&db, &project.id, None, event_draft("王国崩塌", "absolute"))
            .unwrap();
    assert_eq!(absolute.time_kind, "absolute");
    assert_eq!(absolute.time_precision, "year");
    let interval =
        timeline_event_save_impl(&db, &project.id, None, event_draft("战争", "interval")).unwrap();
    assert_eq!(interval.start_value, "302 年春");
    let unknown =
        timeline_event_save_impl(&db, &project.id, None, event_draft("无名事件", "unknown"))
            .unwrap();
    assert_eq!(unknown.time_kind, "unknown");

    let mut relative = event_draft("封锁城门", "unknown");
    relative.time_kind = "relative".into();
    relative.relative_anchor_event_id = Some(absolute.id.clone());
    relative.relative_offset = "三天后".into();
    relative.time_precision = "day".into();
    let relative = timeline_event_save_impl(&db, &project.id, None, relative).unwrap();
    assert_eq!(
        relative.relative_anchor_event_id.as_deref(),
        Some(absolute.id.as_str())
    );
    assert_eq!(relative.relative_offset, "三天后");
}

#[test]
fn event_validation_rejects_missing_anchor_and_values_on_unknown() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let mut relative = event_draft("相对时间", "unknown");
    relative.time_kind = "relative".into();
    relative.time_precision = "day".into();
    relative.relative_offset = "一天后".into();
    assert!(timeline_event_save_impl(&db, &project.id, None, relative).is_err());

    let mut unknown = event_draft("未知", "unknown");
    unknown.start_value = "不该有".into();
    assert!(timeline_event_save_impl(&db, &project.id, None, unknown).is_err());
}

#[test]
fn relative_anchor_cycle_is_rejected_and_delete_is_blocked() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let anchor =
        timeline_event_save_impl(&db, &project.id, None, event_draft("锚点", "absolute")).unwrap();
    let mut draft = event_draft("跟随", "unknown");
    draft.time_kind = "relative".into();
    draft.time_precision = "day".into();
    draft.relative_offset = "两天后".into();
    draft.relative_anchor_event_id = Some(anchor.id.clone());
    let follower = timeline_event_save_impl(&db, &project.id, None, draft.clone()).unwrap();

    let err = timeline_event_delete_impl(&db, &project.id, &anchor.id).unwrap_err();
    assert!(err.to_string().contains("锚点") || err.user_message().contains("锚点"));

    let mut cycle = event_draft("锚点", "unknown");
    cycle.time_kind = "relative".into();
    cycle.time_precision = "day".into();
    cycle.relative_offset = "一天前".into();
    cycle.relative_anchor_event_id = Some(follower.id.clone());
    assert!(timeline_event_save_impl(&db, &project.id, Some(anchor.id), cycle).is_err());
}

#[test]
fn hard_relation_cycle_is_rejected_soft_cycle_allowed() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let a = timeline_event_save_impl(&db, &project.id, None, event_draft("A", "unknown")).unwrap();
    let b = timeline_event_save_impl(&db, &project.id, None, event_draft("B", "unknown")).unwrap();
    let c = timeline_event_save_impl(&db, &project.id, None, event_draft("C", "unknown")).unwrap();

    timeline_relation_save_impl(
        &db,
        &project.id,
        None,
        NovelTimelineRelationDraft {
            from_event_id: a.id.clone(),
            to_event_id: b.id.clone(),
            relation_type: "before".into(),
            hard_constraint: true,
            note: String::new(),
        },
    )
    .unwrap();
    timeline_relation_save_impl(
        &db,
        &project.id,
        None,
        NovelTimelineRelationDraft {
            from_event_id: b.id.clone(),
            to_event_id: c.id.clone(),
            relation_type: "before".into(),
            hard_constraint: true,
            note: String::new(),
        },
    )
    .unwrap();
    let err = timeline_relation_save_impl(
        &db,
        &project.id,
        None,
        NovelTimelineRelationDraft {
            from_event_id: c.id.clone(),
            to_event_id: a.id.clone(),
            relation_type: "before".into(),
            hard_constraint: true,
            note: String::new(),
        },
    )
    .unwrap_err();
    assert!(err.user_message().contains("循环"));

    timeline_relation_save_impl(
        &db,
        &project.id,
        None,
        NovelTimelineRelationDraft {
            from_event_id: c.id.clone(),
            to_event_id: a.id.clone(),
            relation_type: "before".into(),
            hard_constraint: false,
            note: "尚不确定".into(),
        },
    )
    .unwrap();
    assert_eq!(
        timeline_snapshot_impl(&db, &project.id)
            .unwrap()
            .relations
            .len(),
        3
    );
}

#[test]
fn event_links_validate_entity_project_and_replace() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let other = novel_project(&db, "小说 B");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute")).unwrap();
    insert_character(&db, &project.id, "char-a", "阿甲");
    insert_character(&db, &other.id, "char-b", "阿乙");
    let plotline = plotline_save_impl(
        &db,
        &project.id,
        None,
        NovelPlotlineDraft {
            name: "主线".into(),
            kind: "main".into(),
            core_question: "能否归来".into(),
            summary: String::new(),
            status: "active".into(),
            sort_order: 0,
        },
    )
    .unwrap();

    let links = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![
            NovelEventLinkDraft {
                entity_type: "character".into(),
                entity_id: "char-a".into(),
                role: "主角".into(),
                note: String::new(),
            },
            NovelEventLinkDraft {
                entity_type: "plotline".into(),
                entity_id: plotline.id.clone(),
                role: String::new(),
                note: "推进".into(),
            },
        ],
    )
    .unwrap();
    assert_eq!(links.len(), 2);

    let err = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![NovelEventLinkDraft {
            entity_type: "character".into(),
            entity_id: "char-b".into(),
            role: String::new(),
            note: String::new(),
        }],
    )
    .unwrap_err();
    assert!(err.user_message().contains("人物"));

    // 失败请求不得破坏已有关系：事务内先校验、后删除。
    assert_eq!(
        timeline_snapshot_impl(&db, &project.id)
            .unwrap()
            .event_links
            .len(),
        2
    );
}

fn worldview_link(entity_id: &str, role: &str) -> NovelEventLinkDraft {
    NovelEventLinkDraft {
        entity_type: "worldview".into(),
        entity_id: entity_id.into(),
        role: role.into(),
        note: String::new(),
    }
}

#[test]
fn event_links_worldview_generic_relation_accepts_all_kinds() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute")).unwrap();
    insert_worldview(&db, &project.id, "loc-1", "location", "旧城");
    insert_worldview(&db, &project.id, "fac-1", "faction", "联盟");
    insert_worldview(&db, &project.id, "item-1", "item", "密信");
    insert_worldview(&db, &project.id, "abil-1", "ability", "控水");

    let links = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![
            worldview_link("loc-1", ""),
            worldview_link("fac-1", ""),
            worldview_link("item-1", ""),
            worldview_link("abil-1", ""),
        ],
    )
    .unwrap();
    assert_eq!(links.len(), 4);
    // 通用关联的 role 原样落库（空串），kind 不参与放行判断。
    assert!(links.iter().all(|l| l.role.is_empty()));
}

#[test]
fn event_links_worldview_history_role_requires_event_kind() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute")).unwrap();
    insert_worldview(&db, &project.id, "loc-1", "location", "旧城");
    insert_worldview(&db, &project.id, "ev-1", "event", "开国之战");

    // history → location：拒绝，错误类型为 Validation，文案含 worldview_history。
    let err = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![worldview_link("loc-1", "worldview_history")],
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    assert!(err.user_message().contains("worldview_history"));

    // history → event：通过。
    let links = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![worldview_link("ev-1", "worldview_history")],
    )
    .unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].role, "worldview_history");

    // 前后空白经 trim 后按 history 生效：带空白 → event 通过；→ location 拒绝。
    let trimmed = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![worldview_link("ev-1", " worldview_history ")],
    )
    .unwrap();
    assert_eq!(trimmed[0].role, "worldview_history");

    let err = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![worldview_link("loc-1", " worldview_history ")],
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    assert!(err.user_message().contains("worldview_history"));

    // 大小写敏感：大写变体不命中 history 规则，走通用规则，可挂 location。
    let upper = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![worldview_link("loc-1", "WORLDVIEW_HISTORY")],
    )
    .unwrap();
    assert_eq!(upper.len(), 1);
    assert_eq!(upper[0].role, "WORLDVIEW_HISTORY");
}

#[test]
fn event_links_legacy_empty_role_row_is_readable_and_unlinkable() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute")).unwrap();
    insert_worldview(&db, &project.id, "loc-1", "location", "旧城");

    // 模拟旧数据：不经 set 校验路径，直接落一行 role='' 的 link。
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_timeline_event_links
                (id, project_id, event_id, entity_type, entity_id, role, note, created_at)
             VALUES (?1, ?2, ?3, 'worldview', 'loc-1', '', '', ?4)",
            params![uuid::Uuid::new_v4().to_string(), project.id, event.id, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    // 读取路径不变：旧空 role 行照常返回。
    let snapshot = timeline_snapshot_impl(&db, &project.id).unwrap();
    assert_eq!(snapshot.event_links.len(), 1);
    assert_eq!(snapshot.event_links[0].role, "");

    // set 先清后插：空列表解绑成功，旧行被清除。
    let cleared = timeline_event_links_set_impl(&db, &project.id, &event.id, vec![]).unwrap();
    assert!(cleared.is_empty());
    assert!(timeline_snapshot_impl(&db, &project.id)
        .unwrap()
        .event_links
        .is_empty());

    // 替换为新关联仍成功。
    let replaced = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![worldview_link("loc-1", "")],
    )
    .unwrap();
    assert_eq!(replaced.len(), 1);
}

#[test]
fn event_links_worldview_rejects_entry_from_other_project() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let other = novel_project(&db, "小说 B");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "absolute")).unwrap();
    insert_worldview(&db, &other.id, "loc-1", "location", "同名旧城");

    // 先过 ensure_worldview（存在/同项目）：跨项目条目在此拒绝，不进入 kind 校验。
    let err = timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![worldview_link("loc-1", "worldview_history")],
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    assert!(err.user_message().contains("世界观条目"));
}

#[test]
fn presentation_separates_narrative_order_from_story_time() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let chapter = make_chapter(&db, &project.id, "第一章");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("王国崩塌", "absolute"))
            .unwrap();
    let scene = scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "城门", 0)).unwrap();
    let presentation = event_presentation_save_impl(
        &db,
        &project.id,
        None,
        NovelEventPresentationDraft {
            event_id: event.id.clone(),
            chapter_id: chapter.clone(),
            scene_id: Some(scene.id.clone()),
            presentation_order: 0,
            presentation_mode: "flashback".into(),
            disclosure_level: "partial".into(),
            note: "回忆插入".into(),
        },
    )
    .unwrap();
    assert_eq!(presentation.presentation_mode, "flashback");
    assert_eq!(presentation.presentation_order, 0);
    let event_after = timeline_snapshot_impl(&db, &project.id)
        .unwrap()
        .events
        .into_iter()
        .find(|item| item.id == event.id)
        .unwrap();
    assert_eq!(
        event_after.time_kind, "absolute",
        "叙事顺序不得改写故事时间"
    );
}

#[test]
fn presentation_rejects_scene_from_other_chapter() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let chapter_one = make_chapter(&db, &project.id, "第一章");
    let chapter_two = make_chapter(&db, &project.id, "第二章");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("事件", "unknown")).unwrap();
    let scene_two = scene_save_impl(
        &db,
        &project.id,
        None,
        scene_draft(&chapter_two, "二章场景", 0),
    )
    .unwrap();
    let err = event_presentation_save_impl(
        &db,
        &project.id,
        None,
        NovelEventPresentationDraft {
            event_id: event.id,
            chapter_id: chapter_one,
            scene_id: Some(scene_two.id),
            presentation_order: 0,
            presentation_mode: "present".into(),
            disclosure_level: "full".into(),
            note: String::new(),
        },
    )
    .unwrap_err();
    assert!(err.user_message().contains("场景"));
}

#[test]
fn scene_fields_links_reorder_and_delete() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let chapter = make_chapter(&db, &project.id, "第一章");
    insert_character(&db, &project.id, "char-a", "阿甲");
    insert_location(&db, &project.id, "loc-a", "旧城");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("宴会", "unknown")).unwrap();
    let mut draft = scene_draft(&chapter, "场景 A", 0);
    draft.pov_character_id = Some("char-a".into());
    draft.location_id = Some("loc-a".into());
    let a = scene_save_impl(&db, &project.id, None, draft).unwrap();
    assert_eq!(a.pov_character_id.as_deref(), Some("char-a"));
    assert_eq!(a.location_id.as_deref(), Some("loc-a"));

    let b = scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景 B", 1)).unwrap();
    let links = scene_links_set_impl(
        &db,
        &project.id,
        &a.id,
        vec![
            NovelSceneLinkDraft {
                entity_type: "character".into(),
                entity_id: "char-a".into(),
                role: String::new(),
                note: String::new(),
            },
            NovelSceneLinkDraft {
                entity_type: "timeline_event".into(),
                entity_id: event.id.clone(),
                role: String::new(),
                note: "现场".into(),
            },
        ],
    )
    .unwrap();
    assert_eq!(links.len(), 2);

    let reordered =
        scene_reorder_impl(&db, &project.id, &chapter, vec![b.id.clone(), a.id.clone()]).unwrap();
    assert_eq!(reordered[0].title, "场景 B");
    assert_eq!(reordered[1].title, "场景 A");

    scene_delete_impl(&db, &project.id, &a.id).unwrap();
    let snapshot = scene_planning_snapshot_impl(&db, &project.id).unwrap();
    assert_eq!(snapshot.scenes.len(), 1);
    assert!(snapshot.links.is_empty());
}

#[test]
fn chapter_delete_cascades_scenes_and_clears_presentations() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let chapter = make_chapter(&db, &project.id, "第一章");
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("事件", "unknown")).unwrap();
    let scene = scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景", 0)).unwrap();
    event_presentation_save_impl(
        &db,
        &project.id,
        None,
        NovelEventPresentationDraft {
            event_id: event.id.clone(),
            chapter_id: chapter.clone(),
            scene_id: Some(scene.id.clone()),
            presentation_order: 0,
            presentation_mode: "present".into(),
            disclosure_level: "full".into(),
            note: String::new(),
        },
    )
    .unwrap();
    assert_eq!(
        scene_chapter_impact_impl(&db, &project.id, &chapter).unwrap(),
        (1, 1)
    );
    crate::commands::project_workspace::novel_chapter_delete_impl(&db, &chapter).unwrap();
    let snapshot = scene_planning_snapshot_impl(&db, &project.id).unwrap();
    assert!(snapshot.scenes.is_empty());
    assert!(timeline_snapshot_impl(&db, &project.id)
        .unwrap()
        .presentations
        .is_empty());
    assert_eq!(
        timeline_snapshot_impl(&db, &project.id)
            .unwrap()
            .events
            .len(),
        1,
        "章节删除不得删除事件本身"
    );
}

#[test]
fn archived_project_and_non_novel_project_are_rejected() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert!(
        timeline_event_save_impl(&db, &project.id, None, event_draft("归档后写入", "unknown"))
            .is_err()
    );
    assert!(timeline_snapshot_impl(&db, &project.id).is_ok());

    let game =
        workspace_project_save_impl(&db, None, "游戏".into(), "game".into(), None, None, None)
            .unwrap();
    assert!(scene_planning_snapshot_impl(&db, &game.id).is_err());
}

#[test]
fn scene_must_belong_to_project_chapter_and_location_kind() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let other = novel_project(&db, "小说 B");
    let chapter = make_chapter(&db, &project.id, "第一章");
    let other_chapter = make_chapter(&db, &other.id, "别章");
    assert!(scene_save_impl(
        &db,
        &project.id,
        None,
        scene_draft(&other_chapter, "跨项目场景", 0)
    )
    .is_err());

    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_worldview_entries
                (id, project_id, kind, name, description, tags, sort_order, created_at, updated_at)
             VALUES ('fac-a', ?1, 'faction', '势力', '', '[]', 0, ?2, ?2)",
            params![project.id, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let mut draft = scene_draft(&chapter, "场景", 0);
    draft.location_id = Some("fac-a".into());
    assert!(scene_save_impl(&db, &project.id, None, draft).is_err());
}

#[test]
fn relation_cross_project_and_self_are_rejected() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let other = novel_project(&db, "小说 B");
    let a = timeline_event_save_impl(&db, &project.id, None, event_draft("A", "unknown")).unwrap();
    let b = timeline_event_save_impl(&db, &other.id, None, event_draft("B", "unknown")).unwrap();
    assert!(timeline_relation_save_impl(
        &db,
        &project.id,
        None,
        NovelTimelineRelationDraft {
            from_event_id: a.id.clone(),
            to_event_id: b.id.clone(),
            relation_type: "before".into(),
            hard_constraint: false,
            note: String::new(),
        }
    )
    .is_err());
    assert!(timeline_relation_save_impl(
        &db,
        &project.id,
        None,
        NovelTimelineRelationDraft {
            from_event_id: a.id.clone(),
            to_event_id: a.id.clone(),
            relation_type: "before".into(),
            hard_constraint: false,
            note: String::new(),
        }
    )
    .is_err());
}

#[test]
fn outline_node_can_be_linked_to_event_and_scene() {
    let db = memdb();
    let project = novel_project(&db, "小说 A");
    let chapter = make_chapter(&db, &project.id, "第一章");
    let node = outline_node_save_impl(
        &db,
        &project.id,
        None,
        NovelOutlineNodeDraft {
            parent_id: None,
            node_kind: "beat".into(),
            title: "转折".into(),
            summary: String::new(),
            status: "planned".into(),
            target_chapter_id: None,
            sort_order: 0,
        },
    )
    .unwrap();
    let event =
        timeline_event_save_impl(&db, &project.id, None, event_draft("事件", "unknown")).unwrap();
    timeline_event_links_set_impl(
        &db,
        &project.id,
        &event.id,
        vec![NovelEventLinkDraft {
            entity_type: "outline_node".into(),
            entity_id: node.id.clone(),
            role: String::new(),
            note: String::new(),
        }],
    )
    .unwrap();
    let scene = scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景", 0)).unwrap();
    let links = scene_links_set_impl(
        &db,
        &project.id,
        &scene.id,
        vec![NovelSceneLinkDraft {
            entity_type: "outline_node".into(),
            entity_id: node.id,
            role: String::new(),
            note: String::new(),
        }],
    )
    .unwrap();
    assert_eq!(links.len(), 1);
}

#[test]
fn event_and_scene_link_saves_preserve_notes_identity_and_reject_conflicting_duplicates() {
    let db = memdb();
    let project = novel_project(&db, "Stable references");
    let chapter = make_chapter(&db, &project.id, "Chapter");
    let event = timeline_event_save_impl(&db, &project.id, None, event_draft("Event", "unknown")).unwrap();
    let scene = scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "Scene", 0)).unwrap();
    insert_character(&db, &project.id, "link-char-a", "Character A");
    insert_character(&db, &project.id, "link-char-b", "Character B");
    let event_link = |id: &str, role: &str, note: &str| NovelEventLinkDraft {
        entity_type: "character".into(), entity_id: id.into(), role: role.into(), note: note.into(),
    };
    let scene_link = |id: &str, role: &str, note: &str| NovelSceneLinkDraft {
        entity_type: "character".into(), entity_id: id.into(), role: role.into(), note: note.into(),
    };
    let saved = timeline_event_links_set_impl(&db, &project.id, &event.id,
        vec![event_link("link-char-a", "lead", "original"), event_link("link-char-b", "ally", "kept")]).unwrap();
    let first_id = saved.iter().find(|link| link.entity_id == "link-char-a").unwrap().id.clone();
    let first_at = saved.iter().find(|link| link.id == first_id).unwrap().created_at.clone();
    // Editing one matching key must not replace its identity or timestamp.
    let edited = timeline_event_links_set_impl(&db, &project.id, &event.id,
        vec![event_link("link-char-a", "lead", "updated"), event_link("link-char-a", "lead", "updated")]).unwrap();
    assert_eq!(edited.len(), 1);
    assert_eq!(edited[0].id, first_id);
    assert_eq!(edited[0].created_at, first_at);
    assert_eq!(edited[0].note, "updated");
    let event_state = serde_json::to_value(timeline_snapshot_impl(&db, &project.id).unwrap()).unwrap();
    assert!(matches!(timeline_event_links_set_impl(&db, &project.id, &event.id,
        vec![event_link("link-char-a", "lead", "draft 1"), event_link("link-char-a", "ally", "draft 2")]), Err(AppError::Validation(_))));
    assert_eq!(serde_json::to_value(timeline_snapshot_impl(&db, &project.id).unwrap()).unwrap(), event_state);

    let saved_scene = scene_links_set_impl(&db, &project.id, &scene.id,
        vec![scene_link("link-char-a", "lead", "original")]).unwrap();
    let duplicates = scene_links_set_impl(&db, &project.id, &scene.id,
        vec![scene_link("link-char-a", "lead", "updated"), scene_link("link-char-a", "lead", "updated")]).unwrap();
    assert_eq!(duplicates.len(), 1);
    assert_eq!(duplicates[0].id, saved_scene[0].id);
    assert_eq!(duplicates[0].note, "updated");
    let scene_state = serde_json::to_value(scene_planning_snapshot_impl(&db, &project.id).unwrap()).unwrap();
    assert!(matches!(scene_links_set_impl(&db, &project.id, &scene.id,
        vec![scene_link("link-char-a", "lead", "draft 1"), scene_link("link-char-a", "lead", "draft 2")]), Err(AppError::Validation(_))));
    assert_eq!(serde_json::to_value(scene_planning_snapshot_impl(&db, &project.id).unwrap()).unwrap(), scene_state);
}
#[test]
fn changing_event_time_kind_requires_consistent_fields_and_clears_obsolete_anchor_explicitly() {
    let db = memdb();
    let project = novel_project(&db, "Time kind transition");
    let anchor = timeline_event_save_impl(&db, &project.id, None, event_draft("Anchor", "absolute")).unwrap();
    let mut relative = event_draft("Dependent", "unknown");
    relative.time_kind = "relative".into();
    relative.time_precision = "day".into();
    relative.relative_anchor_event_id = Some(anchor.id.clone());
    relative.relative_offset = "two days later".into();
    let follower = timeline_event_save_impl(&db, &project.id, None, relative.clone()).unwrap();
    let snapshot = || serde_json::to_value(timeline_snapshot_impl(&db, &project.id).unwrap()).unwrap();
    let before = snapshot();
    for kind in ["absolute", "interval"] {
        let mut dirty = event_draft("Dependent", kind);
        dirty.relative_anchor_event_id = Some(anchor.id.clone());
        dirty.relative_offset = "two days later".into();
        assert!(matches!(timeline_event_save_impl(&db, &project.id, Some(follower.id.clone()), dirty), Err(AppError::Validation(_))));
        assert_eq!(snapshot(), before);
    }
    // Legacy contradictory rows must still be readable. Do not migrate or
    // silently rewrite author's stored data during a list/read operation.
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_timeline_events SET time_kind='absolute',start_value='new date' WHERE id=?1", [&follower.id])?;
        Ok(())
    }).unwrap();
    let legacy = timeline_snapshot_impl(&db, &project.id).unwrap();
    let legacy_follower = legacy.events.iter().find(|item| item.id == follower.id).unwrap();
    assert_eq!(legacy_follower.time_kind, "absolute");
    assert_eq!(legacy_follower.relative_anchor_event_id.as_deref(), Some(anchor.id.as_str()));
    let corrected = timeline_event_save_impl(&db, &project.id, Some(follower.id.clone()), event_draft("Dependent", "absolute")).unwrap();
    assert!(corrected.relative_anchor_event_id.is_none());
    assert!(corrected.relative_offset.is_empty());
    timeline_event_delete_impl(&db, &project.id, &anchor.id).unwrap();

    let next_anchor = timeline_event_save_impl(&db, &project.id, None, event_draft("Next anchor", "absolute")).unwrap();
    relative.relative_anchor_event_id = Some(next_anchor.id.clone());
    let before_relative = snapshot();
    let mut dirty_relative = relative.clone();
    dirty_relative.start_value = "old absolute date".into();
    assert!(timeline_event_save_impl(&db, &project.id, Some(follower.id.clone()), dirty_relative).is_err());
    assert_eq!(snapshot(), before_relative);
    let saved = timeline_event_save_impl(&db, &project.id, Some(follower.id), relative).unwrap();
    assert_eq!(saved.relative_anchor_event_id.as_deref(), Some(next_anchor.id.as_str()));
    assert!(saved.start_value.is_empty());
    assert!(timeline_event_delete_impl(&db, &project.id, &next_anchor.id).is_err());
}