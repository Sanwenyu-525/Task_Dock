//! 唯一集中读取：计划归属以 JOIN 为准；根兼容列不一致的 Collab 行被隔离。

use crate::error::AppResult;
use rusqlite::{params, Connection};

macro_rules! source_sql {
    (prefix) => { r#"
WITH owned_plans AS (
  SELECT id, name, archived FROM planning_projects WHERE workspace_project_id=?1
), selected_plans AS (
  SELECT p.* FROM owned_plans p JOIN json_each(?2) s ON s.value=p.id WHERE ?3 IN (0,1)
), task_ids AS (
  SELECT task_id FROM workspace_task_links WHERE project_id=?1
  UNION SELECT task_id FROM task_plan_links WHERE project_id=?1
  UNION SELECT task_id FROM dws_task_links WHERE project_id=?1 AND task_id<>''
), task_memberships AS (
  SELECT l.task_id, p.id AS plan_id FROM task_plan_links l
    JOIN planning_milestones m ON m.id=l.phase_id OR m.id=l.milestone_id
    JOIN owned_plans p ON p.id=m.project_id WHERE l.project_id=?1
  UNION SELECT l.task_id, p.id FROM planning_feature_task_links l
    JOIN planning_features f ON f.id=l.feature_id
    JOIN owned_plans p ON p.id=f.project_id WHERE l.workspace_project_id=?1
  UNION SELECT l.target_id, p.id FROM collab_plan_links l
    JOIN collab_plans c ON c.id=l.plan_id
    JOIN owned_plans p ON p.id=c.project_id
    WHERE l.target_kind='task' AND (c.workspace_project_id='' OR c.workspace_project_id=?1)
  UNION SELECT l.task_id,p.id FROM collab_issue_task_links l
    JOIN collab_issues i ON i.id=l.issue_id JOIN owned_plans p ON p.id=i.project_id
    WHERE l.workspace_project_id=?1 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
), task_plans AS (
  SELECT m.task_id, CASE WHEN COUNT(DISTINCT m.plan_id)=1 THEN MIN(m.plan_id) END AS plan_id
    FROM task_memberships m JOIN selected_plans p ON p.id=m.plan_id GROUP BY m.task_id
), work_items(kind,id,display_kind,title,status,priority,revision,due_at,archived,plan_id,plan_title,
  description,assignee,updated_at,has_evidence,has_drafts,task_count,incomplete_tasks,task_can_move,task_recurring) AS (
"# };
    (issue) => { r#"
  SELECT 'issue' AS kind, i.id,
    CASE WHEN i.kind='feature' THEN 'requirement' ELSE i.kind END AS display_kind,
    i.title, i.status, i.priority, i.revision, NULL AS due_at,
    (p.archived<>0 OR i.status='archived') AS archived,
    p.id AS plan_id, p.name AS plan_title, i.description,
    NULLIF(i.assignee,'') AS assignee, i.updated_at,
    EXISTS(SELECT 1 FROM collab_evidence e WHERE e.subject_id=i.id AND e.project_id=i.project_id
      AND e.subject_kind IN ('issue','bug') AND (e.workspace_project_id='' OR e.workspace_project_id=?1)) AS has_evidence,
    EXISTS(SELECT 1 FROM collab_plans c WHERE c.issue_id=i.id AND c.project_id=i.project_id
      AND (c.workspace_project_id='' OR c.workspace_project_id=?1)) AS has_drafts, 0 AS task_count, 0 AS incomplete_tasks, 0,0
    FROM collab_issues i JOIN selected_plans p ON p.id=i.project_id
    WHERE i.workspace_project_id='' OR i.workspace_project_id=?1
"# };
    (feature) => { r#"
  SELECT 'feature', f.id, 'feature', f.title, f.status, f.priority, f.revision,
    f.target_date, p.archived<>0, p.id, p.name, f.description, NULL, f.updated_at, 0,0,0,0,0,0
    FROM planning_features f JOIN selected_plans p ON p.id=f.project_id
"# };
    (task) => { r#"
  SELECT 'task', t.id, 'task', t.title, t.status, t.priority, t.updated_at,
    t.due_at, COALESCE(p.archived,0)<>0, p.id, p.name, t.description, NULL, t.updated_at, 0,0,0,0,
    (
        EXISTS(SELECT 1 FROM workspace_task_links l WHERE l.project_id=?1 AND l.task_id=t.id)
        OR EXISTS(SELECT 1 FROM task_plan_links l
          JOIN planning_milestones m ON m.id=l.phase_id OR m.id=l.milestone_id
          JOIN selected_plans sp ON sp.id=m.project_id AND sp.archived=0
          WHERE l.project_id=?1 AND l.task_id=t.id)), t.recurrence_rule_id IS NOT NULL
    FROM tasks t JOIN task_ids ids ON ids.task_id=t.id
    LEFT JOIN task_plans tp ON tp.task_id=t.id LEFT JOIN selected_plans p ON p.id=tp.plan_id
    WHERE ?3=0 OR EXISTS(SELECT 1 FROM task_memberships m JOIN selected_plans s ON s.id=m.plan_id
      WHERE m.task_id=t.id)
"# };
    (collab_plan) => { r#"
  SELECT 'collab_plan', c.id, 'collab_plan', c.title, c.status, NULL, c.revision, NULL,
    (p.archived<>0 OR c.status='archived'), p.id, p.name,
    CASE WHEN c.solution_md<>'' THEN c.solution_md ELSE c.summary END, NULL, c.updated_at, 0,
    CASE WHEN json_valid(c.breakdown_json) THEN json_array_length(c.breakdown_json)>0 ELSE 0 END,
    (SELECT COUNT(*) FROM collab_plan_links l WHERE l.plan_id=c.id AND l.target_kind='task'),
    (SELECT COUNT(*) FROM collab_plan_links l LEFT JOIN tasks t ON t.id=l.target_id
      WHERE l.plan_id=c.id AND l.target_kind='task' AND (t.id IS NULL OR t.status<>'completed')), 0,0
    FROM collab_plans c JOIN selected_plans p ON p.id=c.project_id
    WHERE c.workspace_project_id='' OR c.workspace_project_id=?1
"# };
}

pub(super) const SOURCES: [&str; 4] = ["issue", "feature", "task", "collab_plan"];
pub(super) const WORK_ITEMS: &str = concat!(
    source_sql!(prefix),
    source_sql!(issue),
    " UNION ALL ",
    source_sql!(feature),
    " UNION ALL ",
    source_sql!(task),
    " UNION ALL ",
    source_sql!(collab_plan),
    ")"
);

/// 仅分源失败降级时组合仍可读取的投影；正常查询始终使用上面的单条联合 SQL。
pub(super) fn for_sources(sources: &[&str]) -> String {
    let projections = sources
        .iter()
        .map(|kind| match *kind {
            "issue" => source_sql!(issue),
            "feature" => source_sql!(feature),
            "task" => source_sql!(task),
            "collab_plan" => source_sql!(collab_plan),
            _ => unreachable!("生命周期来源必须来自固定清单"),
        })
        .collect::<Vec<_>>()
        .join(" UNION ALL ");
    format!("{}{projections})", source_sql!(prefix))
}

pub(super) const COLUMNS: &str = "kind,id,display_kind,title,status,priority,revision,due_at,archived,plan_id,plan_title,description,assignee,updated_at,has_evidence,has_drafts,task_count,incomplete_tasks,task_can_move,task_recurring";

pub(super) const COUNT_KIND: &str = "CASE WHEN kind='issue' THEN CASE WHEN display_kind='bug' THEN 'bug' ELSE 'requirement' END ELSE kind END";

/// 参数均为本模块调用方提供的固定 SQL 表达式；?1 始终是已授权的工作空间项目。
pub(super) fn effective_duplicate_predicate(issue_id: &str, plan_id: &str) -> String {
    format!(
        "EXISTS(SELECT 1 FROM collab_issue_links l
         JOIN collab_issues target ON target.id=l.target_id
         JOIN planning_projects target_plan ON target_plan.id=target.project_id
         WHERE l.issue_id={issue_id} AND l.target_kind='issue' AND l.relation='duplicate'
           AND target.id<>{issue_id} AND target.project_id={plan_id}
           AND target_plan.workspace_project_id=?1 AND target_plan.archived=0
           AND target.status<>'archived'
           AND (target.workspace_project_id='' OR target.workspace_project_id=?1))"
    )
}

/// 需求追溯、进度和验收统一使用。i 为已核对项目归属的工作项，?1 为项目根。
pub(super) fn pending_bug_predicate() -> String {
    let duplicate = effective_duplicate_predicate("i.id", "i.project_id");
    format!("i.kind='bug' AND i.status IN ('open','triaged','in_progress','resolved')
             AND NOT ({duplicate})")
}

pub(super) fn has_effective_duplicate(
    conn: &Connection,
    root: &str,
    plan: &str,
    issue_id: &str,
) -> AppResult<bool> {
    Ok(conn.query_row(
        &format!("SELECT {}", effective_duplicate_predicate("?3", "?2")),
        params![root, plan, issue_id],
        |row| row.get(0),
    )?)
}
