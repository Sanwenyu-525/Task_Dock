//! 同事务核验目标归属与原笔记版本；只写新调研记录及其自身版本。
use super::*;
use crate::commands::novel_workspace::ensure_novel_project;

pub fn save_object_research_impl(
    db: &Db,
    project_id: &str,
    target_kind: &str,
    target_id: &str,
    source: ObjectResearchSourceDraft,
) -> AppResult<ObjectResearchRecord> {
    db.with_transaction(|conn| {
        save_object_research_in_conn(
            conn,
            project_id,
            target_kind,
            target_id,
            source,
            &Principal::local(Source::Ui),
        )
    })
}

/// CLI 外层负责权限、Operation 与幂等冻结响应；对象原版本不推进。
pub fn save_object_research_in_conn(
    conn: &Connection,
    project_id: &str,
    target_kind: &str,
    target_id: &str,
    source: ObjectResearchSourceDraft,
    actor: &Principal,
) -> AppResult<ObjectResearchRecord> {
    source::validate_id(project_id)?;
    source::validate_id(target_id)?;
    let (table, title) = target_descriptor(target_kind)?;
    let source = source::normalize_source(source)?;
    ensure_novel_project(conn, project_id, true)?;
    // 两个 SQL 标识只来自固定映射；项目和稳定 ID 始终绑定。
    let target_title: String = conn
        .query_row(
            &format!("SELECT {title} FROM {table} WHERE project_id=?1 AND id=?2"),
            params![project_id, target_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("目标不存在或不属于当前作品".into()))?;
    let note_title = source::read_source_title(conn, project_id, &source)?;
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = crate::agents::now_iso();
    conn.execute(
        "INSERT INTO novel_object_research
         (id,project_id,target_kind,target_id,target_title,link_id,note_id,note_title,
          note_revision,source_excerpts,applied_text,created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params![
            id,
            project_id,
            target_kind,
            target_id,
            target_title,
            source.link_id,
            source.note_id,
            note_title,
            source.note_revision,
            serde_json::to_string(&source.source_excerpts)?,
            source.applied_text,
            created_at
        ],
    )?;
    crate::agent_access::domains::revision::bump_revision_from(
        conn,
        "novel.object_research",
        &id,
        Some(0),
        actor,
        "",
        &created_at,
        "",
    )?;
    Ok(ObjectResearchRecord {
        id,
        target_kind: target_kind.into(),
        target_id: target_id.into(),
        target_title,
        target_available: true,
        link_id: source.link_id,
        note_id: source.note_id,
        note_revision: source.note_revision,
        note_title,
        source_excerpts: source.source_excerpts,
        applied_text: source.applied_text,
        created_at,
        source_available: true,
    })
}
