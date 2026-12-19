//! 桌面舱待办：只读复用既有任务列表查询（`commands::tasks::list_tasks_inner`），
//! 按本地月份过滤；不新增表、不写数据。

use chrono::{DateTime, Datelike, Local};
use serde::Serialize;

use crate::commands::tasks::{list_tasks_inner, TaskFilter};
use crate::db::Db;
use crate::error::AppResult;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CabinAgendaTask {
    pub id: String,
    pub title: String,
    pub due_at: String,
    pub status: String,
    pub priority: i64,
    pub category: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CabinAgenda {
    pub month: String,
    pub tasks: Vec<CabinAgendaTask>,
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
    Local::now().format("%Y-%m").to_string()
}

/// 把库里的到期时间（RFC 3339，通常是 UTC）换算成本地月份 `YYYY-MM`。
pub fn local_month_of(due_at: &str) -> Option<String> {
    let parsed = DateTime::parse_from_rfc3339(due_at).ok()?;
    let local = parsed.with_timezone(&Local);
    Some(format!("{:04}-{:02}", local.year(), local.month()))
}

/// 读取指定月份到期任务（按到期时间 / 优先级 / 标题排序）。
///
/// 复用既有任务列表查询（不设条数上限，避免历史任务挤掉本月任务），
/// 再按本地月份过滤——月初凌晨的到期时间换算成 UTC 后可能落到上月。
pub fn cabin_agenda(db: &Db, month: Option<&str>) -> AppResult<CabinAgenda> {
    let month = normalize_month(month, &current_month());
    let filter = TaskFilter {
        view: Some("all".into()),
        status: Some("all".into()),
        category: None,
        tag: None,
        priority: None,
        search: None,
        sort: Some("due".into()),
        limit: None,
    };
    let mut tasks: Vec<CabinAgendaTask> = list_tasks_inner(db, filter)?
        .into_iter()
        .filter_map(|task| {
            let due_at = task.due_at?;
            if local_month_of(&due_at).as_deref() != Some(month.as_str()) {
                return None;
            }
            Some(CabinAgendaTask {
                id: task.id,
                title: task.title,
                due_at,
                status: task.status,
                priority: task.priority as i64,
                category: task.category,
            })
        })
        .collect();
    tasks.sort_by(|left, right| {
        left.due_at
            .cmp(&right.due_at)
            .then_with(|| left.priority.cmp(&right.priority))
            .then_with(|| left.title.cmp(&right.title))
    });
    Ok(CabinAgenda { month, tasks })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::tasks::{create_task_inner, TaskInput};

    fn task_input(title: &str, due_at: Option<&str>) -> TaskInput {
        TaskInput {
            title: title.into(),
            description: String::new(),
            priority: None,
            category: None,
            tags: None,
            due_at: due_at.map(|value| Some(value.to_string())),
            remind_at: None,
            advance_minutes: None,
            recurrence: None,
        }
    }

    #[test]
    fn month_normalization_accepts_only_yyyy_mm() {
        assert_eq!(normalize_month(Some("2026-12"), "2026-01"), "2026-12");
        assert_eq!(normalize_month(Some("2026-1"), "2026-01"), "2026-01");
        assert_eq!(normalize_month(Some("abcd-ef"), "2026-01"), "2026-01");
        assert_eq!(normalize_month(None, "2026-01"), "2026-01");
    }

    #[test]
    fn agenda_uses_local_month_and_keeps_task_across_utc_boundary() {
        let db = Db::open_in_memory().expect("in-memory db");
        // 本地 2026-12-01 00:30（UTC+8）= UTC 2026-11-30 16:30，必须归到 12 月。
        let task = create_task_inner(
            &db,
            task_input("月初到期", Some("2026-12-01T00:30:00+08:00")),
        )
        .expect("create task");
        create_task_inner(
            &db,
            task_input("下月到期", Some("2027-01-02T09:00:00+08:00")),
        )
        .expect("create next-month task");

        let december = cabin_agenda(&db, Some("2026-12")).expect("december agenda");
        assert_eq!(december.month, "2026-12");
        assert_eq!(december.tasks.len(), 1);
        assert_eq!(december.tasks[0].id, task.id);
        assert_eq!(december.tasks[0].title, "月初到期");

        let november = cabin_agenda(&db, Some("2026-11")).expect("november agenda");
        assert!(november.tasks.is_empty());
    }
}
