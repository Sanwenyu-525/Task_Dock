use super::*;

/// 「进入场景」的互斥门面（2026-11-29 起委托 [`crate::desktop_ops::DesktopCoordinator`]）：
/// 排他权威在桌面操作协调器（直接进入与工作流步骤共用同一全局实例），
/// 本结构只保留场景维度的取消 / 状态 / 删除守卫语义。
///
/// 约束：
/// - 第二个进入立即返回冲突，不排队、不取消、不驱逐在途进入（启动类动作不可回滚）；
/// - 工作流桌面步骤内的进入是协调器上的合法嵌套（同线程），不重复获取已持有的锁；
/// - 取消只在项间生效：已启动的应用/网页/目录/工作流/现场恢复不回滚；
/// - 释放交给 RAII guard，正常/取消/失败/panic 都会释放；
/// - 单元测试必须自建局部实例（自带独立协调器），禁止共享全局实例。
pub struct ScenarioEnterGate {
    desktop: crate::desktop_ops::DesktopCoordinator,
}

/// 槽被占用时的冲突信息：同层冲突带占用方场景 id；跨模块冲突带占用方描述。
#[derive(Debug, Clone)]
pub struct EnterSlotBusy {
    pub scenario_id: Option<String>,
    pub holder: String,
}

/// 持槽 guard：drop 时按协调器令牌释放；过期清理不会误清新槽。
pub struct EnterSlotGuard<'a> {
    #[allow(dead_code)]
    gate: &'a ScenarioEnterGate,
    scenario_id: String,
    cancel: Arc<AtomicBool>,
    _guard: crate::desktop_ops::DesktopGuard,
}

impl EnterSlotGuard<'_> {
    pub fn scenario_id(&self) -> &str {
        &self.scenario_id
    }

    /// 本场景进入的取消位：置位后只在项间生效（见 `enter_inner`）。
    /// 与协调器条目持有的位同源，`request_cancel` 命令写的也是它。
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }
}

impl std::fmt::Debug for EnterSlotGuard<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EnterSlotGuard")
            .field("scenario_id", &self.scenario_id)
            .finish_non_exhaustive()
    }
}

impl ScenarioEnterGate {
    pub fn new() -> Self {
        Self {
            desktop: crate::desktop_ops::DesktopCoordinator::new(),
        }
    }

    /// 全局协调器包装：直接进入与工作流步骤共用桌面协调的同一实例。
    pub fn with_global_coordinator() -> Self {
        Self {
            desktop: crate::desktop_ops::global().clone(),
        }
    }

    /// 申请进入槽；被任何桌面操作（含其他场景进入）占用时立即返回冲突，
    /// 绝不等待、不取消、不驱逐在途进入。工作流步骤线程内的嵌套进入由协调器放行。
    pub fn begin(&self, scenario_id: &str) -> Result<EnterSlotGuard<'_>, EnterSlotBusy> {
        let (guard, cancel) = self.desktop.begin_scene(scenario_id).map_err(|busy| {
            let holder_scenario = match &busy.holder_op {
                Some(crate::desktop_ops::DesktopOp::SceneEnter { scenario_id }) => {
                    Some(scenario_id.clone())
                }
                _ => None,
            };
            EnterSlotBusy {
                scenario_id: holder_scenario,
                holder: busy.holder,
            }
        })?;
        Ok(EnterSlotGuard {
            gate: self,
            scenario_id: scenario_id.to_string(),
            cancel,
            _guard: guard,
        })
    }

    /// 请求取消指定场景的在途进入；幂等，空闲或不匹配返回 false。
    pub fn request_cancel(&self, scenario_id: &str) -> bool {
        self.desktop.request_scene_cancel(scenario_id)
    }

    /// 当前在途进入的场景 id（None = 没有任何场景在途；工作流/恢复占用不算）。
    pub fn status(&self) -> Option<String> {
        self.desktop.topmost_scene()
    }

    /// 有界等待指定场景的进入退出（删除守卫用）；返回 true 表示此刻该场景已无在途进入。
    pub fn wait_released(&self, scenario_id: &str, timeout: Duration) -> bool {
        self.desktop.wait_scene_exit(scenario_id, timeout)
    }
}

impl Default for ScenarioEnterGate {
    fn default() -> Self {
        Self::new()
    }
}

pub fn global_enter_gate() -> &'static ScenarioEnterGate {
    ENTER_GATE.get_or_init(ScenarioEnterGate::with_global_coordinator)
}

/// 一次「进入」的运行期控制：取消位 + 可选整体预算。
/// 工作流路径沿用步骤自身的取消位且不带预算（其现场等待已有 120s 上限）。
pub struct EnterRun<'a> {
    pub(crate) cancel: &'a AtomicBool,
    pub(crate) deadline: Option<Instant>,
}

/// 项间停止原因：取消优先于预算；只逐项检查，不打断正在执行的项。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnterStop {
    None,
    Cancelled,
    TimedOut,
}

impl EnterRun<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    fn past_deadline(&self) -> bool {
        self.deadline.is_some_and(|d| Instant::now() >= d)
    }

    fn stop_at_boundary(&self) -> EnterStop {
        if self.cancelled() {
            return EnterStop::Cancelled;
        }
        if self.past_deadline() {
            return EnterStop::TimedOut;
        }
        EnterStop::None
    }
}

/// 项间停止判定：置位停止原因并返回是否应停止。原因只在真实停止点记录，
/// 迟到的取消/超时不会误标已完整处理的结果。
pub fn boundary_stop(
    run: Option<&EnterRun<'_>>,
    stop_cancelled: &mut bool,
    stop_timed_out: &mut bool,
) -> bool {
    match run {
        Some(r) => match r.stop_at_boundary() {
            EnterStop::Cancelled => {
                *stop_cancelled = true;
                true
            }
            EnterStop::TimedOut => {
                *stop_timed_out = true;
                true
            }
            EnterStop::None => false,
        },
        None => false,
    }
}

/// 场景内的应用目标：优先引用已登记导航目标，否则用 exe 路径直启。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScenarioAppTarget {
    pub target_id: Option<String>,
    pub exe_path: Option<String>,
    pub args: Option<String>,
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioSummary {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub app_count: usize,
    pub url_count: usize,
    pub folder_count: usize,
    pub linked_workflow_id: Option<String>,
    pub last_entered_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 详情 = 摘要字段平铺 + 清单本体（前端 `ScenarioDetail extends ScenarioSummary`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioDetail {
    #[serde(flatten)]
    pub summary: ScenarioSummary,
    pub apps: Vec<ScenarioAppTarget>,
    pub urls: Vec<String>,
    pub folders: Vec<String>,
    pub snapshot_id: Option<String>,
    pub shelf_item_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScenarioSaveInput {
    pub id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
    pub apps: Vec<ScenarioAppTarget>,
    pub urls: Vec<String>,
    pub folders: Vec<String>,
    pub shelf_item_ids: Vec<String>,
    pub linked_workflow_id: Option<String>,
    pub snapshot_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioEnterItemResult {
    /// app | url | folder | snapshot | workflow
    pub kind: String,
    pub label: String,
    /// ok | skipped | failed
    pub status: String,
    pub detail: Option<String>,
    /// 异步子操作的真实后端 ID：snapshot = 本次恢复 operation_id，workflow = 本次 run_id；
    /// 同步项（app/url/folder）为 None。前端按「执行实例 + ref_id」关联事件。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<String>,
    /// snapshot 项的快照 ID（重挂载后主动查询恢复终态用）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioEnterResult {
    pub items: Vec<ScenarioEnterItemResult>,
    pub started_at: String,
    /// 本次进入的执行实例 ID（每次进入独立生成），前端按它关联异步事件。
    pub run_id: String,
    /// 计划项总数（含未执行的剩余项）；`items` 只包含已处理项。
    pub total: usize,
    /// 因用户取消而提前停止；已启动项不回滚。
    pub cancelled: bool,
    /// 超过整体预算而提前停止；已启动项不回滚。
    pub timed_out: bool,
}

impl ScenarioEnterItemResult {
    pub(crate) fn ok(kind: &str, label: String) -> Self {
        Self {
            kind: kind.into(),
            label,
            status: "ok".into(),
            detail: None,
            ref_id: None,
            snapshot_id: None,
        }
    }
    pub(crate) fn skipped(kind: &str, label: String, detail: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            label,
            status: "skipped".into(),
            detail: Some(detail.into()),
            ref_id: None,
            snapshot_id: None,
        }
    }
    pub(crate) fn failed(kind: &str, label: String, detail: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            label,
            status: "failed".into(),
            detail: Some(detail.into()),
            ref_id: None,
            snapshot_id: None,
        }
    }
}

/// JSON 清单只在这里数长度：列表载荷不带正文，避免整表 JSON 进 IPC。
pub fn json_len(raw: &str) -> usize {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.as_array().map(|a| a.len()))
        .unwrap_or(0)
}

pub fn summary_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ScenarioSummary> {
    Ok(ScenarioSummary {
        id: r.get(0)?,
        name: r.get(1)?,
        icon: r.get(2)?,
        app_count: json_len(&r.get::<_, String>(3)?),
        url_count: json_len(&r.get::<_, String>(4)?),
        folder_count: json_len(&r.get::<_, String>(5)?),
        linked_workflow_id: r.get(6)?,
        last_entered_at: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

pub fn parse_apps(raw: &str) -> Vec<ScenarioAppTarget> {
    serde_json::from_str(raw).unwrap_or_default()
}

pub fn parse_strings(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

pub fn load_detail(conn: &rusqlite::Connection, id: &str) -> AppResult<ScenarioDetail> {
    let found = conn
        .query_row(
            "SELECT id, name, icon, apps_json, urls_json, folders_json, linked_workflow_id, \
                    snapshot_id, last_entered_at, created_at, updated_at \
             FROM scenarios WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    ScenarioSummary {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        icon: r.get(2)?,
                        app_count: json_len(&r.get::<_, String>(3)?),
                        url_count: json_len(&r.get::<_, String>(4)?),
                        folder_count: json_len(&r.get::<_, String>(5)?),
                        linked_workflow_id: r.get(6)?,
                        last_entered_at: r.get(8)?,
                        created_at: r.get(9)?,
                        updated_at: r.get(10)?,
                    },
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(7)?,
                ))
            },
        )
        .optional()?;
    let (summary, apps_json, urls_json, folders_json, snapshot_id) =
        found.ok_or_else(|| AppError::Validation(format!("场景不存在: {id}")))?;
    let mut shelf_stmt =
        conn.prepare("SELECT id FROM shelf_items WHERE scene_id = ?1 ORDER BY id")?;
    let shelf_rows = shelf_stmt.query_map(params![id], |row| row.get::<_, String>(0))?;
    let shelf_item_ids = shelf_rows.collect::<Result<Vec<_>, _>>()?;
    Ok(ScenarioDetail {
        summary,
        apps: parse_apps(&apps_json),
        urls: parse_strings(&urls_json),
        folders: parse_strings(&folders_json),
        snapshot_id,
        shelf_item_ids,
    })
}

pub fn clean_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("场景名称不能为空".into()));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation("场景名称包含不可见控制字符".into()));
    }
    Ok(trimmed.chars().take(NAME_MAX_CHARS).collect())
}

/// 图标只作短标记展示，超长一律截断，避免撑破卡片。
pub fn clean_icon(raw: &Option<String>) -> Option<String> {
    let v = raw
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.chars().any(|c| c.is_control()))?;
    Some(v.chars().take(4).collect())
}

pub fn check_limit(len: usize, max: usize, what: &str) -> AppResult<()> {
    if len > max {
        return Err(AppError::Validation(format!(
            "{what}数量超限：{len} > {max}"
        )));
    }
    Ok(())
}

/// 清单里的一条路径：非空、无控制字符、有长度上限。
/// 存在性到进入时才判定——离线盘或换机后仍能保存与编辑场景，只在启动时降级为 skipped。
pub fn clean_path(raw: &str, what: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation(format!("{what}不能为空")));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{what}包含不可见控制字符")));
    }
    if trimmed.chars().count() > PATH_MAX_CHARS {
        return Err(AppError::Validation(format!(
            "{what}过长（上限 {PATH_MAX_CHARS} 字符）"
        )));
    }
    Ok(trimmed.to_string())
}

pub fn trim_ref(raw: &Option<String>) -> Option<String> {
    raw.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// 归一化后的待写入数据（JSON 文本已就绪）。
pub struct Normalized {
    name: String,
    icon: Option<String>,
    apps_json: String,
    urls_json: String,
    folders_json: String,
    shelf_item_ids: Vec<String>,
    linked_workflow_id: Option<String>,
    snapshot_id: Option<String>,
}

/// 校验并规范化保存载荷：应用条目必须至少有 targetId 或 exePath 之一；
/// URL 走导航层同一套 `validate_url`，杜绝 `file://`、`javascript:` 之类伪装。
pub fn normalize(input: &ScenarioSaveInput) -> AppResult<Normalized> {
    let name = clean_name(&input.name)?;
    let icon = clean_icon(&input.icon);
    check_limit(input.apps.len(), MAX_APPS, "场景应用")?;
    check_limit(input.urls.len(), MAX_URLS, "场景网址")?;
    check_limit(input.folders.len(), MAX_FOLDERS, "场景目录")?;

    let mut apps: Vec<ScenarioAppTarget> = Vec::with_capacity(input.apps.len());
    for a in &input.apps {
        let target_id = trim_ref(&a.target_id);
        let exe_path = match &a.exe_path {
            Some(raw) if !raw.trim().is_empty() => Some(clean_path(raw, "应用路径")?),
            _ => None,
        };
        if target_id.is_none() && exe_path.is_none() {
            return Err(AppError::Validation(
                "应用条目需要已登记目标或可执行路径之一".into(),
            ));
        }
        apps.push(ScenarioAppTarget {
            target_id,
            exe_path,
            args: a
                .args
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(PATH_MAX_CHARS).collect()),
            display_name: a
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(NAME_MAX_CHARS).collect()),
        });
    }

    let mut urls: Vec<String> = Vec::with_capacity(input.urls.len());
    for u in &input.urls {
        let v = clean_path(u, "网址")?;
        navigation::validate_url(&v)?;
        urls.push(v);
    }

    let mut folders: Vec<String> = Vec::with_capacity(input.folders.len());
    for f in &input.folders {
        folders.push(clean_path(f, "目录")?);
    }

    let mut shelf_item_ids = Vec::with_capacity(input.shelf_item_ids.len());
    let mut seen_shelf_ids = std::collections::HashSet::new();
    for raw_id in &input.shelf_item_ids {
        let item_id = raw_id.trim();
        if item_id.is_empty() {
            return Err(AppError::Validation("暂存条目 ID 不能为空".into()));
        }
        if seen_shelf_ids.insert(item_id.to_string()) {
            shelf_item_ids.push(item_id.to_string());
        }
    }

    Ok(Normalized {
        name,
        icon,
        apps_json: serde_json::to_string(&apps)
            .map_err(|e| AppError::Validation(format!("应用清单序列化失败: {e}")))?,
        urls_json: serde_json::to_string(&urls)
            .map_err(|e| AppError::Validation(format!("网址清单序列化失败: {e}")))?,
        folders_json: serde_json::to_string(&folders)
            .map_err(|e| AppError::Validation(format!("目录清单序列化失败: {e}")))?,
        shelf_item_ids,
        linked_workflow_id: trim_ref(&input.linked_workflow_id),
        snapshot_id: trim_ref(&input.snapshot_id),
    })
}

pub fn row_exists(conn: &rusqlite::Connection, table: &str, id: &str) -> AppResult<bool> {
    let n: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {table} WHERE id = ?1"),
            params![id],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    Ok(n > 0)
}

/// 软引用完整性：工作流/现场必须真实存在。进入时的 skipped 只用于磁盘或程序消失，
/// 不用来掩盖本库里已被删除的引用。
pub fn validate_refs(conn: &rusqlite::Connection, n: &Normalized) -> AppResult<()> {
    if let Some(wf) = &n.linked_workflow_id {
        if !row_exists(conn, "workflows", wf)? {
            return Err(AppError::Validation(format!("关联工作流不存在: {wf}")));
        }
    }
    if let Some(sn) = &n.snapshot_id {
        if !row_exists(conn, "workspace_snapshots", sn)? {
            return Err(AppError::Validation(format!("关联工作现场不存在: {sn}")));
        }
    }
    Ok(())
}

pub fn validate_shelf_refs(
    conn: &rusqlite::Connection,
    scene_id: &str,
    shelf_item_ids: &[String],
) -> AppResult<()> {
    for item_id in shelf_item_ids {
        let item: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT kind, scene_id FROM shelf_items WHERE id = ?1",
                params![item_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let (kind, owner_scene_id) =
            item.ok_or_else(|| AppError::Validation(format!("暂存条目不存在: {item_id}")))?;
        if kind != "file" && kind != "folder" {
            return Err(AppError::Validation(format!(
                "只有文件和文件夹可以关联场景: {item_id}"
            )));
        }
        if owner_scene_id
            .as_deref()
            .is_some_and(|owner| owner != scene_id)
        {
            return Err(AppError::Validation(format!(
                "暂存条目已关联其他场景: {item_id}"
            )));
        }
    }
    Ok(())
}

pub fn list(db: &Db) -> AppResult<Vec<ScenarioSummary>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!("{LIST_SQL} ORDER BY updated_at DESC, id DESC"))?;
        let rows = stmt.query_map([], summary_from_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get(db: &Db, id: &str) -> AppResult<ScenarioDetail> {
    db.with_read(|conn| load_detail(conn, id))
}

/// 保存：`input.id` 为空即新建，否则整体覆盖清单（清单语义，不做局部补丁）。
/// 新建受 MAX_SCENARIOS 约束；更新保留 created_at。同名为合法用法，不加唯一约束。
pub fn save(db: &Db, input: &ScenarioSaveInput) -> AppResult<String> {
    let n = normalize(input)?;
    let now = now_iso();
    let id = trim_ref(&input.id).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    workflows::validate_scene_graph_for_scene(db, &id, n.linked_workflow_id.as_deref())?;
    let selected_shelf_ids: std::collections::HashSet<&str> =
        n.shelf_item_ids.iter().map(String::as_str).collect();
    db.with_transaction(|tx| {
        validate_refs(tx, &n)?;
        validate_shelf_refs(tx, &id, &n.shelf_item_ids)?;
        let current: Option<String> = tx
            .query_row(
                "SELECT created_at FROM scenarios WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        if current.is_none() {
            let total: i64 = tx
                .query_row("SELECT COUNT(*) FROM scenarios", [], |r| r.get(0))
                .optional()?
                .unwrap_or(0);
            if total as usize >= MAX_SCENARIOS {
                return Err(AppError::Validation(format!(
                    "场景数量已达上限 {MAX_SCENARIOS}，请先删除不用的场景"
                )));
            }
        }
        let created_at = current.unwrap_or_else(|| now.clone());
        tx.execute(
            "INSERT INTO scenarios (id, name, icon, apps_json, urls_json, folders_json,
                 linked_workflow_id, snapshot_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               icon = excluded.icon,
               apps_json = excluded.apps_json,
               urls_json = excluded.urls_json,
               folders_json = excluded.folders_json,
               linked_workflow_id = excluded.linked_workflow_id,
               snapshot_id = excluded.snapshot_id,
               updated_at = excluded.updated_at",
            params![
                id,
                n.name,
                n.icon,
                n.apps_json,
                n.urls_json,
                n.folders_json,
                n.linked_workflow_id,
                n.snapshot_id,
                created_at,
                now
            ],
        )?;

        let previous_shelf_ids = {
            let mut stmt = tx.prepare("SELECT id FROM shelf_items WHERE scene_id = ?1")?;
            let rows = stmt.query_map(params![id], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        for previous_id in previous_shelf_ids {
            if !selected_shelf_ids.contains(previous_id.as_str()) {
                tx.execute(
                    "UPDATE shelf_items SET scene_id = NULL, updated_at = ?1
                     WHERE id = ?2 AND scene_id = ?3",
                    params![now, previous_id, id],
                )?;
            }
        }
        for item_id in &n.shelf_item_ids {
            tx.execute(
                "UPDATE shelf_items SET scene_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![id, now, item_id],
            )?;
        }
        Ok(())
    })?;
    Ok(id)
}

pub fn delete(db: &Db, id: &str) -> AppResult<()> {
    delete_with_gate(global_enter_gate(), db, id)
}

/// 删除守卫：目标场景正在进入时先请求取消，最多等 2s；仍未退出则冲突且不删除。
/// 其他场景在途不影响本删除。等待后槽被同场景重新占用同样按冲突处理（可重试）。
pub fn delete_with_gate(gate: &ScenarioEnterGate, db: &Db, id: &str) -> AppResult<()> {
    delete_guarded(gate, db, id, DELETE_ENTER_WAIT)
}

pub fn delete_guarded(
    gate: &ScenarioEnterGate,
    db: &Db,
    id: &str,
    wait: Duration,
) -> AppResult<()> {
    if gate.status().is_some_and(|busy| busy == id) {
        gate.request_cancel(id);
        if !gate.wait_released(id, wait) || gate.status().is_some_and(|busy| busy == id) {
            return Err(AppError::Conflict(
                "场景正在进入中，已请求取消但尚未退出；请稍后重试删除".into(),
            ));
        }
    }
    db.with_transaction(|tx| {
        if tx.execute("DELETE FROM scenarios WHERE id = ?1", params![id])? == 0 {
            return Err(AppError::Validation(format!("场景不存在: {id}")));
        }
        tx.execute(
            "UPDATE shelf_items SET scene_id = NULL, updated_at = ?1 WHERE scene_id = ?2",
            params![now_iso(), id],
        )?;
        // 提醒联动随目标一并清理（v41）：避免通知卡继续出现失效的「进入场景」。
        tx.execute(
            "DELETE FROM task_reminder_links WHERE target_kind = 'scene' AND target_id = ?1",
            params![id],
        )?;
        Ok(())
    })
}

/// 复制为一个新场景（名称加「副本」后缀）：清单与两个软引用一并复制，
/// `last_entered_at` 不带走——副本还没被进过。
pub fn duplicate(db: &Db, id: &str) -> AppResult<String> {
    let now = now_iso();
    let new_id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let name: String = tx
            .query_row(
                "SELECT name FROM scenarios WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::Validation(format!("场景不存在: {id}")))?;
        // 复制同样是新建场景，必须与 save 共用同一数量上限，否则可无限绕过。
        let total: i64 = tx
            .query_row("SELECT COUNT(*) FROM scenarios", [], |r| r.get(0))
            .optional()?
            .unwrap_or(0);
        if total as usize >= MAX_SCENARIOS {
            return Err(AppError::Validation(format!(
                "场景数量已达上限 {MAX_SCENARIOS}，请先删除不用的场景"
            )));
        }
        let base: String = name
            .chars()
            .take(NAME_MAX_CHARS.saturating_sub(3))
            .collect();
        let copy_name = format!("{base} 副本");
        tx.execute(
            "INSERT INTO scenarios (id, name, icon, apps_json, urls_json, folders_json,
                 linked_workflow_id, snapshot_id, created_at, updated_at)
             SELECT ?1, ?2, icon, apps_json, urls_json, folders_json,
                    linked_workflow_id, snapshot_id, ?3, ?3
             FROM scenarios WHERE id = ?4",
            params![new_id, copy_name, now, id],
        )?;
        tx.commit()?;
        Ok(())
    })?;
    Ok(new_id)
}

pub fn navigate_and_report(
    db: &Db,
    app: &AppHandle,
    kind: &str,
    label: String,
    target_id: &str,
) -> ScenarioEnterItemResult {
    let res = router::navigate(db, app, target_id, &NavigateOptions::default());
    if res.success {
        ScenarioEnterItemResult::ok(kind, label)
    } else {
        ScenarioEnterItemResult::failed(
            kind,
            label,
            res.reason.unwrap_or_else(|| "导航层未给出原因".into()),
        )
    }
}

/// 应用条目：已登记目标优先；目标已被删除但有 exe 路径时按路径重建目标；
/// 两者都没有或程序文件不存在 → skipped（不是 failed：用户能一眼看出该改哪一条）。
pub fn enter_app(db: &Db, app: &AppHandle, a: &ScenarioAppTarget) -> ScenarioEnterItemResult {
    let label = app_label(a);
    if let Some(tid) = &a.target_id {
        match target_resolver::get_target(db, tid) {
            Ok(Some(t)) => return navigate_and_report(db, app, "app", label, &t.id),
            Ok(None) => {
                let fallback = a.exe_path.as_deref().unwrap_or("").trim();
                if fallback.is_empty() {
                    return ScenarioEnterItemResult::skipped(
                        "app",
                        label,
                        "导航目标已被删除，请重新选择应用",
                    );
                }
            }
            Err(e) => return ScenarioEnterItemResult::failed("app", label, e.to_string()),
        }
    }
    let exe = match a.exe_path.as_deref() {
        Some(e) if !e.trim().is_empty() => e.trim().to_string(),
        _ => return ScenarioEnterItemResult::skipped("app", label, "缺少可执行路径"),
    };
    if !Path::new(&exe).exists() {
        return ScenarioEnterItemResult::skipped("app", label, "程序文件不存在");
    }
    let input = target_resolver::TargetInput {
        target_type: "application".into(),
        display_name: label.clone(),
        exe_path: exe.clone(),
        launch_args: a.args.clone().unwrap_or_default(),
        ..Default::default()
    };
    match target_resolver::save_target(db, &input) {
        Ok(t) => navigate_and_report(db, app, "app", label, &t.id),
        Err(e) => ScenarioEnterItemResult::failed("app", label, e.to_string()),
    }
}

pub fn app_label(a: &ScenarioAppTarget) -> String {
    if let Some(n) = a.display_name.as_deref() {
        if !n.trim().is_empty() {
            return n.trim().to_string();
        }
    }
    if let Some(e) = a.exe_path.as_deref() {
        if let Some(stem) = Path::new(e).file_stem().and_then(|s| s.to_str()) {
            if !stem.is_empty() {
                return stem.to_string();
            }
        }
    }
    a.target_id.clone().unwrap_or_else(|| "应用".into())
}

/// 网址 / 目录条目：与现场恢复同一条路——落一个常规导航目标再交给 router。
pub fn enter_path_entry(
    db: &Db,
    app: &AppHandle,
    kind: &str,
    value: &str,
) -> ScenarioEnterItemResult {
    let (target_type, label) = match kind {
        "url" => ("url", value.to_string()),
        _ => ("directory", Path::new(value).to_string_lossy().into_owned()),
    };
    if target_type == "directory" && !Path::new(value).is_dir() {
        return ScenarioEnterItemResult::skipped(kind, label, "目录不存在");
    }
    let mut input = target_resolver::TargetInput {
        target_type: target_type.to_string(),
        display_name: label.clone(),
        ..Default::default()
    };
    if kind == "url" {
        input.url = value.to_string();
    } else {
        input.path = value.to_string();
    }
    match target_resolver::save_target(db, &input) {
        Ok(t) => navigate_and_report(db, app, kind, label, &t.id),
        Err(e) => ScenarioEnterItemResult::failed(kind, label, e.to_string()),
    }
}
