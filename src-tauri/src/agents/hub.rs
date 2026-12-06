//! 事件总线、快照、通知回填与适配器接口。

use super::*;

/// 前端快照。
#[derive(Debug, Clone, Serialize)]
pub struct AgentSnapshot {
    pub sources: Vec<AgentSource>,
    pub instances: Vec<AgentInstance>,
    pub sessions: Vec<AgentSnapshotSession>,
    pub runs: Vec<AgentRun>,
    pub live_summary: AgentLiveSummary,
}

/// 快照会话的有限实时计数，不扩展数据库通用 AgentSession 模型。
#[derive(Debug, Clone, Serialize)]
pub struct AgentSnapshotSession {
    pub id: String,
    pub source_id: String,
    pub external_id: String,
    pub title: String,
    pub status: String,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub last_run_id: Option<String>,
    pub instance_id: Option<String>,
    pub live_run_count: i64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct AgentLiveCounts {
    pub session_total: i64,
    pub active_session_total: i64,
    pub run_total: i64,
    pub running: i64,
    pub waiting: i64,
    pub failed: i64,
    pub disconnected: i64,
}

/// 全量实时计数与有界明细分开；截断时用 next_cursor 继续 liveOnly 会话分页。
#[derive(Debug, Clone, Default, Serialize)]
pub struct AgentLiveSummary {
    pub session_total: i64,
    pub active_session_total: i64,
    pub run_total: i64,
    pub running: i64,
    pub waiting: i64,
    pub failed: i64,
    pub disconnected: i64,
    pub by_source: std::collections::BTreeMap<String, AgentLiveCounts>,
    pub sessions_truncated: bool,
    pub runs_truncated: bool,
    pub next_cursor: Option<String>,
}

/// 积压重放停止多久后汇总：持续到达的积压只合并成一张卡，不按批次拆分。
const BACKFILL_DIGEST_QUIET: std::time::Duration = std::time::Duration::from_secs(3);
/// 汇总去重集合上限（超出只影响卡内计数，不阻塞摄入）。
const BACKFILL_DIGEST_MAX_SESSIONS: usize = 1024;
const BACKFILL_DIGEST_MAX_SOURCES: usize = 32;

/// 是否计入「离开期间补录」汇总：只有真实来源、首次受理的历史补录事件。
/// 去重命中（同一事件重复重放）与自测/压测/模拟/人工来源一律不计。
pub fn backfill_digest_eligible(outcome: &IngestOutcome) -> bool {
    outcome.backfill && !outcome.deduplicated && outcome.origin.is_real()
}

/// 离开期间（离线积压）补录汇总。
///
/// 历史补录逐条静默，只在积压停止后弹一张摘要卡，回答「我不在时 Agent 干了什么」：
/// 会话数、完成/失败/等待次数、事件总数。只统计真实来源，不统计去重命中的事件；
/// 用户关闭 Agent 通知或静音时整批丢弃（不消耗通知额度）。
#[derive(Default)]
pub struct BackfillDigest {
    pub(crate) sources: std::collections::BTreeSet<String>,
    pub(crate) sessions: std::collections::HashSet<String>,
    pub(crate) completed: u32,
    pub(crate) failed: u32,
    pub(crate) waiting: u32,
    pub(crate) events: u64,
    pub(crate) since: Option<String>,
    pub(crate) until: Option<String>,
    pub(crate) last_at: Option<Instant>,
}

impl BackfillDigest {
    fn is_empty(&self) -> bool {
        self.events == 0
    }

    /// 累计一条已经落库的历史补录事件（调用方保证 !deduplicated && origin=real）。
    pub(crate) fn record(&mut self, ev: &AgentEvent, outcome: &IngestOutcome) {
        self.events += 1;
        if self.sources.len() < BACKFILL_DIGEST_MAX_SOURCES {
            self.sources.insert(ev.source_id.clone());
        }
        if !outcome.session_row_id.is_empty() && self.sessions.len() < BACKFILL_DIGEST_MAX_SESSIONS
        {
            self.sessions.insert(outcome.session_row_id.clone());
        }
        match outcome.state {
            AgentState::Completed => self.completed += 1,
            AgentState::Failed => self.failed += 1,
            AgentState::Waiting => self.waiting += 1,
            _ => {}
        }
        if let Some(ts) = ev.occurred_at.as_deref().filter(|t| !t.is_empty()) {
            if self.since.as_deref().map(|s| ts < s).unwrap_or(true) {
                self.since = Some(ts.to_string());
            }
            if self.until.as_deref().map(|s| ts > s).unwrap_or(true) {
                self.until = Some(ts.to_string());
            }
        }
        self.last_at = Some(Instant::now());
    }

    /// 积压是否已经安静下来（可以汇总）。
    pub(crate) fn take_if_quiet(&mut self, quiet: std::time::Duration) -> Option<BackfillDigest> {
        if self.is_empty() {
            return None;
        }
        if self.last_at.map(|t| t.elapsed() < quiet).unwrap_or(false) {
            return None;
        }
        Some(std::mem::take(self))
    }

    /// 汇总卡文案：标题点名来源，正文只报可复核的计数，不推断任务成败。
    pub(crate) fn text(&self, source_names: &[String]) -> (String, String) {
        let title = match source_names {
            [] => "离开期间补录".to_string(),
            [one] => format!("{} 离开期间补录", one),
            many => format!("{} 等 {} 个 Agent 离开期间补录", many[0], many.len()),
        };
        let mut parts: Vec<String> = vec![format!("{} 个会话", self.sessions.len())];
        // 计数口径是**事件次数**（Agent 在离开期间真实上报的次数），不是面板里的轮次行数：
        // 积压乱序时同一轮可能被折叠为一条历史，用「次」避免与面板轮次对不上。
        if self.completed > 0 {
            parts.push(format!("完成 {} 次", self.completed));
        }
        if self.failed > 0 {
            parts.push(format!("失败 {} 次", self.failed));
        }
        if self.waiting > 0 {
            parts.push(format!("等待处理 {} 次", self.waiting));
        }
        parts.push(format!("共 {} 条事件，已归入 Agent 历史", self.events));
        (title, parts.join(" · "))
    }
}

/// 事件总线：Adapter 与 UI 之间的唯一通道。
pub struct AgentHub {
    app: AppHandle,
    db: Arc<Db>,
    /// 跨批次 OS 通知限流/合并状态（静音时不消耗额度）。
    notify_gate: std::sync::Mutex<NotifyGate>,
    /// 离开期间补录汇总（积压安静后只弹一张摘要卡）。
    backfill_digest: std::sync::Mutex<BackfillDigest>,
}

impl AgentHub {
    pub fn new(app: AppHandle, db: Arc<Db>) -> Self {
        Self {
            app,
            db,
            notify_gate: std::sync::Mutex::new(NotifyGate::new()),
            backfill_digest: std::sync::Mutex::new(BackfillDigest::default()),
        }
    }

    pub fn db(&self) -> &Db {
        &self.db
    }

    pub fn db_arc(&self) -> Arc<Db> {
        self.db.clone()
    }

    pub fn app(&self) -> &AppHandle {
        &self.app
    }

    /// 接入一个事件：单一事务（会话/轮次/事件/通知记录一起提交或一起回滚）。
    /// transport 由调用方（Adapter）按接入入口确定，客户端声明不采信。
    /// 注意：高吞吐入口（HTTP/文件/插件）统一走 `pipeline::IngestPipeline`，
    /// 本方法保留给低频率调试/模拟路径。
    pub fn ingest(&self, ev: &AgentEvent, transport: Transport) -> AppResult<String> {
        let outcomes = self.commit_events(&[(ev.clone(), transport)])?;
        let run_row_id = outcomes
            .first()
            .map(|o| o.run_row_id.clone())
            .unwrap_or_default();
        self.after_batch(std::slice::from_ref(ev), &outcomes);
        Ok(run_row_id)
    }

    /// 批量接入：所有事件在同一个事务内处理，任一失败整体回滚（全成功/全失败）。
    /// 返回实际写入的事件结果；Err 表示一个都没写入。
    pub fn ingest_batch(
        &self,
        events: &[AgentEvent],
        transport: Transport,
    ) -> AppResult<Vec<IngestOutcome>> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        let items: Vec<(AgentEvent, Transport)> =
            events.iter().cloned().map(|e| (e, transport)).collect();
        let outcomes = self.commit_events(&items)?;
        self.after_batch(events, &outcomes);
        Ok(outcomes)
    }

    /// 只写库、不产生任何 UI/托盘/OS 副作用（供接入管线批量调用）。
    /// 每个事件可带不同 transport（同一批可混合 HTTP/文件来源）。
    pub(crate) fn commit_events(
        &self,
        items: &[(AgentEvent, Transport)],
    ) -> AppResult<Vec<IngestOutcome>> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let now = now_iso();
        self.db.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            let mut outs = Vec::with_capacity(items.len());
            for (ev, transport) in items {
                outs.push(ingest_core(&tx, ev, &now, *transport)?);
            }
            tx.commit()?;
            Ok::<_, AppError>(outs)
        })
    }

    /// 提交后的副作用：OS 通知（聚合）+ 一次广播 + 一次托盘刷新（绝不放进事务）。
    /// 批量事件不再逐条广播/逐条查托盘，避免 100 事件 → 100 次快照请求/4×100 次查询。
    pub(crate) fn after_batch(&self, events: &[AgentEvent], outcomes: &[IngestOutcome]) {
        if outcomes.is_empty() {
            return;
        }
        // 历史补录汇总：逐条静默，只在积压停止后（调度器 flush）弹一张摘要卡。
        self.record_backfill(events, outcomes);
        // 统一音频服务事件：与「是否弹系统通知/是否合并弹窗」解耦，覆盖全部真实状态迁移
        // （含默认关闭的 started/disconnected），前端负责去重、合并、限流与优先级。
        // 优先用 notification_history.id 作为事件唯一标识；无通知的状态（如 running）
        // 用轮次 + 状态迁移生成唯一 ID，避免按文本去重。
        let audio_items: Vec<serde_json::Value> = outcomes
            .iter()
            // 历史补录不播语音：几小时前的积压不应在应用启动后逐条出声。
            .filter(|o| !o.deduplicated && !o.late && !o.backfill)
            .filter_map(|o| {
                let kind = match o.state {
                    AgentState::Running if o.prev_state != Some(AgentState::Running) => {
                        "agent_started"
                    }
                    AgentState::Waiting => "agent_waiting",
                    AgentState::Failed => "agent_failed",
                    AgentState::Completed => "agent_done",
                    AgentState::Disconnected => "agent_disconnected",
                    _ => return None,
                };
                let (event_id, source_name, task_title): (String, Option<String>, Option<String>) =
                    match o.notification.as_ref() {
                        Some(n) => (
                            n.nh_id.clone(),
                            Some(n.source_name.clone()),
                            n.task_title.clone(),
                        ),
                        None => (
                            format!("run:{}:{}:{}", o.run_row_id, kind, uuid::Uuid::new_v4()),
                            None,
                            None,
                        ),
                    };
                Some(serde_json::json!({
                    "eventId": event_id,
                    "kind": kind,
                    "sourceName": source_name,
                    "taskTitle": task_title,
                }))
            })
            .collect();
        if !audio_items.is_empty() {
            // 只发主窗口：其他 WebView（通知/菜单/微件）不作为音频调度者，
            // 避免同一事件在多窗口重复播放。
            let _ = self.app.emit_to(
                "main",
                "audio-event",
                serde_json::json!({ "items": audio_items }),
            );
        }

        let has_notification = outcomes.iter().any(|o| o.notification.is_some());
        if has_notification {
            let items: Vec<NotifyItem> = outcomes
                .iter()
                .filter_map(|o| o.notification.as_ref())
                .map(|n| {
                    NotifyItem::new(&n.kind, &n.title, &n.body)
                        .with_ref(n.run_id.clone(), n.source_id.clone(), n.session_id.clone())
                        .with_detail(n.detail.clone())
                })
                .collect();
            self.notify_agent_popups(&items);
        }
        if has_notification {
            let _ = self.app.emit("notification", ());
        }

        let changed = outcomes.iter().any(|o| !o.deduplicated);
        let late = outcomes.iter().any(|o| o.late);
        let mut states = serde_json::Map::new();
        for o in outcomes {
            let key = o.state.as_str();
            let n = states.get(key).and_then(|v| v.as_u64()).unwrap_or(0);
            states.insert(key.to_string(), serde_json::json!(n + 1));
        }
        let mut sources: Vec<&str> = Vec::new();
        for ev in events {
            if !sources.contains(&ev.source_id.as_str()) {
                sources.push(ev.source_id.as_str());
            }
        }
        let last = outcomes.last();
        let _ = self.app.emit(
            "agent-changed",
            serde_json::json!({
                "source_id": events.last().map(|e| e.source_id.as_str()).unwrap_or(""),
                "sources": sources,
                "session_id": events.last().map(|e| e.session_id.as_str()).unwrap_or(""),
                "run_id": last.map(|o| o.run_row_id.clone()),
                "state": last.map(|o| o.state.as_str()),
                "states": states,
                "batch": outcomes.len(),
                "changed": changed,
                "deduplicated": !changed,
                "late": late,
            }),
        );
        if changed {
            self.update_tray();
        }
    }

    /// OS 通知（调用方已按设置过滤）。
    ///
    /// 直接发 WinRT toast，不经 notify-rust：后者会给每条 toast 注册
    /// on_activated/on_dismissed 回调，Toast 在操作中心存续期间这些 COM 回调
    /// 把句柄与原生内存留在本进程，随通知条数线性累积（实测 ≈3 句柄/23KB 一条）。
    fn show_os_notification(&self, title: &str, body: &str) {
        // 系统 Toast 交给 Shell，无法由 Win32 独立桌面隔离；自动验收只保留应用内提醒窗。
        if crate::headless_ui() || std::env::var_os("TASK_DOCK_ACCEPTANCE_DESKTOP").is_some() {
            return;
        }
        NOTIFY_ATTEMPTED.fetch_add(1, Ordering::Relaxed);
        let result = tauri_winrt_notification::Toast::new(&self.toast_app_id())
            .title(title)
            .text1(body)
            .show()
            .map_err(|e| e.to_string());
        match result {
            Ok(()) => {
                NOTIFY_SUCCEEDED.fetch_add(1, Ordering::Relaxed);
            }
            Err(e) => {
                NOTIFY_FAILED.fetch_add(1, Ordering::Relaxed);
                // warn 级 + 错误原文：通知历史已提交不受影响，失败可通过
                // notification_stats()（attempted/succeeded/failed）复核；
                // 权限拒绝等环境问题不计为「已展示」，也不重试。
                tracing::warn!("OS 通知发送失败（不影响事件落库）: {}", e);
            }
        }
    }

    /// 与 tauri-plugin-notification 一致的 AppUserModelID 选择：
    /// 开发/便携构建（target/debug|release）没有已注册的 AUMID，回退到 PowerShell。
    fn toast_app_id(&self) -> String {
        let dev = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .is_some_and(|d| d.ends_with("target\\debug") || d.ends_with("target\\release"));
        if dev {
            tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
        } else {
            self.app.config().identifier.clone()
        }
    }

    #[allow(dead_code)]
    fn source_display_name(&self, id: &str) -> String {
        self.db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT display_name FROM agent_sources WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(AppError::from)
            })
            .ok()
            .flatten()
            .unwrap_or_else(|| id.to_string())
    }

    /// OS 通知（设置开关 + 免打扰过滤；仅数据库已提交后调用）。
    fn show_notification(&self, kind: &str, title: &str, body: &str) {
        let settings = crate::db::Settings::load(&self.db).unwrap_or_default();
        let allowed = match kind {
            "reminder" => settings.notify_reminder,
            _ => settings.notify_agent,
        };
        if allowed && !settings.notify_muted {
            self.show_os_notification(title, body);
        }
        let _ = self.app.emit("notification", ());
    }

    /// 调度器周期调用：窗口结束后补发被抑制通知的汇总摘要。
    /// 静音/关闭时不消耗额度，也不弹摘要。
    pub fn flush_notification_digest(&self) {
        let settings = crate::db::Settings::load(&self.db).unwrap_or_default();
        if settings.notify_muted || (!settings.notify_agent && !settings.notify_reminder) {
            return;
        }
        let policy = NotificationPolicy::from_settings(&settings);
        let popup = self
            .notify_gate
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .flush(std::time::Instant::now(), &policy);
        if let Some(p) = popup {
            self.deliver_popups(vec![p]);
        }
    }

    /// 历史补录累计：只收真实来源、非去重命中的补录事件；逐条静默，等待 quiet 后汇总。
    fn record_backfill(&self, events: &[AgentEvent], outcomes: &[IngestOutcome]) {
        let mut digest = self
            .backfill_digest
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for (idx, outcome) in outcomes.iter().enumerate() {
            if !backfill_digest_eligible(outcome) {
                continue;
            }
            let Some(ev) = events.get(idx) else {
                continue;
            };
            digest.record(ev, outcome);
        }
    }

    /// 调度器周期调用：积压停止 `BACKFILL_DIGEST_QUIET` 后，把「离开期间」补录合并成一张摘要卡。
    /// 只在真实来源、通知开关开启且未静音时送达；关闭时整批丢弃，不消耗额度。
    /// 摘要绕过 NotifyGate 的弹窗额度（它本身就是限流摘要，且不逐条打扰）。
    pub fn flush_backfill_digest(&self) {
        let snapshot = {
            let mut digest = self
                .backfill_digest
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            digest.take_if_quiet(BACKFILL_DIGEST_QUIET)
        };
        let Some(snapshot) = snapshot else {
            return;
        };
        let settings = crate::db::Settings::load(&self.db).unwrap_or_default();
        if !settings.notify_agent || settings.notify_muted {
            return;
        }
        let mut names: Vec<String> = Vec::new();
        for source_id in &snapshot.sources {
            let name = self
                .db
                .with_read(|conn| {
                    conn.query_row(
                        "SELECT display_name FROM agent_sources WHERE id = ?1",
                        rusqlite::params![source_id],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(AppError::from)
                })
                .ok()
                .flatten()
                .unwrap_or_else(|| source_id.clone());
            if !names.contains(&name) {
                names.push(name);
            }
        }
        let (title, body) = snapshot.text(&names);
        // 汇总进通知收件箱（一条），再送展示窗口：
        // 展示失败不影响历史，通知历史已在事务内落库（不重试、不伪造成功）。
        let occurrence = format!(
            "backfill:{}:{}",
            snapshot.since.as_deref().unwrap_or(""),
            snapshot.until.as_deref().unwrap_or("")
        );
        let inserted = self
            .db
            .with_conn(|conn| {
                conn.execute(
                    "INSERT OR IGNORE INTO notification_history
                       (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin)
                     VALUES (?1, 'digest', ?2, ?3, NULL, NULL, ?4, 0, ?5, 'real')",
                    rusqlite::params![
                        uuid::Uuid::new_v4().to_string(),
                        title,
                        body,
                        occurrence,
                        now_iso(),
                    ],
                )
                .map(|n| n > 0)
                .map_err(AppError::from)
            })
            .unwrap_or(false);
        if inserted {
            let _ = self.app.emit("notification", ());
        }
        let item = NotifyItem::new("digest", &title, &body);
        self.deliver_popups(vec![Popup::from_item(&item, now_iso())]);
    }

    /// Agent 状态通知弹窗：跨批次共用同一窗口额度（等待/失败优先，完成合并）。
    /// 静音或关闭 Agent 通知时不消耗额度。
    pub fn notify_agent_popups(&self, items: &[NotifyItem]) -> usize {
        let settings = crate::db::Settings::load(&self.db).unwrap_or_default();
        if !settings.notify_agent || settings.notify_muted {
            return 0;
        }
        self.plan_popups(items, &settings)
    }

    /// 任务提醒弹窗：与 Agent 通知共用同一窗口额度，
    /// 避免一批到期提醒在同一秒内刷屏（通知历史仍逐条落库）。
    pub fn notify_reminder_popups(&self, items: &[NotifyItem]) -> usize {
        let settings = crate::db::Settings::load(&self.db).unwrap_or_default();
        if !settings.notify_reminder || settings.notify_muted {
            return 0;
        }
        self.plan_popups(items, &settings)
    }

    fn plan_popups(&self, items: &[NotifyItem], settings: &crate::db::Settings) -> usize {
        if items.is_empty() {
            return 0;
        }
        let policy = NotificationPolicy::from_settings(settings);
        let popups = self
            .notify_gate
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .plan(std::time::Instant::now(), &policy, items);
        let shown = popups.len();
        self.deliver_popups(popups);
        shown
    }

    /// 送达一批已放行的弹窗：优先自定义通知窗口（六状态液态玻璃模板），
    /// 窗口不存在或发送失败才回退 OS toast。两条路径互斥，绝不重复发送；
    /// 通知历史已在 ingest 事务内落库，与展示成败无关（失败不重试，计数可见）。
    fn deliver_popups(&self, popups: Vec<Popup>) {
        if popups.is_empty() || crate::headless_ui() {
            return;
        }
        if !crate::notification_window::show_cards(&self.app, &popups) {
            for p in &popups {
                self.show_os_notification(&p.title, &p.body);
            }
        }
    }

    /// 写通知历史（带去重）；返回是否实际写入（供非 ingest 场景，如提醒调度）。
    #[allow(dead_code)]
    pub fn push_notification(
        &self,
        kind: &str,
        title: &str,
        body: &str,
        ref_type: Option<&str>,
        ref_id: Option<&str>,
        occurrence: Option<&str>,
    ) -> bool {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        let inserted = self
            .db
            .with_conn(|conn| {
                conn.execute(
                    "INSERT OR IGNORE INTO notification_history
                       (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8)",
                    rusqlite::params![id, kind, title, body, ref_type, ref_id, occurrence, now],
                )
                .map(|n| n > 0)
                .map_err(AppError::from)
            })
            .unwrap_or(false);
        if inserted {
            self.show_notification(kind, title, body);
        }
        inserted
    }

    /// 过期状态清理：长时间无更新的活跃轮次标记为 disconnected（不推断任务成败）。
    pub fn cleanup_stale(&self) -> AppResult<usize> {
        let settings = crate::db::Settings::load(&self.db).unwrap_or_default();
        let stale_minutes = settings.stale_run_minutes.max(1) as i64;
        let stale = self
            .db
            .with_conn(|conn| cleanup_stale_core(conn, stale_minutes))?;
        let notified = stale;
        if !notified.is_empty() {
            // 单轮次时查会话并复用于通知跳转与事件载荷；多来源汇总不绑定单一会话。
            let single_run_session: Option<String> = if notified.len() == 1 {
                let (run_id, _) = &notified[0];
                self.db
                    .with_read(|conn| {
                        conn.query_row(
                            "SELECT session_id FROM agent_runs WHERE id = ?1",
                            rusqlite::params![run_id],
                            |r| r.get::<_, String>(0),
                        )
                        .optional()
                        .map_err(AppError::from)
                    })
                    .ok()
                    .flatten()
            } else {
                None
            };
            // 单轮次断连携带跳转元数据（run → source/session）供通知窗口「查看详情」；
            // 多条合并为一条汇总时不绑定单一对象，跳转落到 Agent 面板。
            let item = if notified.len() == 1 {
                let (run_id, source_id) = &notified[0];
                NotifyItem::new(
                    "agent_disconnected",
                    "Agent 连接中断",
                    "1 个 Agent 轮次长时间无心跳，已标记为断开（不推断任务成败）",
                )
                .with_ref(
                    Some(run_id.clone()),
                    Some(source_id.clone()),
                    single_run_session.clone(),
                )
            } else {
                NotifyItem::new(
                    "agent_disconnected",
                    "Agent 连接中断",
                    &format!(
                        "{} 个 Agent 轮次长时间无心跳，已标记为断开（不推断任务成败）",
                        notified.len()
                    ),
                )
            };
            self.notify_agent_popups(&[item]);
            // 断连汇总同样进入统一音频服务的真实事件队列（默认开关关闭）。
            let _ = self.app.emit_to(
                "main",
                "audio-event",
                serde_json::json!({
                    "items": [{
                        "eventId": format!("stale:{}", uuid::Uuid::new_v4()),
                        "kind": "agent_disconnected",
                        "sourceName": null,
                        "taskTitle": null,
                    }]
                }),
            );
            let _ = self.app.emit(
                "agent-changed",
                stale_cleanup_payload(&notified, single_run_session.as_deref().unwrap_or("")),
            );
            self.update_tray();
        }
        Ok(notified.len())
    }

    /// 异常重启恢复：Task Dock 重启时，把重启前遗留的活跃轮次按失联规则归位。
    /// （重启期间 Agent 可能已停止；未超阈值的不动，等待后续事件或 stale 清理。）
    pub fn recover_after_restart(&self) -> AppResult<usize> {
        self.cleanup_stale()
    }

    pub fn snapshot(&self) -> AppResult<AgentSnapshot> {
        snapshot_query(&self.db)
    }

    /// 当前最需要关注的 Agent 状态（托盘图标用）。
    pub fn worst_state(&self) -> AgentState {
        worst_state_query(&self.db)
    }
}

/// 单个只读快照：四张表在同一个读事务内取，避免与写入并发时的跨表不一致，
/// 且只占用读连接池，不与事件批量写入争抢唯一写锁。
pub(crate) fn snapshot_query(db: &Db) -> AppResult<AgentSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        // 同一快照共用一个近期窗口边界，避免查询跨过一小时边界时计数与明细不一致。
        let cutoff = (Utc::now() - Duration::hours(1)).to_rfc3339();
        let live_run = history::live_run_sql_at("r", "datetime(?1)");
        let live_session = history::live_session_sql_at("s", "datetime(?1)");
        let session_filter = format!(
            "s.origin = 'real' AND s.source_id IN (SELECT id FROM agent_sources WHERE hidden = 0) \
             AND {live_session}"
        );
        let session_window = format!(
            "SELECT s.id FROM agent_sessions s WHERE {session_filter} \
             ORDER BY s.last_seen_at DESC, s.id DESC LIMIT 200"
        );
        let mut stmt = tx.prepare(
            "SELECT id, display_name, kind, enabled, verified, homepage, note, config, created_at, updated_at
             FROM agent_sources WHERE hidden = 0 ORDER BY id",
        )?;
            let sources = stmt
                .query_map([], |r| {
                    Ok(AgentSource {
                        id: r.get(0)?,
                        display_name: r.get(1)?,
                        kind: r.get(2)?,
                        enabled: r.get::<_, i64>(3)? != 0,
                        verified: r.get::<_, i64>(4)? != 0,
                        homepage: r.get(5)?,
                        note: r.get(6)?,
                        config: serde_json::from_str(&r.get::<_, String>(7)?)
                            .unwrap_or(serde_json::Value::Null),
                        created_at: r.get(8)?,
                        updated_at: r.get(9)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            let mut stmt = tx.prepare(&format!(
                "SELECT s.source_id, COUNT(DISTINCT r.session_id),
                        COUNT(DISTINCT CASE WHEN r.status IN ('running','waiting') THEN r.session_id END),
                        COUNT(*), SUM(r.status = 'running'), SUM(r.status = 'waiting'),
                        SUM(r.status = 'failed'), SUM(r.status = 'disconnected')
                 FROM agent_runs r JOIN agent_sessions s ON s.id = r.session_id
                 JOIN agent_sources src ON src.id = s.source_id
                 WHERE r.origin = 'real' AND s.origin = 'real' AND src.hidden = 0
                   AND ({live_run}) GROUP BY s.source_id"
            ))?;
            let rows = stmt.query_map([&cutoff], |r| {
                Ok((r.get::<_, String>(0)?, AgentLiveCounts {
                    session_total: r.get(1)?,
                    active_session_total: r.get(2)?,
                    run_total: r.get(3)?,
                    running: r.get(4)?,
                    waiting: r.get(5)?,
                    failed: r.get(6)?,
                    disconnected: r.get(7)?,
                }))
            })?;
            let mut live_summary = AgentLiveSummary::default();
            for row in rows {
                let (source, counts) = row?;
                live_summary.session_total += counts.session_total;
                live_summary.active_session_total += counts.active_session_total;
                live_summary.run_total += counts.run_total;
                live_summary.running += counts.running;
                live_summary.waiting += counts.waiting;
                live_summary.failed += counts.failed;
                live_summary.disconnected += counts.disconnected;
                live_summary.by_source.insert(source, counts);
            }
            drop(stmt);
            let mut stmt = tx.prepare(&format!(
                "SELECT id, source_id, instance_key, display_name, exe_path, first_seen_at, last_seen_at
                 FROM agent_instances WHERE origin = 'real'
                   AND source_id IN (SELECT id FROM agent_sources WHERE hidden = 0)
                 ORDER BY CASE WHEN id IN (
                    SELECT s.instance_id FROM agent_sessions s WHERE {session_filter}
                    ORDER BY s.last_seen_at DESC, s.id DESC LIMIT 200
                 ) THEN 0 ELSE 1 END, last_seen_at DESC, id DESC LIMIT 200"
            ))?;
            let instances = stmt
                .query_map([&cutoff], |r| {
                    Ok(AgentInstance {
                        id: r.get(0)?,
                        source_id: r.get(1)?,
                        instance_key: r.get(2)?,
                        display_name: r.get(3)?,
                        exe_path: r.get(4)?,
                        first_seen_at: r.get(5)?,
                        last_seen_at: r.get(6)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            let mut stmt = tx.prepare(&format!(
                "SELECT s.id, s.source_id, s.external_id, s.title, s.status, s.first_seen_at,
                        s.last_seen_at, s.last_run_id, s.instance_id,
                        (SELECT COUNT(*) FROM agent_runs r
                         WHERE r.session_id = s.id AND r.origin = 'real' AND ({live_run}))
                 FROM agent_sessions s WHERE {session_filter}
                 ORDER BY s.last_seen_at DESC, s.id DESC LIMIT 200"
            ))?;
            let sessions = stmt
                .query_map([&cutoff], |r| {
                    Ok(AgentSnapshotSession {
                        id: r.get(0)?,
                        source_id: r.get(1)?,
                        external_id: r.get(2)?,
                        title: r.get(3)?,
                        status: r.get(4)?,
                        first_seen_at: r.get(5)?,
                        last_seen_at: r.get(6)?,
                        last_run_id: r.get(7)?,
                        instance_id: r.get(8)?,
                        live_run_count: r.get(9)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            let mut stmt = tx.prepare(&format!(
                "WITH visible_sessions AS ({session_window}),
                 ranked_runs AS (
                    SELECT r.*, ROW_NUMBER() OVER (
                        PARTITION BY r.session_id
                        ORDER BY CASE r.status WHEN 'failed' THEN 0 WHEN 'waiting' THEN 1
                                              WHEN 'running' THEN 2 ELSE 3 END,
                                 r.updated_at DESC, r.id DESC
                    ) AS session_rank
                    FROM agent_runs r JOIN visible_sessions s ON s.id = r.session_id
                    WHERE r.origin = 'real' AND ({live_run})
                 )
                 SELECT id, session_id, source_id, external_run_id, task_title, status,
                        started_at, updated_at, ended_at, pending_items, instance_id
                 FROM ranked_runs
                 -- 每个已展示会话至少携带一条最需关注的轮次，防止单个繁忙会话挤走关联证据。
                 ORDER BY session_rank,
                          CASE status WHEN 'failed' THEN 0 WHEN 'waiting' THEN 1
                                      WHEN 'running' THEN 2 ELSE 3 END,
                          updated_at DESC, id DESC LIMIT 300"
            ))?;
            let runs = stmt
                .query_map([&cutoff], |r| {
                    Ok(AgentRun {
                        id: r.get(0)?,
                        session_id: r.get(1)?,
                        source_id: r.get(2)?,
                        external_run_id: r.get(3)?,
                        task_title: r.get(4)?,
                        status: r.get(5)?,
                        started_at: r.get(6)?,
                        updated_at: r.get(7)?,
                        ended_at: r.get(8)?,
                        pending_items: serde_json::from_str(&r.get::<_, String>(9)?)
                            .unwrap_or_default(),
                        instance_id: r.get(10)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            live_summary.sessions_truncated = live_summary.session_total > sessions.len() as i64;
            live_summary.runs_truncated = live_summary.run_total > runs.len() as i64;
            if live_summary.sessions_truncated {
                live_summary.next_cursor = sessions.last()
                    .map(|s| history::encode_session_position(&s.last_seen_at, &s.id))
                    .transpose()?;
            }
            tx.commit()?;
            Ok(AgentSnapshot {
                sources,
                instances,
                sessions,
                runs,
                live_summary,
            })
        })
}

/// 当前最需要关注的 Agent 状态（托盘图标用）；只统计真实来源。
pub(crate) fn worst_state_query(db: &Db) -> AgentState {
    let states: Vec<String> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT status FROM agent_runs
                 WHERE origin = 'real' AND status IN ('running','waiting','completed','failed')
                   AND updated_at > ?1",
            )?;
            let cutoff = (Utc::now() - Duration::seconds(120)).to_rfc3339();
            let rows = stmt.query_map(rusqlite::params![cutoff], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })
        .unwrap_or_default();
    let mut worst = AgentState::Idle;
    for s in states {
        if let Some(st) = AgentState::parse(&s) {
            if st.priority() > worst.priority() {
                worst = st;
            }
        }
    }
    worst
}

impl AgentHub {
    /// 更新托盘图标与提示（由 lib.rs 提供的回调实现）。
    pub fn update_tray(&self) {
        crate::refresh_tray(self.app(), self.worst_state());
    }
}

/// 会话 ID 白名单校验（用于跳转命令等场景，防注入）。
pub fn validate_session_id(v: &str) -> AppResult<()> {
    if v.is_empty() || v.len() > MAX_ID_LEN {
        return Err(AppError::Validation("session_id 长度不合法".into()));
    }
    if !v
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err(AppError::Validation("session_id 含有非法字符".into()));
    }
    Ok(())
}

/// Adapter 统一接口：只负责产生事件，不接触 UI 与存储细节。
pub trait AgentAdapter: Send + 'static {
    #[allow(dead_code)]
    fn id(&self) -> &'static str;
    fn spawn(self: Box<Self>, hub: Arc<AgentHub>) -> tauri::async_runtime::JoinHandle<()>;
}
