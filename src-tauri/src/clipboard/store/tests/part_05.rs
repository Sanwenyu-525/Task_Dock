//! 剪贴板持久化测试分片 5/8。

use super::*;

#[test]
fn paste_job_records_per_item_state_and_uncertain_bucket() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
    let b = record_capture(&db, &root.0, &text_payload("二"), &s).unwrap();
    let ids = vec![a.item.id.clone(), b.item.id.clone()];
    let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
    seed_paste_items(&db, &job, &ids, 0).unwrap();
    record_paste_item_state(&db, &job, &a.item.id, "preparing", None).unwrap();
    record_paste_item_state(&db, &job, &a.item.id, "input_sent", None).unwrap();
    record_paste_item_state(&db, &job, &a.item.id, "unverified", Some("无接收信号")).unwrap();
    record_paste_item_state(&db, &job, &b.item.id, "uncertain", Some("按键发送失败"))
        .unwrap();
    let rows = list_paste_items(&db, &job).unwrap();
    assert_eq!(rows.len(), 2, "每个条目都要有独立状态行");
    assert_eq!(rows[0].position, 0, "原始顺序必须保留");
    assert_eq!(rows[0].state, "unverified");
    assert!(rows[0].key_sent, "发过按键的条目必须记录 key_sent");
    assert!(!rows[0].retry_safe, "发过按键的条目不得标为可安全重试");
    assert!(rows[0].finished_at.is_some());
    assert_eq!(rows[1].position, 1);
    assert_eq!(rows[1].state, "uncertain");
    // uncertain 的定义是「按键可能已经发出、也可能没有」：保守记录 key_sent=1，
    // 宁可阻止自动重发也不能把可能已送达的条目当没发过。旧断言要求 !key_sent，
    // 与 v55 的状态机语义矛盾（该断言在本轮统一测试里第一次被真正执行到）。
    assert!(
        rows[1].key_sent,
        "结果不确定的条目必须按「可能已发送」记录，否则会被当安全重试"
    );
    assert!(!rows[1].retry_safe, "不确定项不得标为可安全重试");

    finish_paste_job(
        &db,
        &job,
        "failed",
        1,
        &[],
        std::slice::from_ref(&b.item.id),
        "1 项结果不确定",
        false,
    )
    .unwrap();
    let job_row = get_paste_job(&db, &job).unwrap();
    assert_eq!(
        job_row.uncertain_items,
        vec![b.item.id.clone()],
        "不确定项单列保存，resume 不会自动重发"
    );
    assert!(job_row.remaining_items.is_empty());
    assert_eq!(job_row.status, "failed");
}
#[test]
fn dispatching_items_survive_crash_as_uncertain_and_never_auto_resend() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
    let b = record_capture(&db, &root.0, &text_payload("二"), &s).unwrap();
    let ids = vec![a.item.id.clone(), b.item.id.clone()];
    let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
    seed_paste_items(&db, &job, &ids, 0).unwrap();

    // 模拟「SendInput 之后、落库之前进程被杀」：数据库里只有 dispatching 这条锚点。
    record_paste_step(
        &db,
        &job,
        0,
        &ids,
        &a.item.id,
        "dispatching",
        Some("Ctrl+V 即将发送"),
    )
    .unwrap();
    let row = &list_paste_items(&db, &job).unwrap()[0];
    assert_eq!(row.state, "dispatching");
    assert!(
        !row.retry_safe,
        "正在发送的条目绝不能标成可安全重试"
    );
    assert!(
        row.dispatch_started_at.is_some(),
        "必须记下投递时刻，崩溃后据此判断可能已送达"
    );

    // 应用重启：运行中任务被收尾，dispatching 项转 uncertain 并进不确定集合。
    assert_eq!(interrupt_stale_paste_jobs(&db).unwrap(), 1);
    let job_row = get_paste_job(&db, &job).unwrap();
    assert_eq!(job_row.status, "interrupted");
    assert_eq!(job_row.uncertain_items, vec![a.item.id.clone()]);
    let rows = list_paste_items(&db, &job).unwrap();
    assert_eq!(rows[0].state, "uncertain");
    assert!(!rows[0].retry_safe);
    assert!(
        job_row.remaining_items.contains(&a.item.id),
        "剩余队列仍保留该项：是否重发必须由用户显式决定，而不是自动重发"
    );
}
#[test]
fn finish_paste_job_merges_historical_uncertain_instead_of_overwriting() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let first = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
    let second = record_capture(&db, &root.0, &text_payload("二"), &s).unwrap();
    let ids = vec![first.item.id.clone(), second.item.id.clone()];
    let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
    seed_paste_items(&db, &job, &ids, 0).unwrap();

    // 第一轮：第 1 项结果不确定。
    finish_paste_job(
        &db,
        &job,
        "failed",
        0,
        std::slice::from_ref(&second.item.id),
        std::slice::from_ref(&first.item.id),
        "第 1 项不确定",
        false,
    )
    .unwrap();
    // 第二轮续跑：只剩第 2 项，本轮没有新的不确定项。
    let total = finish_paste_job(
        &db,
        &job,
        "completed",
        1,
        &[],
        &[],
        "续跑完成",
        false,
    )
    .unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert_eq!(
        row.uncertain_items,
        vec![first.item.id.clone()],
        "续跑不得用空集合覆盖上一轮的不确定项"
    );
    assert_eq!(total, 1, "事件与 UI 必须报告累计未解决数量");
}
#[test]
fn resolve_uncertain_resend_restores_original_order() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let a = record_capture(&db, &root.0, &text_payload("一"), &s).unwrap();
    let b = record_capture(&db, &root.0, &text_payload("二"), &s).unwrap();
    let c = record_capture(&db, &root.0, &text_payload("三"), &s).unwrap();
    let ids = vec![a.item.id.clone(), b.item.id.clone(), c.item.id.clone()];
    let job = create_paste_job(&db, "", "记事本", "notepad.exe", &ids).unwrap();
    seed_paste_items(&db, &job, &ids, 0).unwrap();
    finish_paste_job(
        &db,
        &job,
        "failed",
        2,
        std::slice::from_ref(&b.item.id),
        std::slice::from_ref(&a.item.id),
        "第 1 项不确定",
        false,
    )
    .unwrap();

    // 用户确认「没收到，重发」：第 1 项回到待处理队列，并且按原始顺序排在前面。
    resolve_uncertain_item(&db, &job, &a.item.id, "resend").unwrap();
    let row = get_paste_job(&db, &job).unwrap();
    assert!(row.uncertain_items.is_empty());
    assert_eq!(row.remaining_items, vec![a.item.id.clone(), b.item.id.clone()]);
    assert_eq!(row.status, "paused", "重发需要用户再点继续，不自动开跑");

    // 未在不确定集合里的条目不能被当成不确定项处置。
    assert!(
        resolve_uncertain_item(&db, &job, &c.item.id, "resend").is_err(),
        "不在不确定集合的条目必须拒绝处置"
    );
}
#[test]
fn html_raw_is_preserved_while_preview_stays_clean() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let mut p = text_payload("正文");
    p.kind = "html".into();
    p.html =
        "<div onclick=\"x()\">正文<script>alert(1)</script><style>.a{color:red}</style></div>"
            .into();
    let a = record_capture(&db, &root.0, &p, &s).unwrap();
    // 原文原样保留：复制富文本要还原用户当时复制到的格式，采集侧不做破坏性改写
    assert!(a.item.html.contains("<script"), "原始 HTML 必须原样保留");
    assert!(a.item.html.contains("<style"), "样式块不能被采集侧删除");
    assert!(a.item.html.contains("onclick"), "属性也不在采集侧剥离");
    // 但摘要/标题只从净化视图派生，不吸收脚本与样式正文
    assert!(!a.item.preview.contains("alert"), "预览不得混入脚本正文");
    assert!(!a.item.title.contains("alert"), "标题不得混入脚本正文");
    assert!(a.item.preview.contains("正文"));
    // 去重键按净化视图规范化：同一内容重复复制不会新增条目（升级前后一致）
    let b = record_capture(&db, &root.0, &p, &s).unwrap();
    assert!(!b.created, "同一条富文本必须命中去重而不是新增");
    assert_eq!(b.item.id, a.item.id);
    assert_eq!(
        count_items(&db, &ClipboardFilter::default()).unwrap(),
        1,
        "去重后只应有一条记录"
    );
}
#[test]
fn record_capture_replaces_source_snapshot_atomically() {
    let db = Db::open_in_memory().unwrap();
    let root = TempRoot::new();
    let s = settings();
    let text = "跨应用重复复制 · 来源快照";

    let first = record_capture(
        &db,
        &root.0,
        &with_source(text, "chrome.exe", "OpenCode Console", "owner"),
        &s,
    )
    .unwrap();
    assert!(first.created);
    let id = first.item.id.clone();
    assert_eq!(first.item.source_app, "chrome.exe");
    assert_eq!(first.item.source_title, "OpenCode Console");
    assert_eq!(first.item.source_kind, "owner");

    // 同来源重复采集：三字段保持，次数递增
    let same = record_capture(
        &db,
        &root.0,
        &with_source(text, "chrome.exe", "OpenCode Console", "owner"),
        &s,
    )
    .unwrap();
    assert!(!same.created);
    assert_eq!(same.item.copy_count, 2);
    assert_eq!(
        (
            same.item.source_app.as_str(),
            same.item.source_title.as_str(),
            same.item.source_kind.as_str()
        ),
        ("chrome.exe", "OpenCode Console", "owner")
    );

    // Chrome → Snipaste，且新标题为空：旧标题必须被清掉，不能拼成混合快照
    let snip = record_capture(
        &db,
        &root.0,
        &with_source(text, "snipaste.exe", "", "owner"),
        &s,
    )
    .unwrap();
    assert_eq!(snip.item.source_app, "snipaste.exe");
    assert_eq!(snip.item.source_title, "", "新标题为空时不得保留旧标题");
    assert_eq!(snip.item.source_kind, "owner");
    assert_source_consistent(&snip.item, "Chrome→Snipaste");

    // Snipaste → Chrome：应用、标题、识别方式全部来自新采集
    let chrome = record_capture(
        &db,
        &root.0,
        &with_source(text, "chrome.exe", "OpenCode Console", "foreground"),
        &s,
    )
    .unwrap();
    assert_eq!(
        (
            chrome.item.source_app.as_str(),
            chrome.item.source_title.as_str(),
            chrome.item.source_kind.as_str()
        ),
        ("chrome.exe", "OpenCode Console", "foreground")
    );

    // owner → foreground / foreground → owner：识别方式随同一次快照更新
    let owner = record_capture(
        &db,
        &root.0,
        &with_source(text, "chrome.exe", "OpenCode Console", "owner"),
        &s,
    )
    .unwrap();
    assert_eq!(owner.item.source_kind, "owner");

    // 已知 → unknown：保守保留可信旧来源，不制造虚假来源
    let unknown = record_capture(
        &db,
        &root.0,
        &with_source(text, "unknown", "", "unknown"),
        &s,
    )
    .unwrap();
    assert_eq!(unknown.item.source_app, "chrome.exe");
    assert_eq!(unknown.item.source_title, "OpenCode Console");
    assert_eq!(unknown.item.source_kind, "owner");

    // 空串来源同理不得覆盖
    let blank = record_capture(&db, &root.0, &with_source(text, "", "", ""), &s).unwrap();
    assert_eq!(blank.item.source_app, "chrome.exe");

    // unknown → 已知：可信来源恢复
    let known = record_capture(
        &db,
        &root.0,
        &with_source(text, "msedge.exe", "Edge 窗口", "owner"),
        &s,
    )
    .unwrap();
    assert_eq!(
        (
            known.item.source_app.as_str(),
            known.item.source_title.as_str(),
            known.item.source_kind.as_str()
        ),
        ("msedge.exe", "Edge 窗口", "owner")
    );

    // 应用已知但识别方式缺失（进行中的半快照）不得覆盖旧快照
    let half = record_capture(
        &db,
        &root.0,
        &with_source(text, "notepad.exe", "记事本", ""),
        &s,
    )
    .unwrap();
    assert_eq!(half.item.source_app, "msedge.exe");

    // 旧记录 source_kind="" 时，新可信采集必须补齐识别方式
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE clipboard_items SET source_app = 'legacy.exe', source_title = '旧标题',
                source_kind = '' WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    })
    .unwrap();
    let legacy = record_capture(
        &db,
        &root.0,
        &with_source(text, "code.exe", "VS Code", "owner"),
        &s,
    )
    .unwrap();
    assert_eq!(
        (
            legacy.item.source_app.as_str(),
            legacy.item.source_title.as_str(),
            legacy.item.source_kind.as_str()
        ),
        ("code.exe", "VS Code", "owner"),
        "旧记录缺失识别方式时，新快照应完整替换三字段"
    );
    assert_eq!(legacy.item.copy_count, 10, "每次重复采集都必须计入次数");
    assert_eq!(
        count_items(&db, &ClipboardFilter::default()).unwrap(),
        1,
        "来源变化不得改变内容去重：同内容始终只有一条"
    );
    let hash: String = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT content_hash FROM clipboard_items WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(
        hash,
        engine::hash_of(&normalize(&with_source(text, "chrome.exe", "x", "owner"))),
        "来源字段不参与内容去重哈希"
    );
    assert_source_consistent(&legacy.item, "最终快照");
}
#[test]
fn reconcile_source_snapshot_is_pure_and_snapshot_wide() {
    let prev = ("chrome.exe", "OpenCode Console", "owner");
    assert_eq!(
        reconcile_source_snapshot(prev, ("snipaste.exe", "", "owner")),
        ("snipaste.exe".into(), "".into(), "owner".into()),
        "新标题为空也必须整体替换，不能保留旧标题"
    );
    assert_eq!(
        reconcile_source_snapshot(prev, ("unknown", "", "unknown")),
        (
            "chrome.exe".into(),
            "OpenCode Console".into(),
            "owner".into()
        ),
        "unknown 不得覆盖已识别来源"
    );
    assert_eq!(
        reconcile_source_snapshot(prev, ("", "", "")),
        (
            "chrome.exe".into(),
            "OpenCode Console".into(),
            "owner".into()
        )
    );
    assert_eq!(
        reconcile_source_snapshot(prev, ("notepad.exe", "记事本", "unknown")),
        (
            "chrome.exe".into(),
            "OpenCode Console".into(),
            "owner".into()
        ),
        "识别方式缺失的半快照不构成可替换来源"
    );
    assert_eq!(
        reconcile_source_snapshot(
            ("legacy.exe", "旧标题", ""),
            ("code.exe", "VS Code", "foreground")
        ),
        ("code.exe".into(), "VS Code".into(), "foreground".into()),
        "旧记录缺 kind 时可被新快照补齐"
    );
}
