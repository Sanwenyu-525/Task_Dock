//! 快速捕获：validation 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 校验 ────────────────────────────────────────────────────

pub(crate) fn is_kind(kind: &str) -> bool {
    KINDS.contains(&kind)
}

pub(crate) fn is_status(status: &str) -> bool {
    STATUSES.contains(&status)
}

/// 把搜索词转成 LIKE 字面量模式：`%` `_` `\` 不再有通配语义。
pub(crate) fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{}%", escaped)
}

/// 可选字段归一化：空白 → None；超长 → Validation（不回显正文）。
pub(crate) fn normalize_opt(
    v: Option<String>,
    max: usize,
    label: &str,
) -> AppResult<Option<String>> {
    match v {
        None => Ok(None),
        Some(s) => {
            let t = s.trim();
            if t.is_empty() {
                Ok(None)
            } else if t.chars().count() > max {
                Err(AppError::Validation(format!("{}超过 {} 字符", label, max)))
            } else {
                Ok(Some(t.to_string()))
            }
        }
    }
}

pub(crate) struct ValidatedSubmit {
    pub(crate) client_id: String,
    pub(crate) kind: String,
    pub(crate) content: String,
    pub(crate) url: Option<String>,
    pub(crate) note: Option<String>,
    pub(crate) attachment_ids: Vec<String>,
}

pub(crate) fn validate_submit(input: SubmitCaptureInput) -> AppResult<ValidatedSubmit> {
    let client_id = input.client_id.trim().to_string();
    if client_id.is_empty() {
        return Err(AppError::Validation("client_id 不能为空".into()));
    }
    if client_id.chars().count() > MAX_CLIENT_ID {
        return Err(AppError::Validation(format!(
            "client_id 超过 {} 字符",
            MAX_CLIENT_ID
        )));
    }
    let kind = input.kind.trim().to_string();
    if !is_kind(&kind) {
        return Err(AppError::Validation("未知的捕获类型".into()));
    }
    let content = input.content.trim().to_string();
    if content.is_empty() {
        return Err(AppError::Validation("内容不能为空".into()));
    }
    if content.chars().count() > MAX_CONTENT {
        return Err(AppError::Validation(format!(
            "内容超过 {} 字符",
            MAX_CONTENT
        )));
    }
    let url = normalize_opt(input.url, MAX_URL, "链接")?;
    let note = normalize_opt(input.note, MAX_NOTE, "备注")?;
    // 附件 ID：去空、去重（同一张图重复提交只挂一次），数量与附件模块同口径。
    let mut attachment_ids: Vec<String> = Vec::new();
    for id in input.attachment_ids {
        let id = id.trim().to_string();
        if id.is_empty() || attachment_ids.contains(&id) {
            continue;
        }
        attachment_ids.push(id);
    }
    if attachment_ids.len() > attachments::MAX_ATTACHMENTS {
        return Err(AppError::Validation(format!(
            "最多携带 {} 张图片",
            attachments::MAX_ATTACHMENTS
        )));
    }
    Ok(ValidatedSubmit {
        client_id,
        kind,
        content,
        url,
        note,
        attachment_ids,
    })
}

/// 按字符截断（标题/正文校验之外，仅描述允许截断）。
pub(crate) fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect()
    }
}

/// 取正文首行（trim）与剩余内容（trim）。
pub(crate) fn split_first_line(content: &str) -> (&str, &str) {
    match content.split_once('\n') {
        Some((first, rest)) => (first.trim(), rest.trim()),
        None => (content.trim(), ""),
    }
}

/// 构造任务入参：
/// - task：复用自然语言解析（时间/重复/提前提醒），标题取解析结果；
/// - todo：只取标题与描述，不解析时间、不写提醒（PLAN §3.1）。
pub(crate) fn build_task_input(kind: &str, content: &str) -> AppResult<TaskInput> {
    let (first, rest) = split_first_line(content);
    if first.is_empty() {
        return Err(AppError::Validation("内容不能为空".into()));
    }
    // 标题不静默截断：超长直接拒绝（错误信息不含正文）
    if first.chars().count() > MAX_TITLE {
        return Err(AppError::Validation(format!(
            "任务标题超过 {} 字符",
            MAX_TITLE
        )));
    }
    let description = truncate_chars(rest, MAX_DESCRIPTION);
    if kind == "todo" {
        return Ok(TaskInput {
            title: first.to_string(),
            description,
            ..Default::default()
        });
    }
    let parsed = nlp::parse(first);
    let parsed_title = parsed.title.trim();
    let title = if parsed_title.is_empty() {
        first.to_string()
    } else {
        parsed_title.to_string()
    };
    Ok(TaskInput {
        title,
        description,
        priority: None,
        category: None,
        tags: None,
        due_at: parsed
            .due_at
            .map(|d| Some(d.with_timezone(&Utc).to_rfc3339())),
        remind_at: None,
        advance_minutes: parsed.advance_minutes,
        recurrence: parsed.recurrence.map(Some),
    })
}

/// 在调用方事务内按类型建任务：task/todo 建任务，其余只进收集箱。
pub(crate) fn create_task_for(
    tx: &rusqlite::Transaction<'_>,
    kind: &str,
    content: &str,
) -> AppResult<Option<String>> {
    if kind != "task" && kind != "todo" {
        return Ok(None);
    }
    let input = build_task_input(kind, content)?;
    let task_id = create_task_tx(tx, input)?;
    Ok(Some(task_id))
}

pub(crate) fn to_submit_result(item: CaptureItem, duplicate: bool) -> SubmitCaptureResult {
    SubmitCaptureResult {
        id: item.id,
        kind: item.kind,
        status: item.status,
        task_id: item.task_id,
        duplicate,
        created_at: item.created_at,
    }
}
