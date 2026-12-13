//! 浏览器分区：网址的逻辑分区实体与服务。
//!
//! 边界：
//! - 网址本身仍是 `navigation_targets.target_type = 'url'`，本模块不新建第二张网址表；
//! - 分区与暂存架 `shelf_groups` 完全独立，不共享数据，只共享中立校验规则
//!   （`crate::grouping`）；
//! - `browser_group_id IS NULL` 就是「未分组」虚拟区域，不为它创建伪造记录；
//! - 删除分区只把网址的 `browser_group_id` 置空，绝不删除网址；
//! - 所有写操作在单个 IMMEDIATE 事务内完成，避免检查与写入之间被并发删除绕过。

use rusqlite::OptionalExtension;
use serde::Serialize;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::grouping::{
    self, group_name_key, normalize_ids, validate_group_name, validate_group_name_against_reserved,
    validate_group_order, FirstFixed,
};

/// 单次批量归组上限：与暂存架一致，超过明确拒绝，不静默截断。
pub const MAX_ASSIGN: usize = 200;

/// 系统虚拟视图名称：创建同名真实分区会让左栏出现两个「未分组/全部网址」。
const RESERVED_NAMES: &[&str] = &["未分组", "Ungrouped", "全部网址", "收藏网址", "最近打开"];

/// v128：浏览器分区实体 + 网址归组 / 手动排序字段。
///
/// 纯追加：
/// - 旧网址迁移后 `browser_group_id = NULL`（未分组），`browser_sort_order = 0`；
/// - 不按域名自动改名称、不自动归类；
/// - `ON DELETE SET NULL` 保证删除分区时网址行保留。
pub const MIGRATION_128: (i64, &'static str) = (
    128,
    r#"
CREATE TABLE browser_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  icon_key TEXT NOT NULL DEFAULT 'globe',
  color_token TEXT NOT NULL DEFAULT 'neutral',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_browser_groups_order
  ON browser_groups(sort_order, created_at);
CREATE INDEX idx_browser_groups_name
  ON browser_groups(name COLLATE NOCASE);

ALTER TABLE navigation_targets
  ADD COLUMN browser_group_id TEXT
  REFERENCES browser_groups(id) ON DELETE SET NULL
  CHECK (target_type = 'url' OR browser_group_id IS NULL);
ALTER TABLE navigation_targets
  ADD COLUMN browser_sort_order INTEGER NOT NULL DEFAULT 0
  CHECK (target_type = 'url' OR browser_sort_order = 0);

CREATE INDEX idx_nav_targets_browser_group
  ON navigation_targets(browser_group_id, browser_sort_order, display_name);
"#,
);

#[derive(Debug, Clone, Serialize)]
pub struct BrowserGroup {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub icon_key: String,
    pub color_token: String,
    /// 该分区内未隐藏的网址数量（与浏览器页可见口径一致，不含隐藏项）。
    pub item_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowserAssignReport {
    /// 目标分区；None = 未分组。
    pub group_id: Option<String>,
    /// 实际改变归属的条数。
    pub moved: usize,
    /// 已属于目标分区、本次未改动的条数（幂等）。
    pub unchanged: usize,
}

fn name_exists(conn: &rusqlite::Connection, name: &str, exclude_id: Option<&str>) -> AppResult<bool> {
    let mut stmt = conn.prepare("SELECT id, name FROM browser_groups")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let key = group_name_key(name);
    for row in rows {
        let (id, existing) = row?;
        if exclude_id == Some(id.as_str()) {
            continue;
        }
        if group_name_key(&existing) == key {
            return Ok(true);
        }
    }
    Ok(false)
}

fn group_row(
    id: String,
    name: String,
    sort_order: i64,
    icon_key: String,
    color_token: String,
    item_count: i64,
) -> BrowserGroup {
    BrowserGroup {
        id,
        name,
        sort_order,
        icon_key,
        color_token,
        item_count,
    }
}

pub fn list(db: &Db) -> AppResult<Vec<BrowserGroup>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT g.id, g.name, g.sort_order, g.icon_key, g.color_token, \
                    (SELECT COUNT(*) FROM navigation_targets t \
                       WHERE t.browser_group_id = g.id AND t.target_type = 'url' AND t.hidden = 0) \
             FROM browser_groups g ORDER BY g.sort_order ASC, g.created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(group_row(
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)
    })
}

pub fn create(db: &Db, name: &str) -> AppResult<BrowserGroup> {
    let name = validate_group_name_against_reserved(name, RESERVED_NAMES)?;
    db.with_transaction(|conn| {
        if name_exists(conn, &name, None)? {
            return Err(AppError::Conflict(format!("分区已存在: {name}")));
        }
        let sort: i64 = conn.query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM browser_groups",
            [],
            |r| r.get(0),
        )?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO browser_groups (id, name, sort_order, icon_key, color_token, created_at, updated_at) \
             VALUES (?1, ?2, ?3, 'globe', 'neutral', ?4, ?4)",
            rusqlite::params![id, name, sort, now],
        )?;
        Ok(group_row(
            id,
            name,
            sort,
            "globe".into(),
            "neutral".into(),
            0,
        ))
    })
}

pub fn rename(db: &Db, id: &str, name: &str) -> AppResult<()> {
    let name = validate_group_name_against_reserved(name, RESERVED_NAMES)?;
    db.with_transaction(|conn| {
        let exists: bool = conn
            .query_row(
                "SELECT 1 FROM browser_groups WHERE id = ?1",
                rusqlite::params![id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if !exists {
            return Err(AppError::NotFound(format!("分区不存在: {id}")));
        }
        if name_exists(conn, &name, Some(id))? {
            return Err(AppError::Conflict(format!("分区已存在: {name}")));
        }
        conn.execute(
            "UPDATE browser_groups SET name = ?1, updated_at = ?2 WHERE id = ?3",
            rusqlite::params![name, now_iso(), id],
        )?;
        Ok(())
    })
}

pub fn update_appearance(db: &Db, id: &str, icon_key: &str, color_token: &str) -> AppResult<()> {
    let (icon, color) = grouping::validate_group_visuals(icon_key, color_token)?;
    let n = db.with_conn(|conn| {
        conn.execute(
            "UPDATE browser_groups SET icon_key = ?1, color_token = ?2, updated_at = ?3 \
             WHERE id = ?4",
            rusqlite::params![icon, color, now_iso(), id],
        )
        .map_err(AppError::from)
    })?;
    if n == 0 {
        return Err(AppError::NotFound(format!("分区不存在: {id}")));
    }
    Ok(())
}

/// 删除分区：分区内网址全部回到未分组（`browser_group_id = NULL`），网址不删除。
pub fn delete(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let exists: bool = conn
            .query_row(
                "SELECT 1 FROM browser_groups WHERE id = ?1",
                rusqlite::params![id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if !exists {
            return Err(AppError::NotFound(format!("分区不存在: {id}")));
        }
        conn.execute(
            "UPDATE navigation_targets SET browser_group_id = NULL, browser_sort_order = 0, updated_at = ?1 \
             WHERE browser_group_id = ?2",
            rusqlite::params![now_iso(), id],
        )?;
        conn.execute(
            "DELETE FROM browser_groups WHERE id = ?1",
            rusqlite::params![id],
        )?;
        Ok(())
    })
}

/// 完整重排：调用方必须提交当前全部分区 id（无重复、无遗漏、不含虚拟 id）。
pub fn reorder(db: &Db, ordered_ids: &[String]) -> AppResult<()> {
    db.with_transaction(|conn| {
        let existing: Vec<String> = {
            let mut stmt = conn.prepare("SELECT id FROM browser_groups")?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let ordered = normalize_ids(ordered_ids);
        validate_group_order(&existing, &ordered, FirstFixed::Any)?;
        for (index, id) in ordered.iter().enumerate() {
            conn.execute(
                "UPDATE browser_groups SET sort_order = ?1, updated_at = ?2 WHERE id = ?3",
                rusqlite::params![(index as i64) + 1, now_iso(), id],
            )?;
        }
        Ok(())
    })
}

/// 解析目标分区 id：`None` / 空串 / `none` = 未分组。
fn normalize_group_id(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|id| !id.is_empty() && *id != "none")
        .map(ToOwned::to_owned)
}

/// 批量归组：全量校验、事务内写入的严格策略。
///
/// 与暂存架的「部分拒绝」不同：浏览器网址没有文件夹等不可归组类型，任何一个
/// 成员不存在、不是 url、或目标分区不存在，整批回滚并返回明确错误类别；已属于
/// 目标分区的成员计为 `unchanged`（幂等）；实际移动时清除原分区内的排序位次。
pub fn assign_urls(
    db: &Db,
    target_ids: &[String],
    group_id: Option<&str>,
) -> AppResult<BrowserAssignReport> {
    let target = normalize_group_id(group_id);
    let unique = normalize_ids(target_ids);
    if unique.is_empty() {
        return Err(AppError::Validation("批量归组至少需要 1 条网址".into()));
    }
    if unique.len() > MAX_ASSIGN {
        return Err(AppError::Validation(format!(
            "批量归组最多 {MAX_ASSIGN} 条，请分批操作"
        )));
    }
    db.with_transaction(|conn| {
        if let Some(id) = &target {
            let exists: bool = conn
                .query_row(
                    "SELECT 1 FROM browser_groups WHERE id = ?1",
                    rusqlite::params![id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if !exists {
                return Err(AppError::NotFound(format!("分区不存在: {id}")));
            }
        }
        let mut moved = 0usize;
        let mut unchanged = 0usize;
        let now = now_iso();
        for id in &unique {
            let row: Option<(String, Option<String>)> = conn
                .query_row(
                    "SELECT target_type, browser_group_id FROM navigation_targets WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((target_type, current)) = row else {
                return Err(AppError::NotFound(format!("网址不存在: {id}")));
            };
            if target_type != "url" {
                return Err(AppError::Validation(format!(
                    "只有网址目标可以归入浏览器分区: {id}"
                )));
            }
            if current.as_deref() == target.as_deref() {
                unchanged += 1;
                continue;
            }
            conn.execute(
                "UPDATE navigation_targets SET browser_group_id = ?1, browser_sort_order = 0, updated_at = ?2 WHERE id = ?3",
                rusqlite::params![target, now, id],
            )?;
            moved += 1;
        }
        Ok(BrowserAssignReport {
            group_id: target,
            moved,
            unchanged,
        })
    })
}

/// 分区内网址排序（`None` = 未分组）。只更新 `browser_sort_order`，不改变归属。
pub fn reorder_urls(db: &Db, group_id: Option<&str>, ordered_ids: &[String]) -> AppResult<()> {
    let target = normalize_group_id(group_id);
    let ordered = normalize_ids(ordered_ids);
    if ordered.is_empty() {
        return Err(AppError::Validation("排序列表不能为空".into()));
    }
    db.with_transaction(|conn| {
        for (index, id) in ordered.iter().enumerate() {
            let row: Option<(String, Option<String>)> = conn
                .query_row(
                    "SELECT target_type, browser_group_id FROM navigation_targets WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((target_type, current)) = row else {
                return Err(AppError::NotFound(format!("网址不存在: {id}")));
            };
            if target_type != "url" {
                return Err(AppError::Validation(
                    "排序列表包含非网址目标".into(),
                ));
            }
            if current != target {
                return Err(AppError::Conflict(
                    "网址归属已变化，请重新加载后再排序".into(),
                ));
            }
            conn.execute(
                "UPDATE navigation_targets SET browser_sort_order = ?1, updated_at = ?2 \
                 WHERE id = ?3",
                rusqlite::params![(index as i64) + 1, now_iso(), id],
            )?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db_with_urls() -> Db {
        let db = Db::open_in_memory().unwrap();
        let now = now_iso();
        db.with_conn(|conn| {
            for (id, name, url, kind) in [
                ("u1", "GitHub 仓库", "https://github.com/owner/task-dock", "url"),
                ("u2", "GitHub 首页", "https://github.com/", "url"),
                ("u3", "本机应用", "", "application"),
            ] {
                conn.execute(
                    "INSERT INTO navigation_targets \
                       (id, display_name, target_type, app_key, url, created_at, updated_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                    rusqlite::params![id, name, kind, url, url, now],
                )?;
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
        db
    }

    #[test]
    fn create_list_rename_reorder_and_delete_move_urls_to_ungrouped() {
        let db = db_with_urls();
        let g1 = create(&db, " 开发工具 ").unwrap();
        assert_eq!(g1.name, "开发工具");
        assert_eq!(g1.sort_order, 1);
        let g2 = create(&db, "AI 工具").unwrap();
        assert_eq!(g2.sort_order, 2);
        assert!(create(&db, "开发工具").is_err());
        assert!(create(&db, "ungrouped").is_err());

        assign_urls(&db, &["u1".into(), "u2".into()], Some(&g1.id)).unwrap();
        let listed = list(&db).unwrap();
        assert_eq!(listed[0].item_count, 2);

        rename(&db, &g1.id, "编程").unwrap();
        assert_eq!(list(&db).unwrap()[0].name, "编程");
        assert!(rename(&db, &g1.id, "AI 工具").is_err());

        reorder(&db, &[g2.id.clone(), g1.id.clone()]).unwrap();
        let listed = list(&db).unwrap();
        assert_eq!(listed[0].id, g2.id);
        assert_eq!(listed[0].sort_order, 1);

        reorder_urls(&db, Some(&g1.id), &["u2".into(), "u1".into()]).unwrap();
        delete(&db, &g1.id).unwrap();
        let remaining: (Option<String>, i64, i64) = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT browser_group_id, COUNT(*), MAX(browser_sort_order) FROM navigation_targets \
                     WHERE target_type = 'url' GROUP BY browser_group_id",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?)
            })
            .unwrap();
        assert_eq!(remaining.0, None);
        assert_eq!(remaining.1, 2);
        assert_eq!(remaining.2, 0);
    }

    #[test]
    fn migration_keeps_existing_url_and_enforces_url_only_columns() {
        use crate::db::{apply_migrations, MIGRATIONS};
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        let v127 = MIGRATIONS.partition_point(|(version, _)| *version < MIGRATION_128.0);
        apply_migrations(&conn, 0, &MIGRATIONS[..v127]).unwrap();
        conn.execute_batch(
            "INSERT INTO navigation_targets (id, display_name, target_type, app_key, created_at, updated_at)
                VALUES ('app', '浏览器', 'application', 'test', 'before', 'before');
             INSERT INTO navigation_targets
                (id, display_name, target_type, app_key, url, category, favorite, last_used_at,
                 use_count, created_at, updated_at, browser_target_id)
                VALUES ('old', '自定义网址', 'url', 'test', 'https://example.org/a%20b?q=1#tip',
                        '旧分类', 1, 'yesterday', 2, 'before', 'before', 'app');",
        ).unwrap();
        apply_migrations(&conn, 127, &[MIGRATION_128]).unwrap();
        let preserved: i64 = conn.query_row(
            "SELECT COUNT(*) FROM navigation_targets
             WHERE id = 'old' AND display_name = '自定义网址' AND url = 'https://example.org/a%20b?q=1#tip'
               AND category = '旧分类' AND favorite = 1 AND last_used_at = 'yesterday' AND use_count = 2
               AND created_at = 'before' AND updated_at = 'before' AND browser_target_id = 'app'
               AND browser_group_id IS NULL AND browser_sort_order = 0",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(preserved, 1);
        conn.execute_batch("INSERT INTO browser_groups (id, name, created_at, updated_at) VALUES ('g', '分区', 'n', 'n')").unwrap();
        assert!(conn.execute("UPDATE navigation_targets SET browser_group_id = 'g' WHERE id = 'app'", []).is_err());
        assert!(conn.execute("UPDATE navigation_targets SET browser_sort_order = 1 WHERE id = 'app'", []).is_err());
        assert_eq!(conn.execute("UPDATE navigation_targets SET browser_group_id = 'g', browser_sort_order = 1 WHERE id = 'old'", []).unwrap(), 1);
        assert!(conn.execute("UPDATE navigation_targets SET target_type = 'application' WHERE id = 'old'", []).is_err());
    }

    #[test]
    fn assign_is_strict_and_idempotent() {
        let db = db_with_urls();
        let g = create(&db, "开发工具").unwrap();
        let report = assign_urls(&db, &["u1".into(), "u1".into()], Some(&g.id)).unwrap();
        assert_eq!(report.moved, 1);
        assert_eq!(report.unchanged, 0);
        let again = assign_urls(&db, &["u1".into()], Some(&g.id)).unwrap();
        assert_eq!(again.moved, 0);
        assert_eq!(again.unchanged, 1);
        // application 类型拒绝，且不部分写入
        assert!(assign_urls(&db, &["u2".into(), "u3".into()], Some(&g.id)).is_err());
        let group_of_u2: Option<String> = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT browser_group_id FROM navigation_targets WHERE id = 'u2'",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(group_of_u2, None);
        assert!(assign_urls(&db, &["missing".into()], Some(&g.id)).is_err());
    }

    #[test]
    fn moving_urls_clears_source_order_and_same_group_assignment_keeps_it() {
        let db = db_with_urls();
        let source = create(&db, "开发工具").unwrap();
        let destination = create(&db, "学习资料").unwrap();
        let ids = ["u1".to_string()];
        assign_urls(&db, &ids, Some(&source.id)).unwrap();
        reorder_urls(&db, Some(&source.id), &ids).unwrap();

        let read_placement = || -> (Option<String>, i64) {
            db.with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT browser_group_id, browser_sort_order FROM navigation_targets WHERE id = 'u1'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?)
            })
            .unwrap()
        };

        let unchanged = assign_urls(&db, &ids, Some(&source.id)).unwrap();
        assert_eq!(unchanged.unchanged, 1);
        assert_eq!(read_placement(), (Some(source.id), 1));

        assign_urls(&db, &ids, Some(&destination.id)).unwrap();
        assert_eq!(read_placement(), (Some(destination.id.clone()), 0));

        reorder_urls(&db, Some(&destination.id), &ids).unwrap();
        assign_urls(&db, &ids, None).unwrap();
        assert_eq!(read_placement(), (None, 0));
    }

    #[test]
    fn reorder_urls_rejects_cross_group_moves() {
        let db = db_with_urls();
        let g = create(&db, "开发工具").unwrap();
        assign_urls(&db, &["u1".into()], Some(&g.id)).unwrap();
        assert!(reorder_urls(&db, Some(&g.id), &["u2".into()]).is_err());
        reorder_urls(&db, Some(&g.id), &["u1".into()]).unwrap();
        let order: i64 = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT browser_sort_order FROM navigation_targets WHERE id = 'u1'",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(order, 1);
    }
}
