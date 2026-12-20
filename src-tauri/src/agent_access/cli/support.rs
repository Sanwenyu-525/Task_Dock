//! CLI 活动记录、字段过滤与尾部辅助函数（自 agent_access/cli.rs 拆分）。

use super::*;

pub(super) fn log_read(db: &Db, principal: &Principal, request_id: &str, action: &str) {
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action,
            resource_kind: "",
            resource_id: "",
            project_id: "",
            request_id,
            success: true,
            error_code: "",
            detail: "CLI 查询",
            revision: None,
            duration_ms: 0,
        },
    );
}

pub(super) fn filter_fields(data: Value, fields: &[String]) -> Value {
    if fields.is_empty() {
        return data;
    }
    let pick = |value: &Value| -> Value {
        match value {
            Value::Object(map) => {
                let mut out = serde_json::Map::new();
                for field in fields {
                    if let Some(v) = map.get(field) {
                        out.insert(field.clone(), v.clone());
                    }
                }
                Value::Object(out)
            }
            other => other.clone(),
        }
    };
    match data {
        Value::Array(items) => Value::Array(items.iter().map(pick).collect()),
        other => pick(&other),
    }
}

pub(super) fn require_local_sync_write(principal: &Principal) -> AppResult<()> {
    if principal.identity == Identity::LocalHuman && !principal.read_only {
        Ok(())
    } else {
        Err(super::super::forbidden("文件工作空间初始化与全量导出仅限本机用户"))
    }
}

pub(super) fn task_filter(args: &mut Vec<String>) -> AppResult<crate::commands::tasks::TaskFilter> {
    use crate::commands::tasks::TaskFilter;
    let view = take_flag(args, "--view");
    if let Some(view) = &view {
        if ![
            "today",
            "tomorrow",
            "week",
            "all",
            "overdue",
            "due_today",
            "scheduled",
        ]
        .contains(&view.as_str())
        {
            return Err(usage_err(&format!("非法 --view {view}")));
        }
    }
    let status = take_flag(args, "--status");
    if let Some(status) = &status {
        if !["pending", "completed", "all"].contains(&status.as_str()) {
            return Err(usage_err(&format!("非法 --status {status}")));
        }
    }
    let sort = take_flag(args, "--sort");
    if let Some(sort) = &sort {
        if !["due", "priority", "created", "completed", "scheduled"].contains(&sort.as_str()) {
            return Err(usage_err(&format!("非法 --sort {sort}")));
        }
    }
    Ok(TaskFilter {
        view,
        status,
        category: take_flag(args, "--category"),
        tag: take_flag(args, "--tag"),
        priority: take_flag(args, "--priority").and_then(|v| v.parse::<u8>().ok()),
        search: take_flag(args, "--search"),
        sort,
        limit: None,
    })
}

/// `taskdock --json status` 的兼容入口（供主程序 `--cli` 复用）。
pub fn run_with(args: Vec<String>) -> i32 {
    main_entry(args)
}

/// 记录一次 CLI 调用（便于 UI 活动中心看到 `interface=cli`）。
pub fn record_cli_activity(db: &Db, principal: &Principal, action: &str, detail: &str) {
    let _ = db.with_conn(|conn| {
        store::write_activity(
            conn,
            &store::ActivityEntry {
                principal,
                action,
                resource_kind: "",
                resource_id: "",
                project_id: "",
                request_id: "",
                success: true,
                error_code: "",
                detail,
                revision: None,
                duration_ms: 0,
            },
        )
    });
}

/// 便捷构造只读本机主体（UI 导出等内部调用）。
pub fn local_readonly(source: Source) -> Principal {
    Principal {
        actor_kind: ActorKind::Human,
        read_only: true,
        ..Principal::local(source)
    }
}
