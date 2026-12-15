use super::scope::Scope;
use super::types::*;
use rusqlite::{types::Value as SqlValue, Row};
use serde_json::Value;

pub(super) struct ItemRow {
    pub item: WorkItem,
    pub description: String,
}

pub(super) fn map_row(
    row: &Row<'_>,
    scope: &Scope,
    observed_at: &str,
) -> rusqlite::Result<ItemRow> {
    let kind: String = row.get(0)?;
    let display_kind: String = row.get(2)?;
    let status: String = row.get(4)?;
    let archived = scope.read_only || row.get::<_, bool>(8)?;
    let revision = json_value(row.get(6)?);
    let priority = json_value(row.get(5)?).map(|raw| Priority {
        namespace: kind.clone(),
        label: raw
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| raw.to_string()),
        raw,
    });
    let mut actions = Vec::new();
    if !archived && revision.is_some() {
        let mut allow = |id: &str| {
            actions.push(WorkItemAction {
                id: id.into(),
                enabled: true,
                reason_code: None,
            })
        };
        match kind.as_str() {
            "issue" => {
                allow("edit");
                allow("attachEvidence");
                allow("duplicate");
                if matches!(status.as_str(), "resolved" | "verified" | "closed") {
                    allow("reopen");
                }
                if matches!(status.as_str(), "open" | "triaged") {
                    allow("reject");
                }
                if (display_kind == "bug" && status == "verified")
                    || (display_kind != "bug" && status == "resolved")
                {
                    allow("close");
                }
                if !row.get::<_, bool>(15)? {
                    allow("createPlan");
                }
                if status == "open" {
                    allow("triage");
                }
                if matches!(status.as_str(), "open" | "triaged") {
                    allow("start");
                }
                if matches!(status.as_str(), "open" | "triaged" | "in_progress") {
                    allow("resolve");
                }
                if display_kind == "bug" {
                    if status == "resolved" && row.get::<_, bool>(14)? {
                        allow("verify");
                    }
                }
            }
            "collab_plan" => {
                if matches!(status.as_str(), "draft" | "changes_requested") {
                    allow("editPlan");
                    allow("submit");
                }
                let tasks: i64 = row.get(16)?;
                let incomplete: i64 = row.get(17)?;
                if status == "in_review" || (status == "accepting" && tasks > 0 && incomplete == 0)
                {
                    allow("review");
                }
                if matches!(status.as_str(), "approved" | "developing")
                    && row.get::<_, bool>(15)?
                    && tasks == 0
                {
                    allow("createTasks");
                }
            }
            "feature" => {
                for target in crate::commands::planning::FEATURE_STATUSES {
                    if *target != status.as_str() {
                        allow(target);
                    }
                }
            }
            "task" if row.get::<_, bool>(18)? => match status.as_str() {
                "pending" if row.get::<_, bool>(19)? => allow("completeOccurrence"),
                "pending" => allow("completed"),
                "completed" => allow("pending"),
                _ => {}
            },
            _ => {}
        }
    }
    let domain = match kind.as_str() {
        "issue" | "collab_plan" => "collab",
        "feature" => "planning",
        _ => "tasks",
    };
    Ok(ItemRow {
        item: WorkItem {
            r#ref: EntityRef {
                workspace_project_id: scope.root.clone(),
                kind: kind.clone(),
                id: row.get(1)?,
                planning_project_id: row.get(9)?,
            },
            display_kind,
            title: row.get(3)?,
            native_status: NativeStatus {
                namespace: kind,
                label: status_label(&status).into(),
                value: status,
            },
            priority,
            native_revision: revision,
            due_at: row.get(7)?,
            archived,
            actions,
            source: WorkItemSource {
                domain: domain.into(),
                observed_at: observed_at.into(),
            },
            assignee: row.get(12)?,
            updated_at: row.get(13)?,
            planning_project_title: row.get(10)?,
            requirement_trace: None,
        },
        description: row.get(11)?,
    })
}

fn json_value(value: SqlValue) -> Option<Value> {
    match value {
        SqlValue::Integer(v) => Some(v.into()),
        SqlValue::Text(v) if !v.is_empty() => Some(v.into()),
        _ => None,
    }
}

pub(super) fn status_label(status: &str) -> &str {
    match status {
        "open" => "待处理",
        "triaged" => "已分诊",
        "in_progress" | "developing" => "进行中",
        "resolved" => "已解决",
        "verified" => "已验证",
        "closed" => "已关闭",
        "archived" => "已归档",
        "planned" => "待开始",
        "review" => "评审中",
        "completed" => "已完成",
        "blocked" => "受阻",
        "paused" => "已暂停",
        "pending" => "待办",
        "draft" => "草稿",
        "in_review" => "待审阅",
        "changes_requested" => "待修改",
        "approved" => "已批准",
        "accepting" => "待验收",
        other => other,
    }
}
