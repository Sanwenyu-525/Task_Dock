use super::EvidenceRequest;
use crate::error::AppResult;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension};
use serde_json::{Map, Value};

// Match lifecycle task ownership, including feature/issue links in historical plans.
const OWNED_TASKS: &str = "WITH owned_tasks AS (
    SELECT task_id FROM workspace_task_links WHERE project_id=?1
    UNION SELECT task_id FROM task_plan_links WHERE project_id=?1
    UNION SELECT task_id FROM dws_task_links WHERE project_id=?1 AND task_id<>''
    UNION SELECT l.task_id FROM planning_feature_task_links l
      JOIN planning_features f ON f.id=l.feature_id
      JOIN planning_projects p ON p.id=f.project_id AND p.workspace_project_id=?1
      WHERE l.workspace_project_id=?1
    UNION SELECT l.task_id FROM collab_issue_task_links l
      JOIN collab_issues i ON i.id=l.issue_id
      JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
      WHERE l.workspace_project_id=?1 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
    UNION SELECT l.target_id FROM collab_plan_links l
      JOIN collab_plans c ON c.id=l.plan_id
      JOIN planning_projects p ON p.id=c.project_id AND p.workspace_project_id=?1
      WHERE l.target_kind='task' AND (c.workspace_project_id='' OR c.workspace_project_id=?1)
) ";

pub(super) fn load(conn: &Connection, request: &EvidenceRequest) -> AppResult<Option<Value>> {
    let select = match request.kind.as_str() {
        "collab" | "evidence" => "SELECT e.* FROM collab_evidence e
          JOIN planning_projects p ON p.id=e.project_id AND p.workspace_project_id=?1
          WHERE e.id=?2 AND (e.workspace_project_id='' OR e.workspace_project_id=?1) AND (
            (e.subject_kind IN('bug','issue') AND EXISTS(SELECT 1 FROM collab_issues i
              WHERE i.id=e.subject_id AND i.project_id=e.project_id
              AND (i.workspace_project_id='' OR i.workspace_project_id=?1)))
            OR (e.subject_kind='task' AND e.subject_id IN(SELECT task_id FROM owned_tasks))
            OR (e.subject_kind='plan' AND EXISTS(SELECT 1 FROM collab_plans c
              WHERE c.id=e.subject_id AND c.project_id=e.project_id
              AND (c.workspace_project_id='' OR c.workspace_project_id=?1)))
            OR (e.subject_kind='visual' AND EXISTS(SELECT 1 FROM collab_visual_docs v
              WHERE v.id=e.subject_id AND v.project_id=e.project_id
              AND (v.workspace_project_id='' OR v.workspace_project_id=?1))))",
        "acceptance" => "SELECT a.* FROM dev_acceptance_records a WHERE a.id=?2 AND (
            (a.subject_kind='task' AND a.subject_id IN(SELECT task_id FROM owned_tasks))
            OR (a.subject_kind='planning_feature' AND EXISTS(SELECT 1 FROM planning_features f
              JOIN planning_projects p ON p.id=f.project_id AND p.workspace_project_id=?1 WHERE f.id=a.subject_id))
            OR EXISTS(SELECT 1 FROM dws_task_links l WHERE l.project_id=?1 AND l.acceptance_record_id=a.id))",
        "handoff" => "SELECT h.* FROM dev_handoff_packs h WHERE h.id=?2 AND (
            h.task_id IN(SELECT task_id FROM owned_tasks)
            OR EXISTS(SELECT 1 FROM dws_task_links l WHERE l.project_id=?1 AND l.handoff_pack_id=h.id))",
        // The ID is the exact scoped link, not build_id, which can repeat across repositories.
        "build" => "SELECT l.*,d.name AS repo_name,d.root_path AS _repo_root FROM dws_task_links l
            JOIN workspace_projects w ON w.id=l.project_id
            LEFT JOIN dev_projects d ON d.id=COALESCE(l.dev_project_id,w.dev_project_id)
            WHERE l.id=?2 AND l.project_id=?1 AND l.build_id<>''",
        "review" => "SELECT * FROM development_feature_reviews WHERE id=?2 AND workspace_project_id=?1",
        _ => return Ok(None),
    };
    let sql = format!("{OWNED_TASKS}{select}");
    let mut stmt = conn.prepare(&sql)?;
    let names = stmt
        .column_names()
        .iter()
        .map(|s| (*s).to_owned())
        .collect::<Vec<_>>();
    let record = stmt
        .query_row(params![request.workspace_project_id, request.id], |row| {
            let mut record = Map::new();
            for (index, name) in names.iter().enumerate() {
                let value = match row.get_ref(index)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(value) => Value::from(value),
                    ValueRef::Real(value) => Value::from(value),
                    ValueRef::Text(value) => {
                        Value::String(String::from_utf8_lossy(value).into_owned())
                    }
                    ValueRef::Blob(_) => Value::Null,
                };
                record.insert(name.clone(), value);
            }
            Ok(Value::Object(record))
        })
        .optional()?;
    Ok(record)
}
