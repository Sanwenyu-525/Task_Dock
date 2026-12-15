//! FLOW-02：开发事项（workspace_items）作为 Collab 工作项关联目标的行为边界。
//!
//! 三件事必须成立：① 事项只作「跟进容器」，关系类型固定 tracked_by；
//! ② 归属按项目根判定，跨项目事项不可关联；③ 关系不改变事项或工作项本身的状态。

use super::*;
use serde::de::DeserializeOwned;
use serde_json::json;
use task_dock_lib::collab::actor::Actor;
use task_dock_lib::development_lifecycle::links;

fn decode<T: DeserializeOwned>(value: serde_json::Value) -> T {
    serde_json::from_value(value).unwrap()
}

fn items(db: &Db) {
    db.with_transaction(|conn| {
        conn.execute_batch(
            r#"
            INSERT INTO workspace_items(id,project_id,title,stage,status,sort_order,metadata_json,created_at,updated_at)
              VALUES ('it1','a','事项一','前端','doing',0,'{}','2026-12-05','2026-12-05T08:00:00Z'),
                     ('it2','a','事项二','后端','todo',1,'{}','2026-12-05','2026-12-05T09:00:00Z'),
                     ('itarch','a','归档事项','前端','archived',2,'{}','2026-12-05','2026-12-05T10:00:00Z'),
                     ('itb','b','外项目事项','前端','todo',0,'{}','2026-12-05','2026-12-05T11:00:00Z');
            "#,
        )?;
        Ok(())
    })
    .unwrap();
}

fn item_link(issue: &str, item: &str, relation: &str, revision: &str, op: &str) -> links::LinkRequest {
    decode(json!({"workspaceProjectId":"a","issueId":issue,"targetKind":"item","targetId":item,
        "relation":relation,"expectedIssueRevision":1,"expectedTargetRevision":revision,"operationId":op}))
}

fn item_ref(root: &str, id: &str) -> EntityRef {
    EntityRef {
        workspace_project_id: root.into(),
        kind: "item".into(),
        id: id.into(),
        planning_project_id: None,
    }
}

fn count(db: &Db, table: &str) -> i64 {
    db.with_read(|c| Ok(c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?))
        .unwrap()
}

#[test]
fn item_link_is_track_only_and_readable_from_both_sides() {
    let db = setup();
    items(&db);
    let actor = Actor::ui();
    let created = links::link(
        &db,
        &actor,
        &item_link("i1", "it1", "tracked_by", "2026-12-05T08:00:00Z", "op-item-1"),
    )
    .unwrap();
    assert!(created.changed);
    assert_eq!(created.link.target.kind, "item");
    assert_eq!(created.link.target.id, "it1");
    assert_eq!(created.link.relation, "tracked_by");
    // 事项不属于任何计划：planning_project_id 必须为 NULL，不能编造计划归属。
    assert_eq!(created.link.target.planning_project_id, None);

    let from_item = links::list_links(
        &db,
        &actor,
        &links::LinksRequest {
            r#ref: item_ref("a", "it1"),
            limit: None,
        },
    )
    .unwrap();
    assert_eq!(from_item.links.len(), 1);
    assert_eq!(from_item.links[0].issue.id, "i1");

    // 事项侧反查必须自带标题、状态与 revision，前端不再自己拼两套数据。
    let page = links::item_links(
        &db,
        &actor,
        &links::ItemIssuesRequest {
            workspace_project_id: "a".into(),
            item_id: "it1".into(),
            limit: None,
        },
    )
    .unwrap();
    assert_eq!(page.links.len(), 1);
    assert_eq!(page.links[0].issue_id, "i1");
    assert_eq!(page.links[0].title, "预览 100%_test");
    assert_eq!(page.links[0].status, "open");
    assert_eq!(page.links[0].issue_revision, 1);
    assert_eq!(page.links[0].relation, "tracked_by");
    assert!(!page.truncated);

    // Bug 侧同样可读，且项目详情的关系清单能给出事项标题（不是 UUID）。
    let bug_link = links::link(
        &db,
        &actor,
        &item_link("b1", "it2", "tracked_by", "2026-12-05T09:00:00Z", "op-item-2"),
    )
    .unwrap();
    assert_eq!(bug_link.link.relation, "tracked_by");
    let detail = get_object(&db, &object("issue", "b1")).unwrap();
    let tracked = detail
        .relations
        .iter()
        .filter(|relation| relation.r#ref.kind == "item")
        .map(|relation| (relation.r#ref.id.as_str(), relation.title.as_str()))
        .collect::<Vec<_>>();
    assert_eq!(tracked, vec![("it2", "事项二")]);

    // 关系不改写任何一端的状态。
    let issue = get_object(&db, &object("issue", "i1")).unwrap();
    assert_eq!(issue.item.native_status.value, "open");
    let status: String = db
        .with_read(|c| {
            Ok(c.query_row("SELECT status FROM workspace_items WHERE id='it1'", [], |r| {
                r.get(0)
            })?)
        })
        .unwrap();
    assert_eq!(status, "doing");
}

#[test]
fn item_link_rejects_foreign_items_archived_items_and_other_relations() {
    let db = setup();
    items(&db);
    let actor = Actor::ui();
    let foreign = links::link(
        &db,
        &actor,
        &item_link("i1", "itb", "tracked_by", "2026-12-05T11:00:00Z", "op-foreign"),
    )
    .unwrap_err();
    assert!(matches!(foreign, AppError::Forbidden(_)), "{foreign:?}");
    let archived = links::link(
        &db,
        &actor,
        &item_link("i1", "itarch", "tracked_by", "2026-12-05T10:00:00Z", "op-arch"),
    )
    .unwrap_err();
    assert!(matches!(archived, AppError::Forbidden(_)), "{archived:?}");
    let wrong_relation = links::link(
        &db,
        &actor,
        &item_link("i1", "it1", "implemented_by", "2026-12-05T08:00:00Z", "op-rel"),
    )
    .unwrap_err();
    assert!(
        matches!(wrong_relation, AppError::Validation(_)),
        "{wrong_relation:?}"
    );
    assert_eq!(count(&db, "collab_issue_item_links"), 0);
}

#[test]
fn item_link_is_revision_guarded_idempotent_and_unlinkable() {
    let db = setup();
    items(&db);
    let actor = Actor::ui();
    let stale = links::link(
        &db,
        &actor,
        &item_link("i1", "it1", "tracked_by", "2026-12-04T00:00:00Z", "op-stale"),
    )
    .unwrap_err();
    assert!(matches!(stale, AppError::Conflict(_)), "{stale:?}");

    let first = links::link(
        &db,
        &actor,
        &item_link("i1", "it1", "tracked_by", "2026-12-05T08:00:00Z", "op-dup"),
    )
    .unwrap();
    // 同一请求重放返回同一关系；换操作标识再写一次也不产生重复行。
    let replay = links::link(
        &db,
        &actor,
        &item_link("i1", "it1", "tracked_by", "2026-12-05T08:00:00Z", "op-dup"),
    )
    .unwrap();
    assert!(replay.replayed && !replay.changed);
    let again = links::link(
        &db,
        &actor,
        &item_link("i1", "it1", "tracked_by", "2026-12-05T08:00:00Z", "op-dup-2"),
    )
    .unwrap();
    assert!(!again.changed);
    assert_eq!(count(&db, "collab_issue_item_links"), 1);

    let removed = links::unlink(
        &db,
        &actor,
        &decode(json!({"workspaceProjectId":"a","linkId":first.link.id,
            "expectedIssueRevision":1,"operationId":"op-unlink"})),
    )
    .unwrap();
    assert!(removed.changed);
    assert_eq!(count(&db, "collab_issue_item_links"), 0);
}

#[test]
fn item_links_stay_inside_the_project_root() {
    let db = setup();
    items(&db);
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &item_link("i1", "it1", "tracked_by", "2026-12-05T08:00:00Z", "op-root"),
    )
    .unwrap();
    // 外项目根读取时，同一个事项 id 不返回任何关系。
    let foreign = links::list_links(
        &db,
        &actor,
        &links::LinksRequest {
            r#ref: item_ref("b", "it1"),
            limit: None,
        },
    );
    let foreign = foreign.unwrap_err();
    assert!(matches!(foreign, AppError::Forbidden(_)), "{foreign:?}");
}