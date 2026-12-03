//! 剪贴板持久化：links 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipboardTaskLink {
    pub id: String,
    pub task_id: String,
    pub target_type: String,
    pub target_id: String,
    pub created_at: String,
    pub label: String,
    pub kind: String,
}

pub fn link_task(
    db: &Db,
    task_id: &str,
    target_type: &str,
    target_id: &str,
) -> AppResult<ClipboardTaskLink> {
    if target_type != "item" && target_type != "group" {
        return Err(AppError::Validation("未知关联类型".into()));
    }
    db.with_conn(|conn| {
        let task: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE id = ?1",
            params![task_id],
            |r| r.get(0),
        )?;
        if task == 0 {
            return Err(AppError::NotFound("任务不存在".into()));
        }
        let exists: i64 = if target_type == "item" {
            conn.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id = ?1",
                params![target_id],
                |r| r.get(0),
            )?
        } else {
            conn.query_row(
                "SELECT COUNT(*) FROM clipboard_groups WHERE id = ?1",
                params![target_id],
                |r| r.get(0),
            )?
        };
        if exists == 0 {
            return Err(AppError::NotFound("剪贴板内容不存在".into()));
        }
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT OR IGNORE INTO clipboard_task_links (id, task_id, target_type, target_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, task_id, target_type, target_id, crate::agents::now_iso()],
        )?;
        let link_id: String = conn.query_row(
            "SELECT id FROM clipboard_task_links WHERE task_id = ?1 AND target_type = ?2 AND target_id = ?3",
            params![task_id, target_type, target_id],
            |r| r.get(0),
        )?;
        Ok(ClipboardTaskLink {
            id: link_id,
            task_id: task_id.into(),
            target_type: target_type.into(),
            target_id: target_id.into(),
            created_at: crate::agents::now_iso(),
            label: String::new(),
            kind: String::new(),
        })
    })
}

pub fn unlink_task(db: &Db, link_id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let n = conn.execute(
            "DELETE FROM clipboard_task_links WHERE id = ?1",
            params![link_id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("关联不存在".into()));
        }
        Ok(())
    })
}

pub fn task_links(db: &Db, task_id: &str) -> AppResult<Vec<ClipboardTaskLink>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT l.id, l.task_id, l.target_type, l.target_id, l.created_at,
                CASE WHEN l.target_type = 'item'
                  THEN COALESCE((SELECT preview FROM clipboard_items WHERE id = l.target_id), '')
                  ELSE COALESCE((SELECT name FROM clipboard_groups WHERE id = l.target_id), '') END AS label,
                CASE WHEN l.target_type = 'item'
                  THEN COALESCE((SELECT kind FROM clipboard_items WHERE id = l.target_id), '')
                  ELSE 'group' END AS kind
             FROM clipboard_task_links l WHERE l.task_id = ?1 ORDER BY l.created_at",
        )?;
        let rows = stmt.query_map(params![task_id], |r| {
            let target_type: String = r.get(2)?;
            let target_id: String = r.get(3)?;
            let label: String = r.get(5)?;
            let label = if target_type == "item" {
                decrypt_item_field(&target_id, "preview", label)?
            } else {
                label
            };
            Ok(ClipboardTaskLink {
                id: r.get(0)?,
                task_id: r.get(1)?,
                target_type,
                target_id,
                created_at: r.get(4)?,
                label,
                kind: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

// ── 项目关联（v98，数据作用域 Phase 2）───────────────────────
// 关联只保存引用，不复制正文；删除项目/条目/分组只级联删除关系，
// 项目关联也不构成 Agent 读取或导出授权（导出仍走 preview + confirmationToken）。

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardProjectLink {
    pub project_id: String,
    pub target_type: String,
    pub target_id: String,
    pub created_at: String,
}

pub(crate) fn project_link_table(target_type: &str) -> AppResult<&'static str> {
    match target_type {
        "item" => Ok("clipboard_item_project_links"),
        "group" => Ok("clipboard_group_project_links"),
        _ => Err(AppError::Validation(
            "target_type 必须是 item 或 group".into(),
        )),
    }
}

pub(crate) fn project_link_column(target_type: &str) -> &'static str {
    if target_type == "item" {
        "item_id"
    } else {
        "group_id"
    }
}

pub fn link_project(
    db: &Db,
    project_id: &str,
    target_type: &str,
    target_id: &str,
) -> AppResult<ClipboardProjectLink> {
    let table = project_link_table(target_type)?;
    let column = project_link_column(target_type);
    let project = project_id.trim();
    if project.is_empty() {
        return Err(AppError::Validation("project_id 不能为空".into()));
    }
    db.with_conn(|conn| {
        let project_exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM workspace_projects WHERE id = ?1",
            params![project],
            |r| r.get(0),
        )?;
        if project_exists == 0 {
            return Err(AppError::NotFound("项目不存在".into()));
        }
        let target_exists: i64 = if target_type == "item" {
            conn.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id = ?1",
                params![target_id],
                |r| r.get(0),
            )?
        } else {
            conn.query_row(
                "SELECT COUNT(*) FROM clipboard_groups WHERE id = ?1",
                params![target_id],
                |r| r.get(0),
            )?
        };
        if target_exists == 0 {
            return Err(AppError::NotFound("剪贴板内容不存在".into()));
        }
        let now = crate::agents::now_iso();
        conn.execute(
            &format!(
                "INSERT OR IGNORE INTO {table} ({column}, project_id, created_at) VALUES (?1, ?2, ?3)"
            ),
            params![target_id, project, now],
        )?;
        // 已存在时返回首次建立的时间，避免同一条关联被反复「刷新」。
        let created_at: String = conn.query_row(
            &format!("SELECT created_at FROM {table} WHERE {column} = ?1 AND project_id = ?2"),
            params![target_id, project],
            |r| r.get(0),
        )?;
        Ok(ClipboardProjectLink {
            project_id: project.into(),
            target_type: target_type.into(),
            target_id: target_id.into(),
            created_at,
        })
    })
}

pub fn unlink_project(
    db: &Db,
    project_id: &str,
    target_type: &str,
    target_id: &str,
) -> AppResult<()> {
    let table = project_link_table(target_type)?;
    let column = project_link_column(target_type);
    db.with_conn(|conn| {
        let n = conn.execute(
            &format!("DELETE FROM {table} WHERE {column} = ?1 AND project_id = ?2"),
            params![target_id, project_id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("关联不存在".into()));
        }
        Ok(())
    })
}

pub fn project_links(
    db: &Db,
    target_type: &str,
    target_id: &str,
) -> AppResult<Vec<ClipboardProjectLink>> {
    let table = project_link_table(target_type)?;
    let column = project_link_column(target_type);
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT project_id, created_at FROM {table} WHERE {column} = ?1 ORDER BY created_at"
        ))?;
        let rows = stmt.query_map(params![target_id], |r| {
            Ok(ClipboardProjectLink {
                project_id: r.get(0)?,
                target_type: target_type.into(),
                target_id: target_id.into(),
                created_at: r.get(1)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

// ── 工作现场关联（v0.5）────────────────────────────────────
// 现场 ↔ 剪贴板素材只写关联不复制内容；删除现场或素材时关联级联消失。

#[derive(Debug, Clone, Serialize)]
pub struct ClipboardSnapshotLink {
    pub id: String,
    pub snapshot_id: String,
    pub target_type: String,
    pub target_id: String,
    pub created_at: String,
    pub label: String,
    pub kind: String,
}

pub fn link_snapshot(
    db: &Db,
    snapshot_id: &str,
    target_type: &str,
    target_id: &str,
) -> AppResult<ClipboardSnapshotLink> {
    if target_type != "item" && target_type != "group" {
        return Err(AppError::Validation("未知关联类型".into()));
    }
    db.with_conn(|conn| {
        let snapshot: i64 = conn.query_row(
            "SELECT COUNT(*) FROM workspace_snapshots WHERE id = ?1",
            params![snapshot_id],
            |r| r.get(0),
        )?;
        if snapshot == 0 {
            return Err(AppError::NotFound("工作现场不存在".into()));
        }
        let exists: i64 = if target_type == "item" {
            conn.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id = ?1",
                params![target_id],
                |r| r.get(0),
            )?
        } else {
            conn.query_row(
                "SELECT COUNT(*) FROM clipboard_groups WHERE id = ?1",
                params![target_id],
                |r| r.get(0),
            )?
        };
        if exists == 0 {
            return Err(AppError::NotFound("剪贴板内容不存在".into()));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = crate::agents::now_iso();
        conn.execute(
            "INSERT OR IGNORE INTO clipboard_snapshot_links
               (id, snapshot_id, target_type, target_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, snapshot_id, target_type, target_id, now],
        )?;
        let real_id: String = conn.query_row(
            "SELECT id FROM clipboard_snapshot_links
             WHERE snapshot_id = ?1 AND target_type = ?2 AND target_id = ?3",
            params![snapshot_id, target_type, target_id],
            |r| r.get(0),
        )?;
        Ok(ClipboardSnapshotLink {
            id: real_id,
            snapshot_id: snapshot_id.into(),
            target_type: target_type.into(),
            target_id: target_id.into(),
            created_at: now,
            label: String::new(),
            kind: String::new(),
        })
    })
}

pub fn unlink_snapshot(db: &Db, link_id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let n = conn.execute(
            "DELETE FROM clipboard_snapshot_links WHERE id = ?1",
            params![link_id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("关联不存在".into()));
        }
        Ok(())
    })
}

pub fn snapshot_links(db: &Db, snapshot_id: &str) -> AppResult<Vec<ClipboardSnapshotLink>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT l.id, l.snapshot_id, l.target_type, l.target_id, l.created_at,
                CASE WHEN l.target_type = 'item'
                  THEN COALESCE((SELECT preview FROM clipboard_items WHERE id = l.target_id), '')
                  ELSE COALESCE((SELECT name FROM clipboard_groups WHERE id = l.target_id), '') END AS label,
                CASE WHEN l.target_type = 'item'
                  THEN COALESCE((SELECT kind FROM clipboard_items WHERE id = l.target_id), '')
                  ELSE 'group' END AS kind
             FROM clipboard_snapshot_links l WHERE l.snapshot_id = ?1 ORDER BY l.created_at",
        )?;
        let rows = stmt.query_map(params![snapshot_id], |r| {
            let target_type: String = r.get(2)?;
            let target_id: String = r.get(3)?;
            let label: String = r.get(5)?;
            let label = if target_type == "item" {
                decrypt_item_field(&target_id, "preview", label)?
            } else {
                label
            };
            Ok(ClipboardSnapshotLink {
                id: r.get(0)?,
                snapshot_id: r.get(1)?,
                target_type,
                target_id,
                created_at: r.get(4)?,
                label,
                kind: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}
