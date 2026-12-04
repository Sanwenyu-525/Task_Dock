use std::collections::HashSet;
use task_dock_lib::collab::{actor::Actor, model::VisualInput, service::Core};
use task_dock_lib::db::Db;

fn fixture(amount: usize) -> Db {
    let db = Db::open_in_memory().unwrap();
    db.with_transaction(|conn| {
        for (ws, plan) in [("paging-ws", "paging-plan"), ("other-ws", "other-plan")] {
            conn.execute(
                "INSERT INTO workspace_projects
                 (id,name,kind,status,created_at,updated_at,description,goal)
                 VALUES (?1,?1,'general','active','2026-01-01','2026-01-01','','')",
                [ws],
            )?;
            conn.execute(
                "INSERT INTO planning_projects
                 (id,name,description,status,created_at,updated_at,workspace_project_id,is_active)
                 VALUES (?1,?1,'','in_progress','2026-01-01','2026-01-01',?2,1)",
                [plan, ws],
            )?;
            conn.execute(
                "UPDATE workspace_projects SET active_plan_id=?1 WHERE id=?2",
                [plan, ws],
            )?;
        }
        let ui = Actor::ui();
        let core = Core::new(conn);
        let input = |kind: &str, title: String, description: &str| VisualInput {
            title,
            description: description.to_string(),
            kind: kind.to_string(),
            source_format: "json".to_string(),
            source_content: serde_json::json!({
                "nodes": [{"id": "n", "label": "节点", "kind": if kind == "architecture" {"module"} else {"process"}}],
                "edges": [],
            }).to_string(),
            plan_id: None,
            preview_asset: None,
            authoring_mode: None,
        };
        for index in 0..amount {
            let kind = if index % 2 == 0 {
                "flowchart"
            } else {
                "architecture"
            };
            let description = if index == 0 {
                "保留字 %_ NATIVE-NEEDLE"
            } else {
                ""
            };
            let doc = core.create_visual_in_workspace(
                &ui,
                "paging-ws",
                None,
                &input(kind, format!("Document {index:04}"), description),
            )?;
            // Deliberate timestamp ties require stable ID tie-breaking; the needle is outside page 1.
            let timestamp = if index == 0 {
                "2025-12-31"
            } else {
                "2026-01-01"
            };
            conn.execute(
                "UPDATE collab_visual_docs SET updated_at=?1 WHERE id=?2",
                [timestamp, &doc.id],
            )?;
        }
        core.create_visual_in_workspace(
            &ui,
            "other-ws",
            None,
            &input("flowchart", "保留字 %_ NATIVE-NEEDLE".into(), ""),
        )?;
        Ok(())
    })
    .unwrap();
    db
}

#[test]
fn workspace_paging_search_and_type_cover_100_101_and_500() {
    for amount in [100, 101, 500] {
        let db = fixture(amount);
        db.with_conn(|conn| {
            let ui = Actor::ui();
            let core = Core::new(conn);
            let list = |page, kind, query| {
                core.search_visuals_in_workspace(
                    &ui,
                    "paging-ws",
                    kind,
                    Some(page),
                    Some(100),
                    query,
                )
            };
            let mut unique_ids = HashSet::new();
            let pages = (amount + 99) / 100;
            for page in 1..=pages {
                let docs = list(page as i64, None, None)?;
                assert_eq!(
                    (docs.total, docs.page, docs.page_size),
                    (amount as i64, page as i64, 100)
                );
                assert_eq!(docs.items.len(), 100.min(amount - (page - 1) * 100));
                for doc in docs.items {
                    assert_eq!(doc.workspace_project_id, "paging-ws");
                    assert!(unique_ids.insert(doc.id));
                    if amount > 100 && page == 1 {
                        assert_ne!(doc.title, "Document 0000");
                    }
                }
            }
            assert_eq!(unique_ids.len(), amount);
            assert!(list(pages as i64 + 1, None, None)?.items.is_empty());
            let hit = list(1, Some("flowchart"), Some("  %_ native-needle  "))?;
            assert_eq!(hit.total, 1);
            assert_eq!(hit.items[0].title, "Document 0000");
            assert_eq!(list(1, Some("architecture"), Some("%_"))?.total, 0);
            assert_eq!(
                list(1, Some("flowchart"), None)?.total,
                ((amount + 1) / 2) as i64
            );
            assert_eq!(list(1, None, Some("Document 0001"))?.total, 1);
            Ok(())
        })
        .unwrap();
    }
}
