//! 桌面壳层日历与通知数据：使用现有 SQLite 的 `tasks.due_at` 与 `notification_history`
//! （未读），不新增数据表、不伪造演示日程/通知。

use serde::Serialize;

use crate::db::Db;
use crate::error::AppResult;

/// 单条任务到期信息（日历圆点与当日日程列表）。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ShellAgendaTask {
    pub id: String,
    pub title: String,
    pub due_at: String,
    pub status: String,
    pub priority: i64,
    pub category: String,
}

/// 未读通知（Task Dock 自身通知历史，最多 8 条）。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ShellNotificationItem {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShellAgenda {
    pub month: String,
    pub tasks: Vec<ShellAgendaTask>,
    pub notifications: Vec<ShellNotificationItem>,
}

/// 纯函数：规范化 `YYYY-MM` 月份参数；非法或缺失时回退到当前本地月份。
pub fn normalize_month(input: Option<&str>, current: &str) -> String {
    if let Some(value) = input {
        let bytes = value.as_bytes();
        if bytes.len() == 7
            && bytes[0..4].iter().all(u8::is_ascii_digit)
            && bytes[4] == b'-'
            && bytes[5..7].iter().all(u8::is_ascii_digit)
        {
            return value.to_string();
        }
    }
    current.to_string()
}

pub fn current_month() -> String {
    chrono::Local::now().format("%Y-%m").to_string()
}

/// 查询指定月份（`YYYY-MM`）到期任务与未读通知。
pub fn shell_agenda(db: &Db, month: Option<&str>) -> AppResult<ShellAgenda> {
    let month = normalize_month(month, &current_month());
    db.with_conn(|conn| {
        let mut tasks = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, title, due_at, status, priority, category \
                 FROM tasks \
                 WHERE due_at IS NOT NULL AND substr(due_at, 1, 7) = ?1 \
                 ORDER BY due_at ASC, priority ASC, title ASC \
                 LIMIT 500",
            )?;
            let rows = stmt.query_map([&month], |row| {
                Ok(ShellAgendaTask {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    due_at: row.get(2)?,
                    status: row.get(3)?,
                    priority: row.get(4)?,
                    category: row.get(5)?,
                })
            })?;
            for row in rows {
                tasks.push(row?);
            }
        }
        let mut notifications = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, kind, title, body, created_at \
                 FROM notification_history \
                 WHERE is_read = 0 \
                 ORDER BY created_at DESC, id DESC \
                 LIMIT 8",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(ShellNotificationItem {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    title: row.get(2)?,
                    body: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })?;
            for row in rows {
                notifications.push(row?);
            }
        }
        Ok(ShellAgenda {
            month,
            tasks,
            notifications,
        })
    })
}

/// 通知中心「全部清除」：把未读通知标记为已读（保留历史审计记录，不删除）。
pub fn clear_notifications(db: &Db) -> AppResult<usize> {
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE notification_history SET is_read = 1 WHERE is_read = 0",
            [],
        )?;
        Ok(changed)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn month_normalization_accepts_only_yyyy_mm() {
        assert_eq!(normalize_month(Some("2026-12"), "2026-01"), "2026-12");
        assert_eq!(normalize_month(Some("2026-1"), "2026-01"), "2026-01");
        assert_eq!(normalize_month(Some("abcd-ef"), "2026-01"), "2026-01");
        assert_eq!(normalize_month(None, "2026-01"), "2026-01");
    }
}