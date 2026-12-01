//! 正文历史/卷/章/场景的删除必须传播审校版本，同时保留证据与状态历史。
use super::review_tests::{get, issue};
use super::*;
use crate::agent_access::domains::novel::ReviewKind;
use crate::commands::novel_revisions as business;

#[test]
fn review_reference_cascades_bump_only_affected_issues_and_parent_once() {
    for target in ["manuscript", "scene", "chapter", "volume"] {
        let (db, p, chapter, first, _) =
            manuscript_tests::setup(&format!("review-cascade-{target}"));
        let volume = save(
            &db,
            &p,
            "volume",
            json!({"title":"第一卷"}),
            "review-volume",
        )
        .unwrap()
        .data;
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_chapters SET volume_id=?1 WHERE id=?2", rusqlite::params![volume["id"].as_str().unwrap(),chapter])?;
            conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at) VALUES('review-scene','cli-novel',?1,'开场','2026-01-01','2026-01-01')",[&chapter])?;
            Ok(())
        }).unwrap();
        let scope = match target {
            "volume" => json!({"scopeKind":"volume","scopeVolumeId":volume["id"]}),
            "chapter" => json!({"scopeKind":"chapter","scopeChapterId":chapter}),
            "scene" => {
                json!({"scopeKind":"scene","scopeChapterId":chapter,"scopeSceneId":"review-scene"})
            }
            _ => json!({"scopeKind":"book"}),
        };
        let mut draft = json!({"name":"受影响轮次"});
        draft
            .as_object_mut()
            .unwrap()
            .extend(scope.as_object().unwrap().clone());
        let r = save(
            &db,
            &p,
            "review-round",
            json!({"draft":draft}),
            "review-round",
        )
        .unwrap()
        .data;
        let rid = r["id"].as_str().unwrap();
        let refs = json!({"chapterId":chapter,"sceneId":"review-scene","revisionId":first["id"]});
        let i = issue(&db, &p, rid, refs.clone(), "review-first");
        let j = issue(&db, &p, rid, refs, "review-second");
        let untouched = issue(&db, &p, rid, json!({}), "review-untouched");
        let iid = i["id"].as_str().unwrap();
        let jid = j["id"].as_str().unwrap();
        let before = get(&db, &p, ReviewKind::Round, rid);
        let history = get(&db, &p, ReviewKind::Issue, iid)["statusHistory"].clone();
        db.with_transaction(|conn| {
            let id = match target {
                "manuscript" => first["id"].as_str().unwrap(),
                "scene" => "review-scene",
                "chapter" => chapter.as_str(),
                _ => volume["id"].as_str().unwrap(),
            };
            match target {
                "manuscript" => {
                    business::revision_delete_in_conn(conn, "cli-novel", id, None, None, &p)?
                }
                "scene" => crate::commands::novel_timeline_scene::scene_delete_in_conn(
                    conn,
                    "cli-novel",
                    id,
                    &p,
                )?,
                "chapter" => {
                    crate::commands::project_workspace::novel_chapter_delete_in_conn(conn, id, &p)?
                }
                _ => crate::commands::project_workspace::novel_volume_delete_in_conn(conn, id, &p)?,
            }
            Ok(())
        })
        .unwrap();
        let after = get(&db, &p, ReviewKind::Round, rid);
        assert_eq!(
            after["revision"].as_i64().unwrap(),
            before["revision"].as_i64().unwrap() + 1,
            "{target}: 父轮次只推进一次"
        );
        assert_eq!(after["issues"].as_array().unwrap().len(), 3);
        for id in [iid, jid] {
            let current = get(&db, &p, ReviewKind::Issue, id);
            assert_eq!(current["revision"], 2, "{target}");
            assert_eq!(current["evidence"], "原始证据");
            assert_eq!(current["status"], "open");
            if target == "manuscript" {
                assert!(current["revisionId"].is_null());
            }
            if target == "scene" {
                assert!(current["sceneId"].is_null());
            }
            if target == "chapter" || target == "volume" {
                assert!(current["chapterId"].is_null());
                assert!(current["sceneId"].is_null());
                assert!(current["revisionId"].is_null());
                assert_eq!(after["scopeValid"], false);
            }
        }
        assert_eq!(
            get(&db, &p, ReviewKind::Issue, iid)["statusHistory"],
            history
        );
        assert_eq!(
            get(
                &db,
                &p,
                ReviewKind::Issue,
                untouched["id"].as_str().unwrap()
            )["revision"],
            1
        );
        db.with_read(|conn| {
            let source:String=conn.query_row("SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.review_issue' AND resource_id=?1",[iid],|r|r.get(0))?;
            assert_eq!(source,"cli"); Ok(())
        }).unwrap();
    }
}

#[test]
fn review_ui_reference_delete_and_transaction_rollback_preserve_versions() {
    let (db, p, chapter, first, _) = manuscript_tests::setup("review-reference-rollback");
    let r = review_tests::round(&db, &p);
    let rid = r["id"].as_str().unwrap();
    let i = issue(
        &db,
        &p,
        rid,
        json!({"chapterId":chapter,"revisionId":first["id"]}),
        "review-issue",
    );
    let before = get(&db, &p, ReviewKind::Round, rid);
    let result: AppResult<()> = db.with_transaction(|conn| {
        business::revision_delete_in_conn(
            conn,
            "cli-novel",
            first["id"].as_str().unwrap(),
            None,
            None,
            &p,
        )?;
        Err(AppError::Conflict("模拟外层响应失败".into()))
    });
    assert!(result.is_err());
    assert_eq!(get(&db, &p, ReviewKind::Round, rid), before);
    business::revision_delete_impl(&db, "cli-novel", first["id"].as_str().unwrap()).unwrap();
    assert_eq!(
        get(&db, &p, ReviewKind::Issue, i["id"].as_str().unwrap())["revision"],
        2
    );
    db.with_read(|conn| {
        let source:String=conn.query_row("SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.review_issue' AND resource_id=?1",[i["id"].as_str().unwrap()],|r|r.get(0))?;
        assert_eq!(source,"ui"); Ok(())
    }).unwrap();
}

#[test]
fn review_readonly_archive_foreign_and_revoked_replay_are_denied() {
    use crate::agent_access::domains::novel;
    let (db, p) = fixture("review-policy");
    let input = json!({"draft":{"name":"原轮次"}});
    let r = save(&db, &p, "review-round", input.clone(), "review-round")
        .unwrap()
        .data;
    let rid = r["id"].as_str().unwrap();
    let mut readonly = p.clone();
    readonly.read_only = true;
    assert!(novel::get_review(&db, &readonly, "cli-novel", ReviewKind::Round, rid).is_ok());
    assert!(save(
        &db,
        &readonly,
        "review-round",
        input.clone(),
        "review-readonly"
    )
    .is_err());
    let missing =
        novel::get_review(&db, &p, "cli-novel", ReviewKind::Round, "missing").unwrap_err();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('review-foreign','外部项目','novel','active','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_review_rounds(id,project_id,round_no,name,created_at,updated_at) VALUES('review-foreign-round','review-foreign',1,'外部轮次','2026-01-01','2026-01-01')",[])?;
        Ok(())
    }).unwrap();
    let foreign = novel::get_review(
        &db,
        &p,
        "cli-novel",
        ReviewKind::Round,
        "review-foreign-round",
    )
    .unwrap_err();
    assert_eq!(missing.code(), foreign.code());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(save(
        &db,
        &p,
        "review-round",
        json!({"draft":{"name":"归档后新写入"}}),
        "review-archive"
    )
    .is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    crate::mcp::auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(novel::get_review(&db, &p, "cli-novel", ReviewKind::Round, rid).is_err());
    assert!(save(&db, &p, "review-round", input, "review-round").is_err());
}
