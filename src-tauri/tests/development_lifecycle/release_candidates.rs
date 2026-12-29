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


// A release draft is a saved revision of its deliverable, not just the text of
// the display summary. Use the real service/write transaction; no file IO.
fn release_deliverable(db: &Db, root: &str, phase: Option<&str>) -> task_dock_lib::project_hub::service::ProjectDeliverable {
    use task_dock_lib::project_hub::service::{create_deliverable, DeliverableInput};
    create_deliverable(db, root, DeliverableInput {
        title: "Same deliverable".into(), kind: "file".into(), phase_id: phase.map(str::to_string),
        target_path: "archive/same.zip".into(), external_url: String::new(),
        evidence: "same proof".into(), sort_order: None,
    }).unwrap()
}

fn revision_release_write(db: &Db, root: &str, payload: serde_json::Value) -> task_dock_lib::error::AppResult<String> {
    releases::write(db, root, &serde_json::from_value(payload).unwrap())
}

fn revision_draft(db: &Db, root: &str, version: &str, kind: &str, id: &str) -> String {
    revision_release_write(db, root, json!({"kind":"create","operationId":format!("create-{version}"),
        "version":version,"targetDate":null,"notes":"Record delivery","knownIssues":"",
        "items":[{"kind":kind,"id":id}]})).unwrap()
}

fn revision_publish(db: &Db, root: &str, id: &str, revision: i64, op: &str) -> task_dock_lib::error::AppResult<String> {
    revision_release_write(db, root, json!({"kind":"publish","operationId":op,"releaseId":id,
        "expectedRevision":revision,"target":"Isolated test","method":"Recorded manually","evidence":"Observed result"}))
}

fn revision_resave(db: &Db, id: &str, revision: i64, version: &str, source: &str) {
    revision_release_write(db, "a", json!({"kind":"edit","operationId":format!("refresh-{version}"),
        "releaseId":id,"expectedRevision":revision,"version":version,"targetDate":null,
        "notes":"Record delivery","knownIssues":"","items":[{"kind":"deliverable","id":source}]})).unwrap();
}

fn revision_release_state(db: &Db, id: &str) -> (String,String,i64,i64,i64) {
    db.with_read(|conn| {
        let (manifest,status,revision) = conn.query_row(
            "SELECT items_json,status,revision FROM development_releases WHERE id=?1", [id],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?;
        let events = conn.query_row("SELECT count(*) FROM development_release_events WHERE release_id=?1", [id], |r| r.get(0))?;
        let ops = conn.query_row("SELECT count(*) FROM development_lifecycle_operations WHERE workspace_project_id='a'", [], |r| r.get(0))?;
        Ok((manifest,status,revision,events,ops))
    }).unwrap()
}

fn revision_require_refresh(db: &Db, id: &str, current_revision: i64, op: &str) {
    let before=revision_release_state(db,id);
    let result=revision_publish(db,"a",id,current_revision,op);
    println!("saved draft={id} publish result={result:?}, unchanged={}", revision_release_state(db,id)==before);
    assert!(matches!(result, Err(AppError::Conflict(message)) if message.contains("清单对象或验收依据已更新")));
    assert_eq!(revision_release_state(db,id),before,"conflict must leave draft, revision, events and receipt unchanged");
}

fn revision_saved_source(db: &Db,id: &str) -> serde_json::Value {
    serde_json::from_str::<serde_json::Value>(&revision_release_state(db,id).0).unwrap()[0]["sourceRevision"].clone()
}

fn revision_patch(phase: Option<Option<String>>, kind: Option<&str>, expected: i64) -> task_dock_lib::project_hub::service::DeliverablePatch {
    use task_dock_lib::project_hub::service::DeliverablePatch;
    DeliverablePatch { expected_revision:expected,title:None,kind:kind.map(str::to_string),phase_id:phase,
        target_path:None,external_url:None,evidence:None,sort_order:None }
}

fn revision_legacy_json(raw: &str, source_revision: i64) -> String {
    // Emulate the old serializer without Value round-trip reordering keys.
    raw.replace(&format!(",\"sourceRevision\":{source_revision}"), "")
}

#[test]
fn release_deliverable_kind_and_phase_changes_require_explicit_resave() {
    use task_dock_lib::project_hub::service::update_deliverable;
    let db=setup();
    db.with_transaction(|c| { c.execute_batch("INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at)
        VALUES ('new-phase','old','Another plan phase','phase','t0','t0'),('outside-phase','foreign','Foreign phase','phase','t0','t0');")?; Ok(()) }).unwrap();
    let original=release_deliverable(&db,"a",Some("phase"));
    let id=revision_draft(&db,"a","kind-phase","deliverable",&original.id);
    // Same root may move a deliverable to a phase in another non-archived plan;
    // selecting a foreign phase must still fail at the source-service boundary.
    let foreign=update_deliverable(&db,"a",&original.id,revision_patch(Some(Some("outside-phase".into())),None,original.revision));
    assert!(matches!(foreign,Err(AppError::Validation(_))));
    let edited=update_deliverable(&db,"a",&original.id,revision_patch(Some(Some("new-phase".into())),Some("document"),original.revision)).unwrap();
    assert_eq!(edited.revision,original.revision+1);
    assert_eq!(edited.phase_id.as_deref(),Some("new-phase"));
    assert_eq!(edited.kind,"document");
    assert_eq!((&edited.title,&edited.status,&edited.target_path,&edited.external_url,&edited.evidence),
        (&original.title,&original.status,&original.target_path,&original.external_url,&original.evidence));
    revision_require_refresh(&db,&id,1,"changed-kind-phase");
    assert_eq!(revision_saved_source(&db,&id),json!(original.revision));
    revision_resave(&db,&id,1,"kind-phase",&original.id);
    assert_eq!(revision_saved_source(&db,&id),json!(edited.revision));
    revision_publish(&db,"a",&id,2,"changed-kind-phase").unwrap();
    assert_eq!(revision_release_state(&db,&id).1,"published");
}

#[test]
fn release_deliverable_rejected_then_resubmitted_same_visible_fields_is_stale() {
    use task_dock_lib::project_hub::service::{transition_deliverable,DeliverableAction,DeliverableTransitionInput};
    let db=setup();let original=release_deliverable(&db,"a",None);
    let act=|action,revision,reason:Option<&str>| transition_deliverable(&db,"a",&original.id,action,revision,DeliverableTransitionInput {
        review_note:None,reject_reason:reason.map(str::to_string),evidence:Some("same proof".into()),
    }).unwrap();
    let first=act(DeliverableAction::Submit,original.revision,None);
    let id=revision_draft(&db,"a","resubmit","deliverable",&original.id);
    let rejected=act(DeliverableAction::Reject,first.revision,Some("Review changed"));
    let next=act(DeliverableAction::Submit,rejected.revision,None);
    assert_eq!(first.status,"produced");assert_eq!(next.status,first.status);assert_eq!(next.evidence,first.evidence);
    assert_eq!(next.revision,first.revision+2);
    revision_require_refresh(&db,&id,1,"resubmit-conflict");
    assert_eq!(revision_saved_source(&db,&id),json!(first.revision));
    revision_resave(&db,&id,1,"resubmit",&original.id);
    assert_eq!(revision_saved_source(&db,&id),json!(next.revision));
    revision_publish(&db,"a",&id,2,"resubmit-conflict").unwrap();
}

#[test]
fn legacy_deliverable_draft_without_source_revision_is_preserved_and_requires_resave() {
    let db=setup();let original=release_deliverable(&db,"a",None);
    let id=revision_draft(&db,"a","legacy-draft","deliverable",&original.id);
    let old=revision_legacy_json(&revision_release_state(&db,&id).0,original.revision);
    db.with_transaction(|c|{c.execute("UPDATE development_releases SET items_json=?1 WHERE id=?2",rusqlite::params![old,id])?;Ok(())}).unwrap();
    assert!(revision_saved_source(&db,&id).is_null());
    revision_require_refresh(&db,&id,1,"legacy-no-revision");
    assert_eq!(revision_release_state(&db,&id).0,old);
    revision_resave(&db,&id,1,"legacy-draft",&original.id);
    assert_eq!(revision_saved_source(&db,&id),json!(original.revision));
    revision_publish(&db,"a",&id,2,"legacy-no-revision").unwrap();
}

#[test]
fn unchanged_deliverable_and_legacy_non_deliverable_draft_are_publishable() {
    let db=setup();let original=release_deliverable(&db,"a",None);
    let other=revision_draft(&db,"a","non-deliverable","bug","b1");
    assert!(!revision_release_state(&db,&other).0.contains("sourceRevision"));
    revision_publish(&db,"a",&other,1,"unchanged-bug").unwrap();
    let id=revision_draft(&db,"a","unchanged","deliverable",&original.id);
    revision_publish(&db,"a",&id,1,"unchanged-deliverable").unwrap();
    assert_eq!(revision_release_state(&db,&id).1,"published");
}

#[test]
fn release_deliverable_foreign_and_deleted_sources_still_reject_without_write() {
    use task_dock_lib::project_hub::service::delete_deliverable;
    let db=setup();let foreign=release_deliverable(&db,"b",None);
    let result=revision_release_write(&db,"a",json!({"kind":"create","operationId":"foreign-deliverable",
        "version":"foreign","targetDate":null,"notes":"Do not cross root","knownIssues":"",
        "items":[{"kind":"deliverable","id":foreign.id}]}));
    assert!(matches!(result,Err(AppError::NotFound(_))));
    let original=release_deliverable(&db,"a",None);let id=revision_draft(&db,"a","deleted","deliverable",&original.id);
    delete_deliverable(&db,"a",&original.id,original.revision).unwrap();
    let before=revision_release_state(&db,&id);
    assert!(matches!(revision_publish(&db,"a",&id,1,"deleted-conflict"),Err(AppError::NotFound(_))));
    assert_eq!(revision_release_state(&db,&id),before);
}

#[test]
fn published_and_withdrawn_deliverable_manifests_keep_exact_historical_json() {
    use task_dock_lib::project_hub::service::{update_deliverable,delete_deliverable};
    let db=setup();let original=release_deliverable(&db,"a",None);
    let id=revision_draft(&db,"a","published-history","deliverable",&original.id);
    revision_publish(&db,"a",&id,1,"publish-history").unwrap();
    let new_history=revision_release_state(&db,&id).0;
    // Seed pre-upgrade historical records only in this in-memory fixture. The
    // real released JSON is never resnapshotted/backfilled on read or withdraw.
    let legacy=revision_legacy_json(&new_history,original.revision);
    db.with_transaction(|c|{c.execute_batch("INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at,status) VALUES('legacy-published','a','old-published','note','','[]','human','t0','published'),('legacy-withdrawn','a','old-withdrawn','note','','[]','human','t1','withdrawn');")?;
        c.execute("UPDATE development_releases SET items_json=?1 WHERE id IN('legacy-published','legacy-withdrawn')",[&legacy])?;Ok(())}).unwrap();
    let changed=update_deliverable(&db,"a",&original.id,revision_patch(None,Some("asset"),original.revision)).unwrap();
    delete_deliverable(&db,"a",&original.id,changed.revision).unwrap();
    for (release,expected) in [(id.as_str(),new_history.as_str()),("legacy-published",legacy.as_str()),("legacy-withdrawn",legacy.as_str())] {
        let view=releases::read_page(&db,"a",Some(release),None).unwrap();
        assert_eq!(view.releases.len(),1);assert_eq!(view.releases[0].items.len(),1);
        assert_eq!(serde_json::to_string(&view.releases[0].items).unwrap(),expected);
        assert_eq!(revision_release_state(&db,release).0,expected);
    }
    revision_release_write(&db,"a",json!({"kind":"withdraw","operationId":"withdraw-history","releaseId":id,
        "expectedRevision":2,"target":"Isolated test","method":"Recorded manually","evidence":"Reverted"})).unwrap();
    assert_eq!(revision_release_state(&db,&id).0,new_history);
    assert_eq!(revision_release_state(&db,&id).1,"withdrawn");
}

// A release draft's item identity uses the same content/revision scope as
// item acceptance; a timestamp collision must not silently publish stale data.
const ITEM_RELEASE_STAMP: &str = "2026-12-25T12:34:56Z";

fn item_release_create(db: &Db, root: &str, parent: Option<String>, title: &str) -> task_dock_lib::commands::project_workspace::WorkspaceItem {
    task_dock_lib::commands::project_workspace::workspace_item_save_checked_impl(
        db, None, root.into(), parent, title.into(), Some("integration".into()),
        Some("doing".into()), Some(0), Some("{}".into()), None,
    ).unwrap()
}

fn item_release_read(db: &Db, root: &str, id: &str) -> task_dock_lib::commands::project_workspace::WorkspaceItem {
    db.with_read(|c| task_dock_lib::commands::project_workspace::workspace_item_get_in_conn(c, root, id)).unwrap()
}

fn item_release_pin_clock(db: &Db, item: &str) {
    // Test-only clock model: pin both source/counter baseline and the timestamp
    // of subsequent valid saves. The public service still performs authorization,
    // parent validation, CAS, the business update and the real revision bump.
    db.with_transaction(|c| {
        c.execute("UPDATE workspace_items SET updated_at=?1 WHERE id=?2", rusqlite::params![ITEM_RELEASE_STAMP,item])?;
        c.execute("UPDATE agent_resource_revisions SET updated_at=?1 WHERE resource_kind='development.item' AND resource_id=?2", rusqlite::params![ITEM_RELEASE_STAMP,item])?;
        c.execute_batch("CREATE TRIGGER item_release_fixed_clock AFTER UPDATE OF updated_at ON workspace_items
            WHEN NEW.updated_at<>'2026-12-25T12:34:56Z'
            BEGIN UPDATE workspace_items SET updated_at='2026-12-25T12:34:56Z' WHERE id=NEW.id; END;")?;
        Ok(())
    }).unwrap();
}

fn item_release_update(db: &Db, before: &task_dock_lib::commands::project_workspace::WorkspaceItem,
    parent: Option<String>, sort: i64, metadata: &str) -> task_dock_lib::commands::project_workspace::WorkspaceItem {
    task_dock_lib::commands::project_workspace::workspace_item_save_checked_impl(
        db, Some(before.id.clone()), before.project_id.clone(), parent, before.title.clone(),
        Some(before.stage.clone()), Some(before.status.clone()), Some(sort), Some(metadata.into()), Some(before.revision),
    ).unwrap()
}

fn item_release_scope(db: &Db, release: &str) -> serde_json::Value {
    serde_json::from_str::<serde_json::Value>(&revision_release_state(db,release).0).unwrap()[0]["sourceScopeVersion"].clone()
}

fn item_release_refresh(db: &Db, release: &str, version: &str, item: &str, revision: i64) {
    revision_release_write(db, "a", json!({"kind":"edit","operationId":format!("refresh-{version}-{revision}"),
        "releaseId":release,"expectedRevision":revision,"version":version,"targetDate":null,
        "notes":"Record delivery","knownIssues":"","items":[{"kind":"item","id":item}]})).unwrap();
}

fn item_release_legacy_json(raw: &str, scope: &serde_json::Value) -> String {
    // Keep exact serializer field ordering, including legacy bytes.
    if let Some(scope) = scope.as_str() {
        raw.replace(&format!(",\"sourceScopeVersion\":\"{scope}\""), "")
    } else {
        raw.to_string()
    }
}

#[test]
fn release_item_same_timestamp_authorized_parent_metadata_update_requires_resave() {
    let db = setup();
    let parent_a = item_release_create(&db,"a",None,"Parent A");
    let parent_b = item_release_create(&db,"a",None,"Parent B");
    let child = item_release_create(&db,"a",Some(parent_a.id.clone()),"Same item");
    item_release_pin_clock(&db,&child.id);
    let before = item_release_read(&db,"a",&child.id);
    let release = revision_draft(&db,"a","item-fixed-clock","item",&child.id);
    let old_scope = item_release_scope(&db,&release);
    let after = item_release_update(&db,&before,Some(parent_b.id.clone()),3,r#"{"result":"different"}"#);
    assert_eq!(after.parent_id.as_deref(),Some(parent_b.id.as_str()));
    assert_eq!(after.sort_order,3);
    assert_eq!(after.metadata_json,r#"{"result":"different"}"#);
    assert_eq!(after.updated_at,before.updated_at);
    assert_eq!(after.revision,before.revision+1);
    assert_eq!((&after.title,&after.stage,&after.status),(&before.title,&before.stage,&before.status));
    revision_require_refresh(&db,&release,1,"item-scope-compare");
    assert_eq!(item_release_scope(&db,&release),old_scope);
    item_release_refresh(&db,&release,"item-fixed-clock",&child.id,1);
    assert_ne!(item_release_scope(&db,&release),old_scope);
    assert_eq!(item_release_scope(&db,&release),json!(task_dock_lib::development_lifecycle::item_quality::read_item(&db,"a",&child.id).unwrap().scope_version));
    revision_publish(&db,"a",&release,2,"item-scope-compare").unwrap();
}

#[test]
fn release_item_same_timestamp_revision_only_update_cannot_reactivate_old_manifest() {
    let db = setup();
    let item = item_release_create(&db,"a",None,"Same item");
    item_release_pin_clock(&db,&item.id);
    let before = item_release_read(&db,"a",&item.id);
    let release = revision_draft(&db,"a","item-revision-only","item",&item.id);
    // Observable fields remain equal, but the real tested write service advances
    // its existing authoritative version. No new no-op policy is introduced.
    let after = item_release_update(&db,&before,before.parent_id.clone(),before.sort_order,&before.metadata_json);
    assert_eq!(after.updated_at,before.updated_at);
    assert_eq!(after.revision,before.revision+1);
    assert_eq!((&after.parent_id,&after.title,&after.stage,&after.status,after.sort_order,&after.metadata_json),
        (&before.parent_id,&before.title,&before.stage,&before.status,before.sort_order,&before.metadata_json));
    revision_require_refresh(&db,&release,1,"same-item-revision-advance");
    item_release_refresh(&db,&release,"item-revision-only",&item.id,1);
    revision_publish(&db,"a",&release,2,"same-item-revision-advance").unwrap();
}

#[test]
fn release_item_content_bound_scope_catches_legacy_metadata_without_counter_change() {
    let db = setup();
    let item = item_release_create(&db,"a",None,"Same item");
    let release = revision_draft(&db,"a","item-metadata-legacy","item",&item.id);
    let before = item_release_read(&db,"a",&item.id);
    // Defensive legacy/direct data control, not an alternative authorized IPC.
    db.with_transaction(|c| {
        c.execute("UPDATE workspace_items SET metadata_json=?1 WHERE id=?2 AND project_id='a'",
            rusqlite::params![r#"{"oldImport":"corrected"}"#,item.id])?;
        Ok(())
    }).unwrap();
    let after = item_release_read(&db,"a",&item.id);
    assert_eq!(after.revision,before.revision);
    assert_eq!(after.updated_at,before.updated_at);
    assert_ne!(after.metadata_json,before.metadata_json);
    revision_require_refresh(&db,&release,1,"legacy-metadata-conflict");
    item_release_refresh(&db,&release,"item-metadata-legacy",&item.id,1);
    revision_publish(&db,"a",&release,2,"legacy-metadata-conflict").unwrap();
}

#[test]
fn release_item_legacy_or_unknown_scope_drafts_are_preserved_until_explicit_resave() {
    let db = setup();
    let item = item_release_create(&db,"a",None,"Legacy item");
    let release = revision_draft(&db,"a","legacy-item-draft","item",&item.id);
    let raw = revision_release_state(&db,&release).0;
    let scope = item_release_scope(&db,&release);
    let legacy = item_release_legacy_json(&raw,&scope);
    // Missing token in old manifests must not be accepted even if unchanged.
    db.with_transaction(|c| {c.execute("UPDATE development_releases SET items_json=?1 WHERE id=?2",rusqlite::params![legacy,release])?;Ok(())}).unwrap();
    revision_require_refresh(&db,&release,1,"legacy-item-refresh");
    assert_eq!(revision_release_state(&db,&release).0,legacy);
    let before_first_refresh = revision_release_state(&db,&release);
    item_release_refresh(&db,&release,"legacy-item-draft",&item.id,1);
    let first_refresh = revision_release_state(&db,&release);
    assert_eq!(first_refresh.2,2);
    assert_eq!(first_refresh.1,"draft");
    assert_eq!(first_refresh.4,before_first_refresh.4+1);
    let known = first_refresh.0;
    let current = item_release_scope(&db,&release);
    let authoritative_scope = json!(task_dock_lib::development_lifecycle::item_quality::read_item(&db,"a",&item.id).unwrap().scope_version);
    assert_eq!(current,authoritative_scope);
    let unknown = known.replace(current.as_str().expect("current scope required after resave"),"unknown-version-token");
    db.with_transaction(|c| {c.execute("UPDATE development_releases SET items_json=?1 WHERE id=?2",rusqlite::params![unknown,release])?;Ok(())}).unwrap();
    revision_require_refresh(&db,&release,2,"unknown-item-refresh");
    assert_eq!(revision_release_state(&db,&release).0,unknown);
    let before_second_refresh = revision_release_state(&db,&release);
    assert_eq!(before_second_refresh.2,2);
    // Revision 2 is a new request, not a retry of the acknowledged revision-1 edit.
    // Reusing the first edit's operation ID must fail without changing the draft.
    let reused = revision_release_write(&db,"a",json!({"kind":"edit","operationId":"refresh-legacy-item-draft-1",
        "releaseId":release,"expectedRevision":2,"version":"legacy-item-draft","targetDate":null,
        "notes":"Record delivery","knownIssues":"","items":[{"kind":"item","id":item.id}]}));
    assert!(matches!(reused,Err(AppError::Conflict(message)) if message.contains("操作标识已用于不同请求")));
    assert_eq!(revision_release_state(&db,&release),before_second_refresh);
    item_release_refresh(&db,&release,"legacy-item-draft",&item.id,2);
    let second_refresh = revision_release_state(&db,&release);
    assert_eq!(second_refresh.2,3);
    assert_eq!(second_refresh.1,"draft");
    assert_eq!(second_refresh.4,before_second_refresh.4+1);
    assert_eq!(second_refresh.0,known);
    assert_eq!(item_release_scope(&db,&release),authoritative_scope);
    revision_publish(&db,"a",&release,3,"unknown-item-refresh").unwrap();
    let published = revision_release_state(&db,&release);
    assert_eq!(published.0,known);
    assert_eq!(published.1,"published");
    assert_eq!(published.2,4);
    assert_eq!(published.3,second_refresh.3+1);
    assert_eq!(published.4,second_refresh.4+1);
}

#[test]
fn release_item_unchanged_cross_root_archived_and_deleted_controls() {
    let db = setup();
    let item = item_release_create(&db,"a",None,"Unchanged");
    let outside = item_release_create(&db,"b",None,"Unchanged");
    let release = revision_draft(&db,"a","item-unchanged","item",&item.id);
    revision_publish(&db,"a",&release,1,"unchanged-item").unwrap();
    let foreign = revision_release_write(&db,"a",json!({"kind":"create","operationId":"foreign-item",
        "version":"foreign-item","targetDate":null,"notes":"Do not cross root","knownIssues":"","items":[{"kind":"item","id":outside.id}]}));
    assert!(matches!(foreign,Err(AppError::NotFound(_))));
    let local = item_release_create(&db,"a",None,"Other item");
    let draft = revision_draft(&db,"a","item-lost-source","item",&local.id);
    task_dock_lib::commands::project_workspace::workspace_item_save_checked_impl(&db,Some(local.id.clone()),"a".into(),None,
        local.title.clone(),Some(local.stage.clone()),Some("archived".into()),Some(local.sort_order),Some(local.metadata_json.clone()),Some(local.revision)).unwrap();
    let saved = revision_release_state(&db,&draft);
    assert!(matches!(revision_publish(&db,"a",&draft,1,"archived-item"),Err(AppError::NotFound(_))));
    assert_eq!(revision_release_state(&db,&draft),saved);
    db.with_transaction(|c| {c.execute("DELETE FROM workspace_items WHERE id=?1 AND project_id='a'",[&local.id])?;Ok(())}).unwrap();
    assert!(matches!(revision_publish(&db,"a",&draft,1,"deleted-item"),Err(AppError::NotFound(_))));
    assert_eq!(revision_release_state(&db,&draft),saved);
    // Other kinds retain their previous exact form and remain publishable.
    let unrelated = revision_draft(&db,"a","item-change-unrelated","bug","b1");
    assert!(!revision_release_state(&db,&unrelated).0.contains("sourceScopeVersion"));
    revision_publish(&db,"a",&unrelated,1,"unrelated-bug").unwrap();
}

#[test]
fn release_item_published_and_withdrawn_history_keeps_exact_legacy_and_current_bytes() {
    let db = setup();
    let item = item_release_create(&db,"a",None,"Historical item");
    let id = revision_draft(&db,"a","item-published-history","item",&item.id);
    revision_publish(&db,"a",&id,1,"item-publish-history").unwrap();
    let current = revision_release_state(&db,&id).0;
    let legacy = item_release_legacy_json(&current,&item_release_scope(&db,&id));
    db.with_transaction(|c| {
        c.execute_batch("INSERT INTO development_releases(id,workspace_project_id,version,notes,known_issues,items_json,actor,created_at,status)
            VALUES('item-legacy-pub','a','item-old-pub','note','','[]','human','t0','published'),
                  ('item-legacy-out','a','item-old-out','note','','[]','human','t1','withdrawn');")?;
        c.execute("UPDATE development_releases SET items_json=?1 WHERE id IN('item-legacy-pub','item-legacy-out')",[&legacy])?;
        c.execute("DELETE FROM workspace_items WHERE id=?1 AND project_id='a'",[&item.id])?;
        Ok(())
    }).unwrap();
    for (release, expected) in [(id.as_str(),current.as_str()),("item-legacy-pub",legacy.as_str()),("item-legacy-out",legacy.as_str())] {
        let view = releases::read_page(&db,"a",Some(release),None).unwrap();
        assert_eq!(view.releases.len(),1);
        assert_eq!(view.releases[0].items.len(),1);
        assert_eq!(serde_json::to_string(&view.releases[0].items).unwrap(),expected);
        assert_eq!(revision_release_state(&db,release).0,expected);
    }
    revision_release_write(&db,"a",json!({"kind":"withdraw","operationId":"item-withdraw-history","releaseId":id,
        "expectedRevision":2,"target":"Isolated test","method":"Recorded manually","evidence":"Reverted"})).unwrap();
    assert_eq!(revision_release_state(&db,&id).0,current);
    assert_eq!(revision_release_state(&db,&id).1,"withdrawn");
}
