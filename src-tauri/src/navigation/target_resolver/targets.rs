//! 目标保存、查询与进程操作（自 target_resolver.rs 330–724 行拆分）。

use super::*;

/// 保存目标：同 app_key 幂等更新（返回已有行的 id），否则插入新行。
pub fn save_target(db: &Db, input: &TargetInput) -> AppResult<NavTargetRow> {
    let (app_key, name) = validate_input(db, input)?;
    let now = now_iso();
    // Some("") = 显式清除覆盖；None = 不修改已有覆盖（重复登记同一网址不丢配置）。
    let browser_set = input.browser_target_id.is_some();
    let browser_value = input
        .browser_target_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    db.with_conn(|conn| {
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM navigation_targets WHERE app_key = ?1 AND target_type = ?2 AND shortcut_kind = 'app'",
                rusqlite::params![app_key, input.target_type],
                |r| r.get(0),
            )
            .optional()?;
        let id = existing.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        if existing.is_some() {
            conn.execute(
                "UPDATE navigation_targets SET
                   display_name = CASE WHEN ?3 THEN ?4 ELSE display_name END,
                   exe_path = ?5,
                   launch_args = CASE WHEN ?16 THEN ?6 ELSE launch_args END,
                   working_dir = CASE WHEN ?16 THEN ?7 ELSE working_dir END,
                   app_user_model_id = ?8,
                   url = ?9, path = ?10,
                   window_title_hint = CASE WHEN ?16 THEN ?11 ELSE window_title_hint END,
                   icon = CASE WHEN ?16 THEN ?12 ELSE icon END,
                   category = CASE WHEN ?16 THEN ?13 ELSE category END,
                   agent_source_id = ?14, agent_session_id = ?15,
                   browser_target_id = CASE WHEN ?17 THEN ?18 ELSE browser_target_id END,
                   updated_at = ?1
                 WHERE id = ?2",
                rusqlite::params![
                    now,
                    id,
                    input.overwrite_name,
                    name,
                    input.exe_path.trim(),
                    input.launch_args.trim(),
                    input.working_dir.trim(),
                    input.app_user_model_id.trim(),
                    input.url.trim(),
                    input.path.trim(),
                    input.window_title_hint.trim(),
                    input.icon.trim(),
                    input.category.trim(),
                    input.agent_source_id.trim(),
                    input.agent_session_id.trim(),
                    input.overwrite_config,
                    browser_set,
                    browser_value,
                ],
            )?;
        } else {
            conn.execute(
                "INSERT INTO navigation_targets
                   (id, display_name, target_type, app_key, exe_path, launch_args, working_dir,
                    app_user_model_id, url, path, agent_source_id, agent_session_id,
                    window_title_hint, icon, category, favorite, hidden, use_count, created_at, updated_at,
                    shortcut_kind, browser_target_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 0, 0, 0, ?16, ?16, 'app', ?17)",
                rusqlite::params![
                    id,
                    name,
                    input.target_type,
                    app_key,
                    input.exe_path.trim(),
                    input.launch_args.trim(),
                    input.working_dir.trim(),
                    input.app_user_model_id.trim(),
                    input.url.trim(),
                    input.path.trim(),
                    input.agent_source_id.trim(),
                    input.agent_session_id.trim(),
                    input.window_title_hint.trim(),
                    input.icon.trim(),
                    input.category.trim(),
                    now,
                    browser_value,
                ],
            )?;
        }
        get_target_conn(conn, &id)?.ok_or_else(|| AppError::NotFound("目标保存后读取失败".into()))
    })
}

/// 从真实窗口创建「指定窗口快捷方式」：同一程序可保留多条，每条绑定一个稳定
/// 窗口身份（类名+标题+exe，**绝不持久化 HWND**）。
///
/// 语义边界：
/// - 只认窗口自身可解析的 exe，权限受限时明确拒绝，不猜程序身份；
/// - 同程序同身份重复添加 = 复用原目标，不产生重复行；同程序不同窗口 = 新行；
/// - 不聚焦、不启动、不改动用户当前窗口（添加是配置行为，不是导航行为）。
pub fn save_window_shortcut(
    db: &Db,
    hwnd: isize,
    display_name: Option<&str>,
) -> AppResult<NavTargetRow> {
    let w = super::super::window_manager::top_windows_force()
        .into_iter()
        .find(|w| w.hwnd == hwnd)
        .ok_or_else(|| AppError::NotFound("窗口已关闭，请重新选择".into()))?;
    save_window_shortcut_for_window(db, &w, display_name)
}

/// `save_window_shortcut` 的纯数据核心（不枚举窗口，便于单测）。
pub(super) fn save_window_shortcut_for_window(
    db: &Db,
    w: &WindowInfo,
    display_name: Option<&str>,
) -> AppResult<NavTargetRow> {
    let raw_exe = w
        .exe_path
        .clone()
        .filter(|p| !p.trim().is_empty())
        .ok_or_else(|| {
            AppError::Validation(
                "无法识别该窗口所属程序（权限受限），不能添加；请改用「仅添加应用」或手动登记 EXE"
                    .into(),
            )
        })?;
    let exe = validate_exe_path(&raw_exe)?;
    let app_key = exe.to_string_lossy().to_ascii_lowercase();
    let name = display_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| derive_window_name(w));
    if name.chars().count() > 120 {
        return Err(AppError::Validation("目标名称超过 120 字符".into()));
    }
    let identity = WindowMemory::from_window_with_origin(w, MemoryOrigin::User);
    let bound = serde_json::to_string(&identity)?;
    let now = now_iso();

    let id = db.with_conn(|conn| {
        // 同程序同稳定身份复用；同程序不同窗口保留独立行（互不覆盖窗口记忆）。
        let mut stmt = conn.prepare(
            "SELECT id, bound_window_identity FROM navigation_targets
             WHERE target_type = 'application' AND shortcut_kind = 'window' AND app_key = ?1",
        )?;
        let rows = stmt.query_map(rusqlite::params![app_key], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (existing_id, raw) = row?;
            let Ok(existing) = serde_json::from_str::<WindowMemory>(&raw) else {
                continue;
            };
            if same_window_identity(&existing, &identity) {
                return Ok::<_, AppError>(existing_id);
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO navigation_targets
               (id, display_name, target_type, app_key, exe_path, launch_args, working_dir,
                app_user_model_id, url, path, agent_source_id, agent_session_id,
                window_title_hint, icon, category, favorite, hidden, use_count, created_at, updated_at,
                shortcut_kind, bound_window_identity)
             VALUES (?1, ?2, 'application', ?3, ?4, '', '', '', '', '', '', '',
                     '', '', '', 0, 0, 0, ?5, ?5, 'window', ?6)",
            rusqlite::params![id, name, app_key, raw_exe.trim(), now, bound],
        )?;
        Ok(id)
    })?;

    get_target(db, &id)?.ok_or_else(|| AppError::NotFound("目标保存后读取失败".into()))
}

fn same_window_identity(a: &WindowMemory, b: &WindowMemory) -> bool {
    a.class_name == b.class_name
        && a.title == b.title
        && a.exe_path.eq_ignore_ascii_case(&b.exe_path)
}

/// 窗口标题 → 默认显示名：取分隔符前的程序/文档名，截断到 60 字符。
fn derive_window_name(w: &WindowInfo) -> String {
    let mut name = w.title.trim();
    for sep in [" - ", " – ", " · "] {
        if let Some(head) = name.split(sep).next() {
            name = head;
        }
    }
    let name = name.trim();
    if name.is_empty() {
        return "窗口应用".into();
    }
    name.chars().take(60).collect()
}

pub(super) fn get_target_conn(conn: &rusqlite::Connection, id: &str) -> AppResult<Option<NavTargetRow>> {
    let row = conn
        .query_row(
            &format!(
                "SELECT {} FROM navigation_targets WHERE id = ?1",
                TARGET_COLS
            ),
            rusqlite::params![id],
            row_to_target,
        )
        .optional()?;
    Ok(row)
}

pub fn get_target(db: &Db, id: &str) -> AppResult<Option<NavTargetRow>> {
    db.with_conn(|conn| get_target_conn(conn, id))
}

pub fn list_targets(db: &Db, include_hidden: bool) -> AppResult<Vec<NavTargetRow>> {
    db.with_conn(|conn| list_targets_conn(conn, include_hidden))
}

/// 在调用方已持有的数据库事务/连接上复用同一查询，避免再次获取 writer 锁。
pub(crate) fn list_targets_conn(
    conn: &rusqlite::Connection,
    include_hidden: bool,
) -> AppResult<Vec<NavTargetRow>> {
    let sql = format!(
        "SELECT {} FROM navigation_targets {} ORDER BY favorite DESC, use_count DESC, display_name",
        TARGET_COLS,
        if include_hidden { "" } else { "WHERE hidden = 0" }
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], row_to_target)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

/// 已保存应用目标的实时运行状态（按 id 返回 `has_window / process_only / not_running / unavailable`）。
///
/// 供应用中心「运行中」筛选与状态徽标使用；一次窗口枚举 + 一次进程快照，
/// 只由前端显式调用（打开页面 / 启动成功后），**后端不做轮询**。
/// 非 application 目标不返回（由调用方按类型展示，不推断）。
pub fn running_states_by_id(
    db: &Db,
    ids: &[String],
) -> AppResult<std::collections::HashMap<String, String>> {
    let mut out = std::collections::HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let wanted: std::collections::HashSet<&str> = ids.iter().map(|s| s.as_str()).collect();
    let targets = list_targets(db, false)?;
    let apps: Vec<&NavTargetRow> = targets
        .iter()
        .filter(|t| wanted.contains(t.id.as_str()) && t.target_type == "application")
        .collect();
    if apps.is_empty() {
        return Ok(out);
    }
    let keys: Vec<String> = apps.iter().map(|t| t.app_key.clone()).collect();
    let running = super::super::app_discovery::running_states(&keys);
    for t in apps {
        out.insert(
            t.id.clone(),
            effective_running_state(t, &running).to_string(),
        );
    }
    Ok(out)
}

/// 应用目标的运行态文案。保存的 exe 路径失效（版本化安装升级后旧目录被删）
/// 但同类进程仍在运行时，按实际运行态返回；确实没在运行才报 unavailable。
/// 否则旧路径上的应用会明明开着却显示失效、没有绿点。
pub(super) fn effective_running_state(
    target: &NavTargetRow,
    running: &std::collections::HashMap<String, super::super::app_discovery::RunningState>,
) -> &'static str {
    if target.exe_path.is_empty() && target.app_user_model_id.is_empty() {
        return "unavailable";
    }
    match running.get(&target.app_key) {
        Some(super::super::app_discovery::RunningState::HasWindow) => "has_window",
        Some(super::super::app_discovery::RunningState::ProcessOnly) => "process_only",
        _ => {
            let exe_gone =
                !target.exe_path.is_empty() && !std::path::Path::new(&target.exe_path).exists();
            if exe_gone {
                "unavailable"
            } else {
                "not_running"
            }
        }
    }
}

/// 校验目标可执行关闭/退出/结束动作：仅 application；exe 身份与 UWP 包族名
/// 至少有其一，否则无法定位任何窗口或进程。
fn validate_actionable(t: &NavTargetRow, verb: &str) -> AppResult<()> {
    if t.target_type != "application" {
        return Err(AppError::Validation(format!("仅支持{verb}应用目标")));
    }
    if t.exe_path.trim().is_empty() && super::super::window_manager::uwp_family(&t.app_key).is_none() {
        return Err(AppError::Validation(
            "该目标没有 exe 或包身份，无法定位".into(),
        ));
    }
    Ok(())
}

/// 目标的候选窗口：exe 身份按进程树匹配（含 title_hint 收窄）；UWP 按包族名
/// 匹配可见窗口（打包应用 exe 路径必含族名）。每次现查（HWND 易变）。
fn windows_of_target(t: &NavTargetRow) -> Vec<super::super::window_manager::WindowInfo> {
    if !t.exe_path.trim().is_empty() {
        let hint = if t.window_title_hint.trim().is_empty() {
            None
        } else {
            Some(t.window_title_hint.as_str())
        };
        return super::super::window_manager::windows_for_identity(t.exe_path.trim(), hint);
    }
    match super::super::window_manager::uwp_family(&t.app_key) {
        Some(family) => super::super::window_manager::windows_for_family(&family),
        None => Vec::new(),
    }
}

/// 目标的操作进程集合：exe 身份按身份进程树（覆盖无窗口的后台进程）；
/// UWP 从可见窗口 PID 出发并入子进程树（UWP 无 exe 身份可扫）。
/// 本进程与 0 号 PID 由底层剔除。
fn action_pids(t: &NavTargetRow) -> Vec<u32> {
    if !t.exe_path.trim().is_empty() {
        return super::super::window_manager::pids_for_identity(t.exe_path.trim());
    }
    let windows = windows_of_target(t);
    if windows.is_empty() {
        return Vec::new();
    }
    let window_pids: Vec<u32> = windows.iter().map(|w| w.pid).collect();
    super::super::window_manager::pids_with_descendants(&window_pids)
}

/// 按目标身份优雅关闭其全部顶层窗口（WM_CLOSE，等价用户点标题栏 ×，不结束进程）。
///
/// 返回 (候选窗口数, 已关闭数, 仍打开的窗口标题)；仍打开的典型原因是应用弹出
/// 「是否保存」等待用户决定，属于应用自身行为，不算失败。窗口每次现查现关
/// （HWND 易变，绝不复用调用方传入的句柄）；只支持 application 目标。
pub fn close_windows_for_target(
    db: &Db,
    target_id: &str,
) -> AppResult<(usize, usize, Vec<String>)> {
    let t = get_target(db, target_id)?
        .ok_or_else(|| AppError::NotFound(format!("导航目标 {target_id} 不存在")))?;
    validate_actionable(&t, "关闭")?;
    let windows = if !t.exe_path.trim().is_empty() {
        let hint = (!t.window_title_hint.trim().is_empty()).then_some(t.window_title_hint.as_str());
        super::super::window_manager::close_candidates_for_identity(t.exe_path.trim(), hint)
    } else {
        match super::super::window_manager::uwp_family(&t.app_key) {
            Some(family) => super::super::window_manager::close_candidates_for_family(&family),
            None => Ok(Vec::new()),
        }
    }.map_err(AppError::Unavailable)?;
    let requested = windows.len();
    if requested == 0 {
        return Ok((0, 0, Vec::new()));
    }
    let outcomes = super::super::window_manager::close_windows(&windows);
    let still: Vec<String> = outcomes
        .iter()
        .filter(|o| !o.closed)
        .map(|o| o.title.clone())
        .collect();
    let closed = requested - still.len();
    Ok((requested, closed, still))
}

/// 按目标身份强制结束其全部相关进程（TerminateProcess，**破坏性动作**：
/// 不走应用的退出/保存流程，未保存数据会丢失）。调用方必须先取得用户确认。
/// 返回 (匹配进程数, 已结束数, 结束失败的 PID)。
pub fn kill_target_processes(db: &Db, target_id: &str) -> AppResult<(usize, usize, Vec<u32>)> {
    let t = get_target(db, target_id)?
        .ok_or_else(|| AppError::NotFound(format!("导航目标 {target_id} 不存在")))?;
    validate_actionable(&t, "结束")?;
    let pids = action_pids(&t);
    let matched = pids.len();
    if matched == 0 {
        return Ok((0, 0, Vec::new()));
    }
    let outcomes = super::super::window_manager::kill_processes(&pids);
    let failed: Vec<u32> = outcomes
        .iter()
        .filter(|o| !o.killed)
        .map(|o| o.pid)
        .collect();
    Ok((matched, matched - failed.len(), failed))
}

/// 请求目标身份的全部进程自行退出（向其线程投递 WM_QUIT，等价应用自己的
/// 「退出」命令——保存配置、移除托盘图标后正常结束）。**不是** TerminateProcess；
/// 不配合的进程如实报未退出，由用户决定是否改用强制结束。
/// 返回 (参与进程数, 已确认退出数, 成功投递线程数)。
pub fn quit_target_processes(db: &Db, target_id: &str) -> AppResult<(usize, usize, usize)> {
    let t = get_target(db, target_id)?
        .ok_or_else(|| AppError::NotFound(format!("导航目标 {target_id} 不存在")))?;
    validate_actionable(&t, "退出")?;
    let pids = action_pids(&t);
    let report = super::super::window_manager::request_processes_quit(&pids);
    Ok((
        report.process_total,
        report.process_exited,
        report.posted_threads,
    ))
}

