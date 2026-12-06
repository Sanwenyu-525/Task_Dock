//! 为已解绑来源显式选择本机目录；身份、归属与已发布索引保持不变。

use super::*;

/// 项目作用域校验：project source 必须携带与记录一致的项目 ID；
/// 仅传 projectId 不能越权读取其他项目的私有源。
pub(super) fn assert_source_scope(
    source: &ComponentSource,
    project_id: Option<&str>,
) -> AppResult<()> {
    if source.scope == "project" {
        let required = source.project_id.as_deref().unwrap_or("");
        if required.is_empty() {
            return Err(AppError::Validation("项目级组件源缺少 projectId".into()));
        }
        if project_id != Some(required) {
            return Err(AppError::Validation(
                "projectId 与组件源作用域不一致，拒绝访问".into(),
            ));
        }
    }
    Ok(())
}

pub(super) fn rebind_source_impl(
    db: &Db,
    source_id: &str,
    root_path: &str,
    scope: &str,
    project_id: Option<&str>,
) -> AppResult<ComponentSource> {
    let source = load_source(db, source_id)?;
    assert_source_scope(&source, project_id)?;
    if source.source_kind != "local_project"
        || source.root_path.is_some()
        || source.scope != scope
        || (scope == "global" && source.project_id.is_some())
        || !matches!(scope, "global" | "project")
    {
        return Err(AppError::Validation(
            "只能为作用域与归属一致的已解绑本地组件源重新绑定目录".into(),
        ));
    }
    let canonical = PathBuf::from(root_path)
        .canonicalize()
        .map_err(|_| AppError::Validation("目录不存在或不可访问".into()))?;
    if !canonical.is_dir() {
        return Err(AppError::Validation("所选路径不是目录".into()));
    }
    let probe = detect_framework_probe(&canonical);
    if !probe.supported {
        return Err(AppError::Validation(format!(
            "不支持接入该组件源：{}",
            probe.reason
        )));
    }
    let normalized = canonical.to_string_lossy().to_string();
    db.with_transaction(|conn| {
        let occupied: Option<String> = conn
            .query_row(
                "SELECT id FROM component_sources
                 WHERE root_path = ?1 COLLATE NOCASE AND scope = ?2 AND project_id IS ?3",
                rusqlite::params![normalized, source.scope, source.project_id],
                |row| row.get(0),
            )
            .optional()?;
        if occupied.is_some() {
            return Err(AppError::Conflict(
                "该目录已绑定到同一作用域的其他组件源，请选择正确的来源或目录".into(),
            ));
        }
        let changed = conn.execute(
            "UPDATE component_sources
             SET root_path = ?1, framework = ?2, scan_status = 'idle', last_error = NULL, updated_at = ?3
             WHERE id = ?4 AND root_path IS NULL AND source_kind = 'local_project'
               AND scope = ?5 AND project_id IS ?6",
            rusqlite::params![
                normalized,
                probe.framework,
                now(),
                source_id,
                source.scope,
                source.project_id,
            ],
        )?;
        if changed != 1 {
            return Err(AppError::Conflict(
                "组件源绑定或归属已变化，请刷新后重试".into(),
            ));
        }
        Ok(())
    })?;
    load_source(db, source_id)
}

#[cfg(test)]
#[path = "rebind_tests.rs"]
mod tests;
