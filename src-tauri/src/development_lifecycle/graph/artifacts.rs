//! Read-only graph evidence for the selected object, not a crawler over project history.
use super::{EntityRef, GraphArtifact};
use crate::error::AppResult;
use rusqlite::{params, Connection};

pub(super) fn read(
    conn: &Connection,
    center: &EntityRef,
    remaining: usize,
) -> AppResult<(Vec<GraphArtifact>, bool)> {
    let cap = remaining.min(20);
    let sql = match center.kind.as_str() {
        "feature" => "WITH recent AS (
            SELECT id,version,status,created_at,items_json FROM development_releases WHERE workspace_project_id=?1
            ORDER BY created_at DESC,rowid DESC LIMIT 20
          ), hits AS (
            SELECT id,version,status,created_at FROM recent
            WHERE EXISTS(SELECT 1 FROM json_each(items_json) i WHERE json_extract(i.value,'$.kind')='feature'
                AND json_extract(i.value,'$.id')=?2)
          )
          SELECT 'review',id,'人工验收 r'||feature_revision,created_at,'development_feature_reviews',''
           FROM development_feature_reviews WHERE workspace_project_id=?1 AND feature_id=?2
          UNION ALL SELECT 'release',id,version,created_at,'development_releases',status FROM hits
          ORDER BY 4 DESC,2 LIMIT ?3",
        "issue" => "SELECT 'collab',e.id,e.title,e.created_at,'collab_evidence',''
          FROM collab_evidence e JOIN collab_issues i ON i.id=e.subject_id AND i.project_id=e.project_id
          JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
          WHERE i.id=?2 AND e.subject_kind IN ('issue','bug') AND (e.workspace_project_id='' OR e.workspace_project_id=?1)
          UNION ALL SELECT 'retro',q.id,'版本 '||r.version||' 复盘',q.created_at,'development_release_retros',r.id
          FROM development_release_retros q JOIN development_releases r ON r.id=q.release_id AND r.workspace_project_id=?1
          JOIN collab_issues i ON i.id=q.issue_id AND q.planning_project_id=i.project_id AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
          JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
          WHERE q.issue_id=?2 ORDER BY 4 DESC,2 LIMIT ?3",
        "task" => "SELECT 'build',l.id,l.build_id,l.updated_at,'dws_task_links',''
          FROM dws_task_links l WHERE l.project_id=?1 AND l.task_id=?2 AND l.build_id<>''
          UNION ALL SELECT 'acceptance',a.id,CASE WHEN a.summary='' THEN '人工任务验收' ELSE a.summary END,
          a.created_at,'dev_acceptance_records',a.verdict FROM dev_acceptance_records a
          WHERE EXISTS(SELECT 1 FROM dws_task_links l WHERE l.project_id=?1 AND l.task_id=?2 AND l.acceptance_record_id=a.id)
          AND a.subject_kind='task' AND a.subject_id=?2
          UNION ALL SELECT 'agent_operation',id,action,updated_at,'agent_operations',status FROM agent_operations
          WHERE project_id=?1 AND resource_kind='task' AND resource_id=?2 AND actor_kind='agent'
          ORDER BY 4 DESC,2 LIMIT ?3",
        _ => return Ok((Vec::new(), false)),
    };
    let mut stmt = conn.prepare(sql)?;
    let mut result = stmt
        .query_map(
            params![center.workspace_project_id, center.id, cap + 1],
            |row| {
                Ok(GraphArtifact {
                    kind: row.get(0)?,
                    id: row.get(1)?,
                    title: row.get(2)?,
                    observed_at: row.get(3)?,
                    source_domain: row.get(4)?,
                    source_context: row.get(5)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let release_window_cut = if center.kind == "feature" {
        conn.query_row("SELECT EXISTS(SELECT 1 FROM development_releases WHERE workspace_project_id=?1 LIMIT 1 OFFSET 20)",
            [&center.workspace_project_id], |row| row.get::<_, bool>(0))?
    } else {
        false
    };
    let truncated = result.len() > cap || release_window_cut;
    result.truncate(cap);
    Ok((result, truncated))
}
