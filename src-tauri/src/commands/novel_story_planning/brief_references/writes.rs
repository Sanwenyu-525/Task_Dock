use super::*;
use crate::agent_access::{Principal, Source};

pub fn outline_brief_refs_save_impl(
    db: &Db,
    project: &str,
    node: &str,
    fields: Vec<String>,
    expected_brief_revision: i64,
    expected_refs_version: i64,
) -> AppResult<OutlineBriefNodeRefs> {
    let actor = Principal::local(Source::Ui);
    db.with_transaction(|conn| {
        outline_brief_refs_save_in_conn(
            conn,
            project,
            node,
            fields,
            expected_brief_revision,
            expected_refs_version,
            &actor,
        )
    })
}

/// 替换采用关系并将所选字段明确取证为当前企划原值；不推断相似文字或历史来源。
pub fn outline_brief_refs_save_in_conn(
    conn: &Connection,
    project: &str,
    node: &str,
    fields: Vec<String>,
    expected_brief_revision: i64,
    expected_refs_version: i64,
    actor: &Principal,
) -> AppResult<OutlineBriefNodeRefs> {
    let project = validated_id(project)?;
    let node = validated_id(node)?;
    validate_fields(&fields, expected_brief_revision, expected_refs_version)?;
    ensure_novel_project(conn, project, true)?;
    ensure_node_in_project(conn, project, node)?;
    let actual_brief = story_brief_revision_in_conn(conn, project)?;
    let actual_refs: i64 = conn.query_row(
        "SELECT COALESCE((SELECT version FROM novel_outline_brief_ref_versions
                         WHERE project_id=?1 AND node_id=?2),0)",
        params![project, node],
        |row| row.get(0),
    )?;
    if actual_brief != expected_brief_revision || actual_refs != expected_refs_version {
        return Err(AppError::Conflict(
            "企划或大纲采用关系已变化，请重新读取后确认".into(),
        ));
    }
    let version = actual_refs
        .checked_add(1)
        .ok_or_else(|| AppError::Validation("企划采用关系版本已达上限".into()))?;
    let brief = read_story_brief_in_conn(conn, project)?;
    let captures = fields
        .into_iter()
        .map(|field| {
            Ok(CapturedBriefField {
                captured_value: brief_field_value(&brief, &field)?,
                captured_brief_revision: actual_brief,
                field,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let now = now_iso();
    conn.execute(
        "INSERT INTO novel_outline_brief_ref_versions
           (node_id,project_id,version,created_at,updated_at)
         VALUES (?1,?2,?3,?4,?4)
         ON CONFLICT(node_id) DO UPDATE SET
           version=excluded.version,updated_at=excluded.updated_at",
        params![node, project, version, now],
    )?;
    conn.execute(
        "DELETE FROM novel_outline_brief_refs WHERE project_id=?1 AND node_id=?2",
        params![project, node],
    )?;
    for capture in captures {
        conn.execute(
            "INSERT INTO novel_outline_brief_refs
            (node_id,project_id,field,captured_value,captured_brief_revision)
            VALUES (?1,?2,?3,?4,?5)",
            params![
                node,
                project,
                capture.field,
                serde_json::to_string(&capture.captured_value)?,
                capture.captured_brief_revision
            ],
        )?;
    }
    // 删除预览包含大纲版本；采用关系变动后必须重新预览，事务失败时一并回滚。
    touch_outline(conn, project, actor)?;
    outline_brief_refs_list_in_conn(conn, project, Some(node), None)?
        .nodes
        .into_iter()
        .next()
        .ok_or_else(|| AppError::NotFound("保存采用关系后的大纲节点不存在".into()))
}

fn validate_fields(fields: &[String], brief_version: i64, refs_version: i64) -> AppResult<()> {
    if brief_version < 0 || refs_version < 0 {
        return Err(AppError::Validation("企划或采用关系预期版本非法".into()));
    }
    let unique: HashSet<_> = fields.iter().collect();
    if fields.len() > BRIEF_FIELDS.len()
        || unique.len() != fields.len()
        || fields
            .iter()
            .any(|field| !BRIEF_FIELDS.contains(&field.as_str()))
    {
        return Err(AppError::Validation("采用字段重复、过多或不受支持".into()));
    }
    Ok(())
}
