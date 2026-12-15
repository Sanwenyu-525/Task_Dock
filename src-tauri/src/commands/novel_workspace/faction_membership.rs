//! 人物势力绑定：稳定 ID 与作者原文分别保存，旧调用仅在明确改写文字时尝试唯一匹配。
use super::*;
use serde::{Deserialize, Deserializer};

// Unicode White_Space 固定集合：SQL 表达式与此集合由 faction_matching 测试核对。
const FACTION_NAME_WHITESPACE: &str = "\u{0009}\u{000a}\u{000b}\u{000c}\u{000d}\u{0020}\u{0085}\u{00a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}";

pub(super) const LEGACY_FACTION_LOOKUP_SQL: &str = "SELECT id FROM novel_worldview_entries
    WHERE project_id=?1 AND kind='faction'
      AND trim(name,char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288))=?2 LIMIT 2";

pub(super) fn normalize_faction_name(name: &str) -> &str {
    name.trim_matches(|character| FACTION_NAME_WHITESPACE.contains(character))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FactionBinding {
    pub entry_id: Option<String>,
}

impl<'de> Deserialize<'de> for FactionBinding {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct RequiredBinding {
            entry_id: serde_json::Value,
        }
        let raw = RequiredBinding::deserialize(deserializer)?;
        let entry_id = match raw.entry_id {
            serde_json::Value::Null => None,
            serde_json::Value::String(id) => Some(id),
            _ => return Err(serde::de::Error::custom("entryId 必须是字符串或 null")),
        };
        Ok(Self { entry_id })
    }
}

pub(super) fn resolve_faction_membership(
    conn: &Connection,
    project: &str,
    previous: Option<&NovelCharacter>,
    faction: &str,
    binding: Option<FactionBinding>,
) -> AppResult<Option<String>> {
    if let Some(binding) = binding {
        let Some(id) = binding.entry_id else {
            return Ok(None);
        };
        let id = id.trim();
        if id.is_empty() {
            return Err(AppError::Validation("所属势力 ID 不能为空".into()));
        }
        let valid: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_worldview_entries WHERE id=?1 AND project_id=?2 AND kind='faction')",
            params![id, project],
            |row| row.get(0),
        )?;
        if !valid {
            return Err(AppError::Validation(
                "所属势力不存在、不是势力或不属于当前项目".into(),
            ));
        }
        return Ok(Some(id.into()));
    }
    // 旧表单保存未改原文时保持原绑定，包括作者明确解除后的空绑定。
    if let Some(previous) = previous.filter(|row| {
        normalize_faction_name(&character_text::normalize_newlines(&row.faction)) == faction
    }) {
        return Ok(previous.faction_entry_id.clone());
    }
    unique_legacy_faction_entry(conn, project, faction)
}

pub(crate) fn unique_legacy_faction_entry(
    conn: &Connection,
    project: &str,
    faction: &str,
) -> AppResult<Option<String>> {
    let faction = normalize_faction_name(faction);
    if faction.is_empty() {
        return Ok(None);
    }
    let mut stmt = conn.prepare(LEGACY_FACTION_LOOKUP_SQL)?;
    let ids = stmt
        .query_map(params![project, faction], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(if ids.len() == 1 {
        ids.into_iter().next()
    } else {
        None
    })
}

/// 删除势力会解除人物的稳定归属；原阵营文字与其他档案字段保持不变。
pub(super) fn detach_faction_members(
    conn: &Connection,
    project: &str,
    entry: &str,
    actor: &Principal,
) -> AppResult<()> {
    let mut stmt = conn.prepare(
        "SELECT id,updated_at FROM novel_characters WHERE project_id=?1 AND faction_entry_id=?2",
    )?;
    let members = stmt
        .query_map(params![project, entry], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let now = now_iso();
    for (id, before) in members {
        let revision = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.character",
            &id,
            &before,
        )?
        .revision;
        conn.execute(
            "UPDATE novel_characters SET faction_entry_id=NULL,updated_at=?3 WHERE project_id=?1 AND id=?2",
            params![project, id, now],
        )?;
        crate::agent_access::domains::revision::bump_revision_from(
            conn,
            "novel.character",
            &id,
            Some(revision),
            actor,
            &before,
            &now,
            "",
        )?;
    }
    Ok(())
}
