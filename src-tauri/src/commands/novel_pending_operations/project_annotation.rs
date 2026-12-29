//! A read-only project history, even when its annotation/chapter has been retired.
//! No journal input, write token, restore path or business operation is returned.
use super::{action_ok, annotation, digest, generation, invalid, retention_available, stale, PendingScope};
use crate::{
    commands::{novel_research_source::validate_id, novel_workspace::ensure_novel_project},
    db::Db,
    error::AppResult,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

const PAGE_SIZE: usize = 20;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryCursor {
    project_id: String,
    generation: String,
    created_at: String,
    action: String,
    request_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryItem {
    project_id: String,
    chapter_id: String,
    annotation_id: String,
    action: String,
    request_id: String,
    created_at: String,
    generation: String,
    current_generation: bool,
    package_id: String,
    annotation_revision: i64,
    chapter_revision: i64,
    state: &'static str,
    retained: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    protocol: u8,
    project_id: String,
    generation: String,
    items: Vec<HistoryItem>,
    next_cursor: Option<HistoryCursor>,
}

fn hex64(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn annotation_action(value: &str) -> bool {
    matches!(value, "annotation_handoff" | "annotation_apply")
}
fn timestamp(value: &str) -> bool {
    value.len() <= 80 && chrono::DateTime::parse_from_rfc3339(value).is_ok()
}
fn uuid(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok_and(|u| !u.is_nil() && u.to_string() == value)
}

fn list_in_conn(
    c: &Connection,
    project_id: &str,
    cursor: Option<&HistoryCursor>,
) -> AppResult<HistoryPage> {
    validate_id(project_id)?;
    ensure_novel_project(c, project_id, false)?;
    // Together with the project check, these values are read in the command's
    // single snapshot transaction. A restore invalidates all outstanding cursors.
    let current = generation(c)?;
    if let Some(cursor) = cursor {
        if cursor.project_id != project_id || cursor.generation != current {
            return Err(stale());
        }
        if !timestamp(&cursor.created_at)
            || !annotation_action(&cursor.action)
            || !uuid(&cursor.request_id)
        {
            return Err(invalid());
        }
    }
    let retained_column = if retention_available(c)? { "retained_at IS NOT NULL" } else { "0" };
    let mut stmt = c.prepare(
        &format!("SELECT target_id,parent_id,action,request_id,created_at,generation,input,digest,{retained_column}
         FROM novel_pending_operations
         WHERE project_id=?1 AND target_kind='annotation' AND state='pending'
           AND action IN ('annotation_handoff','annotation_apply')
           AND (?2 IS NULL OR (created_at,action,request_id)<(?2,?3,?4))
         ORDER BY created_at DESC,action DESC,request_id DESC LIMIT 21"),
    )?;
    let rows = stmt.query_map(
        params![
            project_id,
            cursor.map(|v| v.created_at.as_str()),
            cursor.map(|v| v.action.as_str()),
            cursor.map(|v| v.request_id.as_str())
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, bool>(8)?,
            ))
        },
    )?;
    let mut items = Vec::with_capacity(PAGE_SIZE);
    let mut more = false;
    for row in rows {
        if items.len() == PAGE_SIZE {
            // The look-ahead row is not sent; actual verification is required
            // on the page on which it is displayed.
            row?;
            more = true;
            break;
        }
        let (annotation_id, chapter_id, action, request_id, created_at, stored_generation, raw, stored_digest, retained) =
            row?;
        let scope = PendingScope {
            project_id: project_id.into(),
            target_kind: "annotation".into(),
            target_id: annotation_id.clone(),
            parent_id: chapter_id.clone(),
        };
        action_ok(&scope, &action, &request_id)?;
        if !hex64(&stored_generation) || !timestamp(&created_at) {
            return Err(invalid());
        }
        let input = serde_json::from_str(&raw)?;
        if digest(&scope, &action, &request_id, &stored_generation, &input)? != stored_digest {
            return Err(stale());
        }
        let (package_id, annotation_revision, chapter_revision) =
            annotation::history_metadata(&action, &scope, &request_id, &input)?;
        items.push(HistoryItem {
            project_id: project_id.into(),
            chapter_id,
            annotation_id,
            action,
            request_id,
            created_at,
            current_generation: stored_generation == current,
            generation: stored_generation,
            package_id,
            annotation_revision,
            chapter_revision,
            state: "pending",
            retained,
        });
    }
    let next_cursor = if more {
        items.last().map(|row| HistoryCursor {
            project_id: project_id.into(),
            generation: current.clone(),
            created_at: row.created_at.clone(),
            action: row.action.clone(),
            request_id: row.request_id.clone(),
        })
    } else {
        None
    };
    Ok(HistoryPage {
        protocol: 1,
        project_id: project_id.into(),
        generation: current,
        items,
        next_cursor,
    })
}

#[tauri::command]
pub fn novel_pending_annotation_history<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: tauri::State<'_, Arc<Db>>,
    project_id: String,
    cursor: Option<HistoryCursor>,
) -> AppResult<HistoryPage> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "本书待核对历史")?;
    db.with_read(|c| {
        let tx = c.unchecked_transaction()?;
        list_in_conn(&tx, &project_id, cursor.as_ref())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace::workspace_project_save_impl;
    use serde_json::json;

    fn project(db: &Db, kind: &str) -> String {
        workspace_project_save_impl(db, None, format!("journal history fixture {}", uuid::Uuid::new_v4()), kind.into(), None, None, None)
            .unwrap()
            .id
    }

    fn seed(
        c: &Connection,
        project_id: &str,
        g: &str,
        n: u32,
        action: &str,
        state: &str,
    ) -> AppResult<()> {
        let request_id = format!("10000000-0000-4000-8000-{n:012x}");
        let annotation_id = format!("20000000-0000-4000-8000-{n:012x}");
        // No current chapter or annotation exists: only the old, scoped journal row.
        let scope = PendingScope {
            project_id: project_id.into(),
            target_kind: if action == "object_research" { "worldview".into() } else { "annotation".into() },
            parent_id: if action == "object_research" { String::new() } else { "retired-chapter".into() },
            target_id: annotation_id.clone(),
        };
        let input = if action == "annotation_handoff" {
            json!({"operationId":request_id,"projectId":project_id,"chapterId":scope.parent_id,
                "annotationId":annotation_id,"expectedAnnotationRevision":2,"expectedPackageId":"a".repeat(64),
                "expectedChapterRevision":3,"editorChapterSha256":"b".repeat(64),"expectedChapterSha256":"b".repeat(64),
                "targetAgentRowId":"fixture-agent-row","targetAgentId":"PRIVATE_RECIPIENT_METADATA"})
        } else if action == "annotation_apply" {
            json!({"operationId":request_id,"projectId":project_id,"chapterId":scope.parent_id,
                "annotationId":annotation_id,"annotationRevision":2,"packageId":"c".repeat(64),
                "chapterRevisionBefore":3,"chapterSha256Before":"d".repeat(64),"previewDigest":"e".repeat(64),
                "source":"manual_import","responseId":null})
        } else {
            json!({"privateResearch":"NEVER_EXPOSE_RESEARCH_SOURCE"})
        };
        let d = digest(&scope, action, &request_id, g, &input)?;
        c.execute("INSERT INTO novel_pending_operations(project_id,target_kind,target_id,parent_id,action,request_id,generation,digest,input,state,created_at)
          VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'2026-12-01T12:00:00+00:00')",
          params![project_id,scope.target_kind,scope.target_id,scope.parent_id,action,request_id,g,d,serde_json::to_string(&input)?,state])?;
        Ok(())
    }

    #[test]
    fn project_history_pages_unknown_intents_across_missing_targets_without_payload() {
        let db = Db::open_in_memory().unwrap();
        let p = project(&db, "novel");
        let other = project(&db, "novel");
        db.with_transaction(|c| {
            let g = generation(c)?;
            let earlier = "0".repeat(64);
            for n in 1..=43 {
                seed(c, &p, if n == 1 { &earlier } else { &g }, n,
                    if n % 2 == 0 { "annotation_apply" } else { "annotation_handoff" }, "pending")?;
            }
            seed(c, &other, &g, 90, "annotation_apply", "pending")?;
            seed(c, &p, &g, 91, "annotation_apply", "dismissed")?;
            seed(c, &p, &g, 92, "object_research", "pending")?;
            seed(c, &p, &g, 93, "annotation_apply", "pending")?;
            c.execute("UPDATE novel_pending_operations SET retained_at='2026-12-01T12:00:01+00:00' WHERE request_id=?1",
                ["10000000-0000-4000-8000-000000000002"])?;
            c.execute("UPDATE novel_pending_operations SET state='confirmed',input='null',confirmed_at='2026-12-01T12:00:01+00:00' WHERE request_id=?1",
                ["10000000-0000-4000-8000-00000000005d"])?;
            Ok(())
        }).unwrap();
        db.with_read(|c| {
            let mut cursor = None;
            let mut seen = std::collections::HashSet::new();
            let mut counts = Vec::new();
            let mut previous = 0;
            let mut retained = 0;
            loop {
                let page = list_in_conn(c, &p, cursor.as_ref())?;
                counts.push(page.items.len());
                let encoded = serde_json::to_string(&page)?;
                for forbidden in ["\"input\"", "\"digest\"", "previewDigest", "chapterSha256Before",
                    "PRIVATE_RECIPIENT_METADATA", "NEVER_EXPOSE_RESEARCH_SOURCE", &other] {
                    assert!(!encoded.contains(forbidden), "private or foreign value: {forbidden}");
                }
                for row in page.items {
                    assert_eq!(row.project_id, p);
                    assert_eq!(row.chapter_id, "retired-chapter");
                    assert_eq!(row.state, "pending");
                    assert_eq!(row.annotation_revision, 2);
                    assert_eq!(row.chapter_revision, 3);
                    assert!(seen.insert(row.request_id));
                    if !row.current_generation { previous += 1; }
                    if row.retained { retained += 1; }
                }
                cursor = page.next_cursor;
                if cursor.is_none() { break; }
            }
            assert_eq!(counts, [20,20,3]);
            assert_eq!(seen.len(), 43);
            assert_eq!(previous, 1);
            assert_eq!(retained, 1);
            // A read is never a receipt confirmation or a restore of the target.
            let count: i64 = c.query_row("SELECT COUNT(*) FROM novel_pending_operations",[],|r| r.get(0))?;
            assert_eq!(count,47);
            Ok(())
        }).unwrap();
    }

    #[test]
    fn wrong_cursor_scope_epoch_and_corrupt_records_fail_closed() {
        let db = Db::open_in_memory().unwrap();
        let p = project(&db, "novel");
        let other = project(&db, "novel");
        db.with_transaction(|c| {
            let g = generation(c)?;
            for n in 1..=21 { seed(c, &p, &g, n, "annotation_apply", "pending")?; }
            let mut cursor = list_in_conn(c, &p, None)?.next_cursor.unwrap();
            assert!(list_in_conn(c, &other, Some(&cursor)).is_err());
            cursor.generation = "0".repeat(64);
            assert!(list_in_conn(c, &p, Some(&cursor)).is_err());
            cursor.generation = g;
            cursor.action = "object_research".into();
            assert!(list_in_conn(c, &p, Some(&cursor)).is_err());
            c.execute("UPDATE novel_pending_operations SET digest=?1 WHERE request_id=?2",
                params!["0".repeat(64),"10000000-0000-4000-8000-000000000015"])?;
            assert!(list_in_conn(c, &p, None).is_err());
            Ok(())
        }).unwrap();
    }

    #[test]
    fn project_history_requires_a_real_novel_scope_and_keeps_archive_read_only() {
        let db = Db::open_in_memory().unwrap();
        let p = project(&db, "novel");
        let foreign_kind = project(&db, "general");
        db.with_transaction(|c| {
            let g = generation(c)?;
            seed(c, &p, &g, 1, "annotation_apply", "pending")?;
            c.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1", [&p])?;
            assert_eq!(list_in_conn(c, &p, None)?.items.len(), 1);
            assert!(list_in_conn(c, &foreign_kind, None).is_err());
            assert!(list_in_conn(c, "absent-project", None).is_err());
            let (state, retained_at): (String, Option<String>) = c.query_row(
                "SELECT state,retained_at FROM novel_pending_operations WHERE project_id=?1",
                [&p],
                |r| Ok((r.get(0)?, r.get(1)?))
            )?;
            assert_eq!(state, "pending");
            assert!(retained_at.is_none());
            Ok(())
        }).unwrap();
    }
}
