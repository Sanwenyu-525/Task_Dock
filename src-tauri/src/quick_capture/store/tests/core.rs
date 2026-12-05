//! 快速捕获：迁移、提交幂等、草稿、列表与单条状态测试。

use super::*;
use crate::commands::tasks::get_task;

#[test]
fn migration_creates_quick_capture_tables_and_indexes() {
    let (dir, db) = temp_db("migrate");
    let tables: Vec<String> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table'
                 AND name IN ('quick_capture_items', 'quick_capture_draft')",
            )?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .expect("查询表失败");
    assert_eq!(tables.len(), 2, "两张新表都应存在: {:?}", tables);

    let indexes: Vec<String> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'index'
                 AND name IN ('idx_quick_capture_client',
                              'idx_quick_capture_status_created',
                              'idx_quick_capture_task')",
            )?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .expect("查询索引失败");
    assert_eq!(indexes.len(), 3, "三个新索引都应存在: {:?}", indexes);
    drop(db);
    cleanup(&dir);
}

#[test]
fn all_five_kinds_land_in_expected_place() {
    let (dir, db) = temp_db("kinds");
    // 非任务类型：只进收集箱，status = inbox
    for kind in ["idea", "text", "link"] {
        let mut inp = input(&format!("c-{kind}"), kind, "随手记一条");
        if kind == "link" {
            inp.url = Some("https://example.com/a".into());
            inp.note = Some("待读".into());
        }
        let r = submit(&db, inp).expect("提交应成功");
        assert_eq!(r.status, "inbox", "{kind} 应进收集箱");
        assert!(r.task_id.is_none(), "{kind} 不应建任务");
        assert!(!r.duplicate);
    }
    // task/todo：建任务并转 converted
    for kind in ["task", "todo"] {
        let r = submit(&db, input(&format!("c-{kind}"), kind, "写周报")).expect("提交应成功");
        assert_eq!(r.status, "converted", "{kind} 应转任务");
        let tid = r.task_id.expect("应有 task_id");
        let task = get_task(&db, &tid).expect("任务应可查询");
        assert_eq!(task.title, "写周报");
    }
    // link 的 url/note 落库
    let items = list(&db, Some("inbox"), None, None, None, None).expect("列表应成功");
    let link = items
        .iter()
        .find(|i| i.kind == "link")
        .expect("应有 link 条目");
    assert_eq!(link.url.as_deref(), Some("https://example.com/a"));
    assert_eq!(link.note.as_deref(), Some("待读"));
    assert_eq!(count_rows(&db, "quick_capture_items"), 5);
    drop(db);
    cleanup(&dir);
}

#[test]
fn empty_and_overlong_content_rejected_without_rows() {
    let (dir, db) = temp_db("validate");
    for content in ["", "   ", "\n\t "] {
        let err = submit(&db, input("c-empty", "text", content)).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)), "空内容应拒绝");
    }
    let too_long = "字".repeat(MAX_CONTENT + 1);
    let err = submit(&db, input("c-long", "text", &too_long)).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)), "超长内容应拒绝");
    // 标题超长：不静默截断
    let long_title = "标".repeat(MAX_TITLE + 1);
    let err = submit(&db, input("c-title", "task", &long_title)).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)), "超长标题应拒绝");
    assert_eq!(count_rows(&db, "quick_capture_items"), 0, "拒绝不得落行");
    assert_eq!(count_rows(&db, "tasks"), 0, "拒绝不得建任务");
    drop(db);
    cleanup(&dir);
}

#[test]
fn duplicate_submit_is_idempotent_and_does_not_create_task_twice() {
    let (dir, db) = temp_db("idempotent");
    let first = submit(&db, input("same-client", "task", "交周报")).expect("首次提交");
    assert!(!first.duplicate);
    assert_eq!(first.status, "converted");
    let again = submit(&db, input("same-client", "task", "交周报")).expect("重复提交");
    assert!(again.duplicate, "重复提交应标记 duplicate");
    assert_eq!(again.id, first.id);
    assert_eq!(again.task_id, first.task_id);
    assert_eq!(count_rows(&db, "quick_capture_items"), 1);
    assert_eq!(count_rows(&db, "tasks"), 1, "不得重复建任务");
    drop(db);
    cleanup(&dir);
}

#[test]
fn duplicate_retry_clears_matching_draft_but_keeps_edited_draft() {
    let (dir, db) = temp_db("duplicate-draft");
    // 模拟「首次提交成功但响应丢失 → 前端用同一 client_id 重试」：
    // 重试前草稿仍停在提交内容上（前端失败路径会 flush 草稿）。
    let first = submit(&db, input("retry-client", "task", "交周报")).expect("首次提交");
    assert!(!first.duplicate);
    save_draft(&db, "task", "交周报  ").expect("保存草稿");
    let again = submit(&db, input("retry-client", "task", "交周报")).expect("重试提交");
    assert!(again.duplicate, "重试应返回 duplicate");
    assert!(
        state(&db).expect("状态").draft.is_none(),
        "重试成功（duplicate）应清掉与提交内容一致的草稿，否则下次唤起会重复建任务"
    );

    // 用户在失败重试期间改写过草稿：duplicate 不得误删这份新草稿。
    save_draft(&db, "text", "改过的新想法").expect("保存新草稿");
    let third = submit(&db, input("retry-client", "task", "交周报")).expect("再次重试");
    assert!(third.duplicate);
    let draft = state(&db).expect("状态").draft.expect("新草稿应保留");
    assert_eq!(draft.kind, "text");
    assert_eq!(draft.content, "改过的新想法");
    assert_eq!(count_rows(&db, "quick_capture_items"), 1, "不得新增条目");
    assert_eq!(count_rows(&db, "tasks"), 1, "不得重复建任务");
    drop(db);
    cleanup(&dir);
}

#[test]
fn failed_task_creation_rolls_back_item_and_keeps_draft() {
    let (dir, db) = temp_db("rollback");
    save_draft(&db, "task", "草稿正文").expect("保存草稿");
    // 首行超 200 字符 → 建任务校验失败 → 整个提交事务回滚
    let long_title = "长".repeat(MAX_TITLE + 1);
    let err = submit(&db, input("c-rollback", "task", &long_title)).unwrap_err();
    assert!(matches!(err, AppError::Validation(_)));
    assert_eq!(count_rows(&db, "quick_capture_items"), 0, "条目应回滚");
    assert_eq!(count_rows(&db, "tasks"), 0, "任务应回滚");
    let st = state(&db).expect("状态应可读");
    assert!(st.draft.is_some(), "提交失败不得丢草稿");
    drop(db);
    cleanup(&dir);
}

#[test]
fn draft_save_restore_clear_and_not_confused_with_items() {
    let (dir, db) = temp_db("draft");
    // 初始无草稿
    assert!(state(&db).expect("状态").draft.is_none());
    // 保存 → 恢复
    let saved = save_draft(&db, "idea", "半截想法").expect("保存草稿");
    assert!(!saved.saved_at.is_empty());
    let st = state(&db).expect("状态");
    let draft = st.draft.expect("应有草稿");
    assert_eq!(draft.kind, "idea");
    assert_eq!(draft.content, "半截想法");
    // 草稿不是收集箱条目
    assert_eq!(count_rows(&db, "quick_capture_items"), 0);
    // 空内容 = 清空草稿
    let cleared = save_draft(&db, "idea", "   ").expect("清空草稿");
    assert!(!cleared.saved_at.is_empty());
    assert!(state(&db).expect("状态").draft.is_none());
    // clear_draft 幂等
    let files = files_for(&dir);
    clear_draft(&db, &files).expect("清空应成功");
    assert!(state(&db).expect("状态").draft.is_none());
    // 提交成功在事务内清草稿
    save_draft(&db, "text", "待提交").expect("保存草稿");
    submit(&db, input("c-draft", "text", "待提交")).expect("提交");
    assert!(
        state(&db).expect("状态").draft.is_none(),
        "提交成功应清草稿"
    );
    drop(db);
    cleanup(&dir);
}

#[test]
fn mark_handled_delete_and_convert() {
    let (dir, db) = temp_db("ops");
    let idea = submit(&db, input("c-idea", "idea", "灵感")).expect("提交");
    let handled = mark_handled(&db, &idea.id).expect("标记已处理");
    assert_eq!(handled.status, "handled");
    assert_eq!(count_rows(&db, "quick_capture_items"), 1);

    let link = submit(&db, input("c-link", "link", "https://example.com")).expect("提交");
    let converted = convert_to_task(&db, &link.id).expect("转任务");
    assert_eq!(converted.status, "converted");
    let tid = converted.task_id.expect("应有 task_id");
    assert_eq!(
        get_task(&db, &tid).expect("任务应可查").title,
        "https://example.com"
    );
    // 幂等：再次转换不新建任务
    let again = convert_to_task(&db, &link.id).expect("再次转任务");
    assert_eq!(again.task_id.as_deref(), Some(tid.as_str()));
    assert_eq!(count_rows(&db, "tasks"), 1, "不得重复建任务");

    let files = files_for(&dir);
    delete(&db, &idea.id, &files).expect("删除应成功");
    let err = delete(&db, &idea.id, &files).unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "重复删除应 NotFound");
    // 删除 converted 条目不删除任务
    delete(&db, &link.id, &files).expect("删除应成功");
    assert_eq!(count_rows(&db, "tasks"), 1);
    drop(db);
    cleanup(&dir);
}

#[test]
fn task_and_todo_submit_create_queryable_tasks() {
    let (dir, db) = temp_db("tasks");
    // task：复用自然语言解析（时间进入 due_at）
    let r = submit(&db, input("c-task", "task", "明天下午三点开会")).expect("提交 task");
    let task = get_task(&db, &r.task_id.expect("task_id")).expect("任务应可查");
    assert_eq!(task.title, "开会");
    assert!(task.due_at.is_some(), "task 类型应解析时间");
    // todo：只建任务，不解析时间/提醒
    let r = submit(&db, input("c-todo", "todo", "明天下午三点写周报")).expect("提交 todo");
    let todo = get_task(&db, &r.task_id.expect("task_id")).expect("任务应可查");
    assert_eq!(todo.title, "明天下午三点写周报");
    assert!(todo.due_at.is_none(), "todo 不解析时间");
    assert!(todo.remind_at.is_none(), "todo 不写提醒");
    // 多行正文：首行进标题，其余进描述
    let r = submit(&db, input("c-multi", "todo", "写周报\n第二行说明\n第三行")).expect("提交");
    let multi = get_task(&db, &r.task_id.expect("task_id")).expect("任务应可查");
    assert_eq!(multi.title, "写周报");
    assert!(multi.description.contains("第二行说明"));
    drop(db);
    cleanup(&dir);
}

#[test]
fn list_filters_and_limits() {
    let (dir, db) = temp_db("list");
    for i in 0..3 {
        submit(&db, input(&format!("c-inbox-{i}"), "idea", "想法")).expect("提交");
    }
    let r = submit(&db, input("c-task", "task", "任务")).expect("提交");
    assert_eq!(r.status, "converted");

    let inbox = list(&db, Some("inbox"), None, None, None, None).expect("列表");
    assert_eq!(inbox.len(), 3);
    assert!(inbox.iter().all(|i| i.status == "inbox"));
    let all = list(&db, None, None, None, None, None).expect("列表");
    assert_eq!(all.len(), 4);
    let all_explicit = list(&db, Some("all"), None, None, None, None).expect("列表");
    assert_eq!(all_explicit.len(), 4);
    let page = list(&db, None, None, None, Some(2), Some(1)).expect("分页");
    assert_eq!(page.len(), 2);
    // 非法状态拒绝
    assert!(matches!(
        list(&db, Some("bogus"), None, None, None, None),
        Err(AppError::Validation(_))
    ));
    // 上限夹取：请求超大 limit 不应报错
    let capped = list(&db, None, None, None, Some(9999), None).expect("夹取上限");
    assert_eq!(capped.len(), 4);
    // 类型 + 搜索 + 状态组合；% 按字面量
    let ideas = list(&db, None, Some("idea"), None, None, None).expect("按类型");
    assert_eq!(ideas.len(), 3);
    let hit = list(&db, None, None, Some("想法"), None, None).expect("搜索正文");
    assert_eq!(hit.len(), 3);
    let miss = list(&db, None, None, Some("%"), None, None).expect("字面量搜索");
    assert_eq!(miss.len(), 0);
    assert!(matches!(
        list(&db, None, Some("bogus"), None, None, None),
        Err(AppError::Validation(_))
    ));
    assert_eq!(get(&db, &all[0].id).expect("按 ID 读取").id, all[0].id);
    assert!(matches!(get(&db, "missing"), Err(AppError::NotFound(_))));
    drop(db);
    cleanup(&dir);
}

#[test]
fn last_type_setting_and_state() {
    let (dir, db) = temp_db("settings");
    assert_eq!(last_type(&db), "task", "缺失时回退 task");
    set_last_type(&db, "todo").expect("写设置");
    assert_eq!(last_type(&db), "todo");
    assert_eq!(state(&db).expect("状态").last_type, "todo");
    assert!(matches!(
        set_last_type(&db, "bogus"),
        Err(AppError::Validation(_))
    ));
    // 直接写非法值：读取时回退默认，不 panic
    db.set_setting(SETTING_LAST_TYPE, serde_json::Value::String("bogus".into()))
        .expect("写设置");
    assert_eq!(last_type(&db), "task");
    drop(db);
    cleanup(&dir);
}
