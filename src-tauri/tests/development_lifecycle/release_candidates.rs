use super::*;
use serde_json::json;
use std::collections::HashSet;
use task_dock_lib::development_lifecycle::{
    release_candidates::{self, CandidateRequest},
    releases,
};

fn filter(kind: &str) -> CandidateRequest {
    CandidateRequest {
        workspace_project_id: "a".into(),
        kind: kind.into(),
        ..Default::default()
    }
}

fn seed(db: &Db) {
    db.with_transaction(|c| {
        c.execute_batch("INSERT INTO dev_projects(id,name,root_path,note,created_at,updated_at)
            VALUES('repo','历史仓库','C:/repo/100%_literal','仓库备注','now','now');
            UPDATE workspace_projects SET dev_project_id='repo' WHERE id='a';
            WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM n WHERE v<205)
            INSERT INTO project_deliverables(id,project_id,title,target_path,external_url,evidence,status,created_at,updated_at)
            SELECT printf('object-%03d',v),'a',printf('历史产物%03d',v),
                CASE WHEN v=1 THEN 'C:/archive/100%_literal/old.zip' ELSE '' END,
                CASE WHEN v=2 THEN 'https://example.test/old-manual' ELSE '' END,
                CASE WHEN v=3 THEN '旧签收证明' ELSE '' END,
                CASE WHEN v=4 THEN 'rejected' ELSE 'accepted' END,'now',
                CASE WHEN v=1 THEN '2026-01-01' ELSE '2026-12-05' END FROM n;
            WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM n WHERE v<205)
            INSERT INTO dws_task_links(id,project_id,build_id,note,created_at,updated_at)
            SELECT printf('object-%03d',v),'a',printf('build-%03d',v),
                CASE WHEN v=1 THEN '最旧构建备注' ELSE '' END,'now',
                CASE WHEN v=1 THEN '2026-01-01' ELSE '2026-12-05' END FROM n;
            INSERT INTO project_deliverables(id,project_id,title,created_at,updated_at)
                VALUES('private','b','外项目私有产物','now','now');
            INSERT INTO dws_task_links(id,project_id,build_id,note,created_at,updated_at)
                VALUES('private','b','private-build','外项目私有备注','now','now'),
                      ('empty-build','a','','非构建关联','now','now');")?;
        Ok(())
    }).unwrap();
}

#[test]
fn candidates_page_beyond_recent_200_without_duplicates_and_preserve_legacy_releases() {
    let db = setup();
    seed(&db);
    let legacy = releases::read(&db, "a").unwrap();
    assert!(legacy.truncated);
    for recent in [&legacy.deliverables, &legacy.builds] {
        assert_eq!(recent.len(), 200);
        assert!(!recent.iter().any(|row| row.id == "object-001"));
    }
    for kind in ["deliverable", "build"] {
        let mut request = filter(kind);
        let mut seen = HashSet::new();
        loop {
            let page = release_candidates::read(&db, &request).unwrap();
            assert_eq!(page.total, 205);
            assert!(!page.read_only);
            assert!(page.items.len() <= 50);
            for item in page.items {
                assert_eq!(item.kind, kind);
                assert!(seen.insert(item.id));
            }
            request.cursor = page.next_cursor;
            if request.cursor.is_none() {
                break;
            }
        }
        assert_eq!(seen.len(), 205);
        assert!(seen.contains("object-001"));
    }
}

#[test]
fn candidate_search_uses_original_columns_literal_paths_and_scoped_stable_ids() {
    let db = setup();
    seed(&db);
    for (kind, query, id) in [
        ("deliverable", "历史产物001", "object-001"),
        ("deliverable", "100%_literal", "object-001"),
        ("deliverable", "old-manual", "object-002"),
        ("deliverable", "旧签收证明", "object-003"),
        ("build", "build-001", "object-001"),
        ("build", "最旧构建备注", "object-001"),
    ] {
        let page = release_candidates::read(
            &db,
            &CandidateRequest {
                query: Some(query.into()),
                ..filter(kind)
            },
        )
        .unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].id, id);
        assert_eq!(page.items[0].kind, kind);
    }
    for query in ["历史仓库", "C:/repo/100%_literal"] {
        assert_eq!(
            release_candidates::read(
                &db,
                &CandidateRequest {
                    query: Some(query.into()),
                    ..filter("build")
                }
            )
            .unwrap()
            .total,
            205
        );
    }
    for kind in ["deliverable", "build"] {
        assert_eq!(
            release_candidates::read(
                &db,
                &CandidateRequest {
                    query: Some("private".into()),
                    ..filter(kind)
                }
            )
            .unwrap()
            .total,
            0
        );
    }
    // Rejected deliverables remain selectable, just as the legacy manifest allows.
    assert_eq!(
        release_candidates::read(
            &db,
            &CandidateRequest {
                query: Some("历史产物004".into()),
                ..filter("deliverable")
            }
        )
        .unwrap()
        .total,
        1
    );
    let action = serde_json::from_value(json!({"kind":"create","operationId":"old-selection",
        "version":"old-build-and-deliverable","targetDate":null,"notes":"旧记录追溯","knownIssues":"",
        "items":[{"kind":"deliverable","id":"object-001"},{"kind":"build","id":"object-001"}]})).unwrap();
    let id = releases::write(&db, "a", &action).unwrap();
    let saved = releases::read_page(&db, "a", Some(&id), None).unwrap();
    assert_eq!(saved.releases[0].items.len(), 2);
    assert_eq!(saved.releases[0].items[0].id, "object-001");
    assert_eq!(saved.releases[0].items[1].title, "build-001");
}

#[test]
fn candidate_cursors_bind_query_kind_and_root_and_reject_invalid_requests() {
    let db = setup();
    seed(&db);
    let page = release_candidates::read(&db, &filter("deliverable")).unwrap();
    let cursor = page.next_cursor.unwrap();
    let mut request = CandidateRequest {
        cursor: Some(cursor),
        ..filter("deliverable")
    };
    for changed in [
        CandidateRequest {
            query: Some("历史".into()),
            ..request.clone()
        },
        CandidateRequest {
            kind: "build".into(),
            ..request.clone()
        },
        CandidateRequest {
            workspace_project_id: "b".into(),
            ..request.clone()
        },
    ] {
        assert!(matches!(
            release_candidates::read(&db, &changed),
            Err(AppError::Validation(_))
        ));
    }
    for bad in ["", "broken-cursor"] {
        request.cursor = Some(bad.into());
        assert!(release_candidates::read(&db, &request).is_err());
    }
    for limit in [0, -1, 101] {
        assert!(release_candidates::read(
            &db,
            &CandidateRequest {
                limit: Some(limit),
                ..filter("build")
            }
        )
        .is_err());
    }
    assert!(release_candidates::read(
        &db,
        &CandidateRequest {
            query: Some("字".repeat(501)),
            ..filter("build")
        }
    )
    .is_err());
    assert!(release_candidates::read(&db, &filter("feature")).is_err());
    assert!(serde_json::from_value::<CandidateRequest>(json!({
        "workspaceProjectId":"a","kind":"build","planningProjectId":"foreign"
    }))
    .is_err());
    db.with_transaction(|c| {
        c.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(
        release_candidates::read(&db, &filter("build"))
            .unwrap()
            .read_only
    );
    db.with_transaction(|c| {
        c.execute(
            "UPDATE workspace_projects SET kind='novel' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(release_candidates::read(&db, &filter("build")).is_err());
}
