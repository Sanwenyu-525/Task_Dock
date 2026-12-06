//! 逻辑分区的中立基础：暂存架与浏览器共用名称 / 外观校验和排序集合规则。
//!
//! 边界：
//! - 这里不碰任何业务表：分区行的读写仍由各领域（`shelf::lists`、
//!   `navigation::browser_groups`）负责；
//! - 只放「所有逻辑分区都必须一致」的约束，避免两个模块各写一套白名单后漂移；
//! - 图标/颜色只接受语义键，拒绝任意 HEX、RGB 或 SVG 字符串进入数据库。

use crate::error::{AppError, AppResult};

/// 分区图标语义键白名单：前端映射到 lucide 图标，数据库只存键名。
///
/// 前 9 个是暂存架既有键（保持兼容，不重命名）；后 7 个为浏览器与通用场景补充。
pub const GROUP_ICONS: &[&str] = &[
    "folder",
    "inbox",
    "briefcase",
    "image",
    "link",
    "star",
    "archive",
    "tag",
    "bookmark",
    "globe",
    "code",
    "book",
    "graduation-cap",
    "sparkles",
    "network",
    "wrench",
];

/// 分区颜色语义键白名单：全部映射到主题 Token，不持久化具体色值。
pub const GROUP_COLORS: &[&str] = &["neutral", "accent", "green", "amber", "red", "blue"];

/// 分区名规则：Trim 后 1~40 个字符，禁止控制字符。
///
/// 不检查重名——重名必须在具体模块的写事务内比对（并发创建只有事务内检查才可靠）。
pub fn validate_group_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 40 {
        return Err(AppError::Validation("分区名需为 1~40 字符".into()));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation("分区名含非法控制字符".into()));
    }
    Ok(trimmed.to_string())
}

/// 分区名唯一性比较键。
///
/// 契约：**Unicode 小写折叠**后比较（`to_lowercase`），而不是 SQLite `NOCASE`
/// （后者只折叠 ASCII，`Ä` / `ä` 会被当成不同名字）。重名检查必须先取出候选名
/// 再按本函数比较，保证不同输入法/大小写写法不会创建两个视觉相同的分区。
pub fn group_name_key(name: &str) -> String {
    name.trim().to_lowercase()
}

/// 保留名：属于系统虚拟视图（全部 / 收藏 / 最近 / 未分组），创建真实分区会造成歧义。
pub fn validate_group_name_against_reserved(
    raw: &str,
    reserved: &[&str],
) -> AppResult<String> {
    let name = validate_group_name(raw)?;
    let key = group_name_key(&name);
    if reserved.iter().any(|entry| group_name_key(entry) == key) {
        return Err(AppError::Validation(format!(
            "「{name}」是系统视图名称，不能用作分区名"
        )));
    }
    Ok(name)
}

pub fn validate_group_visuals(icon_key: &str, color_token: &str) -> AppResult<(String, String)> {
    let icon = icon_key.trim();
    let color = color_token.trim();
    if !GROUP_ICONS.contains(&icon) {
        return Err(AppError::Validation(format!("未知的分区图标: {icon}")));
    }
    if !GROUP_COLORS.contains(&color) {
        return Err(AppError::Validation(format!("未知的分区颜色: {color}")));
    }
    Ok((icon.to_string(), color.to_string()))
}

/// 批量操作输入归一：trim、丢弃空串、去重（保留首次出现顺序）。
pub fn normalize_ids(ids: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    ids.iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .filter(|id| seen.insert(id.clone()))
        .collect()
}

/// 排序策略：是否要求某个固定 id 必须排在首位。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FirstFixed {
    /// 任意分区可排首位（浏览器自定义分区）。
    Any,
    /// 固定 id 必须在首位（暂存架默认分区）。
    MustBe(&'static str),
}

/// 校验「完整排序列表」：非空、无重复、集合与现有分区完全一致，并满足首位策略。
///
/// 只做校验，不写库；调用方在自己的事务里核对后写入，避免检查与写入之间被并发
/// 创建/删除绕过。
pub fn validate_group_order(
    existing: &[String],
    ordered: &[String],
    first: FirstFixed,
) -> AppResult<()> {
    if ordered.is_empty() {
        return Err(AppError::Validation("分区排序列表不能为空".into()));
    }
    if let FirstFixed::MustBe(id) = first {
        if ordered[0] != id {
            return Err(AppError::Validation(
                "固定分区必须排在第一位，不允许拖离".into(),
            ));
        }
    }
    let mut seen = std::collections::HashSet::with_capacity(ordered.len());
    for id in ordered {
        if !seen.insert(id.as_str()) {
            return Err(AppError::Validation("分区排序列表含重复 id".into()));
        }
    }
    if existing.len() != ordered.len() {
        return Err(AppError::Conflict(
            "分区列表已变化，请重新加载后再排序".into(),
        ));
    }
    let existing_set: std::collections::HashSet<&str> =
        existing.iter().map(|id| id.as_str()).collect();
    if ordered
        .iter()
        .any(|id| !existing_set.contains(id.as_str()))
    {
        return Err(AppError::Conflict(
            "分区列表已变化，请重新加载后再排序".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_trims_and_rejects_controls() {
        assert_eq!(validate_group_name("  开发工具  ").unwrap(), "开发工具");
        assert!(validate_group_name("   ").is_err());
        assert!(validate_group_name(&"a".repeat(41)).is_err());
        assert!(validate_group_name("bad\u{0007}name").is_err());
    }

    #[test]
    fn name_key_folds_unicode_case() {
        assert_eq!(group_name_key("Tool"), group_name_key("tool"));
        assert_eq!(group_name_key("ÄRGER"), group_name_key("ärger"));
    }

    #[test]
    fn reserved_names_are_rejected_case_insensitively() {
        let reserved = ["未分组", "Ungrouped", "全部网址"];
        assert!(validate_group_name_against_reserved("开发工具", &reserved).is_ok());
        assert!(validate_group_name_against_reserved("ungrouped", &reserved).is_err());
        assert!(validate_group_name_against_reserved(" 未分组 ", &reserved).is_err());
    }

    #[test]
    fn visuals_only_accept_whitelisted_keys() {
        assert_eq!(
            validate_group_visuals("globe", "blue").unwrap(),
            ("globe".to_string(), "blue".to_string())
        );
        assert!(validate_group_visuals("#ff0000", "blue").is_err());
        assert!(validate_group_visuals("globe", "#ff0000").is_err());
        assert!(validate_group_visuals("svg", "neutral").is_err());
    }

    #[test]
    fn ids_are_trimmed_deduped_and_empties_dropped() {
        let ids = vec![
            " a ".to_string(),
            "b".to_string(),
            "a".to_string(),
            "".to_string(),
        ];
        assert_eq!(normalize_ids(&ids), vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn order_requires_complete_unique_set() {
        let existing = vec!["a".to_string(), "b".to_string()];
        assert!(validate_group_order(&existing, &existing, FirstFixed::Any).is_ok());
        assert!(
            validate_group_order(&existing, &["a".into(), "a".into()], FirstFixed::Any).is_err()
        );
        assert!(validate_group_order(&existing, &["a".into()], FirstFixed::Any).is_err());
        assert!(
            validate_group_order(&existing, &["a".into(), "x".into()], FirstFixed::Any).is_err()
        );
        assert!(
            validate_group_order(
                &["shelf-default".into(), "b".into()],
                &["b".into(), "shelf-default".into()],
                FirstFixed::MustBe("shelf-default")
            )
            .is_err()
        );
    }
}
