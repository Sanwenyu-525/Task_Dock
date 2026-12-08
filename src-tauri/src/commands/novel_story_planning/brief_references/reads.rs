use super::*;

pub fn outline_brief_refs_list_impl(
    db: &Db,
    project: &str,
    node: Option<&str>,
    chapter: Option<&str>,
) -> AppResult<OutlineBriefRefsSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        outline_brief_refs_list_in_conn(&tx, project, node, chapter)
    })
}

/// 无节点筛选时只返回实际采用字段的节点；指定节点时也返回尚未采用的版本 0。
pub fn outline_brief_refs_list_in_conn(
    conn: &Connection,
    project: &str,
    node: Option<&str>,
    chapter: Option<&str>,
) -> AppResult<OutlineBriefRefsSnapshot> {
    let project = validated_id(project)?;
    let node = node.map(validated_id).transpose()?;
    let chapter = chapter.map(validated_id).transpose()?;
    ensure_novel_project(conn, project, false)?;
    if let Some(node) = node {
        ensure_node_in_project(conn, project, node)?;
    }
    ensure_target_chapter(conn, project, chapter)?;
    let brief = read_brief(conn, project)?;
    let brief_revision = story_brief_revision_in_conn(conn, project)?;
    let mut statement = conn.prepare(
        "SELECT n.id,n.title,n.target_chapter_id,COALESCE(v.version,0),
                r.field,r.captured_value,r.captured_brief_revision
         FROM novel_outline_nodes n LEFT JOIN novel_outline_brief_ref_versions v
           ON v.project_id=n.project_id AND v.node_id=n.id
         LEFT JOIN novel_outline_brief_refs r
           ON r.project_id=n.project_id AND r.node_id=n.id
         WHERE n.project_id=?1 AND (?2 IS NULL OR n.id=?2)
           AND (?3 IS NULL OR n.target_chapter_id=?3)
           AND (?2 IS NOT NULL OR r.field IS NOT NULL)
         ORDER BY n.sort_order,n.created_at,n.id,r.field",
    )?;
    let mut rows = statement.query(params![project, node, chapter])?;
    let mut nodes: Vec<OutlineBriefNodeRefs> = Vec::new();
    while let Some(row) = rows.next()? {
        let node_id: String = row.get(0)?;
        if nodes.last().is_none_or(|node| node.node_id != node_id) {
            nodes.push(OutlineBriefNodeRefs {
                node_id,
                node_title: row.get(1)?,
                chapter_id: row.get(2)?,
                refs_version: row.get(3)?,
                fields: Vec::new(),
            });
        }
        if let Some(field) = row.get::<_, Option<String>>(4)? {
            let captured_value: String = row.get(5)?;
            let preview = field_preview(
                brief.as_ref(),
                CapturedBriefField {
                    field,
                    captured_value: serde_json::from_str(&captured_value)?,
                    captured_brief_revision: row.get(6)?,
                },
            )?;
            if let Some(node) = nodes.last_mut() {
                node.fields.push(preview);
            }
        }
    }
    Ok(OutlineBriefRefsSnapshot {
        project_id: project.into(),
        brief_revision,
        nodes,
    })
}

fn field_preview(
    brief: Option<&NovelStoryBrief>,
    captured: CapturedBriefField,
) -> AppResult<OutlineBriefFieldRef> {
    let brief = brief.ok_or_else(|| AppError::NotFound("采用来源的故事企划不存在".into()))?;
    let current_value = brief_field_value(brief, &captured.field)?;
    Ok(OutlineBriefFieldRef {
        stale: captured.captured_value != current_value,
        field: captured.field,
        captured_value: captured.captured_value,
        current_value,
        captured_brief_revision: captured.captured_brief_revision,
    })
}
