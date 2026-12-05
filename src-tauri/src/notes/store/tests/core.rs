//! 笔记 CRUD、搜索、链接与分类测试。

use super::*;


#[test]
fn schema_and_crud_roundtrip() {
    let (dir, db) = temp_db("crud");
    let note = new_note(&db, "标题", "第一行\n第二行");
    assert_eq!(note.revision, 1);
    assert!(!note.pinned && !note.favorite);

    let fetched = get(&db, &note.id).expect("读取笔记失败");
    assert_eq!(fetched.content, "第一行\n第二行");

    let updated =
        update(&db, &note.id, update_input("新标题", "新正文", Some(1))).expect("更新失败");
    assert_eq!(updated.revision, 2);
    assert_eq!(updated.title, "新标题");

    assert!(delete(&db, &note.id).expect("删除失败"));
    assert!(!delete(&db, &note.id).expect("重复删除应幂等"));
    assert!(matches!(get(&db, &note.id), Err(AppError::NotFound(_))));

    cleanup(&dir);
}

#[test]
fn empty_note_is_allowed_but_limits_are_enforced() {
    let (dir, db) = temp_db("limits");
    let empty = create(&db, CreateNoteInput::default()).expect("空笔记应允许创建");
    assert_eq!(empty.title, "");
    assert_eq!(empty.content, "");

    let too_long_title = "字".repeat(MAX_TITLE + 1);
    let err = create(
        &db,
        CreateNoteInput {
            title: Some(too_long_title),
            content: None,
            category_id: None,
        },
    )
    .expect_err("超长标题应拒绝");
    assert!(matches!(err, AppError::Validation(_)));

    let too_long_content = "字".repeat(MAX_CONTENT + 1);
    let err = create(
        &db,
        CreateNoteInput {
            title: None,
            content: Some(too_long_content),
            category_id: None,
        },
    )
    .expect_err("超长正文应拒绝");
    assert!(matches!(err, AppError::Validation(_)));
    cleanup(&dir);
}

#[test]
fn long_text_roundtrip() {
    let (dir, db) = temp_db("long");
    let content = "长文".repeat(30_000); // 60,000 字符
    let note = new_note(&db, "长文", &content);
    let fetched = get(&db, &note.id).expect("读取长文失败");
    assert_eq!(fetched.content.chars().count(), content.chars().count());
    let list = list(&db, &ListFilter::default()).expect("列表失败");
    assert_eq!(list[0].content_chars as usize, content.chars().count());
    cleanup(&dir);
}

#[test]
fn noop_update_does_not_bump_revision() {
    let (dir, db) = temp_db("noop");
    let note = new_note(&db, "标题", "正文");
    let same = update(&db, &note.id, update_input("标题", "正文", Some(1))).expect("更新失败");
    assert_eq!(same.revision, 1);
    cleanup(&dir);
}

#[test]
fn revision_conflict_detected_and_force_overrides() {
    let (dir, db) = temp_db("conflict");
    let note = new_note(&db, "标题", "正文");
    update(&db, &note.id, update_input("标题", "别人改过", None)).expect("更新失败");

    let err = update(&db, &note.id, update_input("我的标题", "我的正文", Some(1)))
        .expect_err("旧版本应冲突");
    assert!(matches!(err, AppError::Conflict(_)));

    let forced = update(
        &db,
        &note.id,
        UpdateNoteInput {
            title: "我的标题".into(),
            content: "我的正文".into(),
            expected_revision: Some(1),
            force: true,
        },
    )
    .expect("显式覆盖应成功");
    assert_eq!(forced.title, "我的标题");
    assert_eq!(forced.revision, 3);
    cleanup(&dir);
}

#[test]
fn pin_and_favorite_ordering() {
    let (dir, db) = temp_db("flags");
    let a = new_note(&db, "A", "");
    let b = new_note(&db, "B", "");
    let c = new_note(&db, "C", "");
    set_flags(&db, &a.id, Some(true), None).expect("置顶失败");
    set_flags(&db, &c.id, None, Some(true)).expect("收藏失败");

    let all = list(&db, &ListFilter::default()).expect("列表失败");
    assert_eq!(all[0].id, a.id, "置顶优先");
    assert_eq!(all.len(), 3);

    let pinned = list(
        &db,
        &ListFilter {
            pinned_only: true,
            ..Default::default()
        },
    )
    .expect("置顶筛选失败");
    assert_eq!(pinned.len(), 1);
    assert_eq!(pinned[0].id, a.id);

    let favorites = list(
        &db,
        &ListFilter {
            favorite_only: true,
            ..Default::default()
        },
    )
    .expect("收藏筛选失败");
    assert_eq!(favorites.len(), 1);
    assert_eq!(favorites[0].id, c.id);

    let b_after = get(&db, &b.id).expect("读取失败");
    assert_eq!(b_after.revision, 1);
    cleanup(&dir);
}

#[test]
fn search_matches_title_and_content_and_escapes_wildcards() {
    let (dir, db) = temp_db("search");
    let a = new_note(&db, "会议纪要", "讨论了发布计划");
    let _b = new_note(&db, "读书", "100% 完成");
    let _c = new_note(&db, "备忘", "周末采购清单");
    let hits = search(&db, "发布", None).expect("搜索失败");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, a.id);

    // `%` 按字面量匹配，不能变成通配符
    let literal = search(&db, "100%", None).expect("搜索失败");
    assert_eq!(literal.len(), 1);

    let none = search(&db, "不存在的关键词", None).expect("搜索失败");
    assert!(none.is_empty());

    // 总数与列表共用过滤条件：分页窗口不改变 count
    assert_eq!(count(&db, &ListFilter::default()).expect("总数失败"), 3);
    assert_eq!(
        count(
            &db,
            &ListFilter {
                query: Some("发布".into()),
                ..Default::default()
            },
        )
        .expect("搜索总数失败"),
        1
    );
    assert_eq!(
        count(
            &db,
            &ListFilter {
                limit: Some(1),
                offset: Some(2),
                ..Default::default()
            },
        )
        .expect("分页总数失败"),
        3
    );
    cleanup(&dir);
}

#[test]
fn links_validate_and_clear() {
    let (dir, db) = temp_db("links");
    insert_task(&db, "t1");
    insert_workspace(&db, "w1");
    let note = new_note(&db, "关联", "正文");

    let linked = set_task_link(&db, &note.id, Some("t1".into())).expect("关联任务失败");
    assert_eq!(linked.task_id.as_deref(), Some("t1"));
    let linked = set_workspace_link(&db, &note.id, Some("w1".into())).expect("关联现场失败");
    assert_eq!(linked.workspace_id.as_deref(), Some("w1"));

    let by_task = list(
        &db,
        &ListFilter {
            task_id: Some("t1".into()),
            ..Default::default()
        },
    )
    .expect("按任务筛选失败");
    assert_eq!(by_task.len(), 1);

    let cleared = set_task_link(&db, &note.id, None).expect("取消关联失败");
    assert!(cleared.task_id.is_none());

    let err =
        set_task_link(&db, &note.id, Some("missing".into())).expect_err("不存在的任务应拒绝");
    assert!(matches!(err, AppError::NotFound(_)));
    cleanup(&dir);
}
