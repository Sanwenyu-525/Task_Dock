//! 粘贴计划执行与状态机。

use super::*;

pub(crate) fn canceled(flag: &AtomicBool) -> bool {
    flag.load(Ordering::SeqCst)
}

pub(crate) fn sleep_cancelable(io: &dyn PasteIo, ms: u64, cancel: &AtomicBool) -> bool {
    let mut left = ms;
    while left > 0 {
        if canceled(cancel) {
            return false;
        }
        let chunk = left.min(100);
        io.sleep_ms(chunk);
        left -= chunk;
    }
    !canceled(cancel)
}

/// 在条目边界等待一个可判定的内容比对结果。
///
/// 剪贴板可能被其他程序（包括本进程的采集线程）短暂占用：`OpenClipboard` 失败
/// 只说明「读不到」，不能据此断言用户接管，否则会误停正常粘贴并留下重复内容。
/// 但重试有上限，仍然读不到时必须停下（无法确认内容就不发送按键）。
pub(crate) fn match_settled(
    io: &dyn PasteIo,
    payload: &ClipboardPayload,
    cancel: &AtomicBool,
) -> ClipboardMatch {
    for attempt in 0..5u64 {
        if attempt > 0 && !sleep_cancelable(io, 40 + attempt * 30, cancel) {
            return ClipboardMatch::Unavailable;
        }
        match io.clipboard_match(payload) {
            ClipboardMatch::Unavailable => continue,
            settled => return settled,
        }
    }
    ClipboardMatch::Unavailable
}

/// 目标窗口的运行期状态。四种情况必须分开处理，不能统一归成「聚焦失败」：
/// 用户切走要暂停并可继续；窗口关闭/句柄复用必须停止；权限或焦点保护要给出可操作提示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TargetIssue {
    Closed,
    Reused,
    NotForeground,
}

pub(crate) fn inspect_target(io: &dyn PasteIo, target: &TargetWindow) -> Option<TargetIssue> {
    match io.target_pid(target.hwnd) {
        None => Some(TargetIssue::Closed),
        // HWND 会被系统复用：句柄还在但换了进程，绝不能再往里发按键。
        Some(pid) if pid != target.pid => Some(TargetIssue::Reused),
        Some(_) if !io.is_foreground(target.hwnd) => Some(TargetIssue::NotForeground),
        Some(_) => None,
    }
}

/// 纯状态机：不访问数据库、不直接调用 Win32，测试可完整构造竞态。
///
/// 前台策略（本函数的核心约束）：
/// - 只在进入循环前调用一次 `io.focus`（等价于用户点击开始时的那一次主动激活）；
/// - 循环内只读 `is_foreground`，绝不再次激活窗口；
/// - 目标不在前台时**暂停**而不是失败：剩余条目原样保留，等用户明确继续。
/// 测试与只读调用使用的宽容版本：状态回调失败只记录、不阻断。
#[allow(dead_code)]
pub(crate) fn run_plan(
    io: &dyn PasteIo,
    plan: &PastePlan,
    cancel: &AtomicBool,
    load: &mut dyn FnMut(&str) -> AppResult<LoadedPayload>,
    progress: &mut dyn FnMut(&PasteProgress),
) -> PasteRunOutcome {
    // 测试与只读调用不需要持久化：把不可失败的回调适配成可失败的空实现。
    let mut tolerant = |p: &PasteProgress| -> AppResult<()> {
        progress(p);
        Ok(())
    };
    run_plan_with(io, plan, cancel, load, &mut tolerant)
}

/// 与 `run_plan` 相同，但状态回调可以失败：调用方用它在 SendInput **之前**
/// 把 `dispatching` 落库。持久化失败必须阻止按键，否则崩溃后无法判断是否已发送。
pub(crate) fn run_plan_with(
    io: &dyn PasteIo,
    plan: &PastePlan,
    cancel: &AtomicBool,
    load: &mut dyn FnMut(&str) -> AppResult<LoadedPayload>,
    progress: &mut dyn FnMut(&PasteProgress) -> AppResult<()>,
) -> PasteRunOutcome {
    let snapshot = io.snapshot();
    let baseline = snapshot.payload.clone();
    let mut last_seq = snapshot.sequence;
    let mut last_payload: Option<ClipboardPayload> = None;
    let mut sent = plan.sent_start;
    let mut skipped = 0i64;
    let mut remaining = plan.item_ids.clone();
    let mut notes: Vec<String> = Vec::new();
    // 粘贴前快照读不全（格式不支持/读取失败）与「剪贴板为空」是不同事实：
    // 前者意味着原内容无法恢复，必须如实提前说明，不能等到失败时才发现。
    match snapshot.state {
        SnapshotState::Captured | SnapshotState::Empty => {}
        SnapshotState::Unsupported => {
            notes.push("粘贴前剪贴板包含无法完整保存的格式，粘贴后无法恢复原内容".into())
        }
        SnapshotState::Unreadable => notes.push("粘贴前无法读取剪贴板，原内容可能无法恢复".into()),
    }
    let mut states: Vec<(String, ItemState)> = Vec::new();
    let mut status = "completed";
    let mut user_took_over = false;
    let mut wrote_any = false;
    let mut last_kind: Option<String> = None;
    let mut pause_reason: Option<&'static str> = None;
    let mut reason_code: Option<&'static str> = None;
    let mut uncertain: Vec<String> = Vec::new();
    // 状态落库失败的记录点：一旦写入失败，下一步可能基于错误现场继续执行，
    // 所以要在循环顶部与按键之前检查它，必要时安全停下。
    let persist_error: std::cell::RefCell<Option<String>> = std::cell::RefCell::new(None);

    // 唯一一次主动激活。这里是「用户点击开始」对应的动作：之后整个自动循环
    // 只读取前台状态，不再调用 SetForegroundWindow，用户切走不会被抢回来。
    if let Err(e) = io.focus(plan.target.hwnd, plan.target.pid, cancel) {
        if canceled(cancel) {
            status = "cancelled";
            reason_code = Some("USER_CANCELLED");
            notes.push("用户取消，尚未写入任何内容".into());
        } else {
            status = "failed";
            let code = match inspect_target(io, &plan.target) {
                Some(TargetIssue::Closed) => "TARGET_CLOSED",
                Some(TargetIssue::Reused) => "TARGET_HWND_REUSED",
                _ => "FOCUS_DENIED",
            };
            reason_code = Some(code);
            notes.push(format!("无法把目标窗口切到前台（{code}）：{e}"));
        }
    }

    let set_state = |states: &mut Vec<(String, ItemState)>,
                     progress: &mut dyn FnMut(&PasteProgress) -> AppResult<()>,
                     id: &str,
                     index: usize,
                     state: ItemState,
                     sent: i64,
                     remaining: &[String],
                     note: Option<&str>| {
        if let Some(entry) = states.iter_mut().find(|(i, _)| i == id) {
            entry.1 = state;
        } else {
            states.push((id.to_string(), state));
        }
        if state.is_terminal()
            || matches!(
                state,
                ItemState::ClipboardWritten
                    | ItemState::Dispatching
                    | ItemState::InputSent
                    | ItemState::Settling
            )
        {
            let p = PasteProgress {
                item_id: id,
                index,
                state,
                sent,
                total: plan.total,
                remaining,
                note,
            };
            if let Err(e) = progress(&p) {
                // 不在这里 break：调用点各不相同，统一由循环顶部/按键前的检查处置。
                if persist_error.borrow().is_none() {
                    *persist_error.borrow_mut() = Some(e.to_string());
                }
            }
        }
    };

    for (idx, id) in plan.item_ids.iter().enumerate() {
        // 启动前置失败（无法置前/已取消）时一次都不进入写入阶段。
        if status != "completed" {
            break;
        }
        if canceled(cancel) {
            status = "cancelled";
            break;
        }
        if let Some(e) = persist_error.borrow().clone() {
            status = "failed";
            reason_code = Some("PASTE_STATE_PERSIST_FAILED");
            notes.push(format!(
                "第 {} 项之前的状态未能写入数据库（{e}）：已停止，避免在状态不明的情况下继续发送",
                idx + 1
            ));
            break;
        }
        if io.sequence() != last_seq {
            // 序列号变化可能只是 Windows 为合成格式继续递增；只有内容也变了
            // 才算用户/其他程序接管。内容仍是自己最后一次写入时，刷新序列号继续。
            let reference = last_payload.as_ref().or(baseline.as_ref());
            let settled = reference.map(|p| match_settled(io, p, cancel));
            match settled {
                Some(ClipboardMatch::Same) => last_seq = io.sequence(),
                Some(ClipboardMatch::Unavailable) => {
                    status = "failed";
                    notes.push(
                        "无法确认剪贴板内容（读取失败或格式无法验证），已停止且本次未写入任何内容"
                            .into(),
                    );
                    break;
                }
                Some(ClipboardMatch::Different) => {
                    status = "failed";
                    user_took_over = true;
                    notes.push("检测到剪贴板被其他程序更新，已停止并保留最新内容".into());
                    break;
                }
                // 没有可比对基准（粘贴前就读不到/格式不支持）：只能说明无法验证，
                // 不能据此断言用户接管。
                None => {
                    status = "failed";
                    notes.push(
                        "检测到剪贴板状态变化，但粘贴前内容无法比较，已停止且本次未写入任何内容"
                            .into(),
                    );
                    break;
                }
            }
        }
        match inspect_target(io, &plan.target) {
            Some(TargetIssue::Closed) => {
                status = "failed";
                reason_code = Some("TARGET_CLOSED");
                notes.push(format!("第 {} 项前目标窗口已关闭，剩余条目已保留", idx + 1));
                break;
            }
            Some(TargetIssue::Reused) => {
                status = "failed";
                reason_code = Some("TARGET_HWND_REUSED");
                notes.push(format!(
                    "第 {} 项前目标句柄已被其他窗口复用（进程身份不符），已停止发送",
                    idx + 1
                ));
                break;
            }
            Some(TargetIssue::NotForeground) => {
                // 用户切到别的应用：立即暂停，绝不把按键发到他当前正在用的软件。
                status = "paused";
                pause_reason = Some("user_switched");
                reason_code = Some("PASTE_PAUSED_USER_SWITCHED");
                notes.push(format!(
                    "第 {} 项前检测到目标窗口不在前台（用户已切换应用），粘贴已暂停，剩余条目全部保留",
                    idx + 1
                ));
                break;
            }
            None => {}
        }

        set_state(
            &mut states,
            progress,
            id,
            idx,
            ItemState::Pending,
            sent,
            &remaining,
            None,
        );
        set_state(
            &mut states,
            progress,
            id,
            idx,
            ItemState::Preparing,
            sent,
            &remaining,
            None,
        );
        let loaded = match load(id) {
            Ok(v) => v,
            Err(e) => {
                skipped += 1;
                remaining.retain(|r| r != id);
                notes.push(format!("第 {} 项已跳过（内容不可用）：{e}", idx + 1));
                set_state(
                    &mut states,
                    progress,
                    id,
                    idx,
                    ItemState::Skipped,
                    sent,
                    &remaining,
                    Some("内容不可用，未发送"),
                );
                continue;
            }
        };

        // 读取（尤其图片解码）可能耗时较久：写入剪贴板前再确认一次前台。
        // 这里只读状态，不激活窗口；用户已切走就暂停，避免污染他的剪贴板。
        if !io.is_foreground(plan.target.hwnd) {
            status = "paused";
            pause_reason = Some("user_switched");
            reason_code = Some("PASTE_PAUSED_USER_SWITCHED");
            notes.push(format!(
                "第 {} 项读取后目标已不在前台，已暂停（本项未写入剪贴板）",
                idx + 1
            ));
            break;
        }

        let kind = loaded.kind.clone();
        // 守卫以内容为准：只要剪贴板仍是自己的上一次写入（或粘贴前快照），
        // 即使序列号因 Windows 合成格式继续增长也允许写入；内容不符则绝不覆盖。
        let guard = match last_payload.as_ref().or(baseline.as_ref()) {
            Some(reference) => WriteGuard::Content(reference),
            None => WriteGuard::Sequence(last_seq),
        };
        match io.write_guarded(&loaded.payload, guard) {
            Ok(WriteOutcome::Written {
                seq: final_seq,
                effective,
                degraded,
            }) => {
                last_seq = final_seq;
                // 比对与自写登记一律以「剪贴板上实际存在的形态」为准：
                // 辅助格式没写成时剪贴板里本来就没有它，拿原形态去比
                // 会把「我们自己少写了一个格式」误判成用户接管而中止粘贴。
                if !degraded.is_empty() {
                    notes.push(format!(
                        "第 {} 项部分格式写入失败（{}），已按其余可用格式粘贴",
                        idx + 1,
                        degraded.join("、")
                    ));
                }
                let degraded_note = if degraded.is_empty() {
                    None
                } else {
                    Some(format!("部分格式写入失败（{}）", degraded.join("、")))
                };
                last_payload = Some(effective.clone());
                wrote_any = true;
                io.note_self_write(final_seq);
                // 序列号不是安全证据：发送按键前必须以内容为准。
                // 若用户在这次写入后立刻复制了新内容，绝不发送按键、绝不覆盖。
                // 「读不到」先重试再判定，避免被本进程采集线程的短暂占用误判为用户接管。
                match match_settled(io, &effective, cancel) {
                    ClipboardMatch::Same => {}
                    ClipboardMatch::Different => {
                        status = "failed";
                        user_took_over = true;
                        notes.push(format!(
                            "第 {} 项写入后剪贴板已被其他程序更新，未发送按键、未覆盖新内容",
                            idx + 1
                        ));
                        set_state(
                            &mut states,
                            progress,
                            id,
                            idx,
                            ItemState::Failed,
                            sent,
                            &remaining,
                            Some("剪贴板已变化，按键未发送"),
                        );
                        break;
                    }
                    ClipboardMatch::Unavailable => {
                        if canceled(cancel) {
                            status = "cancelled";
                            set_state(
                                &mut states,
                                progress,
                                id,
                                idx,
                                ItemState::Cancelled,
                                sent,
                                &remaining,
                                Some("用户取消（按键未发送）"),
                            );
                        } else {
                            status = "failed";
                            notes.push(format!(
                                "第 {} 项写入后无法读取剪贴板确认内容，未发送按键",
                                idx + 1
                            ));
                            set_state(
                                &mut states,
                                progress,
                                id,
                                idx,
                                ItemState::Failed,
                                sent,
                                &remaining,
                                Some("无法确认剪贴板内容，按键未发送"),
                            );
                        }
                        break;
                    }
                }
                // 注意：这里**不**把本项从 remaining 移除。剪贴板已写入但按键还没发，
                // 用户随后切走或取消时本项仍应留在待处理队列（重写剪贴板不会造成重复粘贴）。
                set_state(
                    &mut states,
                    progress,
                    id,
                    idx,
                    ItemState::ClipboardWritten,
                    sent,
                    &remaining,
                    degraded_note.as_deref(),
                );
            }
            Ok(WriteOutcome::SequenceChanged) => {
                status = "failed";
                // Content 守卫判定为可靠不同 → 用户/其他程序确实更新了剪贴板；
                // Sequence 守卫只能证明序列号变了，无法证明内容被换，不能指控用户接管。
                let verified_different = matches!(guard, WriteGuard::Content(_));
                if verified_different {
                    user_took_over = true;
                    notes.push(format!(
                        "第 {} 项写入前检测到剪贴板已被其他程序更新，本项未写入、也未覆盖新内容",
                        idx + 1
                    ));
                } else {
                    notes.push(format!(
                        "第 {} 项写入前剪贴板状态已变化（粘贴前内容无法完整比较），本项未写入、也未覆盖新内容",
                        idx + 1
                    ));
                }
                set_state(
                    &mut states,
                    progress,
                    id,
                    idx,
                    ItemState::Failed,
                    sent,
                    &remaining,
                    Some(if verified_different {
                        "剪贴板已变化，拒绝覆盖"
                    } else {
                        "剪贴板状态已变化，拒绝覆盖"
                    }),
                );
                break;
            }
            Ok(WriteOutcome::Unverifiable) => {
                // 「读不出可靠内容」不是「用户接管」：没有写入、没有执行 EmptyClipboard，
                // 仅停止并如实报告无法验证，让调用方决定是否重试。
                status = "failed";
                notes.push(format!(
                    "第 {} 项写入前无法验证剪贴板当前内容（图片格式读取失败或不受支持），本项未写入、也未覆盖新内容",
                    idx + 1
                ));
                set_state(
                    &mut states,
                    progress,
                    id,
                    idx,
                    ItemState::Failed,
                    sent,
                    &remaining,
                    Some("无法验证剪贴板内容，拒绝覆盖"),
                );
                break;
            }
            Err(e) => {
                status = "failed";
                notes.push(format!("第 {} 项写入剪贴板失败：{e}", idx + 1));
                set_state(
                    &mut states,
                    progress,
                    id,
                    idx,
                    ItemState::Failed,
                    sent,
                    &remaining,
                    Some("写入剪贴板失败"),
                );
                break;
            }
        }

        // 按键前最后一道门：进程身份 + 前台。两者都只读，绝不激活窗口。
        match inspect_target(io, &plan.target) {
            Some(TargetIssue::Closed) => {
                status = "failed";
                reason_code = Some("TARGET_CLOSED");
                notes.push(format!(
                    "第 {} 项按键前目标窗口已关闭（内容已写入剪贴板，未发送按键，条目保留）",
                    idx + 1
                ));
                break;
            }
            Some(TargetIssue::Reused) => {
                status = "failed";
                reason_code = Some("TARGET_HWND_REUSED");
                notes.push(format!(
                    "第 {} 项按键前目标句柄已被其他窗口复用，未发送按键，条目保留",
                    idx + 1
                ));
                break;
            }
            Some(TargetIssue::NotForeground) => {
                status = "paused";
                pause_reason = Some("user_switched");
                reason_code = Some("PASTE_PAUSED_USER_SWITCHED");
                set_state(
                    &mut states,
                    progress,
                    id,
                    idx,
                    ItemState::ClipboardWritten,
                    sent,
                    &remaining,
                    Some("目标已不在前台，按键未发送"),
                );
                notes.push(format!(
                    "第 {} 项已写入剪贴板但目标不在前台，已暂停（按键未发送，未影响你当前的应用）",
                    idx + 1
                ));
                break;
            }
            None => {}
        }
        // 崩溃窗口锚点：先把「正在发送」落库（同事务写任务进度 + 逐项状态 + retry_safe=0），
        // 再调用 SendInput。这样进程被杀后能凭这条记录判定「可能已送达」。
        set_state(
            &mut states,
            progress,
            id,
            idx,
            ItemState::Dispatching,
            sent,
            &remaining,
            Some("Ctrl+V 即将发送"),
        );
        if let Some(e) = persist_error.borrow().clone() {
            status = "failed";
            reason_code = Some("PASTE_STATE_PERSIST_FAILED");
            // 按键还没发出去：条目保持在 clipboard_written（可安全重写剪贴板，不退化成 uncertain）。
            set_state(
                &mut states,
                progress,
                id,
                idx,
                ItemState::ClipboardWritten,
                sent,
                &remaining,
                Some("发送状态未落库，按键未发送"),
            );
            notes.push(format!(
                "第 {} 项发送前无法持久化发送状态（{e}）：按键未发送，条目保留在待处理队列",
                idx + 1
            ));
            break;
        }
        if let Err(e) = io.send_paste(plan.target.hwnd, plan.target.pid) {
            // 发送 API 失败 ≠ 目标一定没收到：这一项既不能算成功，也不能留在
            // 待处理里被自动重发（可能造成重复粘贴）。转 uncertain，等用户确认。
            if !io.is_foreground(plan.target.hwnd) {
                status = "paused";
                pause_reason = Some("user_switched");
                reason_code = Some("PASTE_PAUSED_USER_SWITCHED");
                notes.push(format!(
                    "第 {} 项发送瞬间目标已不在前台，已暂停（按键可能未发送）",
                    idx + 1
                ));
                break;
            }
            status = "failed";
            reason_code = Some("PASTE_KEY_SEND_FAILED");
            uncertain.push(id.clone());
            remaining.retain(|r| r != id);
            set_state(
                &mut states,
                progress,
                id,
                idx,
                ItemState::Uncertain,
                sent,
                &remaining,
                Some("Ctrl+V 发送失败，结果不确定，不会自动重发"),
            );
            notes.push(format!(
                "第 {} 项按键发送失败：{e}（内容已写入剪贴板，结果不确定，不会自动重发）",
                idx + 1
            ));
            break;
        }
        // 只有 send_paste 真实返回成功后才标记「按键已发送」：
        // 发送 API 失败时不得让前端看到 InputSent。「已消费」也只在按键发出后成立。
        let sent_at = Instant::now();
        remaining.retain(|r| r != id);
        // InputSent 落库必须与计数 +1、剩余剔除在同一事务内一致提交：
        // 这里把 next_sent（= sent+1）交给进度回调，由专用事务函数断言恰好递增 1。
        // Settling 只是后续观察阶段，不再回写计数。
        let next_sent = sent + 1;
        set_state(
            &mut states,
            progress,
            id,
            idx,
            ItemState::InputSent,
            next_sent,
            &remaining,
            None,
        );
        sent = next_sent;
        set_state(
            &mut states,
            progress,
            id,
            idx,
            ItemState::Settling,
            sent,
            &remaining,
            None,
        );
        // 等待窗口 = max(观察窗口 settle, 距下一次按键的剩余间隔)。
        // 旧实现先睡 settle（interval/2）再睡一整段 interval，单项实际成本约
        // 1.5×interval（文字 525ms/图片 1800ms 即由此而来）；两项本来就重叠，
        // 取并集后按键间隔仍满足 interval、两次写入之间仍满足 settle，不做任何
        // 低于安全下限的压缩。最后一项没有「下一次按键」，只保留 settle，
        // 由循环外的 finishing 阶段继续兜住目标异步消费。
        let settle = plan.timing.settle_for(&kind);
        let has_next = idx + 1 < plan.item_ids.len();
        let gap_left = if has_next {
            plan.timing
                .interval_for(&kind)
                .saturating_sub(sent_at.elapsed().as_millis() as u64)
        } else {
            0
        };
        let waited = sleep_cancelable(io, settle.max(gap_left), cancel);
        last_kind = Some(kind.clone());
        if !waited || canceled(cancel) {
            status = "cancelled";
            // 按键已经发出，不能谎称失败；如实标记为未确认。
            set_state(
                &mut states,
                progress,
                id,
                idx,
                ItemState::Unverified,
                sent,
                &remaining,
                Some("用户取消（该项按键已发出，接收情况未知）"),
            );
            break;
        }
        set_state(
            &mut states,
            progress,
            id,
            idx,
            ItemState::Unverified,
            sent,
            &remaining,
            Some("没有可验证的接收信号"),
        );
    }

    if status == "completed" && canceled(cancel) {
        status = "cancelled";
    }
    // 循环里任何一次状态落库失败，都不能把任务记成「完成」。
    if status == "completed" && persist_error.borrow().is_some() {
        let detail = persist_error.borrow().clone().unwrap_or_default();
        status = "failed";
        reason_code = Some("PASTE_STATE_PERSIST_FAILED");
        notes.push(format!(
            "任务状态未能完整落库（{detail}）：已按停止处理，请查看逐项状态"
        ));
    }

    // 收尾阶段：最后一项写入/按键后仍然给目标留出异步消费窗口，再决定是否恢复。
    let mut restored = false;
    if wrote_any && !user_took_over {
        let grace = plan.timing.finishing_for(last_kind.as_deref());
        // 取消也必须完成这段收尾（上限 900ms），否则最后一张图片可能丢失。
        let grace = if canceled(cancel) {
            grace.min(300)
        } else {
            grace
        };
        io.sleep_ms(grace);
        // 恢复本身在同一剪贴板锁内确认「内容仍是自己最后一次写入」；
        // 序列号增长不作为恢复依据，内容不符则保留用户新内容。
        let no_snapshot_note = || match snapshot.state {
            SnapshotState::Empty => "粘贴前剪贴板为空，未做恢复",
            SnapshotState::Unsupported => "粘贴前剪贴板格式不支持完整保存，未做恢复",
            SnapshotState::Unreadable => "粘贴前无法读取剪贴板，未做恢复",
            SnapshotState::Captured => "粘贴前剪贴板内容不可用，未做恢复",
        };
        match last_payload.as_ref() {
            Some(last) => match io.restore_if_own_content(&snapshot, last) {
                Ok(RestoreOutcome::Restored) => {
                    restored = true;
                    notes.push("已恢复粘贴前的剪贴板内容".into());
                }
                Ok(RestoreOutcome::KeepUserCopy) => {
                    notes.push("粘贴期间剪贴板被其他程序更新，未恢复原内容（保留最新内容）".into())
                }
                Ok(RestoreOutcome::NoSnapshot) => notes.push(no_snapshot_note().into()),
                Err(e) => notes.push(format!("恢复原剪贴板失败：{e}")),
            },
            None => notes.push(no_snapshot_note().into()),
        }
    }

    PasteRunOutcome {
        status,
        sent,
        skipped,
        remaining,
        uncertain,
        restored,
        user_took_over,
        pause_reason,
        reason_code,
        notes,
        states,
    }
}
