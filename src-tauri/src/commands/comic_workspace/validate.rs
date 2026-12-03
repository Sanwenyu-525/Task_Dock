//! 输入校验：枚举、文本、提示词变量、路径与 id 数组。

use super::*;

pub fn validate_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if allowed.contains(&value) {
        Ok(value.to_string())
    } else {
        Err(AppError::Validation(format!(
            "{} 只允许 {} 之一，收到 {:?}",
            field,
            allowed.join(" | "),
            value
        )))
    }
}

pub fn validate_text(
    value: &str,
    field: &str,
    max_chars: usize,
    allow_empty: bool,
) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}超过 {max_chars} 字符"
        )));
    }
    if value.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}

/// 多行文本（形象描述 / 服装 / 发型 / 状态 / 修改说明）：允许换行与制表符，
/// 其余控制字符一律拒绝；保留内部空行，只去首尾空白。
pub fn validate_multiline_text(
    value: &str,
    field: &str,
    max_chars: usize,
    allow_empty: bool,
) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}超过 {max_chars} 字符"
        )));
    }
    if value
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}

/// 提示词正文：允许换行/制表符，保留作者排版；按字符数与字节数双重限流。
/// 不做 HTML 转义、不做 Markdown 处理——这里只保存作者原文。
pub fn validate_prompt_body(raw: &str) -> AppResult<String> {
    if raw.trim().is_empty() {
        return Err(AppError::Validation("提示词正文不能为空".into()));
    }
    let normalized = raw.replace("\r\n", "\n");
    if normalized.len() > MAX_PROMPT_BODY_BYTES {
        return Err(AppError::Validation(format!(
            "提示词正文超过 {} KiB 上限",
            MAX_PROMPT_BODY_BYTES / 1024
        )));
    }
    if normalized.chars().count() > MAX_PROMPT_BODY_CHARS {
        return Err(AppError::Validation(format!(
            "提示词正文超过 {MAX_PROMPT_BODY_CHARS} 字符"
        )));
    }
    if normalized
        .chars()
        .any(|c| (c.is_control() && c != '\n' && c != '\t') || c == '\r')
    {
        return Err(AppError::Validation("提示词正文含非法控制字符".into()));
    }
    Ok(normalized)
}

/// 本轮允许的占位符集合（固定 12 项）。
pub fn comic_prompt_variable_set() -> BTreeSet<String> {
    COMIC_PROMPT_VARIABLES
        .iter()
        .map(|value| value.to_string())
        .collect()
}

/// 解析版本的「必填变量声明」。只接受 JSON 字符串数组，成员必须是本轮允许的占位符；
/// 去重后按声明顺序返回，落库时序列化为规范 JSON。
pub fn parse_prompt_variables(raw: &str) -> AppResult<Vec<String>> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| AppError::Validation("变量声明必须是合法的 JSON 数组".into()))?;
    let Some(items) = value.as_array() else {
        return Err(AppError::Validation(
            "变量声明必须是合法的 JSON 数组".into(),
        ));
    };
    let allowed = comic_prompt_variable_set();
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let Some(name) = item.as_str() else {
            return Err(AppError::Validation("变量声明只能包含字符串".into()));
        };
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::Validation("变量名不能为空".into()));
        }
        if !allowed.contains(name) {
            return Err(AppError::Validation(format!(
                "未知变量声明「{name}」：请使用变量说明中的占位符"
            )));
        }
        if !out.iter().any(|existing| existing == name) {
            out.push(name.to_string());
        }
    }
    Ok(out)
}

/// 参数 JSON：必须是合法 JSON（对象/数组/标量均可），限 64 KiB。
/// 返回规范化的紧凑 JSON，避免同一语义因空白不同被当成不同输入。
pub fn validate_parameters_json(raw: Option<&str>) -> AppResult<String> {
    let raw = raw.unwrap_or("{}").trim();
    let raw = if raw.is_empty() { "{}" } else { raw };
    if raw.len() > MAX_JSON_BYTES {
        return Err(AppError::Validation("生成参数 JSON 超过 64 KiB".into()));
    }
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| AppError::Validation("生成参数必须是合法 JSON".into()))?;
    Ok(serde_json::to_string(&value)?)
}

/// 角色显示名：用于错误提示（角色已被删除时回退 ID，绝不静默）。
pub fn character_name(conn: &Connection, character_id: &str) -> AppResult<String> {
    let name: Option<String> = conn
        .query_row(
            "SELECT name FROM comic_characters WHERE id = ?1",
            params![character_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(name.unwrap_or_else(|| character_id.to_string()))
}

/// 统计某剧集中引用指定角色的镜头数（用于「移出本集」前的守卫）。
pub fn count_shots_referencing(
    conn: &Connection,
    episode_id: &str,
    character_id: &str,
) -> AppResult<i64> {
    let mut stmt =
        conn.prepare("SELECT character_ids_json FROM comic_shots WHERE episode_id = ?1")?;
    let rows = stmt.query_map(params![episode_id], |row| row.get::<_, String>(0))?;
    let mut count = 0i64;
    for row in rows {
        let raw = row?;
        if parse_id_array(&raw).iter().any(|id| id == character_id) {
            count += 1;
        }
    }
    Ok(count)
}

/// 分镜角色的强校验（P0）：剧集属于本项目、角色属于本项目，
/// 且每个角色都必须已经在当前剧集的出场名单 `character_ids_json` 里。
///
/// 前端过滤只是体验层；这里才是数据完整性的最后一道门。
pub fn ensure_episode_characters_belong(
    conn: &Connection,
    project_id: &str,
    episode_id: &str,
    character_ids: &[String],
) -> AppResult<()> {
    ensure_episode_belongs(conn, project_id, episode_id)?;
    ensure_characters_belong(conn, project_id, character_ids)?;
    if character_ids.is_empty() {
        return Ok(());
    }
    let raw: String = conn.query_row(
        "SELECT character_ids_json FROM comic_episodes WHERE id = ?1",
        params![episode_id],
        |row| row.get(0),
    )?;
    let roster = parse_id_array(&raw);
    for character_id in character_ids {
        if roster.iter().any(|id| id == character_id) {
            continue;
        }
        let name = character_name(conn, character_id)?;
        return Err(AppError::Validation(format!(
            "角色「{name}」不在本集出场名单，不能用于本集分镜；请先在「剧集」模块把该角色加入本集"
        )));
    }
    Ok(())
}

/// 剧本正文：只做字节大小与 NUL 校验，不去首尾空白（缩进/空行属于作者内容）。
pub fn validate_script_body(raw: &str) -> AppResult<String> {
    if raw.len() > MAX_SCRIPT_BYTES {
        return Err(AppError::Validation(format!(
            "剧本内容超过 {} MiB 上限",
            MAX_SCRIPT_BYTES / (1024 * 1024)
        )));
    }
    if raw.contains('\0') {
        return Err(AppError::Validation("剧本内容含非法控制字符".into()));
    }
    Ok(raw.to_string())
}

pub fn validate_ref_path(raw: &str, field: &str) -> AppResult<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    if raw.len() > MAX_PATH_CHARS {
        return Err(AppError::Validation(format!("{field}路径过长")));
    }
    if raw.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{field}路径含非法控制字符")));
    }
    if !Path::new(raw).is_absolute() {
        return Err(AppError::Validation(format!("{field}必须是绝对路径")));
    }
    Ok(raw.to_string())
}

pub fn validate_id_list(
    raw: Option<Vec<String>>,
    field: &str,
    max: usize,
) -> AppResult<Vec<String>> {
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let item = item.trim().to_string();
        if item.is_empty() {
            continue;
        }
        if item.chars().count() > 64 || item.chars().any(|c| c.is_control()) {
            return Err(AppError::Validation(format!("{field}格式非法")));
        }
        if !out.iter().any(|x| x == &item) {
            out.push(item);
        }
    }
    if out.len() > max {
        return Err(AppError::Validation(format!("{field}最多关联 {max} 项")));
    }
    Ok(out)
}

/// 历史素材引用（`comic_shots.asset_refs_json`）兼容校验。
///
/// 该列在历史数据里实际保存**文件绝对路径**（见 `dev-instance` 库 32/32 条命中素材版本
/// `file_path`），不是素材版本 ID；旧校验按 64 字符截断会让这些镜头无法保存。
/// 本轮它只作为只读兼容列：新前端不提交、后端不清空，仅当旧客户端显式提交时才按
/// 「路径或 ID」的宽口径校验后原样保留。
pub fn validate_legacy_asset_refs(raw: Option<Vec<String>>) -> AppResult<Option<Vec<String>>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let item = item.trim().to_string();
        if item.is_empty() {
            continue;
        }
        if item.chars().count() > MAX_PATH_CHARS || item.chars().any(|c| c.is_control()) {
            return Err(AppError::Validation("素材引用格式非法".into()));
        }
        if !out.iter().any(|x| x == &item) {
            out.push(item);
        }
    }
    if out.len() > MAX_ASSET_REFS {
        return Err(AppError::Validation(format!(
            "素材引用最多关联 {MAX_ASSET_REFS} 项"
        )));
    }
    Ok(Some(out))
}

pub fn parse_id_array(raw: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let Some(arr) = value.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|v| v.as_str().map(|s| s.to_string()))
        .filter(|s| !s.is_empty())
        .collect()
}

pub fn serialize_id_array(items: &[String]) -> AppResult<String> {
    serde_json::to_string(items).map_err(AppError::from)
}

pub fn validate_sort_order(value: i64) -> AppResult<i64> {
    if !(-1_000_000..=1_000_000).contains(&value) {
        return Err(AppError::Validation("排序值超出范围".into()));
    }
    Ok(value)
}
