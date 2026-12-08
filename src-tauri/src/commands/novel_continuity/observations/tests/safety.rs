use super::*;

#[test]
fn observation_failure_rolls_back_findings_runs_versions_and_shared_baseline() {
    let f = Fixture::new();
    let before =
        serde_json::to_value(continuity_versioned_snapshot_impl(&f.db, &f.project).unwrap())
            .unwrap();
    let baselines = scalar(
        &f.db,
        "SELECT COUNT(*) FROM novel_continuity_check_baselines",
    );
    f.db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_test_observation BEFORE INSERT ON novel_continuity_observations
            BEGIN SELECT RAISE(ABORT, 'injected observation failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    let result = continuity_run_impl(&f.db, &f.project, "book", None, vec![RULE.into()]);
    assert!(result.is_err());
    assert!(ai_import_impl(&f.db, &f.project, vec![ai(&f.chapter, "必须回滚的建议")]).is_err());
    let after =
        serde_json::to_value(continuity_versioned_snapshot_impl(&f.db, &f.project).unwrap())
            .unwrap();
    assert_eq!(before, after);
    assert_eq!(
        scalar(
            &f.db,
            "SELECT COUNT(*) FROM novel_continuity_check_baselines"
        ),
        baselines
    );
    assert_eq!(f.page().total, 1);
}

#[test]
fn vanished_targets_are_historical_references_and_do_not_become_negative_verification() {
    let f = Fixture::new();
    let first = f.page().items.remove(0);
    threads::story_thread_delete_impl(&f.db, &f.project, &f.thread).unwrap();
    f.run();
    assert_eq!(f.page().total, 1);
    assert_eq!(f.page().items[0].snapshot.target_id, f.thread);
    assert!(f.require(&first.id, "matched").is_err());
}

#[test]
fn core_rejects_readonly_actors_and_missing_transactions_before_writing() {
    let f = Fixture::new();
    let mut actor = Principal::local(Source::Cli);
    actor.read_only = true;
    assert!(f
        .db
        .with_transaction(|conn| continuity_run_in_conn(
            conn,
            &f.project,
            "book",
            None,
            vec![RULE.into()],
            None,
            &actor
        ))
        .is_err());
    assert!(f
        .db
        .with_transaction(|conn| ai_import_in_conn(
            conn,
            &f.project,
            vec![ai(&f.chapter, "只读建议")],
            None,
            &actor
        ))
        .is_err());
    actor.read_only = false;
    assert!(f
        .db
        .with_conn(|conn| continuity_run_in_conn(
            conn,
            &f.project,
            "book",
            None,
            vec![RULE.into()],
            None,
            &actor
        ))
        .is_err());
    assert!(f
        .db
        .with_conn(|conn| ai_import_in_conn(
            conn,
            &f.project,
            vec![ai(&f.chapter, "无事务建议")],
            None,
            &actor
        ))
        .is_err());
    let first = f.page().items.remove(0);
    assert!(f
        .db
        .with_read(|conn| require_current_continuity_observation_in_conn(
            conn, &f.project, &first.id, &f.finding, "matched"
        ))
        .is_err());
    assert_eq!(f.page().total, 1);
    assert_eq!(
        scalar(&f.db, "SELECT COUNT(*) FROM novel_continuity_runs"),
        1
    );
}

#[test]
fn pagination_project_isolation_archive_and_immutable_rows_follow_the_real_lifecycle() {
    let f = Fixture::new();
    f.run();
    let first = f.page().items.remove(0);
    f.db.with_read(|conn| {
        let page = list_continuity_observations_in_conn(conn, &f.project, &f.finding, 0, 0)?;
        assert_eq!((page.limit, page.total, page.has_more), (1, 2, true));
        let page = list_continuity_observations_in_conn(conn, &f.project, &f.finding, 500, 1)?;
        assert_eq!(
            (page.limit, page.items.len(), page.has_more),
            (100, 1, false)
        );
        assert_eq!(page.items[0].sequence, 1);
        Ok(())
    })
    .unwrap();
    let other = projects::workspace_project_save_impl(
        &f.db,
        None,
        "另一个项目".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap();
    f.db.with_read(|conn| {
        assert!(read_continuity_observation_in_conn(conn, &other.id, &first.id).is_err());
        assert_eq!(
            list_continuity_observations_in_conn(conn, &other.id, &f.finding, 20, 0)?.total,
            0
        );
        Ok(())
    })
    .unwrap();
    assert!(f
        .db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_continuity_observations SET outcome='not_matched' WHERE id=?1",
                params![first.id],
            )?;
            Ok(())
        })
        .is_err());
    assert!(f
        .db
        .with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_continuity_check_baselines SET created_by='rewrite' WHERE id=?1",
                params![first.baseline_id],
            )?;
            Ok(())
        })
        .is_err());
    projects::workspace_project_set_status_impl(&f.db, &f.project, "archived".into()).unwrap();
    assert_eq!(f.page().total, 2);
    assert!(f.require(&first.id, "matched").is_err());
    assert!(continuity_run_impl(&f.db, &f.project, "book", None, vec![RULE.into()]).is_err());
    projects::workspace_project_delete_impl(&f.db, &f.project).unwrap();
    assert_eq!(
        scalar(&f.db, "SELECT COUNT(*) FROM novel_continuity_observations"),
        0
    );
    assert_eq!(
        scalar(
            &f.db,
            "SELECT COUNT(*) FROM novel_continuity_check_baselines"
        ),
        0
    );
}
