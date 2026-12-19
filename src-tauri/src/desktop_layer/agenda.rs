//! 桌面舱待办：只读复用既有任务列表查询（`commands::tasks::list_tasks_inner`），
//! 按当月到期时间过滤；不新增表、不写数据。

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
    chrono::Local::now().format("%Y-%m").to_string()
}

/// 读取指定月份到期任务（最多 200 条，按到期时间 / 优先级 / 标题排序）。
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
        limit: Some(200),
    };
    let mut tasks: Vec<CabinAgendaTask> = list_tasks_inner(db, filter)?
        .into_iter()
        .filter_map(|task| {
            let due_at = task.due_at?;
            if due_at.len() < 7 || &due_at[..7] != month {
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

    #[test]
    fn month_normalization_accepts_only_yyyy_mm() {
        assert_eq!(normalize_month(Some("2026-12"), "2026-01"), "2026-12");
        assert_eq!(normalize_month(Some("2026-1"), "2026-01"), "2026-01");
        assert_eq!(normalize_month(Some("abcd-ef"), "2026-01"), "2026-01");
        assert_eq!(normalize_month(None, "2026-01"), "2026-01");
    }
}
