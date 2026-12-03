//! 小说连续性检查测试：规则命中、状态迁移、AI 导入与快照。分片 02/02。

use super::*;

#[test]
fn status_transitions_require_reason_and_archive_blocks_writes() {
    let db = memdb();
    let project = novel_project(&db, "连续性状态");
    let _chapter = insert_chapter(&db, &project.id, "第一章", "灯灭了。");
    insert_thread(&db, &project.id, "油灯", "planned");
    let result = continuity_run_impl(
        &db,
        &project.id,
        "book",
        None,
        vec!["thread.no_setup_position".to_string()],
    )
    .unwrap();
    assert_eq!(result.created_count, 1);
    let finding_id = continuity_snapshot_impl(&db, &project.id)
        .unwrap()
        .findings
        .first()
        .unwrap()
        .id
        .clone();

    let err = finding_update_impl(&db, &project.id, &finding_id, "fixed", "直接关闭").unwrap_err();
    assert!(err.to_string().contains("不能从 new 流转到 fixed"));
    let err = finding_update_impl(&db, &project.id, &finding_id, "accepted", " ").unwrap_err();
    assert!(err.to_string().contains("状态原因不能为空"));
    finding_update_impl(
        &db,
        &project.id,
        &finding_id,
        "accepted",
        "作者确认需要补充",
    )
    .unwrap();
    finding_update_impl(&db, &project.id, &finding_id, "fixed", "已补充设置位置").unwrap();
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    let finding = find_by_rule(&snapshot, "thread.no_setup_position");
    assert_eq!(finding.status, "fixed");
    assert_eq!(finding.history.len(), 3);
    assert_eq!(finding.history.last().unwrap().from_status, "accepted");

    // fixed 是终态：规则不再检出时不能自动改成 stale。
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_story_threads SET status = 'abandoned', updated_at = ?1",
            params![now_iso()],
        )?;
        Ok(())
    })
    .unwrap();
    let rerun = continuity_run_impl(
        &db,
        &project.id,
        "book",
        None,
        vec!["thread.no_setup_position".to_string()],
    )
    .unwrap();
    assert_eq!(rerun.stale_count, 0);
    assert_eq!(
        find_by_rule(
            &continuity_snapshot_impl(&db, &project.id).unwrap(),
            "thread.no_setup_position",
        )
        .status,
        "fixed"
    );

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived', updated_at = ?1
             WHERE id = ?2",
            params![now_iso(), project.id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(continuity_snapshot_impl(&db, &project.id).is_ok());
    let err = continuity_run_impl(&db, &project.id, "book", None, vec![]).unwrap_err();
    assert!(err.to_string().contains("项目已归档"));
    let err = finding_update_impl(&db, &project.id, &finding_id, "new", "归档后重开").unwrap_err();
    assert!(err.to_string().contains("项目已归档"));
}

/// v112 清理：Finding 只能删终态（dismissed/fixed/stale），证据与历史级联。
#[test]
fn finding_delete_only_allows_terminal_statuses_and_cascades() {
    let db = memdb();
    let project = novel_project(&db, "连续性清理");
    insert_thread(&db, &project.id, "油灯", "planned");
    continuity_run_impl(
        &db,
        &project.id,
        "book",
        None,
        vec!["thread.no_setup_position".to_string()],
    )
    .unwrap();
    let finding_id = continuity_snapshot_impl(&db, &project.id)
        .unwrap()
        .findings
        .first()
        .unwrap()
        .id
        .clone();

    // 进行中（new）不能删，避免丢失待办与证据。
    let err = finding_delete_impl(&db, &project.id, &finding_id).unwrap_err();
    assert!(err.to_string().contains("只能删除"), "{err}");
    // 跨项目 / 不存在统一 NotFound，且不删除原行。
    let other = novel_project(&db, "另一本");
    assert!(matches!(
        finding_delete_impl(&db, &other.id, &finding_id).unwrap_err(),
        AppError::NotFound(_)
    ));
    assert!(matches!(
        finding_delete_impl(&db, &project.id, "missing-finding").unwrap_err(),
        AppError::NotFound(_)
    ));

    // 驳回后允许删除；手工补一条证据，验证外键级联。
    finding_update_impl(&db, &project.id, &finding_id, "dismissed", "误报").unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_continuity_finding_evidence
             (id, project_id, finding_id, ref_type, ref_id, role, label, excerpt, created_at)
             VALUES ('ev-1', ?1, ?2, 'chapter', 'ref-x', '', '', '', 'now')",
            params![project.id, finding_id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    finding_delete_impl(&db, &project.id, &finding_id).unwrap();
    for table in [
        "novel_continuity_findings",
        "novel_continuity_finding_evidence",
        "novel_continuity_finding_history",
    ] {
        let count: i64 = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1"),
                    params![project.id],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(count, 0, "{table} 未级联清理");
    }

    // fixed 同样是终态：重新检出 → 确认 → 修复 → 允许删除。
    continuity_run_impl(
        &db,
        &project.id,
        "book",
        None,
        vec!["thread.no_setup_position".to_string()],
    )
    .unwrap();
    let fixed_id = continuity_snapshot_impl(&db, &project.id)
        .unwrap()
        .findings
        .first()
        .unwrap()
        .id
        .clone();
    finding_update_impl(&db, &project.id, &fixed_id, "accepted", "确认问题").unwrap();
    finding_update_impl(&db, &project.id, &fixed_id, "fixed", "已修复").unwrap();
    finding_delete_impl(&db, &project.id, &fixed_id).unwrap();
    assert!(continuity_snapshot_impl(&db, &project.id)
        .unwrap()
        .findings
        .is_empty());

    // 归档项目禁止删除（写入类命令统一要求 active）。
    continuity_run_impl(
        &db,
        &project.id,
        "book",
        None,
        vec!["thread.no_setup_position".to_string()],
    )
    .unwrap();
    let archived_id = continuity_snapshot_impl(&db, &project.id)
        .unwrap()
        .findings
        .first()
        .unwrap()
        .id
        .clone();
    finding_update_impl(&db, &project.id, &archived_id, "dismissed", "误报").unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived', updated_at = ?1 WHERE id = ?2",
            params![now_iso(), project.id],
        )?;
        Ok(())
    })
    .unwrap();
    let err = finding_delete_impl(&db, &project.id, &archived_id).unwrap_err();
    assert!(err.to_string().contains("项目已归档"));
}

#[test]
fn project_isolation_keeps_findings_local() {
    let db = memdb();
    let project_a = novel_project(&db, "连续性隔离 A");
    let project_b = novel_project(&db, "连续性隔离 B");
    insert_thread(&db, &project_a.id, "A 钥匙", "resolved");
    insert_thread(&db, &project_b.id, "B 药瓶", "planned");
    continuity_run_impl(
        &db,
        &project_a.id,
        "book",
        None,
        vec!["thread.resolved_without_actual".to_string()],
    )
    .unwrap();
    assert_eq!(
        continuity_snapshot_impl(&db, &project_a.id)
            .unwrap()
            .findings
            .len(),
        1
    );
    assert!(continuity_snapshot_impl(&db, &project_b.id)
        .unwrap()
        .findings
        .is_empty());
}
