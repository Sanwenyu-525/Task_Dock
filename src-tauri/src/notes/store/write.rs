//! 快速笔记数据层：write 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 写入 ────────────────────────────────────────────────────

pub fn create(db: &Db, input: CreateNoteInput) -> AppResult<Note> {
    db.with_conn(|conn| create_in_conn(conn, input))
}

pub(crate) fn normalize_category_id(conn: &Connection, raw: Option<&str>) -> AppResult<Option<String>> {
    let id = match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("none") | Some("all") => return Ok(None),
        Some(id) => id,
    };
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM note_categories WHERE id = ?1",
        [id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::Validation(format!("笔记分类不存在: {id}")));
    }
    Ok(Some(id.to_string()))
}

/// 在调用方连接/事务内创建笔记（MCP 写工具与命令层共用同一校验与列定义）。
/// 不自行开启事务：调用方的审计与业务写入必须同事务提交。
pub fn create_in_conn(conn: &Connection, input: CreateNoteInput) -> AppResult<Note> {
    let title = input.title.unwrap_or_default();
    let content = input.content.unwrap_or_default();
    validate(&title, &content)?;
    let category_id = normalize_category_id(conn, input.category_id.as_deref())?;

    let now = now_iso();
    let note = Note {
        id: uuid::Uuid::new_v4().to_string(),
        title,
        content,
        pinned: false,
        favorite: false,
        task_id: None,
        workspace_id: None,
        source_capture_id: None,
        revision: 1,
        created_at: now.clone(),
        updated_at: now,
        category_id,
        tags: Vec::new(),
    };

    conn.execute(
        "INSERT INTO notes (id, title, content, pinned, favorite, task_id, workspace_id, \
         source_capture_id, revision, created_at, updated_at, category_id) \
         VALUES (?1, ?2, ?3, 0, 0, NULL, NULL, NULL, 1, ?4, ?4, ?5)",
        params![
            note.id,
            note.title,
            note.content,
            note.created_at,
            note.category_id
        ],
    )?;
    Ok(note)
}

/// 更新标题 / 正文。内容未变化时不写库、不递增 revision。
pub fn update(db: &Db, id: &str, input: UpdateNoteInput) -> AppResult<Note> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let note = update_in_conn(&tx, id, input)?;
        tx.commit()?;
        Ok(note)
    })
}

/// 在调用方事务内更新笔记；并发检测与「内容未变不递增」语义与命令层完全一致。
pub fn update_in_conn(conn: &Connection, id: &str, input: UpdateNoteInput) -> AppResult<Note> {
    validate(&input.title, &input.content)?;
    let now = now_iso();
    let current = get_in_conn(conn, id)?;

    if !input.force {
        if let Some(expected) = input.expected_revision {
            if expected != current.revision {
                return Err(AppError::Conflict(
                    "笔记已在其他位置更新，请查看最新内容后再保存".into(),
                ));
            }
        }
    }

    if current.title == input.title && current.content == input.content {
        return Ok(current);
    }

    let changed = conn.execute(
        "UPDATE notes SET title = ?2, content = ?3, revision = revision + 1, updated_at = ?4 \
         WHERE id = ?1 AND revision = ?5",
        params![id, input.title, input.content, now, current.revision],
    )?;
    if changed == 0 {
        return Err(AppError::Conflict(
            "笔记已在其他位置更新，请查看最新内容后再保存".into(),
        ));
    }
    get_in_conn(conn, id)
}

/// 置顶 / 收藏。两者都不改变 `revision` 与 `updated_at`（不是内容编辑）。
pub fn set_flags(
    db: &Db,
    id: &str,
    pinned: Option<bool>,
    favorite: Option<bool>,
) -> AppResult<Note> {
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE notes SET pinned = COALESCE(?2, pinned), \
             favorite = COALESCE(?3, favorite) WHERE id = ?1",
            params![id, pinned, favorite],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        get_in_conn(conn, id)
    })
}

/// 关联任务；`task_id = None` 表示取消关联。
pub fn set_task_link(db: &Db, id: &str, task_id: Option<String>) -> AppResult<Note> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let note = set_task_link_in_conn(&tx, id, task_id)?;
        tx.commit()?;
        Ok(note)
    })
}

/// 在调用方事务内关联任务（外键存在性校验与命令层一致）。
pub fn set_task_link_in_conn(
    conn: &Connection,
    id: &str,
    task_id: Option<String>,
) -> AppResult<Note> {
    let link = normalize_link(task_id);
    if let Some(task_id) = link.as_deref() {
        ensure_task_exists(conn, task_id)?;
    }
    let changed = conn.execute(
        "UPDATE notes SET task_id = ?2 WHERE id = ?1",
        params![id, link],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("笔记不存在或已删除".into()));
    }
    get_in_conn(conn, id)
}

/// 关联工作现场；`workspace_id = None` 表示取消关联。
pub fn set_workspace_link(db: &Db, id: &str, workspace_id: Option<String>) -> AppResult<Note> {
    let link = normalize_link(workspace_id);
    db.with_conn(|conn| {
        if let Some(workspace_id) = link.as_deref() {
            ensure_workspace_exists(conn, workspace_id)?;
        }
        let changed = conn.execute(
            "UPDATE notes SET workspace_id = ?2 WHERE id = ?1",
            params![id, link],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        get_in_conn(conn, id)
    })
}

/// 删除笔记。返回是否实际删除（重复调用幂等）。
pub fn delete(db: &Db, id: &str) -> AppResult<bool> {
    db.with_conn(|conn| Ok(conn.execute("DELETE FROM notes WHERE id = ?1", [id])? > 0))
}

