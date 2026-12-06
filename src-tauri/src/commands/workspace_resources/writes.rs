//! 资源弱关联连接内写入；候选保留已保存笔记 ID，即使原笔记后来丢失。
use super::*;

pub fn save_in_conn(
    conn: &Connection,
    project: &str,
    kind: &str,
    target: &str,
    label: &str,
    note: &str,
) -> AppResult<WorkspaceResourceLink> {
    save(conn, project, kind, target, label, note, false)
}

pub(crate) fn save_retained_note_in_conn(
    conn: &Connection,
    project: &str,
    target: &str,
    label: &str,
    note: &str,
) -> AppResult<WorkspaceResourceLink> {
    save(conn, project, "note", target, label, note, true)
}

fn save(
    conn: &Connection,
    project: &str,
    kind: &str,
    target: &str,
    label: &str,
    note: &str,
    retained_note: bool,
) -> AppResult<WorkspaceResourceLink> {
    let target = normalize(kind, target)?;
    if label.chars().count() > 240
        || label.chars().any(char::is_control)
        || note.chars().count() > 4000
        || note.contains('\0')
    {
        return Err(AppError::Validation("关联标题或备注超出范围".into()));
    }
    project_gate(conn, project, true)?;
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM workspace_resource_links
        WHERE project_id=?1 AND kind=?2 AND target=?3",
            params![project, kind, target],
            |r| r.get(0),
        )
        .optional()?;
    if existing.is_none() {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM workspace_resource_links WHERE project_id=?1",
            [project],
            |r| r.get(0),
        )?;
        if count >= MAX_LINKS {
            return Err(AppError::Validation("项目资源关联已达 2000 条上限".into()));
        }
        if kind != "artifact" && !retained_note && !target_exists(conn, kind, &target)? {
            return Err(AppError::NotFound("要关联的笔记或 Agent 会话不存在".into()));
        }
    }
    let id = existing.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    conn.execute("INSERT INTO workspace_resource_links(id,project_id,kind,target,label,note,created_at,updated_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?7) ON CONFLICT(project_id,kind,target) DO UPDATE SET
        label=excluded.label,note=excluded.note,updated_at=excluded.updated_at",
        params![id,project,kind,target,label.trim(),note,now_iso()])?;
    read_link(conn, &id)
}
