//! 目标类型、行映射与输入校验（自 target_resolver.rs 23–329 行拆分）。

use super::*;

#[derive(Debug, Clone, Serialize)]
pub struct NavTargetRow {
    pub id: String,
    pub display_name: String,
    pub target_type: String,
    pub app_key: String,
    pub exe_path: String,
    pub launch_args: String,
    pub working_dir: String,
    pub app_user_model_id: String,
    pub url: String,
    pub path: String,
    pub agent_source_id: String,
    pub agent_session_id: String,
    pub window_title_hint: String,
    pub icon: String,
    pub category: String,
    pub favorite: bool,
    pub hidden: bool,
    pub last_used_at: Option<String>,
    pub use_count: i64,
    pub created_at: String,
    pub updated_at: String,
    /// "app" = 普通应用快捷方式（按程序身份去重）；"window" = 指定窗口快捷方式
    /// （同程序可多条，按稳定窗口身份去重）。历史行为默认为 "app"。
    pub shortcut_kind: String,
    /// 指定窗口快捷方式的稳定身份（类名+标题+exe，不含 HWND）；普通应用为 null。
    pub bound_window_identity: Option<WindowMemory>,
    /// 仅 url 目标：指定浏览器（application 目标 id）；None = 跟随全局默认。
    pub browser_target_id: Option<String>,
    /// 仅 url 目标：所属浏览器分区；None = 未分组（虚拟区域，不建真实分区行）。
    pub browser_group_id: Option<String>,
    /// 仅 url 目标：分区内手动排序位次；0 = 未手动排序（按名称兜底）。
    pub browser_sort_order: i64,
}

/// 保存/更新目标的输入（target_type 决定校验哪些字段）。
#[derive(Debug, Clone, Deserialize, Default)]
pub struct TargetInput {
    pub target_type: String,
    pub display_name: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub launch_args: String,
    #[serde(default)]
    pub working_dir: String,
    #[serde(default)]
    pub app_user_model_id: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub agent_source_id: String,
    #[serde(default)]
    pub agent_session_id: String,
    #[serde(default)]
    pub window_title_hint: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub category: String,
    /// 允许显示名覆盖（编辑模式）；false = 沿用已存名称
    #[serde(default)]
    pub overwrite_name: bool,
    /// 允许覆盖已有目标的自定义配置（启动参数/工作目录/标题提示/图标/分类）。
    /// 默认 false：重复扫描或再次关联同一软件时只复用现有目标，不静默覆盖用户配置；
    /// 真正修改配置必须走 `update_target` 的显式补丁。
    #[serde(default)]
    pub overwrite_config: bool,
    /// 仅 url 目标：指定浏览器（application 目标 id）。None = 不修改现有覆盖；
    /// 空字符串 = 清除覆盖（跟随全局默认）。
    #[serde(default)]
    pub browser_target_id: Option<String>,
}

/// 任务 ↔ 目标关联（带目标明细与实时运行状态）。
#[derive(Debug, Clone, Serialize)]
pub struct TaskNavLinkRow {
    pub id: String,
    pub task_id: String,
    pub target_id: String,
    pub display_order: i64,
    pub is_default: bool,
    pub launch_behavior: String,
    pub created_at: String,
    pub window_identity: Option<WindowMemory>,
    pub window_fallback: String,
    pub target: NavTargetRow,
    /// not_running | process_only | has_window | unavailable（配置失效）
    pub running_state: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NavLogRow {
    pub id: String,
    pub target_id: String,
    pub target_name: String,
    pub requested_action: String,
    pub actual_action: Option<String>,
    pub success: bool,
    pub fallback_used: bool,
    pub reason: String,
    pub verification_level: String,
    pub created_at: String,
}

pub(super) const TARGET_COLS: &str = "id, display_name, target_type, app_key, exe_path, launch_args, working_dir, app_user_model_id, url, path, agent_source_id, agent_session_id, window_title_hint, icon, category, favorite, hidden, last_used_at, use_count, created_at, updated_at, shortcut_kind, bound_window_identity, browser_target_id, browser_group_id, browser_sort_order";

pub(super) fn row_to_target(r: &rusqlite::Row<'_>) -> rusqlite::Result<NavTargetRow> {
    Ok(NavTargetRow {
        id: r.get(0)?,
        display_name: r.get(1)?,
        target_type: r.get(2)?,
        app_key: r.get(3)?,
        exe_path: r.get(4)?,
        launch_args: r.get(5)?,
        working_dir: r.get(6)?,
        app_user_model_id: r.get(7)?,
        url: r.get(8)?,
        path: r.get(9)?,
        agent_source_id: r.get(10)?,
        agent_session_id: r.get(11)?,
        window_title_hint: r.get(12)?,
        icon: r.get(13)?,
        category: r.get(14)?,
        favorite: r.get::<_, i64>(15)? != 0,
        hidden: r.get::<_, i64>(16)? != 0,
        last_used_at: r.get(17)?,
        use_count: r.get(18)?,
        created_at: r.get(19)?,
        updated_at: r.get(20)?,
        shortcut_kind: r.get(21)?,
        bound_window_identity: {
            let raw: String = r.get(22)?;
            if raw.trim().is_empty() {
                None
            } else {
                serde_json::from_str(&raw).ok()
            }
        },
        browser_target_id: r
            .get::<_, Option<String>>(23)?
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty()),
        browser_group_id: r
            .get::<_, Option<String>>(24)?
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty()),
        browser_sort_order: r.get::<_, i64>(25)?,
    })
}

/// 校验单网址覆盖浏览器：仅 url 目标可设置；目标必须是已登记 application 且
/// exe 仍通过安全校验（路径绝对、存在、非解释器）。空值表示清除覆盖。
fn validate_browser_target(
    db: &Db,
    target_type: &str,
    browser_target_id: Option<&str>,
) -> AppResult<()> {
    db.with_conn(|conn| validate_browser_target_conn(conn, target_type, browser_target_id))
}

/// 连接级版本：供已持有写连接的 `update_target` 复用，避免同库二次加锁。
pub(super) fn validate_browser_target_conn(
    conn: &rusqlite::Connection,
    target_type: &str,
    browser_target_id: Option<&str>,
) -> AppResult<()> {
    let id = match browser_target_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => id,
        None => return Ok(()),
    };
    if target_type != "url" {
        return Err(AppError::Validation("只有网址目标可以指定浏览器".into()));
    }
    let row = conn
        .query_row(
            "SELECT target_type, exe_path FROM navigation_targets WHERE id = ?1",
            rusqlite::params![id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(AppError::from)?;
    let Some((kind, exe)) = row else {
        return Err(AppError::Validation(
            "指定的浏览器已不存在，请重新选择".into(),
        ));
    };
    if kind != "application" {
        return Err(AppError::Validation(
            "指定的目标不是应用，不能作为浏览器".into(),
        ));
    }
    validate_exe_path(&exe)
        .map_err(|_| AppError::Validation("指定的浏览器不可用（程序路径失效）".into()))?;
    Ok(())
}

/// 按类型完整校验并计算稳定 app_key。
///
/// `agent_session` 需要查库：会话必须在本地 `agent_sessions` 里真实存在，
/// 否则保存下来就是一个"点了必然失败"的坏目标（前端无从分辨）。
pub(super) fn validate_input(db: &Db, input: &TargetInput) -> AppResult<(String, String)> {
    let mut name = input.display_name.trim().to_string();
    if !input.window_title_hint.trim().is_empty()
        && input.window_title_hint.trim().chars().count() > 64
    {
        return Err(AppError::Validation("窗口标题提示超过 64 字符".into()));
    }
    validate_launch_args(&input.launch_args)?;
    if !input.working_dir.trim().is_empty() && !std::path::Path::new(&input.working_dir).is_dir() {
        return Err(AppError::Validation(format!(
            "工作目录不存在: {}",
            input.working_dir
        )));
    }
    let key = match input.target_type.as_str() {
        "application" => {
            if !input.app_user_model_id.trim().is_empty() {
                validate_aumid(&input.app_user_model_id)?;
                input.app_user_model_id.trim().to_string()
            } else {
                let p = validate_exe_path(&input.exe_path)?;
                p.to_string_lossy().to_ascii_lowercase()
            }
        }
        "url" => {
            validate_url(&input.url)?;
            input.url.trim().to_string()
        }
        "file" => {
            let p = validate_local_path(&input.path)?;
            if !p.is_file() {
                return Err(AppError::Validation(format!("不是文件: {}", input.path)));
            }
            p.to_string_lossy().to_ascii_lowercase()
        }
        "directory" => {
            let p = validate_local_path(&input.path)?;
            if !p.is_dir() {
                return Err(AppError::Validation(format!("不是目录: {}", input.path)));
            }
            p.to_string_lossy().to_ascii_lowercase()
        }
        "agent_session" => {
            let source = input.agent_source_id.trim();
            let session = input.agent_session_id.trim();
            if source.is_empty() || session.is_empty() {
                return Err(AppError::Validation(
                    "Agent 会话目标必须同时提供来源与会话 ID".into(),
                ));
            }
            // 会话 ID 白名单校验（防参数注入，与 router 执行期校验一致）
            crate::agents::validate_session_id(session)?;
            let (source_ok, title) = db.with_conn(|conn| {
                let source_ok: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM agent_sources WHERE id = ?1",
                    rusqlite::params![source],
                    |r| r.get(0),
                )?;
                let title: Option<String> = conn
                    .query_row(
                        "SELECT title FROM agent_sessions WHERE source_id = ?1 AND external_id = ?2",
                        rusqlite::params![source, session],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok::<_, AppError>((source_ok, title))
            })?;
            if source_ok == 0 {
                return Err(AppError::Validation(format!("未注册的来源: {}", source)));
            }
            let title = title.ok_or_else(|| {
                AppError::Validation(format!(
                    "本地不存在该 Agent 会话: {}:{}（不能保存指向未知会话的目标）",
                    source, session
                ))
            })?;
            if name.is_empty() {
                // 名称留空时用会话标题兜底，避免用户被迫手打
                name = if title.trim().is_empty() {
                    format!("{}:{}", source, session)
                } else {
                    title.trim().to_string()
                };
            }
            format!("{}:{}", source, session)
        }
        _ => {
            return Err(AppError::Validation(format!(
                "未知目标类型: {}",
                input.target_type
            )))
        }
    };
    if name.is_empty() {
        return Err(AppError::Validation("目标名称不能为空".into()));
    }
    if name.chars().count() > 120 {
        return Err(AppError::Validation("目标名称超过 120 字符".into()));
    }
    validate_browser_target(db, &input.target_type, input.browser_target_id.as_deref())?;
    Ok((key, name))
}

