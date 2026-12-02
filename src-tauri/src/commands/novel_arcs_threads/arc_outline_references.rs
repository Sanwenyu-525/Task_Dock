//! 大纲删除使弧光节点弱引用置空时，子节点与父弧光版本一并推进。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArcOutlineReference {
    pub id: String,
    pub arc_id: String,
    pub outline_node_id: String,
    pub revision: i64,
    pub arc_revision: i64,
    updated_at: String,
    arc_updated_at: String,
}
pub fn capture_arc_outline_references(
    conn: &Connection,
    project: &str,
    node: &str,
) -> AppResult<Vec<ArcOutlineReference>> {
    let mut stmt=conn.prepare("WITH RECURSIVE subtree(id) AS (SELECT id FROM novel_outline_nodes WHERE project_id=?1 AND id=?2 UNION SELECT n.id FROM novel_outline_nodes n JOIN subtree s ON n.parent_id=s.id WHERE n.project_id=?1)
        SELECT n.id,n.arc_id,n.outline_node_id,n.updated_at,a.updated_at
        FROM novel_character_arc_nodes n JOIN novel_character_arcs a ON a.id=n.arc_id AND a.project_id=n.project_id
        WHERE n.project_id=?1 AND n.outline_node_id IN(SELECT id FROM subtree) ORDER BY n.id")?;
    let rows = stmt
        .query_map(params![project, node], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(
            |(id, arc_id, outline_node_id, updated_at, arc_updated_at)| {
                let revision =
                    read_revision_snapshot(conn, "novel.character_arc_node", &id, &updated_at)?
                        .revision;
                let arc_revision =
                    read_revision_snapshot(conn, "novel.character_arc", &arc_id, &arc_updated_at)?
                        .revision;
                Ok(ArcOutlineReference {
                    id,
                    arc_id,
                    outline_node_id,
                    updated_at,
                    arc_updated_at,
                    revision,
                    arc_revision,
                })
            },
        )
        .collect()
}
pub fn finish_arc_outline_references(
    conn: &Connection,
    refs: Vec<ArcOutlineReference>,
    actor: &Principal,
) -> AppResult<()> {
    let mut arcs = std::collections::HashSet::new();
    for row in refs {
        bump_revision_from(
            conn,
            "novel.character_arc_node",
            &row.id,
            None,
            actor,
            &row.updated_at,
            &row.updated_at,
            "",
        )?;
        if arcs.insert(row.arc_id.clone()) {
            bump_revision_from(
                conn,
                "novel.character_arc",
                &row.arc_id,
                None,
                actor,
                &row.arc_updated_at,
                &row.arc_updated_at,
                "",
            )?;
        }
    }
    Ok(())
}

pub(super) fn ensure_outline_node(conn: &Connection, project_id: &str, id: &str) -> AppResult<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_outline_nodes WHERE id = ?1 AND project_id = ?2)",
        params![id, project_id],
        |r| r.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(AppError::Validation("大纲节点不属于当前小说项目".into()))
    }
}
