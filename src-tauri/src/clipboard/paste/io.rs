//! 平台 IO 与后台任务。

use super::*;

pub(crate) struct PlatformIo {
    self_write: Arc<AtomicU32>,
}

impl PasteIo for PlatformIo {
    fn sequence(&self) -> u32 {
        platform::current_sequence()
    }

    fn clipboard_match(&self, expected: &ClipboardPayload) -> ClipboardMatch {
        let result = platform::clipboard_match(expected);
        tracing::debug!("逐项粘贴：发送前内容比对 {:?}", result);
        result
    }

    fn snapshot(&self) -> Snapshot {
        platform::snapshot()
    }

    fn target_pid(&self, hwnd: isize) -> Option<u32> {
        platform::window_pid(hwnd)
    }

    fn is_foreground(&self, hwnd: isize) -> bool {
        platform::is_foreground(hwnd)
    }

    fn focus(&self, hwnd: isize, pid: u32, cancel: &AtomicBool) -> AppResult<()> {
        let result = focus_target(hwnd, pid, cancel);
        if result.is_ok() {
            tracing::debug!("逐项粘贴：目标窗口已在前台 hwnd={hwnd}");
        }
        result
    }

    fn write_guarded(
        &self,
        payload: &ClipboardPayload,
        guard: WriteGuard<'_>,
    ) -> AppResult<WriteOutcome> {
        // 自写序列号在剪贴板访问锁内登记，采集线程不会在本进程写入后重复占用剪贴板。
        let outcome = platform::write_guarded_notifying(payload, guard, &self.self_write);
        if let Ok(WriteOutcome::Written { seq, degraded, .. }) = &outcome {
            tracing::debug!("逐项粘贴：写入剪贴板完成 seq={seq} 降级格式={degraded:?}");
        }
        outcome
    }

    fn send_paste(&self, hwnd: isize, pid: u32) -> AppResult<()> {
        // HWND 复用与焦点被抢都会让按键落到别的窗口：发送前用 PID + 前台双重核对。
        ensure_send_target(
            platform::window_pid(hwnd),
            pid,
            platform::is_foreground(hwnd),
        )?;
        if let Some(fg) = platform::foreground_target() {
            tracing::debug!("逐项粘贴：按键将发往前台窗口 {} pid={}", fg.title, fg.pid);
        }
        let result = platform::send_ctrl_v();
        if result.is_ok() {
            tracing::debug!("逐项粘贴：Ctrl+V 已发送");
        }
        result
    }

    fn restore_if_own_content(
        &self,
        snapshot: &Snapshot,
        last_written: &ClipboardPayload,
    ) -> AppResult<RestoreOutcome> {
        platform::restore_if_own_content(snapshot, last_written, &self.self_write)
    }

    fn note_self_write(&self, sequence: u32) {
        platform::note_self_write_watermark(&self.self_write, sequence);
    }

    fn sleep_ms(&self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }
}

/// 收尾事件状态选择（纯函数，便于无 Tauri 句柄的测试断言）。
///
/// 持久化失败时禁止广播 `completed`/`paused`/`cancelled` 等正常终态：返回明确表示
/// 「结果尚未可靠保存」的 `finish_persist_failed` 状态与原因码
/// `PASTE_JOB_FINISH_PERSIST_FAILED`；成功时原样保留运行结果状态与原因码。
pub(crate) fn finish_event_status(
    persist_failed: bool,
    outcome: &PasteRunOutcome,
) -> (&'static str, Option<&'static str>) {
    if persist_failed {
        (
            "finish_persist_failed",
            Some("PASTE_JOB_FINISH_PERSIST_FAILED"),
        )
    } else {
        (outcome.status, outcome.reason_code)
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_job(
    db: Arc<Db>,
    root: PathBuf,
    app: AppHandle,
    self_write: Arc<AtomicU32>,
    active: Arc<Mutex<Option<Active>>>,
    job_id: String,
    plan: PastePlan,
    cancel: Arc<AtomicBool>,
) {
    let io = PlatformIo { self_write };
    let total = plan.total;
    let mut load = |id: &str| -> AppResult<LoadedPayload> {
        let item = store::get_item(&db, id)?;
        let payload = payload_for_item(&db, &root, &item)?;
        Ok(LoadedPayload {
            kind: item.kind,
            payload,
        })
    };
    let mut progress = |p: &PasteProgress| -> AppResult<()> {
        // 任务进度与逐项状态在同一个事务里落地：崩溃后不会出现「任务说发了、条目还 pending」。
        // 这里返回 Err 会被 run_plan_with 当成停止信号（发送前那一步尤其关键）。
        // InputSent 走专用事务：计数 +1、剩余剔除、逐项状态一致提交并断言递增 1。
        let persist = if p.state == ItemState::InputSent {
            store::record_paste_input_sent_step(
                &db,
                &job_id,
                p.sent,
                p.remaining,
                p.item_id,
                p.note,
            )
        } else {
            store::record_paste_step(
                &db,
                &job_id,
                p.sent,
                p.remaining,
                p.item_id,
                p.state.as_str(),
                p.note,
            )
        };
        persist.map_err(|e| {
            tracing::error!(
                "逐项粘贴状态落库失败 job={} item={} state={}: {e}",
                job_id,
                p.item_id,
                p.state.as_str()
            );
            e
        })?;
        if let Err(e) = app.emit(
            "clipboard-paste",
            serde_json::json!({
                "jobId": job_id,
                "status": "running",
                "sent": p.sent,
                "total": p.total,
                "pending": p.remaining.len(),
                "itemId": p.item_id,
                "itemIndex": p.index,
                "itemState": p.state.as_str(),
                "message": p.note,
            }),
        ) {
            // UI 事件失败不代表粘贴失败：数据库已经是权威事实，只记日志。
            tracing::warn!("粘贴进度事件发送失败（已落库）: {e}");
        }
        Ok(())
    };

    let outcome = run_plan_with(&io, &plan, &cancel, &mut load, &mut progress);

    let mut message = format!(
        "已发送 {}/{} 项粘贴动作；目标应用是否接收无法自动验证",
        outcome.sent, total
    );
    if outcome.sent > 0 {
        message.push_str(&format!(
            "（{} 项未确认，{} 项有接收信号）",
            outcome.unverified(),
            outcome.confirmed()
        ));
    }
    if outcome.skipped > 0 {
        message.push_str(&format!("；跳过 {} 项（内容不可用）", outcome.skipped));
    }
    match outcome.status {
        "cancelled" => message.push_str("；用户已取消"),
        "paused" => message.push_str("；已暂停，剩余条目可继续"),
        "failed" => message.push_str("；任务已停止"),
        _ => {}
    }
    if !outcome.uncertain.is_empty() {
        message.push_str(&format!(
            "；{} 项结果不确定（按键可能已发送），不会自动重发",
            outcome.uncertain.len()
        ));
    }
    if !outcome.notes.is_empty() {
        message.push('。');
        message.push_str(&outcome.notes.join("；"));
    }

    // uncertain 在数据库里是「历史累积集合」，不是「本轮集合」：finish 返回合并后的总数。
    let mut finish_persist_err: Option<String> = None;
    let uncertain_total = match store::finish_paste_job(
        &db,
        &job_id,
        outcome.status,
        outcome.sent,
        &outcome.remaining,
        &outcome.uncertain,
        &message,
        outcome.restored,
    ) {
        Ok(total) => total,
        Err(e) => {
            // 结束状态保存失败：不能假装任务已经正常收尾。
            tracing::error!("粘贴任务收尾失败 job={job_id}: {e}");
            let _ = app.emit(
                "clipboard-paste-diagnostic",
                serde_json::json!({
                    "jobId": job_id,
                    "severity": "error",
                    "code": "PASTE_JOB_FINISH_PERSIST_FAILED",
                    "message": e.to_string(),
                }),
            );
            finish_persist_err = Some(e.to_string());
            outcome.uncertain.len()
        }
    };
    // active 槽只是进程内互斥守卫，跟踪当前工作线程；工作线程正在收尾，清槽只释放
    // 内存互斥、不代表数据库已保存。DB 里任务仍是原状态（通常 running），下次启动
    // 由 `recover_stale_paste_jobs` 识别为 interrupted。这里清槽不会掩盖持久化失败。
    if let Ok(mut guard) = active.lock() {
        if guard.as_ref().map(|a| a.job_id == job_id).unwrap_or(false) {
            *guard = None;
        }
    }
    let persist_failed = finish_persist_err.is_some();
    let (event_status, event_reason) = finish_event_status(persist_failed, &outcome);
    let mut event = serde_json::json!({
        "jobId": job_id,
        "status": event_status,
        "sent": outcome.sent,
        "total": total,
        "pending": outcome.remaining.len(),
        "message": message,
        "restored": outcome.restored,
        "userTookOver": outcome.user_took_over,
        "pauseReason": outcome.pause_reason,
        "reasonCode": event_reason,
        "uncertain": uncertain_total,
        "confirmed": outcome.confirmed(),
        "unverified": outcome.unverified(),
    });
    if let Some(detail) = finish_persist_err {
        // 持久化失败：禁止广播 completed/paused/cancelled 等正常终态。事件保留原始
        // jobId、真实 sent/total/pending、失败原因码与诊断详情；前端只认失败态。
        event["diagnostic"] = serde_json::Value::String(detail);
    }
    let _ = app.emit("clipboard-paste", event);
    tracing::info!(
        "粘贴任务结束：status={} sent={}/{} skipped={} restored={} unverified={}",
        outcome.status,
        outcome.sent,
        total,
        outcome.skipped,
        outcome.restored,
        outcome.unverified()
    );
}
