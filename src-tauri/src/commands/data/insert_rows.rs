use super::*;

type Row = serde_json::Map<String, serde_json::Value>;

// 用户可把旧目标移到后创建的父目标下，备份行序不再保证父项在前。
// 只重排本表的借用行，不改变其他表的顺序或事务的外键约束。
fn parent_first_goals(rows: &[Row]) -> AppResult<Vec<&Row>> {
    fn field<'a>(row: &'a Row, name: &str) -> AppResult<&'a str> {
        row.get(name)
            .and_then(|value| value.as_str())
            .ok_or_else(|| AppError::Validation(format!("项目目标的 {name} 无效")))
    }

    let mut ready = Vec::with_capacity(rows.len());
    let mut children = std::collections::HashMap::<_, Vec<_>>::new();
    for row in rows {
        match row.get("parent_id") {
            None | Some(serde_json::Value::Null) => ready.push(row),
            Some(_) => children
                .entry((field(row, "project_id")?, field(row, "parent_id")?))
                .or_default()
                .push(row),
        }
    }
    let mut next = 0;
    while let Some(&parent) = ready.get(next) {
        let key = (field(parent, "project_id")?, field(parent, "id")?);
        if let Some(items) = children.remove(&key) {
            ready.extend(items);
        }
        next += 1;
    }
    if ready.len() != rows.len() {
        return Err(AppError::Validation(
            "项目目标的父目标缺失、跨项目或存在循环引用".into(),
        ));
    }
    Ok(ready)
}

pub(super) fn insert_extended_rows(
    conn: &rusqlite::Connection,
    table: &str,
    rows: &[Row],
) -> AppResult<()> {
    if table == "project_goals" {
        return insert_rows(conn, table, parent_first_goals(rows)?);
    }
    insert_rows(conn, table, rows)?;
    // 两个外键分别有效仍可能属于不同项目。来源允许已删除，存在时必须属于同一项目。
    let mismatch = match table {
        "project_goal_links" => {
            "SELECT EXISTS (
               SELECT 1 FROM project_goal_links l JOIN project_goals g ON g.id=l.goal_id
               LEFT JOIN game_requirements r ON l.target_kind='requirement' AND r.id=l.target_id
               LEFT JOIN workspace_items i ON l.target_kind='item' AND i.id=l.target_id
               WHERE g.project_id<>l.project_id OR r.project_id<>l.project_id OR i.project_id<>l.project_id
             )"
        }
        "project_plan_goal_links" => {
            "SELECT EXISTS (
               SELECT 1 FROM project_plan_goal_links l JOIN project_goals g ON g.id=l.goal_id
               LEFT JOIN planning_projects p ON p.id=l.plan_id
               WHERE g.project_id<>l.project_id OR p.workspace_project_id<>l.project_id
             )"
        }
        _ => return Ok(()),
    };
    if conn.query_row(mismatch, [], |row| row.get::<_, bool>(0))? {
        return Err(AppError::Validation("目标关联与所属项目不一致".into()));
    }
    Ok(())
}

fn insert_rows<'a>(
    conn: &rusqlite::Connection,
    table: &str,
    rows: impl IntoIterator<Item = &'a Row>,
) -> AppResult<()> {
    for row in rows {
        if table == "capability_context_task_bindings"
            && !crate::commands::backup::device_tables::binding_is_valid(conn, row)?
        {
            continue;
        }
        let mut cols = Vec::with_capacity(row.len());
        let mut values = Vec::with_capacity(row.len());
        for (key, value) in row {
            cols.push(key.as_str());
            values.push(json_to_sql_value(value)?);
        }
        // 旧包无归属列；新包的 null 是作者的解除操作，恢复时必须保留。
        if table == "novel_characters" && !row.contains_key("faction_entry_id") {
            if let (Some(project), Some(text)) = (
                row.get("project_id").and_then(|v| v.as_str()),
                row.get("faction").and_then(|v| v.as_str()),
            ) {
                if let Some(id) = crate::commands::novel_workspace::unique_legacy_faction_entry(
                    conn, project, text,
                )? {
                    cols.push("faction_entry_id");
                    values.push(rusqlite::types::Value::Text(id));
                }
            }
        }
        if cols.is_empty() {
            return Err(AppError::Validation(format!("{} 存在空行", table)));
        }
        let placeholders = (1..=cols.len())
            .map(|i| format!("?{}", i))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({})",
            table,
            cols.join(","),
            placeholders
        );
        // 复用预编译语句：逐行重新编译 SQL 是十万级行导入的主要开销。
        conn.prepare_cached(&sql)?
            .execute(rusqlite::params_from_iter(values))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn goals_must_reach_a_root_in_the_same_project() {
        let goal = |project: &str, id: &str, parent: Option<&str>| {
            serde_json::json!({"project_id": project, "id": id, "parent_id": parent})
                .as_object()
                .unwrap()
                .clone()
        };
        let a = goal("x", "a", Some("b"));
        assert!(parent_first_goals(std::slice::from_ref(&a)).is_err());
        assert!(parent_first_goals(&[a.clone(), goal("y", "b", None)]).is_err());
        assert!(parent_first_goals(&[a.clone(), goal("x", "b", Some("a"))]).is_err());
        let rows = [a, goal("x", "b", Some("c")), goal("x", "c", None)];
        let ordered = parent_first_goals(&rows).unwrap();
        assert_eq!(ordered, [&rows[2], &rows[1], &rows[0]]);
    }
}
