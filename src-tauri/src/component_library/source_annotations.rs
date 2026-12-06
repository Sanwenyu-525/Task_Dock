//! 扫描更新事实字段，人工分类按来源内稳定键继承；不保留已删除源码的索引。

use super::*;

pub(super) fn user_categories(
    conn: &rusqlite::Connection,
    source_id: &str,
) -> AppResult<HashMap<String, String>> {
    let mut statement = conn.prepare(
        "SELECT stable_key, category FROM component_entries
         WHERE source_id = ?1 AND category_origin = 'user'",
    )?;
    let rows = statement.query_map([source_id], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
}
