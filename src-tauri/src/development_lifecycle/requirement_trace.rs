//! 整页需求的显式实现关系与功能 Bug；不继承列表的计划、搜索或分页裁剪。
use super::types::*;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use std::collections::{BTreeMap, BTreeSet};

const FEATURE_LIMIT: usize = 20;
const BUG_LIMIT: usize = 20;

const FEATURES: &str = r#"
WITH ranked AS (
  SELECT i.id AS requirement_id,f.id,f.project_id,f.title,f.status,
    ROW_NUMBER() OVER (PARTITION BY i.id ORDER BY f.id) AS position
  FROM json_each(?2) requested
  JOIN collab_issues i ON i.id=requested.value AND i.kind<>'bug'
  JOIN planning_projects ip ON ip.id=i.project_id AND ip.workspace_project_id=?1
  JOIN collab_issue_feature_links l ON l.issue_id=i.id
    AND l.workspace_project_id=?1 AND l.relation='implemented_by'
  JOIN planning_features f ON f.id=l.feature_id
  JOIN planning_projects fp ON fp.id=f.project_id AND fp.workspace_project_id=?1
  WHERE i.workspace_project_id='' OR i.workspace_project_id=?1
)
SELECT requirement_id,id,project_id,title,status FROM ranked
WHERE position<=?3 ORDER BY requirement_id,position
"#;

fn bugs_sql() -> String {
    let pending = super::sql::pending_bug_predicate();
    format!(
        r#"
WITH ranked AS (
  SELECT f.id AS feature_id,i.id,i.project_id,i.title,i.status,
    ROW_NUMBER() OVER (PARTITION BY f.id ORDER BY i.id) AS position
  FROM json_each(?2) requested
  JOIN planning_features f ON f.id=requested.value
  JOIN planning_projects fp ON fp.id=f.project_id AND fp.workspace_project_id=?1
  JOIN collab_issue_feature_links l ON l.feature_id=f.id
    AND l.workspace_project_id=?1 AND l.relation='affects'
  JOIN collab_issues i ON i.id=l.issue_id
  JOIN planning_projects ip ON ip.id=i.project_id AND ip.workspace_project_id=?1
  WHERE (i.workspace_project_id='' OR i.workspace_project_id=?1)
    AND ({pending})
)
SELECT feature_id,id,project_id,title,status FROM ranked
WHERE position<=?3 ORDER BY feature_id,position
"#
    )
}

pub(super) fn attach(conn: &Connection, root: &str, items: &mut [WorkItem]) -> AppResult<()> {
    let ids = items
        .iter()
        .filter(|item| item.r#ref.kind == "issue" && item.display_kind != "bug")
        .map(|item| item.r#ref.id.as_str())
        .collect::<Vec<_>>();
    if ids.is_empty() {
        return Ok(());
    }
    let mut traces = match load(conn, root, &ids) {
        Ok(traces) => traces,
        // 来源缺失或不可解码时保留主项；缺字段表示未知，不能伪装成没有实现关系。
        Err(AppError::Db(_)) => return Ok(()),
        Err(error) => return Err(error),
    };
    for item in items {
        if item.r#ref.kind == "issue" && item.display_kind != "bug" {
            item.requirement_trace = traces.remove(&item.r#ref.id);
        }
    }
    Ok(())
}

fn load(
    conn: &Connection,
    root: &str,
    ids: &[&str],
) -> AppResult<BTreeMap<String, RequirementTrace>> {
    let mut traces = ids
        .iter()
        .map(|id| ((*id).to_owned(), RequirementTrace::default()))
        .collect::<BTreeMap<_, _>>();
    let mut stmt = conn.prepare(FEATURES)?;
    let rows = stmt.query_map(
        params![
            root,
            serde_json::to_string(ids)?,
            (FEATURE_LIMIT + 1) as i64
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                RequirementTraceFeature {
                    r#ref: EntityRef {
                        workspace_project_id: root.into(),
                        kind: "feature".into(),
                        id: row.get(1)?,
                        planning_project_id: Some(row.get(2)?),
                    },
                    title: row.get(3)?,
                    status: row.get(4)?,
                    bugs: Vec::new(),
                },
            ))
        },
    )?;
    for row in rows {
        let (id, feature) = row?;
        let trace = traces.get_mut(&id).expect("查询仅包含传入的需求");
        if trace.features.len() == FEATURE_LIMIT {
            trace.truncated = true;
        } else {
            trace.features.push(feature);
        }
    }
    let feature_ids = traces
        .values()
        .flat_map(|trace| {
            trace
                .features
                .iter()
                .map(|feature| feature.r#ref.id.as_str())
        })
        .collect::<BTreeSet<_>>();
    let bugs = load_bugs(conn, root, &feature_ids)?;
    for trace in traces.values_mut() {
        for feature in &mut trace.features {
            if let Some((items, truncated)) = bugs.get(&feature.r#ref.id) {
                feature.bugs = items.clone();
                trace.truncated |= *truncated;
            }
        }
    }
    Ok(traces)
}

fn load_bugs(
    conn: &Connection,
    root: &str,
    ids: &BTreeSet<&str>,
) -> AppResult<BTreeMap<String, (Vec<RequirementTraceBug>, bool)>> {
    let mut bugs = BTreeMap::<String, (Vec<RequirementTraceBug>, bool)>::new();
    if ids.is_empty() {
        return Ok(bugs);
    }
    let mut stmt = conn.prepare(&bugs_sql())?;
    let rows = stmt.query_map(
        params![root, serde_json::to_string(ids)?, (BUG_LIMIT + 1) as i64],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                RequirementTraceBug {
                    r#ref: EntityRef {
                        workspace_project_id: root.into(),
                        kind: "issue".into(),
                        id: row.get(1)?,
                        planning_project_id: Some(row.get(2)?),
                    },
                    title: row.get(3)?,
                    status: row.get(4)?,
                },
            ))
        },
    )?;
    for row in rows {
        let (feature, bug) = row?;
        let (items, truncated) = bugs.entry(feature).or_default();
        if items.len() == BUG_LIMIT {
            *truncated = true;
        } else {
            items.push(bug);
        }
    }
    Ok(bugs)
}
