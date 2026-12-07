use super::*;

#[test]
fn utf16_lf_emoji_repeated_text_and_partial_surrogates_are_exact() {
    assert_eq!(
        anchor::validate_anchor(BODY, selected_anchor()).unwrap(),
        selected_anchor()
    );
    let emoji = ChapterResearchAnchor {
        start: 1,
        end: 3,
        text: "😀".into(),
    };
    assert_eq!(anchor::validate_anchor(BODY, emoji.clone()).unwrap(), emoji);
    let newline = ChapterResearchAnchor {
        start: 3,
        end: 4,
        text: "\r\n".into(),
    };
    assert_eq!(anchor::validate_anchor(BODY, newline).unwrap().text, "\n");
    for invalid in [
        ChapterResearchAnchor {
            start: 1,
            end: 2,
            text: "😀".into(),
        },
        ChapterResearchAnchor {
            start: 2,
            end: 3,
            text: "😀".into(),
        },
        ChapterResearchAnchor {
            start: 13,
            end: 14,
            text: "末".into(),
        },
        ChapterResearchAnchor {
            start: 8,
            end: 8,
            text: String::new(),
        },
        ChapterResearchAnchor {
            start: 11,
            end: 8,
            text: "重复句".into(),
        },
        ChapterResearchAnchor {
            start: 0,
            end: 3,
            text: "重复句".into(),
        },
    ] {
        assert!(anchor::validate_anchor(BODY, invalid).is_err());
    }
    assert!(serde_json::from_str::<ChapterResearchAnchor>(
        r#"{"start":1,"end":2,"text":"\ud83d"}"#,
    )
    .is_err());
}

#[test]
fn bad_anchor_source_and_cross_project_chapter_never_write_history_or_versions() {
    let (db, project, chapter, note, link) = fixture();
    let other_project = create_project(&db);
    let revision = chapter_revision(&db, &chapter);
    assert!(save_chapter_research_impl(
        &db,
        &other_project,
        &chapter,
        &chapters::content_sha256(BODY),
        source(&note, &link),
        None,
    )
    .is_err());
    let other_link =
        workspace_resources::save_impl(&db, &other_project, "note", &note.id, "", "").unwrap();
    let mut cross_link = source(&note, &link);
    cross_link.link_id = other_link.id;
    let mut bad_note = source(&note, &link);
    bad_note.note_id = "missing".into();
    let mut bad_excerpt = source(&note, &link);
    bad_excerpt.source_excerpts = vec!["不存在的原文".into()];
    for source in [cross_link, bad_note, bad_excerpt] {
        assert!(save_chapter_research_impl(
            &db,
            &project,
            &chapter,
            &chapters::content_sha256(BODY),
            source,
            None,
        )
        .is_err());
    }
    let bad_anchor = ChapterResearchAnchor {
        start: 2,
        end: 3,
        text: "😀".into(),
    };
    assert!(save_chapter_research_impl(
        &db,
        &project,
        &chapter,
        &chapters::content_sha256(BODY),
        source(&note, &link),
        Some(bad_anchor),
    )
    .is_err());
    assert!(history(&db, &project, None).is_empty());
    assert_eq!(chapter_revision(&db, &chapter), revision);
    db.with_read(|conn| {
        assert_eq!(conn.query_row(
            "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.chapter_research'",
            [], |row| row.get::<_, i64>(0),
        )?, 0);
        Ok(())
    }).unwrap();
}

#[test]
fn bounds_and_unknown_payload_fields_are_rejected_without_silent_truncation() {
    let (db, project, chapter, note, link) = fixture();
    for hash in ["", "bad-hash", &"g".repeat(64)] {
        assert!(save_chapter_research_impl(
            &db,
            &project,
            &chapter,
            hash,
            source(&note, &link),
            None
        )
        .is_err());
    }
    let mut blank = source(&note, &link);
    blank.applied_text = " \r\n ".into();
    let mut large = source(&note, &link);
    large.applied_text = "字".repeat(4001);
    let mut many = source(&note, &link);
    many.source_excerpts = vec!["原文".into(); 31];
    let mut long = source(&note, &link);
    long.source_excerpts = vec!["字".repeat(20_001)];
    let mut nul = source(&note, &link);
    nul.source_excerpts = vec!["原\0文".into()];
    let mut revision = source(&note, &link);
    revision.note_revision = 0;
    for source in [blank, large, many, long, nul, revision] {
        assert!(save_chapter_research_impl(
            &db,
            &project,
            &chapter,
            &chapters::content_sha256(BODY),
            source,
            None,
        )
        .is_err());
    }
    for (limit, offset) in [(0, 0), (201, 0), (1, -1), (1, 1_000_001)] {
        assert!(chapter_research_list_impl(&db, &project, None, limit, offset).is_err());
    }
    assert!(
        serde_json::from_value::<ChapterResearchSourceDraft>(serde_json::json!({
            "linkId":link,"noteId":note.id,"noteRevision":1,"sourceExcerpts":[],
            "appliedText":"说明","field":"synopsis",
        }))
        .is_err()
    );
    let large = ChapterResearchAnchor {
        start: 0,
        end: 20_001,
        text: "字".repeat(20_001),
    };
    assert!(anchor::validate_anchor(&"字".repeat(20_001), large).is_err());
    assert!(history(&db, &project, None).is_empty());
}
