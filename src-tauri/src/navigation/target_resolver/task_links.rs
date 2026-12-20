//! 任务关联、窗口绑定与降级策略（自 target_resolver.rs 918–1183 行拆分）。

use super::*;

const VALID_BEHAVIORS: &[&str] = &[
    "default",
    "focus_or_launch",
    "launch",
    "resume_session",
    "open",
];

pub fn link_task(
    db: &Db,
    task_id: &str,
    target_id: &str,
    is_default: bool,
    launch_behavior: &str,
) -> AppResult<String> {
    let behavior = if VALID_BEHAVIORS.contains(&launch_behavior) {
        launch_behavior
    } else {
        "default"
    };
    let now = now_iso();
    let link_id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let conn = &tx;
        // 目标必须存在（不信任前端凭空 target_id）
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM navigation_targets WHERE id = ?1",
            rusqlite::params![target_id],
            |r| r.get(0),
        )?;
        if exists == 0 {
            return Err(AppError::NotFound(format!("目标不存在: {}", target_id)));
        }
        if is_default {
            conn.execute(
                "UPDATE task_navigation_targets SET is_default = 0 WHERE task_id = ?1",
                rusqlite::params![task_id],
            )?;
        }
        let next_order: i64 = conn.query_row(
            "SELECT COALESCE(MAX(display_order), -1) + 1 FROM task_navigation_targets WHERE task_id = ?1",
            rusqlite::params![task_id],
            |r| r.get(0),
        )?;
        conn.execute(
            "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(task_id, target_id) DO UPDATE SET
               is_default = excluded.is_default, launch_behavior = excluded.launch_behavior",
            rusqlite::params![link_id, task_id, target_id, next_order, is_default as i64, behavior, now],
        )?;
        // 关联行 id：冲突更新时保留原 id（前端持有旧 id 继续操作）
        let actual: String = conn.query_row(
            "SELECT id FROM task_navigation_targets WHERE task_id = ?1 AND target_id = ?2",
            rusqlite::params![task_id, target_id],
            |r| r.get(0),
        )?;
        // 与旧 task_agent_links 兼容：Agent 会话目标额外补一条旧表记录。
        // 旧版本的「任务 ↔ Agent 会话」查询与徽标计数都只读这张表，
        // 不写就会表现为"新关联了会话，但任务卡上的 Agent 数还是 0"。
        // 影子记录必须带 origin='auto'（v5 所有权语义）：解除导航关联时只删
        // 自动补写的行；若用户已有同会话的手工关联（NOT EXISTS 命中），这里不写，
        // 手工行保持 origin='user'，永不自动删除。
        let agent_ident: Option<(String, String)> = conn
            .query_row(
                "SELECT agent_source_id, agent_session_id FROM navigation_targets
                 WHERE id = ?1 AND target_type = 'agent_session'
                   AND agent_source_id <> '' AND agent_session_id <> ''",
                rusqlite::params![target_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((source, session)) = agent_ident {
            conn.execute(
                "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, run_external_id, created_at, origin)
                 SELECT ?1, ?2, ?3, ?4, NULL, ?5, 'auto' WHERE NOT EXISTS (
                   SELECT 1 FROM task_agent_links
                   WHERE task_id = ?2 AND source_id = ?3 AND session_external_id = ?4
                     AND run_external_id IS NULL
                 )",
                rusqlite::params![
                    uuid::Uuid::new_v4().to_string(),
                    task_id,
                    source,
                    session,
                    now
                ],
            )?;
        }
        tx.commit()?;
        Ok(actual)
    })
}

pub fn unlink_task(db: &Db, link_id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let conn = &tx;
        // 先取出被删关联的目标身份：若是 Agent 会话目标，同步清理**本关联自动补写**的
        // 旧表影子记录（origin='auto'）。用户手工创建的关联（origin='user'）保留——
        // 它属于用户自己建立的任务↔Agent 绑定，导航解除不得误删。
        let ident: Option<(String, String, String)> = conn
            .query_row(
                "SELECT l.task_id, t.agent_source_id, t.agent_session_id
                 FROM task_navigation_targets l
                 JOIN navigation_targets t ON t.id = l.target_id
                 WHERE l.id = ?1 AND t.target_type = 'agent_session'",
                rusqlite::params![link_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        conn.execute(
            "DELETE FROM task_navigation_targets WHERE id = ?1",
            rusqlite::params![link_id],
        )?;
        if let Some((task_id, source, session)) = ident {
            conn.execute(
                "DELETE FROM task_agent_links
                 WHERE task_id = ?1 AND source_id = ?2 AND session_external_id = ?3
                   AND run_external_id IS NULL AND origin = 'auto'",
                rusqlite::params![task_id, source, session],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn update_task_link(
    db: &Db,
    link_id: &str,
    display_order: Option<i64>,
    is_default: Option<bool>,
    launch_behavior: Option<&str>,
) -> AppResult<()> {
    let behavior = launch_behavior
        .filter(|b| VALID_BEHAVIORS.contains(b))
        .map(|b| b.to_string());
    db.with_conn(|conn| {
        if is_default == Some(true) {
            let task_id: String = conn
                .query_row(
                    "SELECT task_id FROM task_navigation_targets WHERE id = ?1",
                    rusqlite::params![link_id],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("关联不存在: {}", link_id)))?;
            conn.execute(
                "UPDATE task_navigation_targets SET is_default = 0 WHERE task_id = ?1",
                rusqlite::params![task_id],
            )?;
        }
        let n = conn.execute(
            "UPDATE task_navigation_targets SET
               display_order = COALESCE(?1, display_order),
               is_default = COALESCE(?2, is_default),
               launch_behavior = COALESCE(?3, launch_behavior)
             WHERE id = ?4",
            rusqlite::params![
                display_order,
                is_default.map(|b| b as i64),
                behavior,
                link_id
            ],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("关联不存在: {}", link_id)));
        }
        Ok(())
    })
}

/// 只根据数据库中具体的关联读取窗口配置，拒绝关联与目标不匹配的请求。
pub fn task_window_config(
    db: &Db,
    link_id: &str,
    target_id: &str,
) -> AppResult<(Option<WindowMemory>, String)> {
    db.with_conn(|conn| {
        let row: Option<(Option<String>, String)> = conn.query_row(
            "SELECT window_identity, window_fallback FROM task_navigation_targets WHERE id = ?1 AND target_id = ?2",
            rusqlite::params![link_id, target_id], |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?;
        let (raw, fallback) = row.ok_or_else(|| AppError::NotFound("任务关联不存在或目标不匹配".into()))?;
        let memory = raw.map(|s| serde_json::from_str(&s)).transpose()?;
        Ok((memory, fallback))
    })
}

/// 保存当前窗口的稳定身份；窗口所属程序必须与该关联的目标一致。
pub fn set_task_window(db: &Db, link_id: &str, window: Option<&WindowInfo>) -> AppResult<()> {
    db.with_conn(|conn| {
        let target: Option<(String, String)> = conn.query_row(
            "SELECT t.target_type, t.exe_path FROM task_navigation_targets l JOIN navigation_targets t ON t.id = l.target_id WHERE l.id = ?1",
            [link_id], |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?;
        let (kind, exe) = target.ok_or_else(|| AppError::NotFound("任务关联不存在".into()))?;
        if kind != "application" { return Err(AppError::Validation("只有应用目标可以选择窗口".into())); }
        let identity = if let Some(w) = window {
            if w.class_name.is_empty()
                || w.title.is_empty()
                || !super::super::window_manager::window_belongs_to_target(w, &exe)
            {
                return Err(AppError::Validation("窗口所属程序与任务关联的应用不一致".into()));
            }
            Some(serde_json::to_string(&WindowMemory::from_window_with_origin(w, MemoryOrigin::User))?)
        } else { None };
        conn.execute("UPDATE task_navigation_targets SET window_identity = ?1 WHERE id = ?2", rusqlite::params![identity, link_id])?;
        Ok(())
    })
}

/// 新关联与用户所选窗口在同一事务写入，失败时不留下无身份的关联。
pub fn link_task_window(
    db: &Db,
    task_id: &str,
    target_id: &str,
    w: &WindowInfo,
) -> AppResult<String> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let target: Option<(String, String)> = tx.query_row(
            "SELECT target_type, exe_path FROM navigation_targets WHERE id = ?1", [target_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?;
        let (kind, exe) = target.ok_or_else(|| AppError::NotFound("目标不存在".into()))?;
        if kind != "application"
            || w.title.is_empty()
            || w.class_name.is_empty()
            || !super::super::window_manager::window_belongs_to_target(w, &exe)
        {
            return Err(AppError::Validation("窗口所属程序与任务关联的应用不一致".into()));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let identity = serde_json::to_string(&WindowMemory::from_window_with_origin(w, MemoryOrigin::User))?;
        tx.execute(
            "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at, window_identity)
             VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(display_order), -1) + 1 FROM task_navigation_targets WHERE task_id = ?2), 0, 'default', ?4, ?5)
             ON CONFLICT(task_id, target_id) DO UPDATE SET window_identity = excluded.window_identity",
            rusqlite::params![id, task_id, target_id, now_iso(), identity],
        )?;
        let actual = tx.query_row("SELECT id FROM task_navigation_targets WHERE task_id = ?1 AND target_id = ?2",
            rusqlite::params![task_id, target_id], |r| r.get(0))?;
        tx.commit()?;
        Ok(actual)
    })
}

pub fn set_task_window_fallback(db: &Db, link_id: &str, fallback: &str) -> AppResult<()> {
    if !["reselect", "focus_app", "launch"].contains(&fallback) {
        return Err(AppError::Validation("未知窗口降级策略".into()));
    }
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE task_navigation_targets SET window_fallback = ?1 WHERE id = ?2",
            rusqlite::params![fallback, link_id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("任务关联不存在".into()));
        }
        Ok(())
    })
}

