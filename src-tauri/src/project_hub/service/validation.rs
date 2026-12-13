//! 创建请求清洗与摘要。

use super::*;

// ── 创建实现 ────────────────────────────────────────────────────────

pub fn clean_text(value: &str, field: &str, max: usize, allow_empty: bool) -> AppResult<String> {
    let text = value.trim().to_string();
    if text.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if text.chars().count() > max {
        return Err(AppError::Validation(format!("{field}过长")));
    }
    Ok(text)
}

pub fn clean_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let text = value.trim();
    if !allowed.contains(&text) {
        return Err(AppError::Validation(format!("{field}取值不支持：{text}")));
    }
    Ok(text.to_string())
}

pub fn clean_date(value: Option<String>, field: &str) -> AppResult<Option<String>> {
    let Some(value) = value else { return Ok(None) };
    let text = value.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.len() == 10
        && text.as_bytes()[4] == b'-'
        && text.as_bytes()[7] == b'-'
        && text[0..4].chars().all(|c| c.is_ascii_digit())
        && text[5..7].chars().all(|c| c.is_ascii_digit())
        && text[8..10].chars().all(|c| c.is_ascii_digit())
    {
        // 形状正确不等于日期有效：2027-02-30 形状合法但不存在，必须拒绝。
        return match chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d") {
            Ok(date) => Ok(Some(date.format("%Y-%m-%d").to_string())),
            Err(_) => Err(AppError::Validation(format!(
                "{field}不是有效日期：{text}"
            ))),
        };
    }
    if chrono::DateTime::parse_from_rfc3339(text).is_ok() {
        return Ok(Some(text.to_string()));
    }
    Err(AppError::Validation(format!(
        "{field}必须是 YYYY-MM-DD 或 RFC3339"
    )))
}

/// 路径策略的唯一判定（后端所有入口 + 前端 `checkWorkspacePath` 同一口径）。
///
/// 只接受**本地绝对路径**：
/// - Windows：盘符绝对路径 `X:\…` / `X:/…`；拒绝 UNC（`\\server\share`、`//server/share`）、
///   verbatim/设备路径（`\\?\…`、`\\.\…`）、盘符相对（`C:foo`）与普通相对路径；
/// - Linux / macOS：以 `/` 开头的绝对路径。
///
/// 为什么拒绝 UNC：`create_new` 与崩溃恢复都依赖「存在性 / 空目录」的可靠判定，
/// 网络盘断连会把「不可访问」伪装成「不存在」，恢复线程会据此误判并删除用户目录。
/// 若将来要支持网络目录，必须先补连接可用性探测与独立的安全验证，不能只放开校验。
pub fn root_path_violation(text: &str) -> Option<&'static str> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    #[cfg(windows)]
    {
        if text.starts_with("\\\\") || text.starts_with("//") {
            return Some("unc");
        }
        let bytes = text.as_bytes();
        let drive_absolute = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/');
        if !drive_absolute {
            return Some("not-absolute");
        }
        // 盘符后的 `:` 同样非法（如 `C:\a:b`），所以从第 3 个字节开始查。
        if has_illegal_path_chars(&text[2..]) {
            return Some("illegal-char");
        }
        None
    }
    #[cfg(not(windows))]
    {
        if !text.starts_with('/') {
            return Some("not-absolute");
        }
        if has_illegal_path_chars(text) {
            return Some("illegal-char");
        }
        None
    }
}

/// Windows 目录名非法字符 + 控制字符（无法创建目录）。
pub fn has_illegal_path_chars(rest: &str) -> bool {
    rest.chars()
        .any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
}

/// 路径策略的可读文案：后端错误与前端提示共用，避免两处措辞不一致。
pub fn root_path_error(reason: &str) -> String {
    match reason {
        "unc" => "不支持网络目录（UNC）或 \\\\?\\ 扩展路径：请选择本地磁盘上的工作目录".into(),
        "illegal-char" => "工作目录含非法字符（< > : \" | ? *）".into(),
        _ => "工作目录必须是绝对路径（如 D:\\Projects\\demo）".into(),
    }
}

/// 路径比较键：Windows 忽略大小写与分隔符差异（`D:/Work` 与 `d:\work\` 同键），
/// macOS 默认不区分大小写，Linux 保留原始大小写。
///
/// 只用于**相等**判定（引用检查、日志去重），绝不做前缀归属判断。
pub fn path_key(path: &str) -> String {
    let mut text = path.trim().to_string();
    #[cfg(windows)]
    {
        text = text.replace('/', "\\");
        while text.len() > 3 && text.ends_with('\\') {
            text.pop();
        }
        text.make_ascii_lowercase();
    }
    #[cfg(target_os = "macos")]
    {
        while text.len() > 1 && text.ends_with('/') {
            text.pop();
        }
        text.make_ascii_lowercase();
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        while text.len() > 1 && text.ends_with('/') {
            text.pop();
        }
    }
    text
}

/// 两个路径是否指向同一位置（空路径永远不相等）。
pub fn same_path(left: &str, right: &str) -> bool {
    !left.trim().is_empty() && !right.trim().is_empty() && path_key(left) == path_key(right)
}

pub fn clean_root_path(value: Option<String>) -> AppResult<String> {
    let Some(value) = value else {
        return Ok(String::new());
    };
    let text = value.trim().to_string();
    if text.is_empty() {
        return Ok(String::new());
    }
    if let Some(reason) = root_path_violation(&text) {
        return Err(AppError::Validation(root_path_error(reason)));
    }
    Ok(text)
}

/// 规范化后的创建请求：摘要必须基于「清洗后的值」，否则同一语义的两种写法会算出不同摘要。
#[derive(Clone, Debug)]
pub struct CleanCreate {
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) description: String,
    pub(crate) goal: String,
    pub(crate) target_date: Option<String>,
    pub(crate) root_path: String,
    pub(crate) template_id: String,
    pub(crate) client_request_id: String,
    pub(crate) goals: Vec<(String, String)>,
    pub(crate) phases: Vec<CleanPhase>,
    pub(crate) features: Vec<CleanFeature>,
    pub(crate) tasks: Vec<CleanTask>,
    pub(crate) capabilities: Vec<CleanCapability>,
}

#[derive(Clone, Debug)]
pub struct CleanPhase {
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) target_date: Option<String>,
    pub(crate) start_date: Option<String>,
    pub(crate) milestones: Vec<(String, String, Option<String>)>,
}

#[derive(Clone, Debug)]
pub struct CleanFeature {
    pub(crate) title: String,
    pub(crate) acceptance: String,
    pub(crate) priority: String,
    pub(crate) phase_index: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct CleanTask {
    pub(crate) title: String,
    pub(crate) description: String,
    pub(crate) due_at: Option<String>,
    pub(crate) priority: i64,
    pub(crate) phase_index: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct CleanCapability {
    pub(crate) name: String,
    pub(crate) category: String,
    pub(crate) necessity: String,
    pub(crate) target_level: String,
    pub(crate) impact: String,
    pub(crate) alternative: String,
    pub(crate) phase_index: Option<usize>,
}

pub fn clean_create(input: &CreateProjectInput) -> AppResult<CleanCreate> {
    let name = clean_text(&input.name, "项目名称", MAX_NAME, false)?;
    let kind = clean_enum(&input.kind, "项目类型", PROJECT_KINDS)?;
    let description = clean_text(&input.description, "项目描述", MAX_DESCRIPTION, true)?;
    let goal = clean_text(&input.goal, "项目目标", MAX_GOAL, true)?;
    let target_date = clean_date(input.target_date.clone(), "目标日期")?;
    let root_path = clean_root_path(input.root_path.clone())?;
    let template_id = input
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
        .to_string();
    let client_request_id = input
        .client_request_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
        .to_string();
    if input.phases.len() > MAX_PHASES {
        return Err(AppError::Validation("阶段数量过多".into()));
    }
    if input.features.len() > MAX_FEATURES {
        return Err(AppError::Validation("功能数量过多".into()));
    }
    if input.tasks.len() > MAX_TASKS {
        return Err(AppError::Validation("任务数量过多".into()));
    }
    if input.capabilities.len() > MAX_CAPABILITIES {
        return Err(AppError::Validation("能力需求数量过多".into()));
    }
    if input.goals.len() > MAX_GOALS {
        return Err(AppError::Validation("目标数量过多".into()));
    }

    let goals = input
        .goals
        .iter()
        .map(|item| {
            Ok((
                clean_text(&item.title, "目标", MAX_NAME, false)?,
                clean_text(&item.note, "目标说明", MAX_DESCRIPTION, true)?,
            ))
        })
        .collect::<AppResult<Vec<_>>>()?;

    let phases = input
        .phases
        .iter()
        .map(|item| {
            let milestones = item
                .milestones
                .iter()
                .map(|milestone| {
                    Ok((
                        clean_text(&milestone.name, "里程碑名称", MAX_NAME, false)?,
                        clean_text(&milestone.description, "里程碑说明", MAX_DESCRIPTION, true)?,
                        clean_date(milestone.target_date.clone(), "里程碑日期")?,
                    ))
                })
                .collect::<AppResult<Vec<_>>>()?;
            Ok(CleanPhase {
                name: clean_text(&item.name, "阶段名称", MAX_NAME, false)?,
                description: clean_text(&item.description, "阶段说明", MAX_DESCRIPTION, true)?,
                target_date: clean_date(item.target_date.clone(), "阶段目标日期")?,
                start_date: clean_date(item.start_date.clone(), "阶段开始日期")?,
                milestones,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;

    let features = input
        .features
        .iter()
        .map(|item| {
            let phase_index = item.phase_index.filter(|index| *index < phases.len());
            if item.phase_index.is_some() && phase_index.is_none() {
                return Err(AppError::Validation(format!(
                    "功能「{}」所属阶段不存在",
                    item.title.trim()
                )));
            }
            Ok(CleanFeature {
                title: clean_text(&item.title, "功能名称", MAX_TASK_TITLE, false)?,
                acceptance: clean_text(&item.acceptance, "验收标准", MAX_DESCRIPTION, true)?,
                priority: clean_enum(
                    item.priority.as_deref().unwrap_or("P1"),
                    "功能优先级",
                    FEATURE_PRIORITIES,
                )?,
                phase_index,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;

    let tasks = input
        .tasks
        .iter()
        .map(|item| {
            let phase_index = item.phase_index.filter(|index| *index < phases.len());
            if item.phase_index.is_some() && phase_index.is_none() {
                return Err(AppError::Validation(format!(
                    "任务「{}」所属阶段不存在",
                    item.title.trim()
                )));
            }
            Ok(CleanTask {
                title: clean_text(&item.title, "任务标题", MAX_TASK_TITLE, false)?,
                description: clean_text(&item.description, "任务描述", MAX_DESCRIPTION, true)?,
                due_at: clean_date(item.due_at.clone(), "任务截止时间")?,
                priority: item.priority.unwrap_or(2).clamp(0, 3),
                phase_index,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;

    let capabilities = input
        .capabilities
        .iter()
        .map(|item| {
            let phase_index = item.phase_index.filter(|index| *index < phases.len());
            if item.phase_index.is_some() && phase_index.is_none() {
                return Err(AppError::Validation(format!(
                    "能力「{}」所属阶段不存在",
                    item.name.trim()
                )));
            }
            Ok(CleanCapability {
                name: clean_text(&item.name, "能力名称", MAX_NAME, false)?,
                category: clean_enum(&item.category, "能力分类", CAPABILITY_CATEGORIES)?,
                necessity: clean_enum(&item.necessity, "能力必要性", NECESSITIES)?,
                target_level: clean_enum(&item.target_level, "目标能力水平", LEVELS)?,
                impact: clean_text(&item.impact, "能力影响", MAX_DESCRIPTION, true)?,
                alternative: clean_text(&item.alternative, "替代方案", MAX_DESCRIPTION, true)?,
                phase_index,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;

    Ok(CleanCreate {
        name,
        kind,
        description,
        goal,
        target_date,
        root_path,
        template_id,
        client_request_id,
        goals,
        phases,
        features,
        tasks,
        capabilities,
    })
}

/// 规范化请求摘要：同一份语义请求恒得同一摘要；参数变化必然改变摘要。
pub fn request_digest(clean: &CleanCreate) -> String {
    let canonical = serde_json::json!({
        "name": clean.name,
        "kind": clean.kind,
        "description": clean.description,
        "goal": clean.goal,
        "targetDate": clean.target_date,
        "rootPath": clean.root_path,
        "templateId": clean.template_id,
        "goals": clean.goals,
        "phases": clean.phases.iter().map(|phase| serde_json::json!({
            "name": phase.name,
            "description": phase.description,
            "targetDate": phase.target_date,
            "startDate": phase.start_date,
            "milestones": phase.milestones,
        })).collect::<Vec<_>>(),
        "features": clean.features.iter().map(|feature| serde_json::json!({
            "title": feature.title,
            "acceptance": feature.acceptance,
            "priority": feature.priority,
            "phaseIndex": feature.phase_index,
        })).collect::<Vec<_>>(),
        "tasks": clean.tasks.iter().map(|task| serde_json::json!({
            "title": task.title,
            "description": task.description,
            "dueAt": task.due_at,
            "priority": task.priority,
            "phaseIndex": task.phase_index,
        })).collect::<Vec<_>>(),
        "capabilities": clean.capabilities.iter().map(|capability| serde_json::json!({
            "name": capability.name,
            "category": capability.category,
            "necessity": capability.necessity,
            "targetLevel": capability.target_level,
            "impact": capability.impact,
            "alternative": capability.alternative,
            "phaseIndex": capability.phase_index,
        })).collect::<Vec<_>>(),
    });
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string().as_bytes());
    format!("{:x}", hasher.finalize())
}
