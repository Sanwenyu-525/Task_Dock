//! 对象关联事项、资源、构建及测试的影响分析。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, params_from_iter, Connection};
use std::collections::HashSet;

use super::design_types::{GameContentImpact, GameContentImpactBuild, GameContentImpactTest};
use super::design_versions::design_version_by_id;
use super::implementation::map_implementation_row;
use super::link_types::GameContentLink;
use super::links::{query_links, ASSET_LINK_SELECT};
use super::object_queries::ensure_object_exists;
use super::policy::{IMPLEMENTATION_ROLE_PREFIX, MAX_IMPACT_ROWS};

fn query_impact_builds(
    conn: &Connection,
    project_id: &str,
    item_ids: &[String],
) -> AppResult<Vec<GameContentImpactBuild>> {
    if item_ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; item_ids.len()].join(",");
    let sql = format!(
        "SELECT id, target, status, built_at, item_id FROM game_builds
         WHERE project_id = ? AND item_id IN ({placeholders})
         ORDER BY built_at DESC, id DESC LIMIT ?"
    );
    let mut values: Vec<&dyn rusqlite::ToSql> = vec![&project_id];
    for id in item_ids {
        values.push(id);
    }
    let limit = MAX_IMPACT_ROWS;
    values.push(&limit);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), |row| {
        Ok(GameContentImpactBuild {
            id: row.get(0)?,
            target: row.get(1)?,
            status: row.get(2)?,
            built_at: row.get(3)?,
            item_id: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn query_impact_tests(
    conn: &Connection,
    project_id: &str,
    item_ids: &[String],
    build_ids: &[String],
) -> AppResult<Vec<GameContentImpactTest>> {
    let mut found: Vec<GameContentImpactTest> = Vec::new();
    let mut seen = HashSet::new();
    let mut collect = |sql: &str, ids: &[String]| -> AppResult<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut values: Vec<&dyn rusqlite::ToSql> = vec![&project_id];
        for id in ids {
            values.push(id);
        }
        let limit = MAX_IMPACT_ROWS;
        values.push(&limit);
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params_from_iter(values), |row| {
            Ok(GameContentImpactTest {
                id: row.get(0)?,
                title: row.get(1)?,
                result: row.get(2)?,
                tested_at: row.get(3)?,
                build_id: row.get(4)?,
                item_id: row.get(5)?,
                defect_count: row.get(6)?,
            })
        })?;
        for row in rows {
            let row = row?;
            if seen.insert(row.id.clone()) {
                found.push(row);
            }
        }
        Ok(())
    };
    collect(
        &format!(
            "SELECT id, title, result, tested_at, build_id, item_id, defect_count
             FROM game_tests WHERE project_id = ? AND item_id IN ({})
             ORDER BY tested_at DESC, id DESC LIMIT ?",
            vec!["?"; item_ids.len()].join(",")
        ),
        item_ids,
    )?;
    if !build_ids.is_empty() {
        collect(
            &format!(
                "SELECT id, title, result, tested_at, build_id, item_id, defect_count
                 FROM game_tests WHERE project_id = ? AND build_id IN ({})
                 ORDER BY tested_at DESC, id DESC LIMIT ?",
                vec!["?"; build_ids.len()].join(",")
            ),
            build_ids,
        )?;
    }
    found.sort_by(|a, b| b.tested_at.cmp(&a.tested_at).then_with(|| b.id.cmp(&a.id)));
    found.truncate(MAX_IMPACT_ROWS as usize);
    Ok(found)
}

pub fn game_content_impact_analysis_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    design_version_id: Option<String>,
) -> AppResult<GameContentImpact> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let version_id = design_version_id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(version_id) = version_id.as_deref() {
            let version = design_version_by_id(conn, version_id)?
                .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {version_id}")))?;
            if version.project_id != project_id || version.object_id != object_id {
                return Err(AppError::Validation("所选设计版本不属于当前对象".into()));
            }
        }

        let links = query_links(conn, &project_id, &object_id, MAX_IMPACT_ROWS, 0)?;
        let items: Vec<GameContentLink> = links
            .iter()
            .filter(|row| row.target_kind == "item")
            .cloned()
            .collect();
        let assets: Vec<GameContentLink> = links
            .into_iter()
            .filter(|row| row.target_kind == "asset")
            .collect();
        let observed_at = now_iso();
        let mut stmt = conn.prepare(&format!(
            "{ASSET_LINK_SELECT}
             WHERE l.project_id = ?1 AND l.object_id = ?2
               AND l.role LIKE '{IMPLEMENTATION_ROLE_PREFIX}%'
             ORDER BY l.created_at DESC, l.id LIMIT ?3"
        ))?;
        let implementations = stmt
            .query_map(params![project_id, object_id, MAX_IMPACT_ROWS], |row| {
                Ok(map_implementation_row(row, &observed_at))
            })?
            .map(|row| row?)
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let item_ids: Vec<String> = items.iter().map(|row| row.target_id.clone()).collect();
        let builds = query_impact_builds(conn, &project_id, &item_ids)?;
        let build_ids: Vec<String> = builds.iter().map(|row| row.id.clone()).collect();
        let tests = query_impact_tests(conn, &project_id, &item_ids, &build_ids)?;
        let design_version_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_design_versions
             WHERE project_id = ?1 AND object_id = ?2",
            params![project_id, object_id],
            |r| r.get(0),
        )?;

        Ok(GameContentImpact {
            object_id,
            design_version_id: version_id,
            item_count: items.len() as i64,
            asset_count: assets.len() as i64,
            implementation_count: implementations.len() as i64,
            build_count: builds.len() as i64,
            test_count: tests.len() as i64,
            design_version_count,
            items,
            assets,
            implementations,
            builds,
            tests,
        })
    })
}
