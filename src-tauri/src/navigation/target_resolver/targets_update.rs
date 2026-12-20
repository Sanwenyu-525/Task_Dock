//! 目标更新、删除与使用次数（自 target_resolver.rs 725–917 行拆分）。

use super::*;

/// 目标元信息补丁（名称/图标/收藏/隐藏/标题提示）。
#[derive(Debug, Clone, Deserialize, Default)]
pub struct TargetPatch {
    pub display_name: Option<String>,
    pub icon: Option<String>,
    pub favorite: Option<bool>,
    pub hidden: Option<bool>,
    pub window_title_hint: Option<String>,
    pub category: Option<String>,
    /// 显式修改启动参数（唯一的覆盖入口；空字符串表示清空）
    pub launch_args: Option<String>,
    /// 显式修改工作目录（空字符串表示清空）
    pub working_dir: Option<String>,
    /// 仅 url 目标：指定浏览器（application 目标 id；空字符串 = 清除覆盖）。
    /// 不传 = 不修改；传值会在同一写连接内校验目标存在且 exe 可用。
    pub browser_target_id: Option<String>,
}

pub fn update_target(db: &Db, id: &str, patch: &TargetPatch) -> AppResult<()> {
    let now = now_iso();
    if let Some(n) = &patch.display_name {
        if n.trim().is_empty() || n.trim().chars().count() > 120 {
            return Err(AppError::Validation("名称为空或超过 120 字符".into()));
        }
    }
    if let Some(h) = &patch.window_title_hint {
        if h.trim().chars().count() > 64 {
            return Err(AppError::Validation("窗口标题提示超过 64 字符".into()));
        }
    }
    if let Some(a) = &patch.launch_args {
        validate_launch_args(a)?;
    }
    if let Some(d) = &patch.working_dir {
        if !d.trim().is_empty() && !std::path::Path::new(d).is_dir() {
            return Err(AppError::Validation(format!("工作目录不存在: {}", d)));
        }
    }
    db.with_conn(|conn| {
        if let Some(browser) = &patch.browser_target_id {
            let current_type: String = conn
                .query_row(
                    "SELECT target_type FROM navigation_targets WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound(format!("目标不存在: {}", id)))?;
            validate_browser_target_conn(conn, &current_type, Some(browser))?;
        }
        let browser_set = patch.browser_target_id.is_some();
        let browser_value = patch
            .browser_target_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let n = conn.execute(
            "UPDATE navigation_targets SET
               display_name = COALESCE(?1, display_name),
               icon = COALESCE(?2, icon),
               favorite = COALESCE(?3, favorite),
               hidden = COALESCE(?4, hidden),
               window_title_hint = COALESCE(?5, window_title_hint),
               category = COALESCE(?6, category),
               launch_args = COALESCE(?9, launch_args),
               working_dir = COALESCE(?10, working_dir),
               browser_target_id = CASE WHEN ?11 THEN ?12 ELSE browser_target_id END,
               updated_at = ?7
             WHERE id = ?8",
            rusqlite::params![
                patch
                    .display_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                patch.icon.as_deref().map(str::trim),
                patch.favorite.map(|b| b as i64),
                patch.hidden.map(|b| b as i64),
                patch.window_title_hint.as_deref().map(str::trim),
                patch.category.as_deref().map(str::trim),
                now,
                id,
                patch.launch_args.as_deref().map(str::trim),
                patch.working_dir.as_deref().map(str::trim),
                browser_set,
                browser_value,
            ],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("目标不存在: {}", id)));
        }
        Ok(())
    })
}

/// 修改网址身份：只允许 url 目标。
///
/// 语义：
/// - 保留原 `id`、分区、收藏、隐藏、历史使用记录与任务关联，不删除后重建；
/// - `url` 与 `app_key` 同步更新（网址的稳定身份就是 URL 原文）；
/// - 新 URL 与已有网址重复时返回 `Conflict`，不静默合并两条记录；
/// - 不做任何域名归一或名称重写（用户名称保持不变）。
pub fn update_url(db: &Db, id: &str, raw_url: &str) -> AppResult<NavTargetRow> {
    validate_url(raw_url)?;
    let url = raw_url.trim().to_string();
    db.with_transaction(|conn| {
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT target_type, url FROM navigation_targets WHERE id = ?1",
                rusqlite::params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((target_type, current_url)) = row else {
            return Err(AppError::NotFound(format!("目标不存在: {id}")));
        };
        if target_type != "url" {
            return Err(AppError::Validation("只有网址目标可以修改网址".into()));
        }
        if url == current_url.trim() {
            return get_target_conn(conn, id)?
                .ok_or_else(|| AppError::NotFound(format!("目标不存在: {id}")));
        }
        let duplicate: Option<String> = conn
            .query_row(
                "SELECT id FROM navigation_targets \
                 WHERE target_type = 'url' AND app_key = ?1 AND id <> ?2",
                rusqlite::params![url, id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(other) = duplicate {
            return Err(AppError::Conflict(format!(
                "该网址已存在（目标 {other}），请直接使用现有条目"
            )));
        }
        conn.execute(
            "UPDATE navigation_targets SET url = ?1, app_key = ?1, updated_at = ?2 WHERE id = ?3",
            rusqlite::params![url, now_iso(), id],
        )?;
        get_target_conn(conn, id)?.ok_or_else(|| AppError::NotFound(format!("目标不存在: {id}")))
    })
}

pub fn delete_target(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let conn = &tx;
        // 目标删除会级联清掉 task_navigation_targets（FK ON DELETE CASCADE），
        // 但它自动补写的旧表影子记录（origin='auto'）没有外键，需在此同步清理，
        // 否则任务卡的 Agent 计数残留指向已删除目标的死链接。
        // 用户手工关联（origin='user'）保留为历史记录。
        let ident: Option<(String, String)> = conn
            .query_row(
                "SELECT agent_source_id, agent_session_id FROM navigation_targets
                 WHERE id = ?1 AND target_type = 'agent_session'
                   AND agent_source_id <> '' AND agent_session_id <> ''",
                rusqlite::params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((source, session)) = ident {
            conn.execute(
                "DELETE FROM task_agent_links
                 WHERE source_id = ?1 AND session_external_id = ?2
                   AND run_external_id IS NULL AND origin = 'auto'
                   AND task_id IN (SELECT task_id FROM task_navigation_targets WHERE target_id = ?3)",
                rusqlite::params![source, session, id],
            )?;
        }
        conn.execute(
            "DELETE FROM navigation_targets WHERE id = ?1",
            rusqlite::params![id],
        )?;
        tx.commit()?;
        Ok(())
    })
}

/// 记录一次使用（跳转成功后由 router 调用）。
pub fn bump_use(db: &Db, id: &str) -> AppResult<()> {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE navigation_targets SET use_count = use_count + 1, last_used_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )?;
        Ok(())
    })
}

// ── 任务关联 ────────────────────────────────────────────────

