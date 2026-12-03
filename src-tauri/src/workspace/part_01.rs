use super::*;

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotSummary {
    pub id: String,
    pub task_id: Option<String>,
    pub task_title: Option<String>,
    pub name: String,
    pub note: String,
    pub source: String,
    pub item_count: i64,
    pub created_at: String,
    pub updated_at: String,
    pub last_restored_at: Option<String>,
    pub restore_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotItem {
    pub id: String,
    pub snapshot_id: String,
    pub display_order: i64,
    pub item_kind: String,
    pub display_name: String,
    pub target_id: Option<String>,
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
    pub window_class: String,
    pub window_title: String,
    /// 捕获到的窗口几何（None = 旧快照/最小化窗口捕获/非 Windows，恢复时不摆位）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_geometry: Option<geometry::WindowGeometry>,
    pub restore_note: String,
    pub last_result: String,
    pub last_verification: String,
    pub last_restored_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotDetail {
    #[serde(flatten)]
    pub summary: SnapshotSummary,
    pub items: Vec<SnapshotItem>,
    /// 容量提示：受保护的任务现场已占满配额，本次清理无法满足上限。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capacity_warning: Option<String>,
}

/// 手动捕获条目（窗口捕获用 `window_hwnd`，后端按句柄重新读取身份，不信任前端标题）。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct SnapshotItemInput {
    pub item_kind: String,
    pub display_name: String,
    #[serde(default)]
    pub target_id: Option<String>,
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
    pub window_class: String,
    #[serde(default)]
    pub window_title: String,
    #[serde(default)]
    pub restore_note: String,
    /// 从当前窗口列表捕获时使用（仅内存，不落库）
    #[serde(default)]
    pub window_hwnd: Option<isize>,
    /// 前端不可注入：窗口几何只由后端按句柄实测（validate 时强制清空）
    #[serde(default)]
    pub window_geometry: Option<geometry::WindowGeometry>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct CaptureInput {
    #[serde(default)]
    pub task_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub source: Option<String>,
    /// 直接条目
    #[serde(default)]
    pub items: Vec<SnapshotItemInput>,
    /// 勾选的当前窗口句柄
    #[serde(default)]
    pub window_hwnds: Vec<isize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RestoreItemResult {
    pub item_id: String,
    pub display_name: String,
    pub item_kind: String,
    pub outcome: String, // restored | skipped | failed | cancelled
    pub action: Option<String>,
    pub verification_level: String,
    pub fallback_used: bool,
    pub reason: Option<String>,
    /// 窗口几何恢复状态；None = 无几何数据（旧快照等），UI 不展示几何行
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geometry: Option<geometry::GeometryRestoreState>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct RestoreSummary {
    pub snapshot_id: String,
    pub total: usize,
    pub restored: usize,
    pub failed: usize,
    pub skipped: usize,
    pub cancelled: usize,
    pub items: Vec<RestoreItemResult>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RestoreStatus {
    pub running: bool,
    pub snapshot_id: Option<String>,
    pub operation_id: Option<String>,
    pub cancel_requested: bool,
}

pub(crate) fn row_summary(r: &rusqlite::Row<'_>) -> rusqlite::Result<SnapshotSummary> {
    Ok(SnapshotSummary {
        id: r.get(0)?,
        task_id: r.get(1)?,
        task_title: r.get(2)?,
        name: r.get(3)?,
        note: r.get(4)?,
        source: r.get(5)?,
        item_count: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        last_restored_at: r.get(9)?,
        restore_count: r.get(10)?,
    })
}

pub fn list_snapshots(db: &Db, task_id: Option<&str>) -> AppResult<Vec<SnapshotSummary>> {
    db.with_read(|conn| {
        let mut out = Vec::new();
        match task_id {
            Some(id) => {
                let mut stmt = conn.prepare(&format!(
                    "{} WHERE s.task_id = ?1 ORDER BY s.updated_at DESC LIMIT 200",
                    SNAPSHOT_SELECT
                ))?;
                let rows = stmt.query_map(params![id], row_summary)?;
                for r in rows {
                    out.push(r?);
                }
            }
            None => {
                let mut stmt = conn.prepare(&format!(
                    "{} ORDER BY s.updated_at DESC LIMIT 200",
                    SNAPSHOT_SELECT
                ))?;
                let rows = stmt.query_map([], row_summary)?;
                for r in rows {
                    out.push(r?);
                }
            }
        }
        Ok(out)
    })
}

pub(crate) fn item_rows(
    conn: &rusqlite::Connection,
    snapshot_id: &str,
) -> AppResult<Vec<SnapshotItem>> {
    let mut stmt = conn.prepare(
        "SELECT id, snapshot_id, display_order, item_kind, display_name, target_id, app_key,
            exe_path, launch_args, working_dir, app_user_model_id, url, path,
            agent_source_id, agent_session_id, window_title_hint, window_class, window_title,
            restore_note, last_result, last_verification, last_restored_at, window_geometry_json
         FROM workspace_snapshot_items WHERE snapshot_id = ?1 ORDER BY display_order, rowid",
    )?;
    let rows = stmt.query_map(params![snapshot_id], |r| {
        Ok(SnapshotItem {
            id: r.get(0)?,
            snapshot_id: r.get(1)?,
            display_order: r.get(2)?,
            item_kind: r.get(3)?,
            display_name: r.get(4)?,
            target_id: r.get(5)?,
            app_key: r.get(6)?,
            exe_path: r.get(7)?,
            launch_args: r.get(8)?,
            working_dir: r.get(9)?,
            app_user_model_id: r.get(10)?,
            url: r.get(11)?,
            path: r.get(12)?,
            agent_source_id: r.get(13)?,
            agent_session_id: r.get(14)?,
            window_title_hint: r.get(15)?,
            window_class: r.get(16)?,
            window_title: r.get(17)?,
            restore_note: r.get(18)?,
            last_result: r.get(19)?,
            last_verification: r.get(20)?,
            last_restored_at: r.get(21)?,
            window_geometry: r
                .get::<_, String>(22)
                .ok()
                .as_deref()
                .and_then(geometry::geometry_from_json),
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn get_snapshot(db: &Db, id: &str) -> AppResult<SnapshotDetail> {
    db.with_read(|conn| {
        let summary = conn
            .query_row(
                &format!("{} WHERE s.id = ?1", SNAPSHOT_SELECT),
                params![id],
                row_summary,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("工作现场不存在".into()))?;
        let items = item_rows(conn, id)?;
        Ok(SnapshotDetail {
            summary,
            items,
            capacity_warning: None,
        })
    })
}

pub(crate) fn norm_kind(kind: &str) -> AppResult<&'static str> {
    match kind.trim() {
        "application" => Ok("application"),
        "url" => Ok("url"),
        "file" => Ok("file"),
        "directory" => Ok("directory"),
        "agent_session" => Ok("agent_session"),
        other => Err(AppError::Validation(format!("未知现场条目类型: {}", other))),
    }
}

/// 捕获阶段的校验只拒绝「必然无法执行/有注入风险」的数据：
/// URL 白名单、路径必须绝对、ID 字符集；不要求文件此刻存在（移动盘/网络盘可稍后恢复）。
pub(crate) fn validate_capture_item(item: &SnapshotItemInput) -> AppResult<SnapshotItemInput> {
    let mut it = item.clone();
    it.item_kind = norm_kind(&it.item_kind)?.to_string();
    it.display_name = it.display_name.trim().to_string();
    if it.display_name.is_empty() {
        it.display_name = match it.item_kind.as_str() {
            "url" => it.url.trim().to_string(),
            "file" | "directory" => it.path.trim().to_string(),
            _ => "未命名".into(),
        };
    }
    if it.display_name.chars().count() > 120 {
        return Err(AppError::Validation("现场条目名称超过 120 字符".into()));
    }
    match it.item_kind.as_str() {
        "application" => {
            if it.exe_path.trim().is_empty() && it.app_user_model_id.trim().is_empty() {
                return Err(AppError::Validation(
                    "应用条目必须提供 exe 路径或 AUMID".into(),
                ));
            }
            if !it.exe_path.trim().is_empty() {
                let p = std::path::Path::new(it.exe_path.trim());
                if !p.is_absolute() {
                    return Err(AppError::Validation("应用路径必须是绝对路径".into()));
                }
            }
            if !it.app_user_model_id.trim().is_empty() {
                navigation::validate_aumid(&it.app_user_model_id)?;
            }
            navigation::validate_launch_args(&it.launch_args)?;
        }
        "url" => navigation::validate_url(&it.url)?,
        "file" | "directory" => {
            let p = std::path::Path::new(it.path.trim());
            if it.path.trim().is_empty() || !p.is_absolute() {
                return Err(AppError::Validation("文件/目录必须是绝对路径".into()));
            }
        }
        "agent_session" => {
            if it.agent_source_id.trim().is_empty() || it.agent_session_id.trim().is_empty() {
                return Err(AppError::Validation(
                    "Agent 会话必须同时提供来源与会话 ID".into(),
                ));
            }
            crate::agents::validate_session_id(it.agent_session_id.trim())?;
        }
        _ => unreachable!(),
    }
    it.window_hwnd = None;
    // 几何同理只信任后端实测：前端声明的几何一律丢弃，由句柄捕获路径重读
    it.window_geometry = None;
    Ok(it)
}

pub(crate) fn capture_window_items(hwnds: &[isize]) -> Vec<SnapshotItemInput> {
    if hwnds.is_empty() {
        return Vec::new();
    }
    let windows = window_manager::top_windows_force();
    let mut out = Vec::new();
    for hwnd in hwnds {
        let Some(w) = windows.iter().find(|w| w.hwnd == *hwnd) else {
            continue;
        };
        let exe = w.exe_path.clone().unwrap_or_default();
        if exe.is_empty() {
            // 无 exe 身份的窗口（UWP 等）无法安全重启，只记录提示，不伪造可恢复
            continue;
        }
        out.push(SnapshotItemInput {
            item_kind: "application".into(),
            display_name: if w.title.trim().is_empty() {
                std::path::Path::new(&exe)
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| exe.clone())
            } else {
                w.title.clone()
            },
            exe_path: exe,
            window_class: w.class_name.clone(),
            window_title: w.title.clone(),
            restore_note: "仅恢复窗口位置/前台，不恢复窗口内的文档内容".into(),
            window_geometry: geometry::capture_window_geometry(w.hwnd, w.is_minimized),
            ..Default::default()
        });
    }
    out
}

pub(crate) fn dedupe_items(items: Vec<SnapshotItemInput>) -> Vec<SnapshotItemInput> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for it in items {
        let key = format!(
            "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
            it.item_kind,
            it.exe_path.trim().to_ascii_lowercase(),
            it.url.trim(),
            it.path.trim().to_ascii_lowercase(),
            it.agent_source_id.trim(),
            it.agent_session_id.trim()
        );
        if seen.insert(key) {
            out.push(it);
        }
    }
    out
}

/// 从任务已关联的导航目标自动生成快照：只读关联表，不启动任何程序。
pub(crate) fn ensure_workspace_enabled(db: &Db, action: &str) -> AppResult<()> {
    if !crate::db::Settings::load(db)?.workspace_enabled {
        return Err(AppError::Validation(format!(
            "工作现场模块已停用，请在设置中开启后再{action}"
        )));
    }
    Ok(())
}

pub fn capture_from_task(
    db: &Db,
    task_id: &str,
    name: &str,
    note: &str,
) -> AppResult<SnapshotDetail> {
    ensure_workspace_enabled(db, "保存")?;
    let links = target_resolver::task_targets(db, task_id)?;
    if links.is_empty() {
        return Err(AppError::Validation(
            "该任务尚未关联任何应用/网页/文件，无法捕获工作现场".into(),
        ));
    }
    let mut items = Vec::new();
    for l in links {
        let t = &l.target;
        // 有运行中窗口时记录窗口身份，恢复时优先唤醒同一个窗口
        let window = if t.target_type == "application" && !t.exe_path.is_empty() {
            window_manager::windows_for_exe(&t.exe_path)
                .into_iter()
                .max_by_key(|w| w.title.chars().count())
        } else {
            None
        };
        // 几何同样来自后端实测：最小化窗口的矩形是桩坐标，capture 内部会拒绝
        let window_geometry = window
            .as_ref()
            .and_then(|w| geometry::capture_window_geometry(w.hwnd, w.is_minimized));
        items.push(SnapshotItemInput {
            item_kind: t.target_type.clone(),
            display_name: t.display_name.clone(),
            target_id: Some(t.id.clone()),
            exe_path: t.exe_path.clone(),
            launch_args: t.launch_args.clone(),
            working_dir: t.working_dir.clone(),
            app_user_model_id: t.app_user_model_id.clone(),
            url: t.url.clone(),
            path: t.path.clone(),
            agent_source_id: t.agent_source_id.clone(),
            agent_session_id: t.agent_session_id.clone(),
            window_title_hint: t.window_title_hint.clone(),
            window_class: window
                .as_ref()
                .map(|w| w.class_name.clone())
                .unwrap_or_default(),
            window_title: window.as_ref().map(|w| w.title.clone()).unwrap_or_default(),
            restore_note: match t.target_type.as_str() {
                "url" => "浏览器标签页内容由浏览器接管，仅能确认打开了网址".into(),
                "file" => "由系统默认程序打开，是否成功由系统决定".into(),
                "agent_session" => "仅能按 Agent 支持的层级恢复；不支持深度链接时会降级".into(),
                _ => String::new(),
            },
            window_hwnd: None,
            window_geometry,
        });
    }
    let input = CaptureInput {
        task_id: Some(task_id.to_string()),
        name: name.to_string(),
        note: note.to_string(),
        source: Some("task".into()),
        items,
        window_hwnds: Vec::new(),
    };
    create_snapshot(db, &input)
}

/// 创建快照（单事务）。条目上限 30；同一现场内按身份去重。
pub fn create_snapshot(db: &Db, input: &CaptureInput) -> AppResult<SnapshotDetail> {
    ensure_workspace_enabled(db, "保存")?;
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::Validation(
            "现场名称不能为空且不超过 80 字符".into(),
        ));
    }
    let source = match input.source.as_deref() {
        Some("task") => "task",
        _ => "manual",
    };
    if let Some(task_id) = &input.task_id {
        db.with_conn(|conn| {
            let exists: i64 = conn.query_row(
                "SELECT COUNT(*) FROM tasks WHERE id = ?1",
                params![task_id],
                |r| r.get(0),
            )?;
            if exists == 0 {
                return Err(AppError::NotFound("关联任务不存在".into()));
            }
            Ok(())
        })?;
    }
    let mut items: Vec<SnapshotItemInput> = Vec::new();
    for it in &input.items {
        items.push(validate_capture_item(it)?);
    }
    items.extend(capture_window_items(&input.window_hwnds));
    let items = dedupe_items(items);
    if items.is_empty() {
        return Err(AppError::Validation("现场至少需要一条有效条目".into()));
    }
    if items.len() > MAX_ITEMS_PER_SNAPSHOT {
        return Err(AppError::Validation(format!(
            "单个现场最多 {} 项",
            MAX_ITEMS_PER_SNAPSHOT
        )));
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO workspace_snapshots
               (id, task_id, name, note, source, item_count, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                id,
                input.task_id,
                name,
                input.note.trim(),
                source,
                items.len() as i64,
                now
            ],
        )?;
        for (order, it) in items.iter().enumerate() {
            tx.execute(
                "INSERT INTO workspace_snapshot_items
                   (id, snapshot_id, display_order, item_kind, display_name, target_id, app_key,
                    exe_path, launch_args, working_dir, app_user_model_id, url, path,
                    agent_source_id, agent_session_id, window_title_hint, window_class, window_title, restore_note,
                    window_geometry_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    id,
                    order as i64,
                    it.item_kind,
                    it.display_name,
                    it.target_id,
                    it.exe_path.trim(),
                    it.launch_args.trim(),
                    it.working_dir.trim(),
                    it.app_user_model_id.trim(),
                    it.url.trim(),
                    it.path.trim(),
                    it.agent_source_id.trim(),
                    it.agent_session_id.trim(),
                    it.window_title_hint.trim(),
                    it.window_class.trim(),
                    it.window_title.trim(),
                    it.restore_note.trim(),
                    geometry::geometry_json_text(it.window_geometry.as_ref()),
                ],
            )?;
        }
        tx.commit()?;
        Ok::<_, AppError>(())
    })?;
    let mut detail = get_snapshot(db, &id)?;
    match prune_snapshots(db, MAX_SNAPSHOTS) {
        Ok(report) => detail.capacity_warning = report.warning,
        // 清理失败不影响已保存的现场；错误写入日志，绝不静默删除数据
        Err(e) => tracing::warn!("工作现场保留策略执行失败（新现场已保存）: {}", e),
    }
    Ok(detail)
}

pub fn rename_snapshot(db: &Db, id: &str, name: &str, note: &str) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::Validation(
            "现场名称不能为空且不超过 80 字符".into(),
        ));
    }
    let now = now_iso();
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE workspace_snapshots SET name = ?1, note = ?2, updated_at = ?3 WHERE id = ?4",
            params![name, note.trim(), now, id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("工作现场不存在".into()));
        }
        Ok(())
    })
}

pub fn delete_snapshot(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let n = conn.execute("DELETE FROM workspace_snapshots WHERE id = ?1", params![id])?;
        if n == 0 {
            return Err(AppError::NotFound("工作现场不存在".into()));
        }
        // 提醒联动随目标一并清理（v41）：避免通知卡继续出现失效的「恢复现场」。
        conn.execute(
            "DELETE FROM task_reminder_links WHERE target_kind = 'workspace' AND target_id = ?1",
            params![id],
        )?;
        Ok(())
    })
}

/// 保留策略结果：受保护的任务现场永不自动删除；配额不足时如实返回提示。
#[derive(Debug, Clone, Serialize, Default)]
pub struct PruneReport {
    pub removed: usize,
    pub protected: usize,
    pub remaining: usize,
    pub over_capacity: bool,
    pub warning: Option<String>,
}

/// 保留最新 `keep` 个现场：优先清理**未关联任务**的最旧现场；
/// 任务关联现场默认受保护。若受保护现场本身超过上限，不删保护项，
/// 返回 `over_capacity` 与明确提示，由用户决定解绑或手动删除。
pub fn prune_snapshots(db: &Db, keep: usize) -> AppResult<PruneReport> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let total: i64 =
            tx.query_row("SELECT COUNT(*) FROM workspace_snapshots", [], |r| r.get(0))?;
        let protected: i64 = tx.query_row(
            "SELECT COUNT(*) FROM workspace_snapshots WHERE task_id IS NOT NULL",
            [],
            |r| r.get(0),
        )?;
        let excess = (total - keep as i64).max(0);
        let unprotected = (total - protected).max(0);
        let removable = excess.min(unprotected);
        let removed = if removable > 0 {
            tx.execute(
                "DELETE FROM workspace_snapshots WHERE id IN (
                   SELECT id FROM workspace_snapshots WHERE task_id IS NULL
                   ORDER BY updated_at ASC, rowid ASC LIMIT ?1
                 )",
                params![removable],
            )?
        } else {
            0
        };
        // 被清理现场的提醒联动一并删除（v41），避免残留失效目标
        if removed > 0 {
            tx.execute(
                "DELETE FROM task_reminder_links WHERE target_kind = 'workspace' AND target_id NOT IN (
                   SELECT id FROM workspace_snapshots
                 )",
                [],
            )?;
        }
        // 外键/级联一致性：任何残留引用都回滚，绝不留下半清理状态
        let fk_bad: i64 =
            tx.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })?;
        if fk_bad != 0 {
            return Err(AppError::Validation(format!(
                "工作现场清理后外键不一致（{} 行），已回滚",
                fk_bad
            )));
        }
        tx.commit()?;
        let remaining = (total - removed as i64).max(0) as usize;
        let over_capacity = remaining > keep;
        let warning = over_capacity.then(|| {
            format!(
                "任务关联的现场 {} 个受保护，未自动删除；当前保留 {} 个，超过上限 {}。\
                 请先解除任务关联或手动删除部分现场。",
                protected, remaining, keep
            )
        });
        Ok(PruneReport {
            removed,
            protected: protected as usize,
            remaining,
            over_capacity,
            warning,
        })
    })
}

/// 解绑任务（删除任务时 task_id 自动 SET NULL；这里用于用户显式改为独立现场）。
pub fn detach_task(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_snapshots SET task_id = NULL, updated_at = ?1 WHERE id = ?2",
            params![now_iso(), id],
        )?;
        Ok(())
    })
}

pub(crate) fn restore_gate() -> &'static gate::RestoreGate {
    RESTORE_GATE.get_or_init(gate::RestoreGate::new)
}

pub fn restore_status() -> RestoreStatus {
    let st = restore_gate().status();
    RestoreStatus {
        running: st.running,
        snapshot_id: st.snapshot_id,
        operation_id: st.operation_id,
        cancel_requested: st.cancel_requested,
    }
}

/// 请求取消当前恢复；取消只在项间生效，已发出的启动请求无法撤回。
pub fn request_cancel() {
    restore_gate().request_cancel(None);
}

/// 请求取消指定恢复操作：operation_id 不匹配当前槽（或槽已空）时返回 false，
/// 绝不误伤此后接管的恢复。场景进入按本场景启动的恢复 op 精确转发取消时使用。
pub fn request_cancel_operation(operation_id: &str) -> bool {
    restore_gate().request_cancel(Some(operation_id))
}

pub(crate) fn from_nav(item: &SnapshotItem, r: &NavigationResult) -> RestoreItemResult {
    RestoreItemResult {
        item_id: item.id.clone(),
        display_name: item.display_name.clone(),
        item_kind: item.item_kind.clone(),
        outcome: if r.success { "restored" } else { "failed" }.into(),
        action: r
            .actual_action
            .clone()
            .or_else(|| Some(r.requested_action.clone())),
        verification_level: r.verification_level.clone(),
        fallback_used: r.fallback_used,
        reason: r.reason.clone(),
        geometry: None,
    }
}

pub(crate) fn skipped(item: &SnapshotItem, reason: impl Into<String>) -> RestoreItemResult {
    RestoreItemResult {
        item_id: item.id.clone(),
        display_name: item.display_name.clone(),
        item_kind: item.item_kind.clone(),
        outcome: "skipped".into(),
        action: None,
        verification_level: VerificationLevel::None.as_str().into(),
        fallback_used: false,
        reason: Some(reason.into()),
        geometry: None,
    }
}

pub(crate) fn failed(item: &SnapshotItem, reason: impl Into<String>) -> RestoreItemResult {
    RestoreItemResult {
        item_id: item.id.clone(),
        display_name: item.display_name.clone(),
        item_kind: item.item_kind.clone(),
        outcome: "failed".into(),
        action: None,
        verification_level: VerificationLevel::None.as_str().into(),
        fallback_used: false,
        reason: Some(reason.into()),
        geometry: None,
    }
}

/// 确保条目有可执行的导航目标：优先复用原 target_id，目标被删/失效时按身份幂等重建。
/// 返回 Err 说明无法安全重建（如 exe 已不存在）。
pub(crate) fn ensure_target(db: &Db, item: &SnapshotItem) -> AppResult<String> {
    if let Some(tid) = item.target_id.as_deref() {
        if let Ok(Some(t)) = target_resolver::get_target(db, tid) {
            if t.target_type == item.item_kind {
                return Ok(t.id);
            }
        }
    }
    let mut input = target_resolver::TargetInput {
        target_type: item.item_kind.clone(),
        display_name: item.display_name.clone(),
        exe_path: item.exe_path.clone(),
        launch_args: item.launch_args.clone(),
        working_dir: item.working_dir.clone(),
        app_user_model_id: item.app_user_model_id.clone(),
        url: item.url.clone(),
        path: item.path.clone(),
        agent_source_id: item.agent_source_id.clone(),
        agent_session_id: item.agent_session_id.clone(),
        window_title_hint: item.window_title_hint.clone(),
        overwrite_name: false,
        ..Default::default()
    };
    if input.display_name.trim().is_empty() {
        input.display_name = item.display_name.clone();
    }
    let t = target_resolver::save_target(db, &input)?;
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_snapshot_items SET target_id = ?1, app_key = ?2 WHERE id = ?3",
            params![t.id, t.app_key, item.id],
        )?;
        Ok::<_, AppError>(())
    })?;
    Ok(t.id)
}

pub(crate) fn focus_matching_window(
    item: &SnapshotItem,
) -> Option<(window_manager::WindowInfo, bool)> {
    let windows = window_manager::top_windows_force();
    let exe = item.exe_path.trim().to_ascii_lowercase();
    if !item.window_class.is_empty() {
        // 1) 类名 + 标题 + exe 全匹配：最可信
        if let Some(w) = windows.iter().find(|w| {
            w.class_name == item.window_class
                && w.title == item.window_title
                && (exe.is_empty() || w.exe_path.as_deref() == Some(exe.as_str()))
        }) {
            return Some((w.clone(), false));
        }
        // 2) 类名 + exe（标题已变化，如编辑器换了文件名）
        if let Some(w) = windows.iter().find(|w| {
            w.class_name == item.window_class
                && (exe.is_empty() || w.exe_path.as_deref() == Some(exe.as_str()))
        }) {
            return Some((w.clone(), true));
        }
    }
    if !exe.is_empty() {
        if let Some(w) = windows
            .iter()
            .filter(|w| w.exe_path.as_deref() == Some(exe.as_str()))
            .max_by_key(|w| w.title.chars().count())
        {
            return Some((w.clone(), true));
        }
    }
    None
}

pub(crate) fn focus_existing_window(
    item: &SnapshotItem,
    w: &window_manager::WindowInfo,
    fallback: bool,
) -> RestoreItemResult {
    match window_manager::focus_window(w.hwnd) {
        Ok(window_manager::FocusOutcome::Confirmed) => RestoreItemResult {
            item_id: item.id.clone(),
            display_name: item.display_name.clone(),
            item_kind: item.item_kind.clone(),
            outcome: "restored".into(),
            action: Some("focus_window".into()),
            verification_level: VerificationLevel::WindowConfirmed.as_str().into(),
            fallback_used: fallback,
            reason: if fallback {
                Some("按进程/窗口类复用（标题已变化）".into())
            } else {
                None
            },
            geometry: None,
        },
        Ok(window_manager::FocusOutcome::Unverified) => RestoreItemResult {
            item_id: item.id.clone(),
            display_name: item.display_name.clone(),
            item_kind: item.item_kind.clone(),
            outcome: "restored".into(),
            action: Some("focus_window".into()),
            verification_level: VerificationLevel::WindowVisible.as_str().into(),
            fallback_used: fallback,
            reason: Some("窗口已找到但未能确认置前（可能被系统焦点保护拒绝）".into()),
            geometry: None,
        },
        Err(e) => failed(item, format!("唤醒窗口失败: {}", e.reason_cn())),
    }
}

/// 在既有反馈上追加一句说明（保留「窗口复用/未确认置前」等原信息）。
pub(crate) fn append_reason(r: &mut RestoreItemResult, note: &str) {
    r.reason = Some(match r.reason.take() {
        Some(prev) => format!("{prev}；{note}"),
        None => note.to_string(),
    });
}
