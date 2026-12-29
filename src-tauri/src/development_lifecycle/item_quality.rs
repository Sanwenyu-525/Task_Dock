//! 开发事项的逐条人工验收（v168）。
//!
//! 事项没有 Planning 的固定验收标准字段，验收条目由本次登记人列明并随记录保存；
//! 记录只追加不可覆盖，事项内容或修订变化后旧结论标为待复验。

use super::links;
use crate::{
    collab::{
        actor::Actor,
        util::{new_id, now_iso, sha256_bytes, validate_text},
    },
    commands::{
        development_workspace::ensure_development_project,
        project_workspace::{workspace_item_get_in_conn, WorkspaceItem},
    },
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemCriterionResult {
    pub criterion: String,
    pub verdict: String,
    pub note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemReview {
    pub id: String,
    pub item_revision: String,
    pub criteria_version: String,
    pub code_snapshot: String,
    pub results: Vec<ItemCriterionResult>,
    pub actor: String,
    pub at: String,
    pub current: bool,
    pub stale_reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemQuality {
    pub item_id: String,
    pub title: String,
    pub stage: String,
    pub status: String,
    pub status_label: String,
    pub revision: String,
    pub scope_version: String,
    pub code_snapshot: Option<String>,
    pub history: Vec<ItemReview>,
    pub truncated: bool,
    pub read_only: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemAcceptanceInput {
    pub operation_id: String,
    pub expected_revision: String,
    pub expected_scope_version: String,
    pub code_snapshot: String,
    pub results: Vec<ItemCriterionResult>,
}

pub(super) fn status_label(status: &str) -> &str {
    match status {
        "todo" => "待办",
        "doing" => "进行中",
        "blocked" => "受阻",
        "done" => "已完成",
        "archived" => "归档",
        other => other,
    }
}

/// One opaque scope digest shared by detail and queue. The display revision is
/// still the timestamp, but the acceptance guard also binds the actual item
/// identity, authoritative revision, and complete persisted business fields.
pub(super) fn scope_version(item: &WorkspaceItem) -> AppResult<String> {
    let payload = serde_json::to_vec(&(
        "development.item.acceptance.v2",
        &item.project_id,
        &item.id,
        &item.parent_id,
        &item.title,
        &item.stage,
        &item.status,
        item.sort_order,
        &item.metadata_json,
        &item.created_at,
        &item.updated_at,
        item.revision,
    ))?;
    Ok(sha256_bytes(&payload))
}

struct Snapshot {
    title: String,
    stage: String,
    status: String,
    revision: String,
    scope_version: String,
    read_only: bool,
}

fn snapshot(conn: &Connection, root: &str, item_id: &str) -> AppResult<Snapshot> {
    let (_, project_status) = ensure_development_project(conn, root, false)?;
    let item = workspace_item_get_in_conn(conn, root, item_id).map_err(|error| match error {
        AppError::NotFound(_) => AppError::NotFound("开发事项不存在或不属于该项目".into()),
        other => other,
    })?;
    let scope_version = scope_version(&item)?;
    let read_only = project_status != "active" || item.status == "archived";
    Ok(Snapshot {
        title: item.title,
        stage: item.stage,
        status: item.status,
        revision: item.updated_at,
        scope_version,
        read_only,
    })
}

pub fn read_item(db: &Db, root: &str, item_id: &str) -> AppResult<ItemQuality> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let snap = snapshot(&tx, root, item_id)?;
        let mut stmt = tx.prepare(
            "SELECT id,item_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at
             FROM development_item_reviews WHERE workspace_project_id=?1 AND item_id=?2
             ORDER BY created_at DESC,rowid DESC LIMIT 101",
        )?;
        let mut rows = stmt.query(params![root, item_id])?;
        let mut history = Vec::new();
        let mut truncated = false;
        while let Some(row) = rows.next()? {
            if history.len() == 100 {
                truncated = true;
                break;
            }
            let id: String = row.get(0)?;
            let item_revision: String = row.get(1)?;
            let criteria_version: String = row.get(2)?;
            let saved_scope: String = row.get(3)?;
            let code_snapshot: String = row.get(4)?;
            let raw_results: String = row.get(5)?;
            let results: Vec<ItemCriterionResult> = serde_json::from_str(&raw_results)?;
            let current = item_revision == snap.revision && saved_scope == snap.scope_version;
            history.push(ItemReview {
                id,
                item_revision,
                criteria_version,
                code_snapshot,
                results,
                actor: row.get(6)?,
                at: row.get(7)?,
                current,
                stale_reason: if current {
                    None
                } else {
                    Some("事项内容、修订或核验依据已变化，待复验".into())
                },
            });
        }
        drop(rows);
        drop(stmt);
        let code_snapshot = history.first().map(|r| r.code_snapshot.clone());
        let quality = ItemQuality {
            item_id: item_id.to_string(),
            title: snap.title,
            stage: snap.stage,
            status: snap.status.clone(),
            status_label: status_label(&snap.status).into(),
            revision: snap.revision,
            scope_version: snap.scope_version,
            code_snapshot,
            history,
            truncated,
            read_only: snap.read_only,
        };
        tx.commit()?;
        Ok(quality)
    })
}

pub fn accept_item(
    db: &Db,
    root: &str,
    item_id: &str,
    input: &ItemAcceptanceInput,
) -> AppResult<String> {
    let actor = Actor::ui();
    let digest = links::request_digest(&(item_id, input))?;
    let op = validate_text(&input.operation_id, "操作标识", 180, true)?;
    db.with_transaction(|conn| {
        let snap = snapshot(conn, root, item_id)?;
        if snap.read_only {
            return Err(AppError::Forbidden(if snap.status == "archived" {
                "已归档事项只能查看验收历史".into()
            } else {
                "项目已归档，验收只读".into()
            }));
        }
        if let Some(id) = links::operation_replay(conn, &actor, root, &op, "item_accept", &digest)? {
            return Ok(id);
        }
        if snap.revision != input.expected_revision || snap.scope_version != input.expected_scope_version
        {
            return Err(AppError::Conflict(
                "事项内容或修订已更新，请刷新并重新核对".into(),
            ));
        }
        let code = validate_text(&input.code_snapshot, "代码或构建快照", 256, true)?;
        if input.results.is_empty() || input.results.len() > 100 {
            return Err(AppError::Validation(
                "请先列出验收条目，再逐项记录结论（1 至 100 条）".into(),
            ));
        }
        let mut seen = std::collections::HashSet::new();
        let mut criteria = Vec::with_capacity(input.results.len());
        let mut saved = Vec::with_capacity(input.results.len());
        for result in &input.results {
            let criterion = validate_text(&result.criterion, "验收条目", 500, true)?;
            if !seen.insert(criterion.clone()) {
                return Err(AppError::Validation("验收条目不能重复".into()));
            }
            if !matches!(result.verdict.as_str(), "pass" | "fail" | "blocked" | "waived") {
                return Err(AppError::Validation("标准或验收结论不匹配".into()));
            }
            let note = validate_text(&result.note, "验收说明", 3000, result.verdict != "pass")?;
            criteria.push(criterion.clone());
            saved.push(ItemCriterionResult {
                criterion,
                verdict: result.verdict.clone(),
                note,
            });
        }
        let criteria_version = links::request_digest(&criteria)?;
        let id = new_id("item_review");
        conn.execute(
            "INSERT INTO development_item_reviews(id,workspace_project_id,item_id,item_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                id,
                root,
                item_id,
                snap.revision,
                criteria_version,
                snap.scope_version,
                code,
                serde_json::to_string(&saved)?,
                actor.id,
                now_iso()
            ],
        )?;
        links::record_operation(conn, &actor, root, &op, "item_accept", &digest, &id)?;
        Ok(id)
    })
}

#[tauri::command]
pub async fn development_lifecycle_item_quality<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    item_id: String,
) -> AppResult<ItemQuality> {
    super::artifact_tests::desktop(window, db, move |db| {
        read_item(db, &workspace_project_id, &item_id)
    })
    .await
}

#[tauri::command]
pub async fn development_lifecycle_accept_item<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    item_id: String,
    input: ItemAcceptanceInput,
) -> AppResult<String> {
    super::artifact_tests::desktop(window, db, move |db| {
        accept_item(db, &workspace_project_id, &item_id, &input)
    })
    .await
}

#[cfg(test)]
mod scope_tests {
    use super::*;
    use crate::{
        agent_access::domains::revision::note_ui_write,
        commands::project_workspace::ITEM_REVISION_KIND,
        development_lifecycle::{quality_queue, LifecycleRequest},
    };

    const STAMP: &str = "2026-12-25T12:34:56Z";

    fn fixture() -> Db {
        let db = Db::open_in_memory().unwrap();
        db.with_transaction(|conn| {
            for root in ["a", "b"] {
                conn.execute(
                    "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                     VALUES (?1,?1,'development','active',?2,?2)",
                    params![root, STAMP],
                )?;
            }
            for (id, root) in [("a1", "a"), ("a2", "a"), ("b1", "b")] {
                conn.execute(
                    "INSERT INTO workspace_items(id,project_id,title,stage,status,sort_order,metadata_json,created_at,updated_at)
                     VALUES (?1,?2,'same title','integration','doing',0,'{}',?3,?3)",
                    params![id, root, STAMP],
                )?;
                assert_eq!(note_ui_write(conn, ITEM_REVISION_KIND, id, "", STAMP)?, 1);
            }
            Ok(())
        })
        .unwrap();
        db
    }

    fn request(scope: &ItemQuality, operation_id: &str) -> ItemAcceptanceInput {
        ItemAcceptanceInput {
            operation_id: operation_id.into(),
            expected_revision: scope.revision.clone(),
            expected_scope_version: scope.scope_version.clone(),
            code_snapshot: "fixture-commit".into(),
            results: vec![ItemCriterionResult {
                criterion: "criterion".into(),
                verdict: "pass".into(),
                note: "".into(),
            }],
        }
    }

    fn queue_state(db: &Db, root: &str, item: &str) -> String {
        let queue = quality_queue::read(
            db,
            &LifecycleRequest {
                workspace_project_id: root.into(),
                ..Default::default()
            },
        )
        .unwrap();
        queue
            .items
            .iter()
            .find(|entry| entry.r#ref.id == item)
            .expect("fixture item must appear in quality queue")
            .quality_state
            .to_owned()
    }

    #[test]
    fn item_acceptance_scope_is_bound_to_identity_and_exact_request_replay() {
        let db = fixture();
        let a1 = read_item(&db, "a", "a1").unwrap();
        for (root, id, op) in [("a", "a2", "wrong-item"), ("b", "b1", "wrong-project")] {
            let other = read_item(&db, root, id).unwrap();
            assert_eq!(other.revision, a1.revision);
            assert_ne!(other.scope_version, a1.scope_version);
            assert!(matches!(
                accept_item(&db, root, id, &request(&a1, op)),
                Err(AppError::Conflict(_))
            ));
            assert!(read_item(&db, root, id).unwrap().history.is_empty());
        }
        let original = request(&a1, "first-review");
        let id = accept_item(&db, "a", "a1", &original).unwrap();
        assert_eq!(accept_item(&db, "a", "a1", &original).unwrap(), id);
        let mut changed = request(&a1, "first-review");
        changed.results[0].note = "different request".into();
        assert!(matches!(
            accept_item(&db, "a", "a1", &changed),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(read_item(&db, "a", "a1").unwrap().history.len(), 1);
        let b1 = read_item(&db, "b", "b1").unwrap();
        accept_item(&db, "b", "b1", &request(&b1, "valid-b")).unwrap();
        assert_eq!(queue_state(&db, "b", "b1"), "current");
        assert_eq!(queue_state(&db, "a", "a2"), "unrecorded");
    }

    #[test]
    fn item_quality_and_queue_recheck_revision_metadata_and_legacy_scope() {
        let db = fixture();
        let original = read_item(&db, "a", "a1").unwrap();
        let legacy = sha256_bytes(
            &serde_json::to_vec(&("same title", "integration", "doing", STAMP)).unwrap(),
        );
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO development_item_reviews(id,workspace_project_id,item_id,item_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at)
                 VALUES ('legacy','a','a1',?1,'old-criteria',?2,'old-code',?3,'ui','2026-12-24T00:00:00Z')",
                params![
                    STAMP,
                    legacy,
                    r#"[{"criterion":"legacy","verdict":"pass","note":""}]"#
                ],
            )?;
            Ok(())
        })
        .unwrap();
        let legacy_view = read_item(&db, "a", "a1").unwrap();
        assert_eq!(legacy_view.history[0].id, "legacy");
        assert_eq!(legacy_view.history[0].code_snapshot, "old-code");
        assert!(!legacy_view.history[0].current);
        assert_eq!(queue_state(&db, "a", "a1"), "stale");
        let mut old_token = request(&original, "legacy-attempt");
        old_token.expected_scope_version = legacy;
        assert!(matches!(
            accept_item(&db, "a", "a1", &old_token),
            Err(AppError::Conflict(_))
        ));
        let accepted = request(&original, "current-review");
        let accepted_id = accept_item(&db, "a", "a1", &accepted).unwrap();
        assert_eq!(queue_state(&db, "a", "a1"), "current");

        // Clock collisions must not hide an authoritative revision increment,
        // even when all visible business fields and the display timestamp match.
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE workspace_items SET updated_at=?1 WHERE id='a1' AND project_id='a'",
                [STAMP],
            )?;
            assert_eq!(
                note_ui_write(conn, ITEM_REVISION_KIND, "a1", STAMP, STAMP)?,
                2
            );
            Ok(())
        })
        .unwrap();
        let changed = read_item(&db, "a", "a1").unwrap();
        assert_eq!(changed.revision, original.revision);
        assert_ne!(changed.scope_version, original.scope_version);
        assert!(!changed.history[0].current);
        assert_eq!(queue_state(&db, "a", "a1"), "stale");
        // Exact previously committed request is still replayable; it does not
        // append a new conclusion or reactivate the historical one.
        assert_eq!(accept_item(&db, "a", "a1", &accepted).unwrap(), accepted_id);
        assert!(matches!(
            accept_item(&db, "a", "a1", &request(&original, "stale-new-operation")),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(read_item(&db, "a", "a1").unwrap().history.len(), 2);
        accept_item(&db, "a", "a1", &request(&changed, "newly-reviewed")).unwrap();
        assert_eq!(queue_state(&db, "a", "a1"), "current");

        // A legacy/direct metadata change without timestamp or counter change
        // still invalidates the complete content-bound approval scope.
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE workspace_items SET metadata_json=?1 WHERE id='a1' AND project_id='a'",
                [r#"{"reviewScope":"changed"}"#],
            )?;
            Ok(())
        })
        .unwrap();
        let modified = read_item(&db, "a", "a1").unwrap();
        assert_eq!(modified.revision, changed.revision);
        assert_ne!(modified.scope_version, changed.scope_version);
        assert!(!modified.history[0].current);
        assert_eq!(queue_state(&db, "a", "a1"), "stale");
        assert!(matches!(
            accept_item(&db, "a", "a1", &request(&changed, "metadata-stale")),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(modified.history.len(), 3);
        accept_item(&db, "a", "a1", &request(&modified, "metadata-reviewed")).unwrap();
        let final_view = read_item(&db, "a", "a1").unwrap();
        assert_eq!(final_view.history.len(), 4);
        assert!(final_view.history[0].current);
        assert!(final_view
            .history
            .iter()
            .any(|review| review.id == "legacy" && !review.current));
        assert_eq!(queue_state(&db, "a", "a1"), "current");
    }
}
