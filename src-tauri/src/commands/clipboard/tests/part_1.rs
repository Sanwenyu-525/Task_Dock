//! commands/clipboard 测试分片 1。

use super::*;

#[test]
fn save_path_accepts_absolute_png() {
    assert!(validate_save_path(r"D:\out\clip.png").is_ok());
    assert!(validate_save_path(r"  D:\out\CLIP.PNG  ").is_ok());
}


#[test]
fn save_path_rejects_empty_relative_and_wrong_ext() {
    assert!(validate_save_path("").is_err());
    assert!(validate_save_path("   ").is_err());
    assert!(validate_save_path("clip.png").is_err());
    assert!(validate_save_path(r"D:\out\clip.jpg").is_err());
    assert!(validate_save_path(r"D:\out\clip").is_err());
}


#[test]
fn save_slots_are_bounded_and_released() {
    save_slots_are_bounded_and_released_impl();
}


/// 并发抢占：配额上限是硬上界，超额请求全部收到 Overloaded，不会排队等待。
#[test]
fn quota_is_bounded_under_concurrent_acquire() {
    // 函数级 static：测试并行执行时也不会与其他用例共享计数器。
    static ACTIVE: AtomicUsize = AtomicUsize::new(0);
    static QUOTA: Quota = Quota {
        active: &ACTIVE,
        limit: 3,
        busy: "测试任务过多",
    };

    let held: Vec<QuotaGuard> = (0..3)
        .map(|_| QUOTA.acquire().expect("配额内应可用"))
        .collect();
    let barrier = Arc::new(Barrier::new(9)); // 8 个竞争线程 + 主线程
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                barrier.wait();
                QUOTA.acquire().map(|_| ())
            })
        })
        .collect();
    barrier.wait();
    for handle in handles {
        let result = handle.join().expect("竞争线程不应 panic");
        assert!(
            matches!(result, Err(AppError::Overloaded(_))),
            "满额后并发请求必须被明确拒绝，实际: {result:?}"
        );
    }
    assert_eq!(ACTIVE.load(Ordering::SeqCst), 3, "拒绝不得改变已占用配额");

    drop(held);
    assert_eq!(ACTIVE.load(Ordering::SeqCst), 0, "全部归还后计数必须归零");
    assert!(QUOTA.acquire().is_ok(), "配额归还后必须恢复可获取");
}


/// 后台任务 panic 展开时，配额仍必须归还，不能永久占死。
#[test]
fn quota_is_released_when_holder_panics() {
    static ACTIVE: AtomicUsize = AtomicUsize::new(0);
    static QUOTA: Quota = Quota {
        active: &ACTIVE,
        limit: 1,
        busy: "测试任务过多",
    };

    let result = std::thread::spawn(|| {
        let _slot = QUOTA.acquire().expect("唯一配额应可用");
        panic!("模拟后台任务 panic");
    })
    .join();
    assert!(result.is_err(), "线程应因 panic 结束");
    assert_eq!(ACTIVE.load(Ordering::SeqCst), 0, "panic 展开后配额必须归还");
    assert!(QUOTA.acquire().is_ok(), "panic 后必须能重新获取配额");
}


/// 导出成功审计只含目标类型/条目数/图片数，不得写入目录、文件名或正文。
#[test]
fn export_audit_omits_paths_and_content() {
    let db = crate::db::Db::open_in_memory().unwrap();
    let pkg = ExportPackage {
        dir: r"C:\Users\secret\clipboard-exports\uuid".into(),
        markdown_path: r"C:\Users\secret\clipboard-exports\uuid\clipboard.md".into(),
        manifest_path: r"C:\Users\secret\clipboard-exports\uuid\manifest.json".into(),
        files: vec![
            r"C:\Users\secret\clipboard-exports\uuid\clipboard.md".into(),
            r"C:\Users\secret\clipboard-exports\uuid\manifest.json".into(),
            r"C:\Users\secret\clipboard-exports\uuid\image-01.png".into(),
        ],
        item_count: 3,
        summary: "secret clipboard text".into(),
        warnings: vec!["secret warning".into()],
    };
    audit_export_outcome(&db, "group", &Ok(pkg));

    let page = security_audit::list_page(
        &db,
        security_audit::AuditFilter {
            category: Some(CATEGORY_CLIPBOARD.into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 1);
    let item = &page.items[0];
    assert_eq!(item.event_type, EVENT_CLIPBOARD_EXPORT_SUCCEEDED);
    assert_eq!(item.result, RESULT_OK);
    assert_eq!(item.action, "export_agent");
    assert_eq!(
        item.reason_code.as_deref(),
        Some("target=group;items=3;images=1;confirmed=1")
    );
    let detail = item.reason_code.as_deref().unwrap_or_default();
    assert!(
        !detail.contains("secret") && !detail.contains("clipboard.md"),
        "审计明细不得包含路径/文件名/正文: {detail}"
    );
}


/// 拒绝导出也必须审计，但不得记录 token、目标 ID、路径或正文。
#[test]
fn denied_export_is_audited_without_token_or_target_id() {
    let db = crate::db::Db::open_in_memory().unwrap();
    audit_export_denied(
        &db,
        "group",
        &AppError::Validation("缺少有效的导出确认，请先预览再导出".into()),
    );
    let page = security_audit::list_page(
        &db,
        security_audit::AuditFilter {
            category: Some(CATEGORY_CLIPBOARD.into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 1);
    let item = &page.items[0];
    assert_eq!(item.event_type, EVENT_CLIPBOARD_EXPORT_FAILED);
    assert_eq!(item.result, RESULT_FAILED);
    let detail = item.reason_code.as_deref().unwrap_or_default();
    assert_eq!(detail, "target=group;gate=denied;code=VALIDATION_ERROR");
    assert!(!detail.contains("token"), "不得记录确认 token");
    assert!(!detail.contains("g1"), "不得记录目标 ID");
}


/// 失败与清理审计同样只保留错误码/计数，不写具体目录。
#[test]
fn export_and_purge_failure_audit_omit_paths() {
    let db = crate::db::Db::open_in_memory().unwrap();
    let failed: AppResult<ExportPackage> = Err(AppError::Agent(
        r"write failed: C:\Users\secret\clipboard-exports\uuid".into(),
    ));
    audit_export_outcome(&db, "item", &failed);
    audit_purge_outcome(
        &db,
        7,
        &Ok(agent_bridge::ExportPurgeReport {
            removed: 2,
            skipped: 1,
            failed: 1,
            bytes: 42,
        }),
    );

    let page = security_audit::list_page(
        &db,
        security_audit::AuditFilter {
            category: Some(CATEGORY_CLIPBOARD.into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 2);
    let details: Vec<&str> = page
        .items
        .iter()
        .filter_map(|i| i.reason_code.as_deref())
        .collect();
    assert!(details.iter().all(|d| !d.contains("secret")));
    assert!(details.iter().all(|d| !d.contains("clipboard-exports")));
    assert!(details
        .iter()
        .any(|d| d.starts_with("retentionDays=7;removed=2")));
    assert!(details.iter().any(|d| d.ends_with(";trigger=manual")));
}


/// 启动自动清理审计必须可与手动清理区分，且仍只含计数。
#[test]
fn startup_purge_audit_marks_trigger() {
    let db = crate::db::Db::open_in_memory().unwrap();
    audit_purge_outcome_triggered(
        &db,
        30,
        &Ok(agent_bridge::ExportPurgeReport {
            removed: 1,
            skipped: 0,
            failed: 0,
            bytes: 9,
        }),
        "startup",
    );
    let page = security_audit::list_page(
        &db,
        security_audit::AuditFilter {
            category: Some(CATEGORY_CLIPBOARD.into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(
        page.items[0].reason_code.as_deref(),
        Some("retentionDays=30;removed=1;failed=0;skipped=0;trigger=startup")
    );
}


/// 批量状态语义与 200 条上限：保留输入顺序，存在的报 ok、缺失的报 missing。
#[test]
fn path_states_keeps_order_and_truncates_to_200() {
    let dir = TempDir::new("path-status");
    let existing = dir.path.join("exists.png");
    std::fs::write(&existing, b"x").expect("写入测试文件");
    let existing = existing.display().to_string();
    let missing = dir.path.join("missing.png").display().to_string();

    let states = path_states(vec![
        format!("  {existing}  "), // 前后空白应被裁剪
        missing.clone(),
    ]);
    assert_eq!(states, vec!["ok".to_string(), "missing".to_string()]);

    // 超过 200 条只处理前 200 条（防止滥用），且前两条语义不变。
    let mut paths = vec![existing, missing];
    paths.extend((0..204).map(|i| format!(r"C:\definitely-missing-{i}.png")));
    assert_eq!(paths.len(), 206);
    let states = path_states(paths);
    assert_eq!(states.len(), 200, "超过上限必须截断到 200 条");
    assert_eq!(states[0], "ok");
    assert_eq!(states[1], "missing");
}

// ── 第三轮：copy_files_impl 扫描纯逻辑（不触碰系统剪贴板） ──


#[test]
fn files_scan_pure_files_all_exist_is_complete() {
    let dir = TempDir::new("files-ok");
    let a = dir.path.join("a.txt");
    let b = dir.path.join("b.pdf");
    std::fs::write(&a, b"x").unwrap();
    std::fs::write(&b, b"y").unwrap();
    let items = vec![
        test_item(KIND_FILES, vec![a.display().to_string()]),
        test_item(KIND_FILES, vec![b.display().to_string()]),
    ];
    let scan = scan_files_items(&items, |_| None);
    assert_eq!(scan.paths.len(), 2);
    assert!(!scan.skipped);
    assert!(scan.warnings.is_empty());
    assert_eq!(scan.image_total, 0);
    assert_eq!(scan.image_copied, 0);
    assert_eq!((scan.image_total - scan.image_copied), 0);
}

