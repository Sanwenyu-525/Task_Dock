//! 暂存架单元测试：路径安全、生命周期、引用/托管、配额、清理、分组与备份。分片 02/05。

use super::*;

// ── 更新 / 分组 ─────────────────────────────────────────────

#[test]
fn group_lifecycle_and_builtin_protection() {
    let db = Db::open_in_memory().unwrap();
    let groups = list_groups(&db).unwrap();
    assert_eq!(groups.len(), 3, "v22 迁移种子化三个内置分组");
    assert!(groups.iter().any(|g| g.id == "shelf-default"));

    let g = group_create(&db, "周会材料").unwrap();
    assert!(!g.builtin);
    assert!(group_create(&db, "周会材料").is_err(), "重名分组必须拒绝");

    group_rename(&db, &g.id, "评审材料").unwrap();
    let names: Vec<String> = list_groups(&db)
        .unwrap()
        .into_iter()
        .map(|x| x.name)
        .collect();
    assert!(names.contains(&"评审材料".to_string()));

    // 条目归位：删分组后条目进默认分组
    let item = add_text(&db, "便签", "manual", Some(&g.id)).unwrap();
    group_delete(&db, &g.id).unwrap();
    let moved = get_item(&db, &item.id).unwrap();
    assert_eq!(moved.group_id.as_deref(), Some("shelf-default"));
    assert!(group_delete(&db, "shelf-default").is_err());
    assert!(group_delete(&db, "不存在的分组").is_err());
}

#[test]
fn group_visuals_reorder_and_batch_assign_v2() {
    let db = Db::open_in_memory().unwrap();
    let g = group_create(&db, "V2 分区").unwrap();
    let a = add_text(&db, "条目 A", "manual", Some(&g.id)).unwrap();
    let b = add_text(&db, "条目 B", "manual", Some(&g.id)).unwrap();
    let c = add_text(&db, "条目 C", "manual", None).unwrap();

    // 列表统计：文本条目计入 file_count，不误算 folder_count。
    let listed = list_groups(&db)
        .unwrap()
        .into_iter()
        .find(|group| group.id == g.id)
        .expect("新分区应出现在列表");
    assert_eq!(listed.file_count, 2);
    assert_eq!(listed.folder_count, 0);

    group_update_appearance(&db, &g.id, "star", "amber").unwrap();
    assert!(group_update_appearance(&db, &g.id, "不存在的图标", "neutral").is_err());
    let listed = list_groups(&db)
        .unwrap()
        .into_iter()
        .find(|group| group.id == g.id)
        .unwrap();
    assert_eq!(listed.icon_key, "star");
    assert_eq!(listed.color_token, "amber");

    // 批量归组：一次事务移动三条，再一次性移回未分组。
    let report = group_assign_many(
        &db,
        &[a.id.clone(), b.id.clone(), c.id.clone()],
        Some(&g.id),
    )
    .unwrap();
    assert_eq!(report.assigned, 3);
    assert!(report.rejected.is_empty());
    for id in [&a.id, &b.id, &c.id] {
        assert_eq!(
            get_item(&db, id.as_str()).unwrap().group_id.as_deref(),
            Some(g.id.as_str())
        );
    }
    let back = group_assign_many(&db, &[a.id.clone(), b.id.clone(), c.id.clone()], None).unwrap();
    assert_eq!(back.assigned, 3);
    for id in [&a.id, &b.id, &c.id] {
        assert_eq!(get_item(&db, id.as_str()).unwrap().group_id, None);
    }
    // 缺失条目进入 rejected 报告，不整体失败；已存在条目照常归属。
    let mixed = group_assign_many(&db, &[a.id.clone(), "缺失条目".into()], Some(&g.id)).unwrap();
    assert_eq!(mixed.assigned, 1);
    assert_eq!(mixed.rejected.len(), 1);
    assert_eq!(mixed.rejected[0].id, "缺失条目");
    assert_eq!(get_item(&db, &a.id).unwrap().group_id.as_deref(), Some(g.id.as_str()));

    // 完整重排：默认分区必须留在第一位；其余分区可互换，顺序落库。
    let mut ids: Vec<String> = list_groups(&db)
        .unwrap()
        .into_iter()
        .map(|x| x.id)
        .collect();
    assert_eq!(ids[0], "shelf-default");
    let last = ids.len() - 1;
    ids.swap(1, last);
    group_reorder(&db, &ids).unwrap();
    let after: Vec<String> = list_groups(&db)
        .unwrap()
        .into_iter()
        .map(|x| x.id)
        .collect();
    assert_eq!(after, ids);
    assert_eq!(after[0], "shelf-default");

    // 默认分区被拖离第一位必须拒绝。
    let mut moved_default = after.clone();
    moved_default.swap(0, 1);
    assert!(group_reorder(&db, &moved_default).is_err());
    // 遗漏分区必须拒绝。
    assert!(
        group_reorder(&db, &ids[..ids.len() - 1]).is_err(),
        "遗漏分区必须拒绝"
    );
}

#[test]
fn update_patch_and_expire_validation() {
    let db = Db::open_in_memory().unwrap();
    let item = add_text(&db, "待办内容", "manual", None).unwrap();
    let updated = update(
        &db,
        &item.id,
        &UpdatePatch {
            favorite: Some(true),
            pinned: Some(true),
            expire_at: Some(Some("2026-12-01T00:00:00Z".into())),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(updated.favorite && updated.pinned);
    assert_eq!(updated.expire_at.as_deref(), Some("2026-12-01T00:00:00Z"));
    assert!(update(
        &db,
        &item.id,
        &UpdatePatch {
            expire_at: Some(Some("不是时间".into())),
            ..Default::default()
        },
    )
    .is_err());
    assert!(update(&db, "不存在", &UpdatePatch::default()).is_err());
}

// ── 删除保护 / 清空 ─────────────────────────────────────────

#[test]
fn delete_skips_protected_unless_confirmed() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "keep.bin", b"keep");
    let item = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "drag", None).unwrap();
    update(
        &db,
        &item.id,
        &UpdatePatch {
            favorite: Some(true),
            ..Default::default()
        },
    )
    .unwrap();

    let r = delete_items(&db, &tmp.shelf(), &[item.id.clone()], false).unwrap();
    assert_eq!(r.deleted, 0);
    assert_eq!(r.skipped, 1);
    assert!(get_item(&db, &item.id).is_ok(), "收藏条目默认保护");

    let r2 = delete_items(&db, &tmp.shelf(), &[item.id.clone()], true).unwrap();
    assert_eq!(r2.deleted, 1);
    assert!(get_item(&db, &item.id).is_err());
}

#[test]
fn delete_mixed_favorite_and_pinned_items_reports_each_protected_item_once() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let normal = add_text(&db, "普通条目", "manual", None).unwrap();
    let favorite = add_text(&db, "收藏条目", "manual", None).unwrap();
    let pinned = add_text(&db, "置顶条目", "manual", None).unwrap();
    let both = add_text(&db, "收藏且置顶", "manual", None).unwrap();
    for (item, favorite, pinned) in [
        (&favorite, true, false),
        (&pinned, false, true),
        (&both, true, true),
    ] {
        update(
            &db,
            &item.id,
            &UpdatePatch {
                favorite: Some(favorite),
                pinned: Some(pinned),
                ..Default::default()
            },
        )
        .unwrap();
    }

    let ids = [
        normal.id.clone(),
        favorite.id.clone(),
        pinned.id.clone(),
        both.id.clone(),
    ];
    let report = delete_items(&db, &tmp.shelf(), &ids, false).unwrap();
    assert_eq!(report.deleted, 1);
    assert_eq!(report.skipped, 3, "收藏且置顶的条目只计一次");
    assert!(get_item(&db, &normal.id).is_err());
    assert!(get_item(&db, &favorite.id).unwrap().favorite);
    assert!(get_item(&db, &pinned.id).unwrap().pinned);
    let kept_both = get_item(&db, &both.id).unwrap();
    assert!(kept_both.favorite && kept_both.pinned);

    let confirmed = delete_items(
        &db,
        &tmp.shelf(),
        &[favorite.id.clone(), pinned.id.clone(), both.id.clone()],
        true,
    )
    .unwrap();
    assert_eq!(confirmed.deleted, 3);
    assert_eq!(confirmed.skipped, 0);
    assert_eq!(stats(&db, &tmp.shelf()).unwrap().total, 0);
}

#[test]
fn clear_keeps_protected_items_and_reports_the_remaining_database_count() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let normal = add_text(&db, "普通条目", "manual", None).unwrap();
    let favorite = add_text(&db, "收藏条目", "manual", None).unwrap();
    let pinned = add_text(&db, "置顶条目", "manual", None).unwrap();
    let both = add_text(&db, "收藏且置顶", "manual", None).unwrap();
    for (item, favorite, pinned) in [
        (&favorite, true, false),
        (&pinned, false, true),
        (&both, true, true),
    ] {
        update(
            &db,
            &item.id,
            &UpdatePatch {
                favorite: Some(favorite),
                pinned: Some(pinned),
                ..Default::default()
            },
        )
        .unwrap();
    }

    let report = clear(&db, &tmp.shelf(), false).unwrap();
    assert_eq!(report.deleted, 1);
    assert_eq!(report.skipped, 3);
    assert_eq!(stats(&db, &tmp.shelf()).unwrap().total, 3);
    assert!(get_item(&db, &normal.id).is_err());
    assert!(get_item(&db, &favorite.id).is_ok());
    assert!(get_item(&db, &pinned.id).is_ok());
    assert!(get_item(&db, &both.id).is_ok());

    let confirmed = clear(&db, &tmp.shelf(), true).unwrap();
    assert_eq!(confirmed.deleted, 3);
    assert_eq!(confirmed.skipped, 0);
    assert_eq!(stats(&db, &tmp.shelf()).unwrap().total, 0);
}

#[test]
fn delete_handles_empty_missing_duplicate_and_large_id_sets() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();

    let empty = delete_items(&db, &tmp.shelf(), &[], false).unwrap();
    assert_eq!(empty.deleted, 0);
    assert_eq!(empty.skipped, 0);

    let missing = delete_items(&db, &tmp.shelf(), &["missing-id".into()], false).unwrap();
    assert_eq!(missing.deleted, 0);
    assert_eq!(missing.skipped, 0);

    let one = add_text(&db, "重复 ID", "manual", None).unwrap();
    let duplicate =
        delete_items(&db, &tmp.shelf(), &[one.id.clone(), one.id.clone()], false).unwrap();
    assert_eq!(duplicate.deleted, 1);
    assert_eq!(duplicate.skipped, 0);

    let ids = (0..1_050)
        .map(|i| {
            add_text(&db, &format!("批量条目 {i}"), "manual", None)
                .unwrap()
                .id
        })
        .collect::<Vec<_>>();
    let large = delete_items(&db, &tmp.shelf(), &ids, false).unwrap();
    assert_eq!(large.deleted, 1_050);
    assert_eq!(large.skipped, 0);
    assert_eq!(stats(&db, &tmp.shelf()).unwrap().total, 0);
}

#[test]
fn delete_reports_managed_file_cleanup_failure_after_database_delete() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let source = write_source(&tmp.0, "托管源.bin", b"bytes");
    let item = add_managed(&db, &tmp.shelf(), &source.to_string_lossy(), "drag", None).unwrap();
    let managed = tmp.shelf().join(item.managed_path.as_deref().unwrap());
    std::fs::remove_file(&managed).unwrap();
    std::fs::create_dir(&managed).unwrap();

    let report = delete_items(&db, &tmp.shelf(), &[item.id.clone()], false).unwrap();
    assert_eq!(report.deleted, 1);
    assert_eq!(report.failed_files, 1);
    assert!(
        get_item(&db, &item.id).is_err(),
        "清理失败不能伪报为数据库删除失败"
    );
    assert!(managed.is_dir(), "删除失败时必须如实保留磁盘残留");
    assert!(source.exists(), "托管记录删除不得触碰原始文件");
}

// ── 过期清理 ────────────────────────────────────────────────

#[test]
fn cleanup_expired_respects_protection_and_dry_run() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let mut settings = Settings::default();
    settings.shelf_retention_days = 7;

    let a = add_text(&db, "普通旧条目", "manual", None).unwrap();
    let b = add_text(&db, "收藏旧条目", "manual", None).unwrap();
    update(
        &db,
        &b.id,
        &UpdatePatch {
            favorite: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    // 人为把 created_at 拨到 30 天前
    let old = (Utc::now() - Duration::days(30)).to_rfc3339_opts(SecondsFormat::Millis, true);
    db.with_conn(|conn| {
        conn.execute("UPDATE shelf_items SET created_at = ?1", params![&old])?;
        Ok(())
    })
    .unwrap();

    // dry_run：只统计，不删除
    let preview = cleanup_expired(&db, &tmp.shelf(), &settings, true, false).unwrap();
    assert_eq!(preview.candidates, 1, "收藏条目不计入候选");
    assert_eq!(preview.skipped_protected, 1);
    assert!(get_item(&db, &a.id).is_ok());

    // 执行：普通条目删除、收藏保留
    let run = cleanup_expired(&db, &tmp.shelf(), &settings, false, false).unwrap();
    assert_eq!(run.candidates, 1);
    assert!(get_item(&db, &a.id).is_err());
    assert!(get_item(&db, &b.id).is_ok(), "收藏条目永不被自动清理");

    // 显式包含保护：用户确认后可清
    let run2 = cleanup_expired(&db, &tmp.shelf(), &settings, false, true).unwrap();
    assert_eq!(run2.candidates, 1);
    assert!(get_item(&db, &b.id).is_err());
}

/// 场景引用的暂存条目不得被自动过期清理：否则场景文件关联会静默失效。
#[test]
fn cleanup_expired_protects_scene_linked_items() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let mut settings = Settings::default();
    settings.shelf_retention_days = 7;

    let free = add_text(&db, "未关联旧条目", "manual", None).unwrap();
    let linked = add_text(&db, "场景引用旧条目", "manual", None).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET scene_id = 'scene-keep' WHERE id = ?1",
            params![&linked.id],
        )?;
        Ok(())
    })
    .unwrap();
    let old = (Utc::now() - Duration::days(30)).to_rfc3339_opts(SecondsFormat::Millis, true);
    db.with_conn(|conn| {
        conn.execute("UPDATE shelf_items SET created_at = ?1", params![&old])?;
        Ok(())
    })
    .unwrap();

    let preview = cleanup_expired(&db, &tmp.shelf(), &settings, true, false).unwrap();
    assert_eq!(preview.candidates, 1, "场景引用条目不计入候选");
    assert_eq!(preview.skipped_protected, 1);

    let run = cleanup_expired(&db, &tmp.shelf(), &settings, false, false).unwrap();
    assert_eq!(run.candidates, 1);
    assert!(get_item(&db, &free.id).is_err());
    assert!(
        get_item(&db, &linked.id).is_ok(),
        "场景引用条目永不被自动清理"
    );
    let kept = get_item(&db, &linked.id).unwrap();
    assert_eq!(kept.scene_id.as_deref(), Some("scene-keep"));
}

/// 删除事务必须复核场景保护：扫描后条目被关联到场景时，
/// 数据库行与托管文件都不得被删（否则场景引用静默失效且文件丢失）。
#[test]
fn delete_items_rechecks_scene_protection_and_keeps_managed_files() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "源文件.txt", b"managed-bytes");
    let item = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "picker", None).unwrap();
    let managed_abs = tmp
        .shelf()
        .join(item.managed_path.clone().expect("托管条目应有托管路径"));
    assert!(managed_abs.exists());

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET scene_id = 'scene-race' WHERE id = ?1",
            params![&item.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let report = delete_items(&db, &tmp.shelf(), &[item.id.clone()], false).unwrap();
    assert_eq!(report.deleted, 0);
    assert_eq!(report.skipped, 1);
    assert!(get_item(&db, &item.id).is_ok(), "场景引用条目不得被删除");
    assert!(managed_abs.exists(), "数据库行保留时托管文件不得被删");

    // 显式包含保护项才允许删除托管副本；用户原文件始终保留
    let forced = delete_items(&db, &tmp.shelf(), &[item.id.clone()], true).unwrap();
    assert_eq!(forced.deleted, 1);
    assert!(get_item(&db, &item.id).is_err());
    assert!(!managed_abs.exists());
    assert!(src.exists(), "用户原文件始终保留");
}

/// 真实业务链路：托管文件 → 正式场景保存接口关联 → 过期清理保护 → 解绑后恢复资格。
#[test]
fn cleanup_expired_real_scene_link_roundtrip() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let mut settings = Settings::default();
    settings.shelf_retention_days = 7;

    let src = write_source(&tmp.0, "用户原文件.txt", b"keep-me");
    let item = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "picker", None).unwrap();
    let managed_abs = tmp
        .shelf()
        .join(item.managed_path.clone().expect("托管条目应有托管路径"));

    let scene_input =
        |id: Option<String>, shelf_ids: Vec<String>| crate::commands::scenario::ScenarioSaveInput {
            id,
            name: "文件场景".into(),
            icon: None,
            apps: vec![],
            urls: vec![],
            folders: vec![],
            shelf_item_ids: shelf_ids,
            linked_workflow_id: None,
            snapshot_id: None,
        };
    // 正式接口只允许文件/文件夹关联；托管文件条目满足条件
    let scene_id =
        crate::commands::scenario::save(&db, &scene_input(None, vec![item.id.clone()])).unwrap();
    assert_eq!(
        get_item(&db, &item.id).unwrap().scene_id.as_deref(),
        Some(scene_id.as_str())
    );

    let old = (Utc::now() - Duration::days(30)).to_rfc3339_opts(SecondsFormat::Millis, true);
    db.with_conn(|conn| {
        conn.execute("UPDATE shelf_items SET created_at = ?1", params![&old])?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let preview = cleanup_expired(&db, &tmp.shelf(), &settings, true, false).unwrap();
    assert_eq!(preview.candidates, 0, "场景关联条目不进入默认候选");
    assert_eq!(preview.skipped_protected, 1);

    let run = cleanup_expired(&db, &tmp.shelf(), &settings, false, false).unwrap();
    assert_eq!(run.candidates, 0);
    assert!(get_item(&db, &item.id).is_ok());
    assert!(managed_abs.exists(), "场景关联期间托管副本不得被清理");

    // 解绑（正式接口保存空清单）后恢复过期清理资格
    crate::commands::scenario::save(&db, &scene_input(Some(scene_id), vec![])).unwrap();
    assert_eq!(get_item(&db, &item.id).unwrap().scene_id, None);

    let after = cleanup_expired(&db, &tmp.shelf(), &settings, false, false).unwrap();
    assert_eq!(after.candidates, 1, "解绑后应恢复清理资格");
    assert!(get_item(&db, &item.id).is_err());
    assert!(!managed_abs.exists());
    assert!(src.exists(), "用户原文件始终保留");
}

#[test]
fn explicit_expire_at_triggers_cleanup() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let settings = Settings::default();
    let item = add_text(&db, "临时内容", "manual", None).unwrap();
    let past = (Utc::now() - Duration::hours(1)).to_rfc3339_opts(SecondsFormat::Millis, true);
    update(
        &db,
        &item.id,
        &UpdatePatch {
            expire_at: Some(Some(past)),
            ..Default::default()
        },
    )
    .unwrap();
    let run = cleanup_expired(&db, &tmp.shelf(), &settings, false, false).unwrap();
    assert_eq!(run.candidates, 1);
    assert!(get_item(&db, &item.id).is_err());
}

// ── 孤儿文件兜底 ────────────────────────────────────────────

#[test]
fn orphan_files_removed_only_when_unreferenced() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let src = write_source(&tmp.0, "ok.bin", b"data");
    let item = add_managed(&db, &tmp.shelf(), &src.to_string_lossy(), "drag", None).unwrap();
    // 手工制造孤儿与临时残留。
    let orphan = tmp.shelf().join("files/deadbeef.bin");
    std::fs::write(&orphan, b"orphan").unwrap();
    let images = tmp.shelf().join("images");
    std::fs::create_dir_all(&images).unwrap();
    let part = images.join("half.png.part");
    std::fs::write(&part, b"half").unwrap();
    let report = purge_orphan_files(&db, &tmp.shelf()).unwrap();
    assert!(
        report.removed_files >= 1,
        "孤儿文件应被移除（实际 {}）",
        report.removed_files
    );
    assert_eq!(report.skipped_temporary_files, 1);
    assert!(!orphan.exists());
    assert!(part.exists(), "运行中的 .part 无法确认已过期时必须保留");
    // 在管文件保留
    let rel = item.managed_path.clone().unwrap();
    assert!(
        tmp.shelf().join(&rel).exists(),
        "在管托管文件不得被孤儿清理误删"
    );
}

#[test]
fn cleanup_expired_reports_temporary_files_without_deleting_them() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let settings = Settings::default();
    let item = add_text(&db, "过期内容", "manual", None).unwrap();
    let past = (Utc::now() - Duration::hours(1)).to_rfc3339_opts(SecondsFormat::Millis, true);
    update(
        &db,
        &item.id,
        &UpdatePatch {
            expire_at: Some(Some(past)),
            ..Default::default()
        },
    )
    .unwrap();

    let images = tmp.shelf().join("images");
    std::fs::create_dir_all(&images).unwrap();
    let part = images.join("in-progress.png.part");
    std::fs::write(&part, b"partial").unwrap();

    let report = cleanup_expired(&db, &tmp.shelf(), &settings, false, false).unwrap();
    assert_eq!(report.candidates, 1);
    assert_eq!(report.temporary_files_skipped, 1);
    assert!(part.exists(), "无法判定是否仍在写入的临时文件不能删除");
}

#[test]
fn orphan_cleanup_stops_before_deleting_when_reference_query_fails() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let files = tmp.shelf().join("files");
    std::fs::create_dir_all(&files).unwrap();
    let orphan = files.join("orphan.bin");
    let part = files.join("interrupted.part");
    std::fs::write(&orphan, b"orphan").unwrap();
    std::fs::write(&part, b"partial").unwrap();

    db.with_conn(|conn| {
        conn.execute_batch("DROP TABLE shelf_task_links; DROP TABLE shelf_items;")?;
        Ok(())
    })
    .unwrap();

    let result = purge_orphan_files(&db, &tmp.shelf());
    assert!(result.is_err(), "引用查询失败必须明确返回错误");
    assert!(orphan.exists(), "数据库不可读时不能删除普通托管文件");
    assert!(part.exists(), "数据库不可读时也不能继续清理本轮文件");
}

#[test]
fn orphan_cleanup_does_not_use_a_partial_reference_set() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let files = tmp.shelf().join("files");
    std::fs::create_dir_all(&files).unwrap();
    let referenced = files.join("referenced.bin");
    let orphan = files.join("orphan.bin");
    std::fs::write(&referenced, b"referenced").unwrap();
    std::fs::write(&orphan, b"orphan").unwrap();

    db.with_conn(|conn| {
        conn.execute_batch(
            "DROP TABLE shelf_task_links;
             DROP TABLE shelf_items;
             CREATE TABLE shelf_items (managed_path TEXT);
             INSERT INTO shelf_items (managed_path) VALUES ('files/referenced.bin');",
        )?;
        Ok(())
    })
    .unwrap();

    let result = purge_orphan_files(&db, &tmp.shelf());
    assert!(result.is_err(), "第二项引用查询失败必须中止整轮清理");
    assert!(referenced.exists(), "已读取的部分引用集合不能触发删除");
    assert!(orphan.exists(), "部分引用集合不能授权删除其他文件");
}

#[test]
fn orphan_candidate_rechecks_new_managed_and_image_references_before_delete() {
    let tmp = TempRoot::new();
    let db = Db::open_in_memory().unwrap();
    let root = tmp.shelf();
    let files = root.join("files");
    let thumbs = root.join("thumbs");
    std::fs::create_dir_all(&files).unwrap();
    std::fs::create_dir_all(&thumbs).unwrap();

    // 模拟扫描时 `files/late-reference.bin` 无引用；扫描后插入 managed_path。
    let file = files.join("late-reference.bin");
    std::fs::write(&file, b"managed").unwrap();
    let file_meta = std::fs::metadata(&file).unwrap();
    let file_modified_ns = file_meta
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let item = add_text(&db, "managed ref", "manual", None).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET managed_path = ?1 WHERE id = ?2",
            ["files/late-reference.bin", &item.id],
        )?;
        Ok(())
    })
    .unwrap();
    let canonical_root = std::fs::canonicalize(&root).unwrap();
    let canonical_files = std::fs::canonicalize(&files).unwrap();
    assert_eq!(
        remove_orphan_if_unreferenced(
            &db,
            &root,
            &canonical_root,
            &canonical_files,
            "files",
            "late-reference.bin",
            file_meta.len(),
            file_modified_ns,
            file_identity(&file).unwrap()
        )
        .unwrap(),
        OrphanRemoveOutcome::Skipped,
    );
    assert!(file.exists(), "扫描后新增托管路径引用必须阻止删除");

    // 同样覆盖 thumbs/{id}.png：扫描后插入 image 条目引用必须保留缩略图。
    let image = add_text(&db, "image ref", "manual", None).unwrap();
    let thumb = thumbs.join(format!("{}.png", image.id));
    std::fs::write(&thumb, b"png").unwrap();
    let thumb_meta = std::fs::metadata(&thumb).unwrap();
    let thumb_modified_ns = thumb_meta
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET kind = 'image' WHERE id = ?1",
            [&image.id],
        )?;
        Ok(())
    })
    .unwrap();
    let canonical_thumbs = std::fs::canonicalize(&thumbs).unwrap();
    assert_eq!(
        remove_orphan_if_unreferenced(
            &db,
            &root,
            &canonical_root,
            &canonical_thumbs,
            "thumbs",
            &format!("{}.png", image.id),
            thumb_meta.len(),
            thumb_modified_ns,
            file_identity(&thumb).unwrap()
        )
        .unwrap(),
        OrphanRemoveOutcome::Skipped,
    );
    assert!(thumb.exists(), "扫描后新增图片条目引用必须阻止删除");
}
