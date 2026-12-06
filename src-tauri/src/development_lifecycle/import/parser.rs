use crate::collab::model::{IssueInput, ISSUE_KINDS, PRIORITIES};
use crate::collab::util::{validate_enum, validate_text};
use crate::error::{AppError, AppResult};

pub(super) fn parse(text: &str) -> AppResult<Vec<(usize, String, IssueInput)>> {
    if text.len() > 262144 {
        return Err(AppError::Validation(
            "导入文本超过 256 KiB，请拆分批次".into(),
        ));
    }
    let mut items = if text.trim_start().starts_with('[')
        && text
            .trim_start()
            .get(1..)
            .is_some_and(|s| s.trim_start().starts_with('{') || s.trim_start().starts_with(']'))
    {
        let inputs: Vec<IssueInput> = serde_json::from_str(text)?;
        inputs
            .into_iter()
            .enumerate()
            .map(|(index, input)| Ok((index, serde_json::to_string(&input)?, input)))
            .collect::<AppResult<Vec<_>>>()?
    } else {
        text.lines()
            .enumerate()
            .filter(|(_, line)| !line.trim().is_empty())
            .map(|(index, line)| {
                let mut rest = line
                    .trim()
                    .trim_start_matches("- ")
                    .trim_start_matches("* ")
                    .trim();
                let mut kind = "feature".to_string();
                let mut priority = "P2".to_string();
                while let Some(tail) = rest.strip_prefix('[') {
                    let Some(end) = tail.find(']') else { break };
                    let token = &tail[..end];
                    if ISSUE_KINDS.contains(&token) {
                        kind = token.into();
                    } else if PRIORITIES.contains(&token) {
                        priority = token.into();
                    } else {
                        break;
                    }
                    rest = tail[end + 1..].trim();
                }
                Ok((
                    index,
                    line.into(),
                    IssueInput {
                        kind,
                        title: rest.into(),
                        priority: Some(priority),
                        ..Default::default()
                    },
                ))
            })
            .collect::<AppResult<Vec<_>>>()?
    };
    if items.is_empty() || items.len() > 200 {
        return Err(AppError::Validation("每批导入需要 1–200 条记录".into()));
    }
    for (_, _, input) in &mut items {
        input.kind = validate_enum(&input.kind, ISSUE_KINDS, "导入类型")?;
        input.title = validate_text(&input.title, "导入标题", 300, true)?;
        if let Some(priority) = &input.priority {
            validate_enum(priority, PRIORITIES, "导入优先级")?;
        }
        input.client_request_id = None;
    }
    Ok(items)
}
