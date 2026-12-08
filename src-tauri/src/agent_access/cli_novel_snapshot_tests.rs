//! 七类结构化快照的 CLI 分发、IPC 数据一致性及项目授权边界。
use super::*;

const SUBS: &[&str] = &[
    "planning",
    "arc",
    "thread",
    "timeline",
    "scene",
    "continuity",
    "review",
];

fn read(db: &Db, p: &Principal, sub: &str, project: &str) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        vec![
            "novel".into(),
            sub.into(),
            "snapshot".into(),
            "--project-id".into(),
            project.into(),
        ],
        "snapshot-read",
        &store::NoGuard,
    )
    .map(|out| out.data)
}

#[test]
fn snapshots_match_ipc_and_deny_other_projects() {
    let (db, p) = fixture("snapshots");
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_story_briefs(project_id,title,created_at,updated_at) VALUES ('cli-novel','真实企划','2026-11-30','2026-11-30')", [])?;
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('private-novel','私有','novel','active','2026-11-30','2026-11-30')", [])?;
        Ok(())
    }).unwrap();
    for sub in SUBS {
        let value = read(&db, &p, sub, "cli-novel").unwrap();
        let expected = match *sub {
            "planning" => json!(
                crate::commands::novel_story_planning::story_planning_snapshot_impl(
                    &db,
                    "cli-novel"
                )
                .unwrap()
            ),
            "arc" => json!(
                crate::commands::novel_arcs_threads::character_arc_snapshot_impl(&db, "cli-novel")
                    .unwrap()
            ),
            "thread" => json!(
                crate::commands::novel_arcs_threads::story_thread_snapshot_impl(&db, "cli-novel")
                    .unwrap()
            ),
            "timeline" => json!(
                crate::commands::novel_timeline_scene::timeline_snapshot_impl(&db, "cli-novel")
                    .unwrap()
            ),
            "scene" => json!(
                crate::commands::novel_timeline_scene::scene_planning_snapshot_impl(
                    &db,
                    "cli-novel"
                )
                .unwrap()
            ),
            "continuity" => json!(
                crate::commands::novel_continuity::continuity_versioned_snapshot_impl(
                    &db,
                    "cli-novel"
                )
                .unwrap()
            ),
            "review" => json!(crate::commands::novel_revisions::review_snapshot_impl(
                &db,
                "cli-novel"
            )
            .unwrap()),
            _ => unreachable!(),
        };
        assert_eq!(value, expected, "{sub}");
        assert!(read(&db, &p, sub, "private-novel").is_err(), "{sub}");
    }
    assert_eq!(
        read(&db, &p, "planning", "cli-novel").unwrap()["brief"]["title"],
        "真实企划"
    );
}

#[test]
fn snapshots_allow_archive_but_require_read_capability() {
    let (db, p) = fixture("snapshots-policy");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    for sub in SUBS {
        assert!(read(&db, &p, sub, "cli-novel").is_ok(), "{sub}");
    }
    crate::mcp::permissions::revoke(&db, p.agent_row_id.as_deref().unwrap(), "projects.read", "")
        .unwrap();
    for sub in SUBS {
        assert!(read(&db, &p, sub, "cli-novel").is_err(), "{sub}");
    }
}

#[test]
fn review_foreign_weak_reference_never_reads_foreign_chapter_content() {
    use crate::commands::{novel_revisions as revisions, project_workspace as business};
    let (db, p) = fixture("review-weak-scope");
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('private-novel','私有','novel','active','2026-11-30','2026-11-30')", [])?;
        Ok(())
    }).unwrap();
    let own = business::novel_chapter_save_impl(
        &db,
        None,
        "cli-novel".into(),
        None,
        "本项目章节".into(),
        None,
    )
    .unwrap();
    business::novel_chapter_save_content_impl(&db, &own.id, "本项目正文".into()).unwrap();
    let revision = revisions::revision_create_impl(
        &db,
        "cli-novel",
        &own.id,
        revisions::NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: "".into(),
        },
    )
    .unwrap();
    let foreign = business::novel_chapter_save_impl(
        &db,
        None,
        "private-novel".into(),
        None,
        "私有章节".into(),
        None,
    )
    .unwrap();
    db.with_transaction(|conn| {
        // SQLite TEXT 亲和列允许 BLOB；若旧查询越权取正文，String 解码会失败。
        conn.execute("UPDATE novel_chapters SET content=x'80' WHERE id=?1", [&foreign.id])?;
        conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,created_at,updated_at) VALUES ('review-round','cli-novel',1,'审阅','2026-11-30','2026-11-30')", [])?;
        conn.execute("INSERT INTO novel_review_issues(id,project_id,round_id,title,chapter_id,revision_id,created_at,updated_at) VALUES ('review-issue','cli-novel','review-round','异常弱引用',?1,?2,'2026-11-30','2026-11-30')", rusqlite::params![foreign.id,revision.id])?;
        Ok(())
    }).unwrap();
    let snapshot = read(&db, &p, "review", "cli-novel").unwrap();
    assert_eq!(snapshot["issues"][0]["locationState"], "stale");
    assert_eq!(snapshot["issues"][0]["chapterTitle"], "");
    assert_eq!(snapshot["summary"]["stale"], 1);
}

fn thread_scope(db: &Db, p: &Principal, project: &str, scope: &[&str]) -> AppResult<Value> {
    let mut args = vec![
        "novel".into(),
        "thread".into(),
        "snapshot".into(),
        "--project-id".into(),
        project.into(),
    ];
    args.extend(scope.iter().map(|value| (*value).to_string()));
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        args,
        "thread-location-read",
        &store::NoGuard,
    )
    .map(|out| out.data)
}

#[test]
fn thread_location_cli_matches_ipc_and_preserves_project_and_read_capability_boundaries() {
    use crate::commands::novel_arcs_threads::story_thread_scoped_read_impl;
    let (db, p) = fixture("thread-locations");
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
            VALUES('private-novel','私有','novel','active','t','t')",
            [],
        )?;
        for (id, project) in [
            ("chapter", "cli-novel"),
            ("private-chapter", "private-novel"),
        ] {
            conn.execute(
                "INSERT INTO novel_chapters(id,project_id,title,created_at,updated_at)
                VALUES(?1,?2,?1,'t','t')",
                rusqlite::params![id, project],
            )?;
        }
        conn.execute(
            "INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at)
            VALUES('scene','cli-novel','chapter','场景','t','t')",
            [],
        )?;
        conn.execute(
            "INSERT INTO novel_story_threads(id,project_id,thread_kind,title,created_at,updated_at)
            VALUES('thread','cli-novel','foreshadow','伏笔','t','t')",
            [],
        )?;
        for (id, target_type, target) in [
            ("direct", "chapter", "chapter"),
            ("scene-link", "scene", "scene"),
            ("foreign-link", "chapter", "private-chapter"),
        ] {
            conn.execute(
                "INSERT INTO novel_story_thread_links
                (id,project_id,thread_id,role,target_type,target_id,created_at)
                VALUES(?1,'cli-novel','thread','setup',?2,?3,'t')",
                rusqlite::params![id, target_type, target],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let chapter = thread_scope(&db, &p, "cli-novel", &["--chapter-id", "chapter"]).unwrap();
    assert_eq!(
        chapter,
        story_thread_scoped_read_impl(&db, "cli-novel", None, Some("chapter"), None,).unwrap()
    );
    assert_eq!(chapter["locations"].as_array().unwrap().len(), 2);
    let link = thread_scope(&db, &p, "cli-novel", &["--link-id", "scene-link"]).unwrap();
    assert_eq!(
        link,
        story_thread_scoped_read_impl(&db, "cli-novel", None, None, Some("scene-link"),).unwrap()
    );
    assert_eq!(link["locations"][0]["chapterId"], "chapter");
    assert_eq!(
        thread_scope(&db, &p, "cli-novel", &["--link-id", "foreign-link"]).unwrap(),
        json!({"locations":[]})
    );
    assert!(thread_scope(
        &db,
        &p,
        "private-novel",
        &["--chapter-id", "private-chapter"]
    )
    .is_err());
    assert!(thread_scope(&db, &p, "cli-novel", &["--chapter-id", "private-chapter"]).is_err());
    assert!(thread_scope(
        &db,
        &p,
        "cli-novel",
        &["--chapter-id", "chapter", "--link-id", "scene-link"]
    )
    .is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        thread_scope(&db, &p, "cli-novel", &["--chapter-id", "chapter"]).unwrap(),
        chapter
    );
    crate::mcp::permissions::revoke(&db, p.agent_row_id.as_deref().unwrap(), "projects.read", "")
        .unwrap();
    assert!(thread_scope(&db, &p, "cli-novel", &["--link-id", "scene-link"]).is_err());
}
