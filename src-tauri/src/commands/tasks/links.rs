use super::*;

pub fn link_task_agent_inner(
    db: &Db,
    task_id: &str,
    source_id: &str,
    session_external_id: &str,
    run_external_id: Option<&str>,
) -> AppResult<TaskAgentLink> {
    validate_session_id(session_external_id)?;
    if let Some(r) = run_external_id {
        validate_session_id(r)?;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let source_exists: i64 = tx.query_row("SELECT COUNT(*) FROM agent_sources WHERE id = ?1", [source_id], |r| r.get(0))?;
        if source_exists == 0 { return Err(AppError::Validation(format!("未注册的来源: {}", source_id))); }
        // 用户主动建立手工关联时，已有的兼容影子升级为 user，导航解除不得删除。
        tx.execute(
            "UPDATE task_agent_links SET origin = 'user' WHERE task_id = ?1 AND source_id = ?2 AND session_external_id = ?3 AND IFNULL(run_external_id,'') = IFNULL(?4,'') AND origin = 'auto'",
            rusqlite::params![task_id, source_id, session_external_id, run_external_id],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO task_agent_links (id, task_id, source_id, session_external_id, run_external_id, created_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (
               SELECT 1 FROM task_agent_links WHERE task_id = ?2 AND source_id = ?3 AND session_external_id = ?4 AND IFNULL(run_external_id,'') = IFNULL(?5,'')
             )",
            rusqlite::params![id, task_id, source_id, session_external_id, run_external_id, now],
        )?;
        let link = tx.query_row(
            "SELECT l.id, l.task_id, l.source_id, l.session_external_id, l.run_external_id, l.created_at,
             EXISTS(SELECT 1 FROM agent_sources s JOIN agent_sessions a ON a.source_id = s.id WHERE s.id = l.source_id AND a.external_id = l.session_external_id)
             FROM task_agent_links l WHERE l.task_id = ?1 AND l.source_id = ?2 AND l.session_external_id = ?3 AND IFNULL(l.run_external_id,'') = IFNULL(?4,'')",
            rusqlite::params![task_id, source_id, session_external_id, run_external_id], row_to_agent_link,
        )?;
        tx.commit()?;
        Ok(link)
    })
}

pub fn row_to_agent_link(r: &rusqlite::Row<'_>) -> rusqlite::Result<TaskAgentLink> {
    Ok(TaskAgentLink {
        id: r.get(0)?,
        task_id: r.get(1)?,
        source_id: r.get(2)?,
        session_external_id: r.get(3)?,
        run_external_id: r.get(4)?,
        created_at: r.get(5)?,
        available: r.get::<_, i64>(6)? != 0,
    })
}

pub fn list_task_links_inner(db: &Db, task_id: &str) -> AppResult<Vec<TaskAgentLink>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT l.id, l.task_id, l.source_id, l.session_external_id, l.run_external_id, l.created_at,
             EXISTS(SELECT 1 FROM agent_sources s JOIN agent_sessions a ON a.source_id = s.id WHERE s.id = l.source_id AND a.external_id = l.session_external_id)
             FROM task_agent_links l WHERE l.task_id = ?1 AND l.origin = 'user' ORDER BY l.created_at DESC",
        )?;
        let rows = stmt.query_map(rusqlite::params![task_id], row_to_agent_link)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

/// 已解析的提醒联动：label 为目标当前名称；目标已删除时查询层直接不返回。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskReminderLink {
    pub task_id: String,
    /// workspace | scene
    pub target_kind: String,
    pub target_id: String,
    pub label: String,
    pub updated_at: String,
}

pub fn validate_link_kind(kind: &str) -> AppResult<()> {
    if kind != LINK_KIND_WORKSPACE && kind != LINK_KIND_SCENE {
        return Err(AppError::Validation(format!(
            "提醒联动类型不合法: {kind}（只支持 workspace / scene）"
        )));
    }
    Ok(())
}

/// 解析联动目标当前名称；目标已删除返回 None。表名来自白名单匹配，不拼用户输入。
pub fn link_target_label(
    conn: &Connection,
    target_kind: &str,
    target_id: &str,
) -> AppResult<Option<String>> {
    let sql = match target_kind {
        LINK_KIND_WORKSPACE => "SELECT name FROM workspace_snapshots WHERE id = ?1",
        LINK_KIND_SCENE => "SELECT name FROM scenarios WHERE id = ?1",
        _ => return Ok(None),
    };
    conn.query_row(sql, rusqlite::params![target_id], |r| r.get::<_, String>(0))
        .optional()
        .map_err(AppError::from)
}

pub fn reminder_link_get_inner(db: &Db, task_id: &str) -> AppResult<Option<TaskReminderLink>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT task_id, target_kind, target_id, updated_at
                 FROM task_reminder_links WHERE task_id = ?1",
                rusqlite::params![task_id],
                |r| {
                    Ok(TaskReminderLink {
                        task_id: r.get(0)?,
                        target_kind: r.get(1)?,
                        target_id: r.get(2)?,
                        label: String::new(),
                        updated_at: r.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(AppError::from)?;
        let Some(mut link) = row else {
            return Ok(None);
        };
        // 双保险之一：读取时校验目标存在。目标已删除的联动对上层等于「未关联」
        // （正常路径删除目标时会同步清联动，这里只兜住异常残留），set 会覆盖残留行。
        match link_target_label(conn, &link.target_kind, &link.target_id)? {
            Some(label) => {
                link.label = label;
                Ok(Some(link))
            }
            None => Ok(None),
        }
    })
}

pub fn reminder_link_set_inner(
    db: &Db,
    task_id: &str,
    kind: &str,
    target_id: &str,
) -> AppResult<TaskReminderLink> {
    validate_link_kind(kind)?;
    let target_id = target_id.trim();
    if target_id.is_empty() {
        return Err(AppError::Validation("提醒联动目标 id 不能为空".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        // 任务必须真实存在：联动依附于任务，不为它制造幽灵行。
        let task_exists = tx
            .query_row(
                "SELECT 1 FROM tasks WHERE id = ?1",
                rusqlite::params![task_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(AppError::from)?
            .is_some();
        if !task_exists {
            return Err(AppError::NotFound(format!("任务不存在: {task_id}")));
        }
        // 目标必须真实存在：杜绝「关联了已删除对象、点击后伪装成功」。
        let label = link_target_label(&tx, kind, target_id)?
            .ok_or_else(|| AppError::NotFound("关联目标不存在或已被删除".into()))?;
        let now = now_iso();
        tx.execute(
            "INSERT INTO task_reminder_links (task_id, target_kind, target_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT(task_id) DO UPDATE SET
               target_kind = excluded.target_kind,
               target_id = excluded.target_id,
               updated_at = excluded.updated_at",
            rusqlite::params![task_id, kind, target_id, now],
        )
        .map_err(AppError::from)?;
        tx.commit()?;
        Ok(TaskReminderLink {
            task_id: task_id.to_string(),
            target_kind: kind.to_string(),
            target_id: target_id.to_string(),
            label,
            updated_at: now,
        })
    })
}

/// 清除联动：幂等（未关联时同样成功）。
pub fn reminder_link_clear_inner(db: &Db, task_id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM task_reminder_links WHERE task_id = ?1",
            rusqlite::params![task_id],
        )
        .map_err(AppError::from)?;
        Ok(())
    })
}

/// 批量解析提醒联动（调度器每个 tick 一次，避免 N+1）。
/// 目标已删除的条目跳过——通知卡不出现失效动作。
pub fn resolve_reminder_links(
    db: &Db,
    task_ids: &[String],
) -> AppResult<std::collections::HashMap<String, TaskReminderLink>> {
    if task_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    db.with_conn(|conn| {
        let placeholders = vec!["?"; task_ids.len()].join(",");
        let sql = format!(
            "SELECT l.task_id, l.target_kind, l.target_id,
                    CASE l.target_kind
                      WHEN 'workspace' THEN (SELECT s.name FROM workspace_snapshots s WHERE s.id = l.target_id)
                      WHEN 'scene' THEN (SELECT c.name FROM scenarios c WHERE c.id = l.target_id)
                    END,
                    l.updated_at
             FROM task_reminder_links l
             WHERE l.task_id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let params: Vec<&str> = task_ids.iter().map(String::as_str).collect();
        let rows = stmt.query_map(
            rusqlite::params_from_iter(params),
            |r| {
                Ok((
                    TaskReminderLink {
                        task_id: r.get(0)?,
                        target_kind: r.get(1)?,
                        target_id: r.get(2)?,
                        label: String::new(),
                        updated_at: r.get(4)?,
                    },
                    r.get::<_, Option<String>>(3)?,
                ))
            },
        )?;
        let mut out = std::collections::HashMap::new();
        for row in rows {
            let (link, label) = row.map_err(AppError::from)?;
            // label IS NULL ⇔ 目标已删除（或类型异常）：不附加联动。
            if let Some(label) = label {
                out.insert(
                    link.task_id.clone(),
                    TaskReminderLink { label, ..link },
                );
            }
        }
        Ok(out)
    })
}
