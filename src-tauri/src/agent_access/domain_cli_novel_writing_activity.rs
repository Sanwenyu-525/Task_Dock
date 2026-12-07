//! 写作日历的项目级读取、配置和确认清除。
use super::*;
use novel::writing_activity::{self as activity, Change};

pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    project: &str,
    action: &str,
    args: &mut Vec<String>,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let result = match action {
        "get" => {
            let month = take_flag(args, "--month");
            if !args.is_empty() {
                return Err(usage("写作日历读取包含额外参数"));
            }
            activity::get(db, principal, project, month.as_deref())?
        }
        "clear-preview" => {
            let date = take_flag(args, "--date");
            if !args.is_empty() {
                return Err(usage("写作记录清除预览包含额外参数"));
            }
            activity::clear_preview(db, principal, project, date.as_deref())?
        }
        "settings-save" => activity::write(
            db,
            principal,
            project,
            Change::Settings(parse_payload(args, "novel.writing_activity.settings_save")?),
            request_id,
            guard,
        )?,
        "clear" => activity::write(
            db,
            principal,
            project,
            Change::Clear(parse_payload(args, "novel.writing_activity.clear")?),
            request_id,
            guard,
        )?,
        _ => return Err(usage("不支持的写作日历操作")),
    };
    Ok((result, None))
}

#[cfg(test)]
#[path = "cli_novel_writing_activity_tests.rs"]
mod tests;
