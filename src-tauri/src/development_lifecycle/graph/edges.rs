use super::super::EntityRef;
use crate::error::AppResult;
use rusqlite::{params, Connection};

pub(super) struct RawEdge {
    pub domain: String,
    pub id: String,
    pub from_kind: String,
    pub from_id: String,
    pub to_kind: String,
    pub to_id: String,
    pub relation: String,
    pub editable: bool,
}
const EDGES: &str = r#"
WITH edges(domain,relation_id,from_kind,from_id,to_kind,to_id,relation,editable) AS (
 SELECT 'collab_issue_feature_links',id,'issue',issue_id,'feature',feature_id,relation,1 FROM collab_issue_feature_links WHERE workspace_project_id=?4
 UNION ALL SELECT 'collab_issue_task_links',id,'issue',issue_id,'task',task_id,relation,1 FROM collab_issue_task_links WHERE workspace_project_id=?4
 UNION ALL SELECT 'planning_feature_task_links',id,'feature',feature_id,'task',task_id,relation,1 FROM planning_feature_task_links WHERE workspace_project_id=?4
 UNION ALL SELECT 'collab_issue_links',l.id,'issue',l.issue_id,
   CASE l.target_kind WHEN 'plan' THEN 'collab_plan' ELSE 'issue' END,l.target_id,
   CASE WHEN l.target_kind='plan' AND l.relation='related' THEN 'issue_plan' ELSE l.relation END,0
   FROM collab_issue_links l JOIN collab_issues i ON i.id=l.issue_id JOIN planning_projects p ON p.id=i.project_id WHERE p.workspace_project_id=?4
 UNION ALL SELECT 'collab_plans',c.id,'issue',c.issue_id,'collab_plan',c.id,'issue_plan',0
   FROM collab_plans c JOIN planning_projects p ON p.id=c.project_id WHERE p.workspace_project_id=?4 AND c.issue_id IS NOT NULL
 UNION ALL SELECT 'collab_plan_links',l.id,
   CASE l.target_kind WHEN 'issue' THEN 'issue' ELSE 'collab_plan' END,
   CASE l.target_kind WHEN 'issue' THEN l.target_id ELSE l.plan_id END,
   CASE l.target_kind WHEN 'issue' THEN 'collab_plan' WHEN 'visual' THEN 'visual' WHEN 'feature' THEN 'feature' ELSE 'task' END,
   CASE l.target_kind WHEN 'issue' THEN l.plan_id ELSE l.target_id END,
   CASE l.target_kind WHEN 'issue' THEN 'issue_plan' WHEN 'task' THEN 'plan_task' ELSE 'related' END,0
   FROM collab_plan_links l JOIN collab_plans c ON c.id=l.plan_id JOIN planning_projects p ON p.id=c.project_id WHERE p.workspace_project_id=?4
 UNION ALL SELECT 'collab_visual_links',id,'visual',document_id,
   CASE target_kind WHEN 'planning_feature' THEN 'feature' ELSE target_kind END,target_id,relation,0
   FROM collab_visual_links WHERE workspace_project_id=?4 AND target_kind<>'workspace_item'
)
SELECT domain,relation_id,from_kind,from_id,to_kind,to_id,relation,editable FROM edges
 WHERE ((from_kind=?1 AND from_id=?2) OR (to_kind=?1 AND to_id=?2))
   AND (?5 IS NULL OR (domain,relation_id)>(?5,?6))
 ORDER BY domain,relation_id LIMIT ?3
"#;
// Each UNION arm has a distinct domain and emits each source primary key once.
pub(super) fn neighbors(
    conn: &Connection,
    entity: &EntityRef,
    after: Option<(&str, &str)>,
    cap: usize,
) -> AppResult<(Vec<RawEdge>, bool)> {
    let (domain, id) = after.map_or((None, None), |(domain, id)| (Some(domain), Some(id)));
    let mut stmt = conn.prepare_cached(EDGES)?;
    let mut edges = stmt
        .query_map(
            params![
                entity.kind,
                entity.id,
                (cap + 1) as i64,
                entity.workspace_project_id,
                domain,
                id
            ],
            |r| {
                Ok(RawEdge {
                    domain: r.get(0)?,
                    id: r.get(1)?,
                    from_kind: r.get(2)?,
                    from_id: r.get(3)?,
                    to_kind: r.get(4)?,
                    to_id: r.get(5)?,
                    relation: r.get(6)?,
                    editable: r.get(7)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = edges.len() > cap;
    edges.truncate(cap);
    Ok((edges, truncated))
}
