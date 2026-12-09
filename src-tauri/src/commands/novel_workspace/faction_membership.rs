//! 旧备份的势力归属按同项目唯一名称恢复。
use super::*;

// Unicode White_Space 固定集合：SQL 表达式与此集合由 faction_matching 测试核对。
const FACTION_NAME_WHITESPACE: &str = "\u{0009}\u{000a}\u{000b}\u{000c}\u{000d}\u{0020}\u{0085}\u{00a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}";

pub(super) const LEGACY_FACTION_LOOKUP_SQL: &str = "SELECT id FROM novel_worldview_entries
    WHERE project_id=?1 AND kind='faction'
      AND trim(name,char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288))=?2 LIMIT 2";

pub(super) fn normalize_faction_name(name: &str) -> &str {
    name.trim_matches(|character| FACTION_NAME_WHITESPACE.contains(character))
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
