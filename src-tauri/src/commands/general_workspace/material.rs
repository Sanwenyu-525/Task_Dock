//! 项目资料。

use super::*;

pub fn general_material_list_impl(db: &Db, project_id: &str) -> AppResult<GeneralMaterialList> {
    let materials = db.with_read(|conn| {
        ensure_general_project(conn, project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, kind, title, path, note, sort_order,
                    created_at, updated_at
             FROM general_materials
             WHERE project_id = ?1
             ORDER BY sort_order, created_at, id
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project_id, MAX_LIST_ROWS], |row| {
            row_to_material(conn, row)
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })?;
    Ok(GeneralMaterialList { materials })
}

/// Agent 使用独立摘要查询，不触发 IPC 详情中的文件/笔记可用性检查。
pub(crate) fn general_material_summary_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<GeneralMaterialSummary>, u32)> {
    ensure_general_project(conn, project_id, false)?;
    let total: u32 = conn.query_row(
        "SELECT COUNT(*) FROM general_materials WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, kind, title, note, sort_order, created_at, updated_at
         FROM general_materials WHERE project_id = ?1
         ORDER BY sort_order, created_at, id LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt.query_map(params![project_id, limit.clamp(1, 200), offset], |row| {
        Ok(GeneralMaterialSummary {
            id: row.get(0)?,
            project_id: row.get(1)?,
            kind: row.get(2)?,
            title: row.get(3)?,
            note: row.get(4)?,
            sort_order: row.get(5)?,
            created_at: row.get(6)?,
            updated_at: row.get(7)?,
            revision: 0,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let mut row = row?;
        row.revision = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "general.material",
            &row.id,
            &row.updated_at,
        )?
        .revision;
        out.push(row);
    }
    Ok((out, total))
}

pub(crate) fn general_material_read_in_conn(
    conn: &Connection,
    id: &str,
) -> AppResult<GeneralMaterialRecord> {
    conn.query_row(
        "SELECT id, project_id, kind, title, path, note, sort_order, created_at, updated_at
         FROM general_materials WHERE id = ?1",
        params![id],
        |row| {
            Ok(GeneralMaterialRecord {
                id: row.get(0)?,
                project_id: row.get(1)?,
                kind: row.get(2)?,
                title: row.get(3)?,
                path: row.get(4)?,
                note: row.get(5)?,
                sort_order: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("资料关联不存在或已被删除".into()))
}

pub(crate) fn general_material_updated_at_in_conn(
    conn: &Connection,
    id: &str,
) -> AppResult<String> {
    Ok(general_material_read_in_conn(conn, id)?.updated_at)
}

pub(crate) fn validate_material_url(raw: &str) -> AppResult<String> {
    let path = raw.trim();
    validate_url(path)?;
    let url = reqwest::Url::parse(path)
        .map_err(|_| AppError::Validation("资料链接不是合法的 URL".into()))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(AppError::Validation(
            "资料链接必须是 HTTP(S) 绝对网址".into(),
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::Validation("资料链接不能包含账号密码".into()));
    }
    Ok(path.to_string())
}

pub(crate) fn validate_material_path(
    conn: &Connection,
    kind: &str,
    path: &str,
) -> AppResult<String> {
    let path = path.trim();
    if path.chars().count() > MAX_PATH_CHARS {
        return Err(AppError::Validation("资料路径过长".into()));
    }
    match kind {
        "file" | "folder" => {
            validate_local_path(path)?;
            Ok(path.to_string())
        }
        "link" => {
            validate_url(path)?;
            Ok(path.to_string())
        }
        "note" => {
            if path.is_empty() || path.chars().count() > MAX_REF_ID_CHARS {
                return Err(AppError::Validation("笔记 ID 非法".into()));
            }
            let note_exists = conn
                .query_row("SELECT 1 FROM notes WHERE id = ?1", params![path], |_| {
                    Ok(())
                })
                .optional()?
                .is_some();
            if !note_exists {
                return Err(AppError::NotFound(format!("笔记不存在: {path}")));
            }
            Ok(path.to_string())
        }
        _ => Err(AppError::Validation("资料类型非法".into())),
    }
}

pub fn general_material_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    kind: String,
    title: String,
    path: String,
    note: Option<String>,
) -> AppResult<GeneralMaterialSaved> {
    db.with_transaction(|conn| {
        let before = id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(|id| general_material_updated_at_in_conn(conn, id))
            .transpose()?
            .unwrap_or_default();
        let saved =
            general_material_save_in_conn(conn, id, project_id, kind, title, path, note, true)?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "general.material",
            &saved.id,
            &before,
            &saved.updated_at,
        )?;
        let material = conn.query_row(
            "SELECT id, project_id, kind, title, path, note, sort_order, created_at, updated_at
             FROM general_materials WHERE id = ?1",
            params![saved.id],
            |row| row_to_material(conn, row),
        )?;
        Ok(GeneralMaterialSaved { material })
    })
}

/// UI 与 Agent 复用登记写入；不打开或下载来源，事务及版本推进由调用方负责。
#[allow(clippy::too_many_arguments)]
pub(crate) fn general_material_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    kind: String,
    title: String,
    path: String,
    note: Option<String>,
    validate_existing_target: bool,
) -> AppResult<GeneralMaterialRecord> {
    let kind = kind.trim().to_string();
    if !MATERIAL_KINDS.contains(&kind.as_str()) {
        return Err(AppError::Validation(format!(
            "资料类型只允许 {} 之一",
            MATERIAL_KINDS.join(" | ")
        )));
    }
    let title = validate_text(&title, "资料标题", MAX_TITLE_CHARS, false)?;
    let project_id = project_id.trim().to_string();
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    ensure_general_project(conn, &project_id, true)?;
    let before = id
        .as_deref()
        .map(|id| general_material_read_in_conn(conn, id))
        .transpose()?;
    if before
        .as_ref()
        .is_some_and(|row| row.project_id != project_id)
    {
        return Err(AppError::Validation("资料所属项目不可变更".into()));
    }
    let note = validate_text(&note.unwrap_or_default(), "资料备注", MAX_NOTE_CHARS, true)?;
    // Agent 元数据编辑允许失效来源；UI 保留每次保存都校验来源的既有行为。
    let path = match before.as_ref() {
        Some(row) if !validate_existing_target && row.kind == kind && row.path == path.trim() => {
            row.path.clone()
        }
        _ => validate_material_path(conn, &kind, &path)?,
    };
    let saved_id = match id {
        None => {
            let new_id = uuid::Uuid::new_v4().to_string();
            let now = now_iso();
            conn.execute(
                "INSERT INTO general_materials
                     (id, project_id, kind, title, path, note, sort_order,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7)",
                params![new_id, project_id, kind, title, path, note, now],
            )?;
            new_id
        }
        Some(id) => {
            let now = now_iso();
            conn.execute(
                "UPDATE general_materials
                     SET kind = ?1, title = ?2, path = ?3, note = ?4, updated_at = ?5
                     WHERE id = ?6",
                params![kind, title, path, note, now, id],
            )?;
            id
        }
    };
    general_material_read_in_conn(conn, &saved_id)
}

/// 删除关联：只删登记行，绝不删除、移动或重命名原始文件/笔记/链接目标。
pub fn general_material_delete_impl(db: &Db, id: &str) -> AppResult<GeneralOk> {
    db.with_transaction(|conn| {
        let project_id = material_project_id(conn, id)?;
        ensure_general_project(conn, &project_id, true)?;
        conn.execute("DELETE FROM general_materials WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    Ok(GeneralOk { ok: true })
}

/// 打开资料来源：文件/目录走系统关联程序，链接走默认浏览器；
/// 笔记类型不在此处启动外部程序，由前端展示笔记标题与失效状态。
pub fn general_material_open_impl(
    app: &AppHandle,
    db: &Db,
    id: &str,
) -> AppResult<GeneralMaterialOpened> {
    let material = db.with_read(|conn| {
        let project_id = material_project_id(conn, id)?;
        ensure_general_project(conn, &project_id, false)?;
        conn.query_row(
            "SELECT kind, path FROM general_materials WHERE id = ?1",
            params![id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("资料关联不存在或已被删除".into()))
    })?;

    use tauri_plugin_opener::OpenerExt;
    match material.0.as_str() {
        "file" | "folder" => {
            let target = validate_local_path(&material.1)?;
            app.opener()
                .open_path(target.to_string_lossy().as_ref(), None::<&str>)
                .map_err(|e| AppError::Validation(format!("打开失败：{e}")))?;
            Ok(GeneralMaterialOpened {
                kind: material.0,
                opened: true,
            })
        }
        "link" => {
            validate_url(&material.1)?;
            app.opener()
                .open_url(material.1.trim(), None::<&str>)
                .map_err(|e| AppError::Validation(format!("打开链接失败：{e}")))?;
            Ok(GeneralMaterialOpened {
                kind: material.0,
                opened: true,
            })
        }
        "note" => Ok(GeneralMaterialOpened {
            kind: material.0,
            opened: false,
        }),
        other => Err(AppError::Validation(format!("未知资料类型: {other}"))),
    }
}
