//! 引用权限、脏排序隔离及卷/章级联定位版本。
use super::timeline_tests::command;
use super::*;
use crate::{
    agent_access::domains::novel::{self, ArcResourceKind as Arc},
    commands::project_workspace,
};
#[test]
fn entity_refs_scope_archive_and_revoked_replay_are_enforced() {
    let (db, p) = fixture("refs-policy");
    let ch = scene_tests::chapter(&db, &p, "章");
    let character = save(
        &db,
        &p,
        "character",
        json!({"name":"甲"}),
        "refs-policy-character",
    )
    .unwrap()
    .data;
    let input = json!({"chapterId":ch,"entityType":"character","entityId":character["id"],"expectedRevision":0});
    let first = command(&db, &p, "ref", "add", input.clone(), "refs-policy-create").unwrap();
    let id = first["id"].as_str().unwrap();
    db.with_transaction(|c|{c.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('refs-private','私有','novel','active','t','t')",[])?;c.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",[])?;Ok(())}).unwrap();
    assert!(novel::get_entity_ref(&db, &p, "refs-private", id).is_err());
    assert_eq!(
        novel::get_entity_ref(&db, &p, "cli-novel", id).unwrap(),
        first
    );
    assert!(command(
        &db,
        &p,
        "ref",
        "update",
        json!({"id":id,"expectedRevision":1,"note":"归档不能写"}),
        "refs-policy-archived"
    )
    .is_err());
    mcp_auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(command(&db, &p, "ref", "add", input, "refs-policy-create").is_err());
}
#[test]
fn entity_refs_foreign_project_sort_rows_do_not_influence_own_append() {
    let (db, p) = fixture("refs-sort-scope");
    let ch = scene_tests::chapter(&db, &p, "章");
    db.with_transaction(|c|{
        c.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('refs-foreign','外部','novel','active','t','t')",[])?;
        for(i,project)in [("own","cli-novel"),("foreign","refs-foreign")] {
            c.execute("INSERT INTO novel_worldview_entries(id,project_id,kind,name,created_at,updated_at) VALUES(?1,?2,'location','地点','t','t')",rusqlite::params![i,project])?;
            c.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES(?1,?2,'人物','t','t')",rusqlite::params![format!("char-{i}"),project])?;
        }
        for(kind,id)in [("worldview","foreign"),("character","char-foreign")] {
            c.execute("INSERT INTO novel_entity_refs(id,project_id,entity_type,entity_id,chapter_id,sort_order,created_at) VALUES(?1,'refs-foreign',?2,?3,?4,900,'t')",rusqlite::params![format!("foreign-{kind}"),kind,id,ch])?;
        }Ok(())
    }).unwrap();
    let w = entity_ref_tests::add(&db, &p, &ch, "worldview", "own", None, "refs-own-world");
    let c = entity_ref_tests::add(&db, &p, &ch, "character", "char-own", None, "refs-own-char");
    assert_eq!(w["sortOrder"], 0);
    assert_eq!(c["sortOrder"], 0);
}
#[test]
fn entity_refs_parent_deletes_advance_ref_and_planning_versions_once_preserving_text() {
    for volume in [false, true] {
        let (db, p, a, b, arc) = arc_tests::arc_fixture(if volume {
            "refs-volume"
        } else {
            "refs-chapter"
        });
        let v = save(
            &db,
            &p,
            "volume",
            json!({"title":"卷"}),
            "refs-parent-volume",
        )
        .unwrap()
        .data;
        let ch = save(
            &db,
            &p,
            "chapter",
            json!({"title":"章","volumeId":v["id"]}),
            "refs-parent-chapter",
        )
        .unwrap()
        .data;
        let cid = ch["id"].as_str().unwrap();
        entity_ref_tests::add(&db, &p, cid, "character", &a, None, "refs-parent-ref");
        let scene = scene_tests::create(&db, &p, cid, "场景");
        let sid = scene["id"].as_str().unwrap();
        let mut nodes = Vec::new();
        for i in 0..2 {
            nodes.push(save(&db,&p,"arc-node",json!({"arcId":arc,"draft":{"title":format!("节点{i}"),"chapterId":cid,"sceneId":sid,"description":"保留内容"}}),&format!("refs-parent-node-{i}")).unwrap().data);
        }
        let rel = arc_tests::relation(&db, &p, &a, &b);
        let stage=save(&db,&p,"relation-stage",json!({"relationId":rel,"draft":{"label":"阶段","relationType":"friend","chapterId":cid,"sceneId":sid,"changeReason":"保留原因"}}),"refs-parent-stage").unwrap().data;
        let before = arc_tests::read(&db, &p, Arc::Arc, &arc)["revision"]
            .as_i64()
            .unwrap();
        let rb = novel::get_relation(&db, &p, "cli-novel", &rel).unwrap()["revision"]
            .as_i64()
            .unwrap();
        if volume {
            project_workspace::novel_volume_delete_impl(&db, v["id"].as_str().unwrap()).unwrap();
        } else {
            project_workspace::novel_chapter_delete_impl(&db, cid).unwrap();
        }
        for n in nodes {
            let after = arc_tests::read(&db, &p, Arc::Node, n["id"].as_str().unwrap());
            assert_eq!(after["revision"], 2);
            assert!(after["chapterId"].is_null());
            assert!(after["sceneId"].is_null());
            assert_eq!(after["description"], "保留内容");
        }
        let st = arc_tests::read(&db, &p, Arc::Stage, stage["id"].as_str().unwrap());
        assert_eq!(st["revision"], 2);
        assert_eq!(st["changeReason"], "保留原因");
        assert_eq!(
            arc_tests::read(&db, &p, Arc::Arc, &arc)["revision"],
            before + 1
        );
        assert_eq!(
            novel::get_relation(&db, &p, "cli-novel", &rel).unwrap()["revision"],
            rb + 1
        );
        db.with_read(|c| {
            assert_eq!(
                crate::commands::novel_workspace::entity_refs_revision_in_conn(c, "cli-novel")?,
                2
            );
            Ok(())
        })
        .unwrap();
    }
}
