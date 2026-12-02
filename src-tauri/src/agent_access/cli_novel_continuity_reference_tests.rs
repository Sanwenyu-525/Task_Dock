//! 删除定位对象时传播 Finding 版本，原证据、判断和历史保留。
use super::continuity_tests::{candidate, command, snapshot};
use super::*;
use crate::agent_access::domains::novel;

#[test]
fn continuity_reference_deletions_bump_only_affected_findings_and_global_once() {
    for target in ["chapter", "scene", "volume"] {
        let (db, p) = fixture(&format!("continuity-reference-{target}"));
        let volume = save(
            &db,
            &p,
            "volume",
            json!({"title":"定位卷"}),
            "continuity-volume",
        )
        .unwrap()
        .data;
        let chapter = save(
            &db,
            &p,
            "chapter",
            json!({"title":"定位章","volumeId":volume["id"]}),
            "continuity-chapter",
        )
        .unwrap()
        .data;
        let cid = chapter["id"].as_str().unwrap();
        db.with_transaction(|conn|{conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at) VALUES('continuity-scene','cli-novel',?1,'定位场景','2026','2026')",[cid])?;Ok(())}).unwrap();
        let mut a = candidate(cid, "有定位 A");
        a["scopeSceneId"] = json!("continuity-scene");
        let mut b = candidate(cid, "有定位 B");
        b["scopeSceneId"] = json!("continuity-scene");
        let mut c = candidate(cid, "仅有弱证据");
        c.as_object_mut().unwrap().remove("scopeChapterId");
        command(
            &db,
            &p,
            "continuity",
            "ai-import",
            json!({"expectedRevision":0,"candidates":[a,b,c]}),
            "continuity-import",
        )
        .unwrap();
        let before = snapshot(&db, &p);
        db.with_transaction(|conn| {
            match target {
                "chapter" => {
                    crate::commands::project_workspace::novel_chapter_delete_in_conn(conn, cid, &p)?
                }
                "volume" => crate::commands::project_workspace::novel_volume_delete_in_conn(
                    conn,
                    volume["id"].as_str().unwrap(),
                    &p,
                )?,
                _ => crate::commands::novel_timeline_scene::scene_delete_in_conn(
                    conn,
                    "cli-novel",
                    "continuity-scene",
                    &p,
                )?,
            }
            Ok(())
        })
        .unwrap();
        let after = snapshot(&db, &p);
        assert_eq!(after["revision"], 2, "{target}: 聚合版本只推进一次");
        for old in before["findings"].as_array().unwrap() {
            let id = old["id"].as_str().unwrap();
            let current = novel::get_continuity_finding(&db, &p, "cli-novel", id).unwrap();
            assert_eq!(current["evidence"], old["evidence"]);
            assert_eq!(current["history"], old["history"]);
            assert_eq!(current["status"], "new");
            if old["scopeSceneId"].is_null() {
                assert_eq!(current["revision"], 1);
            } else {
                assert_eq!(current["revision"], 2);
                assert!(current["scopeSceneId"].is_null());
                if target != "scene" {
                    assert!(current["scopeChapterId"].is_null());
                }
                db.with_read(|conn| {
                    assert_eq!(conn.query_row::<String,_,_>("SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.continuity_finding' AND resource_id=?1",[id],|r|r.get(0))?,"cli");Ok(())
                }).unwrap();
            }
        }
    }
}

#[test]
fn continuity_ui_reference_delete_and_outer_failure_do_not_lose_evidence_or_versions() {
    let (db, p) = fixture("continuity-reference-rollback");
    let chapter = save(
        &db,
        &p,
        "chapter",
        json!({"title":"删除定位"}),
        "continuity-chapter",
    )
    .unwrap()
    .data;
    let cid = chapter["id"].as_str().unwrap();
    command(
        &db,
        &p,
        "continuity",
        "ai-import",
        json!({"expectedRevision":0,"candidates":[candidate(cid,"范围变化")]}),
        "continuity-import",
    )
    .unwrap();
    let before = snapshot(&db, &p);
    let failure: AppResult<()> = db.with_transaction(|conn| {
        crate::commands::project_workspace::novel_chapter_delete_in_conn(conn, cid, &p)?;
        Err(AppError::Conflict("模拟外层提交失败".into()))
    });
    assert!(failure.is_err());
    assert_eq!(snapshot(&db, &p), before);
    crate::commands::project_workspace::novel_chapter_delete_impl(&db, cid).unwrap();
    let after = snapshot(&db, &p);
    assert_eq!(after["revision"], 2);
    assert_eq!(after["findings"][0]["revision"], 2);
    assert_eq!(
        after["findings"][0]["history"],
        before["findings"][0]["history"]
    );
    db.with_read(|conn| {
        assert_eq!(conn.query_row::<String,_,_>("SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.continuity' AND resource_id='cli-novel'",[],|r|r.get(0))?,"ui");Ok(())
    }).unwrap();
}
