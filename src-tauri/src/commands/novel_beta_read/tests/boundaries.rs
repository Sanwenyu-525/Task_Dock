use super::*;

#[test]
fn registration_and_feedback_enforce_project_and_exact_export_membership() {
    let f = fixture();
    let other = project(&f.db, "另一本小说", "novel");
    assert!(round_create_impl(&f.db, &other, &f.export.record.id, "读者").is_err());
    let wrong_kind = project(&f.db, "开发项目", "development");
    assert!(snapshot_impl(&f.db, &wrong_kind).is_err());
    let round = round(&f);
    assert!(feedback_create_impl(&f.db, &other, &round.id, None, "反馈", "正文").is_err());
    let later = chapter(&f.db, &f.project, None, "交付后新增", "新正文");
    assert!(
        feedback_create_impl(&f.db, &f.project, &round.id, Some(&later), "反馈", "正文").is_err()
    );
    let foreign = chapter(&f.db, &other, None, "别的作品章节", "别的正文");
    assert!(
        feedback_create_impl(&f.db, &f.project, &round.id, Some(&foreign), "反馈", "正文").is_err()
    );
    assert!(feedback_create_impl(&f.db, &f.project, &round.id, Some(""), "反馈", "正文").is_err());
    assert!(feedback_create_impl(&f.db, &f.project, &round.id, None, " ", "正文").is_err());
    assert!(feedback_create_impl(&f.db, &f.project, &round.id, None, "反馈", "\0").is_err());
    assert_eq!(count(&f.db, "novel_beta_read_feedback"), 0);
}

#[test]
fn cross_project_closed_and_malformed_review_rounds_are_rejected_without_losing_feedback() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, Some(&f.first));
    let other = project(&f.db, "其他作品", "novel");
    let foreign = review_round_save_impl(
        &f.db,
        &other,
        None,
        serde_json::from_value(json!({"name":"别的书审校"})).unwrap(),
    )
    .unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &foreign.id).is_err());
    assert!(feedback_convert_impl(&f.db, &other, &feedback.id, &foreign.id).is_err());
    let review = review(&f, "book", None);
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_review_rounds SET status='completed' WHERE id=?1",
            [&review],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).is_err());
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_review_rounds SET status='planned',scope_chapter_id=?2 WHERE id=?1",
            params![review, f.first],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).is_err());
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_review_rounds SET scope_kind='scene' WHERE id=?1",
            [&review],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).is_err());
    assert_eq!(count(&f.db, "novel_review_issues"), 0);
    assert_eq!(count(&f.db, "novel_beta_read_feedback"), 1);
}

#[test]
fn archived_project_keeps_history_readable_and_rejects_all_three_writes() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, None);
    let review = review(&f, "book", None);
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&f.project],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(snapshot_impl(&f.db, &f.project).unwrap().feedback.len(), 1);
    assert!(round_create_impl(&f.db, &f.project, &f.export.record.id, "读者乙").is_err());
    assert!(feedback_create_impl(&f.db, &f.project, &round.id, None, "反馈", "正文").is_err());
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).is_err());
}

#[test]
fn immutable_content_cannot_be_edited_or_converted_twice_in_sql() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, None);
    let review = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).unwrap();
    f.db.with_conn(|conn| {
        assert!(conn
            .execute(
                "UPDATE novel_beta_read_rounds SET reader='新读者' WHERE id=?1",
                [&round.id]
            )
            .is_err());
        assert!(conn
            .execute(
                "UPDATE novel_beta_read_feedback SET body='新反馈' WHERE id=?1",
                [&feedback.id]
            )
            .is_err());
        assert!(conn
            .execute(
                "UPDATE novel_beta_read_feedback SET issue_id=NULL WHERE id=?1",
                [&feedback.id]
            )
            .is_err());
        assert!(conn
            .execute(
                "UPDATE novel_beta_read_feedback SET issue_id='新问题' WHERE id=?1",
                [&feedback.id]
            )
            .is_err());
        Ok(())
    })
    .unwrap();
    assert_eq!(
        snapshot_impl(&f.db, &f.project).unwrap().feedback[0]
            .issue_id
            .as_deref(),
        Some(saved.issue_id.as_str())
    );
}

#[test]
fn malformed_stored_feedback_and_mismatched_export_revision_never_create_issues() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, Some(&f.first));
    let review = review(&f, "book", None);
    f.db.with_conn(|conn| {
        conn.execute("INSERT INTO novel_beta_read_feedback(id,project_id,round_id,chapter_id,title,body,created_at)
            VALUES ('malformed',?1,?2,'','标题','内容','now')", params![f.project, round.id])?;
        conn.execute_batch("DROP TRIGGER novel_export_chapters_immutable;")?;
        conn.execute("UPDATE novel_export_chapters SET revision_id=?3
            WHERE export_id=?1 AND chapter_id=?2", params![f.export.record.id, f.first, original_revision(&f, &f.second)])?;
        Ok(())
    }).unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, "malformed", &review).is_err());
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).is_err());
    assert_eq!(count(&f.db, "novel_review_issues"), 0);
    assert_eq!(count(&f.db, "novel_beta_read_feedback"), 2);
}

#[test]
fn round_limit_is_bounded_and_snapshot_never_silently_truncates() {
    let f = fixture();
    f.db.with_transaction(|conn| {
        for n in 0..types::MAX_ROUNDS {
            conn.execute(
                "INSERT INTO novel_beta_read_rounds(id,project_id,export_id,reader,created_at)
                VALUES (?1,?2,?3,'读者','now')",
                params![format!("round-{n}"), f.project, f.export.record.id],
            )?;
        }
        Ok(())
    })
    .unwrap();
    assert!(round_create_impl(&f.db, &f.project, &f.export.record.id, "读者").is_err());
    assert_eq!(
        snapshot_impl(&f.db, &f.project).unwrap().rounds.len(),
        types::MAX_ROUNDS
    );
    f.db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_beta_read_rounds(id,project_id,export_id,reader,created_at)
            VALUES ('overflow',?1,?2,'读者','now')",
            params![f.project, f.export.record.id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(snapshot_impl(&f.db, &f.project).is_err());
}

#[test]
fn feedback_limit_is_bounded_without_truncating_history() {
    let f = fixture();
    let round = round(&f);
    f.db.with_transaction(|conn| {
        conn.execute(
            "WITH RECURSIVE n(x) AS (VALUES(0) UNION ALL SELECT x+1 FROM n WHERE x+1<?4)
             INSERT INTO novel_beta_read_feedback(id,project_id,round_id,title,body,created_at)
             SELECT 'feedback-'||x,?1,?2,'反馈','内容',?3 FROM n",
            params![f.project, round.id, "now", types::MAX_FEEDBACK as i64],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(feedback_create_impl(&f.db, &f.project, &round.id, None, "反馈", "内容").is_err());
    assert_eq!(
        snapshot_impl(&f.db, &f.project).unwrap().feedback.len(),
        types::MAX_FEEDBACK
    );
}

#[test]
fn original_chapter_title_uses_existing_240_character_contract() {
    let f = fixture();
    let title = "长".repeat(240);
    let chapter = chapter(&f.db, &f.project, None, &title, "正文");
    let export = create_export_impl(&f.db, &f.project, &Principal::local(Source::Ui)).unwrap();
    let round = round_create_impl(&f.db, &f.project, &export.record.id, "读者").unwrap();
    let feedback = feedback(&f, &round, Some(&chapter));
    let review = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).unwrap();
    assert_eq!(
        issue_source_impl(&f.db, &f.project, &saved.issue_id)
            .unwrap()
            .unwrap()
            .chapter_title,
        title
    );
}
