//! 后台暂存线程。

use super::*;

// ── 后台暂存线程 ───────────────────────────────────────────

pub(crate) struct WorkerJob {
    pub(crate) app: AppHandle,
    pub(crate) label: String,
    pub(crate) op: Arc<crate::dragdrop::StagedOp>,
    pub(crate) items: Vec<StagedItem>,
    pub(crate) pending: Vec<Pending>,
    pub(crate) failures: Vec<PayloadFailure>,
    pub(crate) skipped: usize,
    pub(crate) observation: Option<crate::dragdrop::observe::DragObservation>,
    pub(crate) read_log: Option<Arc<crate::dragdrop::observe::ReadLog>>,
}

pub(crate) enum Pending {
    Bytes {
        name: String,
        bytes: Vec<u8>,
        kind: StagedKind,
        mime: Option<String>,
        width: Option<u32>,
        height: Option<u32>,
    },
    Stream {
        name: String,
        declared: Option<u64>,
        cookie: u32,
    },
}

pub(crate) static WORKER: LazyLock<Mutex<Option<Sender<WorkerJob>>>> =
    LazyLock::new(|| Mutex::new(None));

/// 把「落盘 / 读流」交给唯一的后台线程。
///
/// 线程池起不来时**退回同步执行**：宁可短暂阻塞主线程，也不能丢用户拖入的内容。
pub(crate) fn enqueue(job: WorkerJob) {
    let mut guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let (tx, rx) = std::sync::mpsc::channel::<WorkerJob>();
        let spawned = std::thread::Builder::new()
            .name("taskdock-drag-stage".into())
            .spawn(move || {
                // MTA：GIT 取回的代理可直接调用，不需要消息泵。
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                while let Ok(job) = rx.recv() {
                    run_job(job);
                }
                unsafe { CoUninitialize() };
            });
        if let Err(e) = spawned {
            drop(guard);
            tracing::warn!("拖入暂存线程创建失败，退回同步处理: {e}");
            run_job(job);
            return;
        }
        *guard = Some(tx);
    }
    if let Some(tx) = guard.as_ref() {
        if let Err(e) = tx.send(job) {
            // `SendError` 会把 job 原样退回：同步执行，绝不丢掉用户拖入的内容，
            // 也避免流 cookie 无人消费而泄漏在 GIT 里。
            tracing::warn!("拖入暂存任务投递失败，同步兜底: {e}");
            drop(guard);
            run_job(e.0);
        }
    }
}

pub(crate) fn run_job(job: WorkerJob) {
    let WorkerJob {
        app,
        label,
        op,
        mut items,
        pending,
        mut failures,
        skipped,
        observation,
        read_log,
    } = job;

    // 后台线程接管同一个读取日志：虚拟文件流在这里才真正读字节，
    // 结果必须能回到 Drop 建立的那条观测。
    if let Some(log) = read_log.as_ref() {
        crate::dragdrop::observe::activate_read_log(log);
    }
    stage_pending(&op, &mut items, pending, &mut failures);

    if let Some(mut obs) = observation {
        obs.reads = read_log
            .as_deref()
            .map(crate::dragdrop::observe::snapshot_reads)
            .unwrap_or_default();
        obs.set_staging(items.len(), &failures, skipped);
        crate::dragdrop::observe::record(&app, &obs);
    }
    crate::dragdrop::observe::deactivate_read_log();

    // 会话在读取期间被放弃/淘汰/提交：不再收尾、不再发事件。
    // 还要再删一次目录：`open_part` / `write_bytes` 都会 `ensure_dir`，
    // 若取消发生在写盘中途，目录可能已经被重新建出来。
    if op.released() {
        stage::remove_dir(&op.dir);
        return;
    }

    op.finish(items, failures.clone(), skipped);
    let view = op
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .view
        .clone()
        .unwrap_or(DragPayloadView::Unsupported {
            formats: Vec::new(),
            reason: codes::message(codes::DRAG_NO_READABLE_CONTENT).into(),
            code: codes::DRAG_NO_READABLE_CONTENT.into(),
        });
    emit_to_webview(
        &app,
        &label,
        EVENT_PAYLOAD,
        &PayloadEvent {
            operation_id: op.id.clone(),
            point: op.point.map(|(x, y)| PointPx { x, y }),
            payload: view,
            failures,
            skipped,
        },
    );
}

/// 把内存条目/流写入暂存目录，返回**实际写入总量**。
///
/// 每次写盘前核对会话是否已被释放：`discard` / TTL 回收 / 上限淘汰 / 提交
/// 都会置位取消标记。旧实现不核对，`ensure_dir` 会把刚被删掉的暂存目录
/// 重新建出来，留下永远没人认领的副本。
pub(crate) fn stage_pending(
    op: &crate::dragdrop::StagedOp,
    items: &mut Vec<StagedItem>,
    pending: Vec<Pending>,
    failures: &mut Vec<PayloadFailure>,
) -> u64 {
    let mut seq = 0usize;
    // 单条上限之外还必须有**实际写入总量**上限：描述符里的声明大小由来源填写，
    // 可以谎报（例如声称 1KB、流里给 1GB）。只校验声明值等于把磁盘交给对方。
    let mut staged_total: u64 = 0;
    for p in pending {
        if op.released() {
            // 已登记进 GIT 的流必须撤销，否则接口会一直挂在全局表里。
            // 用 `continue` 而不是 `break`：同一批里可能还有多个 cookie 要回收。
            if let Pending::Stream { cookie, .. } = p {
                revoke_cookie(cookie);
            }
            continue;
        }
        seq += 1;
        match p {
            Pending::Bytes {
                name,
                bytes,
                kind,
                mime,
                width,
                height,
            } => {
                let limit = match kind {
                    StagedKind::Image => MAX_IMAGE_BYTES,
                    StagedKind::VirtualFile => MAX_VIRTUAL_FILE_BYTES,
                };
                if bytes.len() as u64 > limit {
                    failures.push(PayloadFailure {
                        code: codes::DRAG_SIZE_LIMIT_EXCEEDED.into(),
                        scope: kind.as_str().into(),
                        format: Some(name),
                        reason: codes::message(codes::DRAG_SIZE_LIMIT_EXCEEDED).into(),
                    });
                    continue;
                }
                if staged_total.saturating_add(bytes.len() as u64) > MAX_VIRTUAL_TOTAL_BYTES {
                    failures.push(PayloadFailure {
                        code: codes::DRAG_SIZE_LIMIT_EXCEEDED.into(),
                        scope: kind.as_str().into(),
                        format: Some(name),
                        reason: "单次拖入内容总量超过上限".into(),
                    });
                    continue;
                }
                let physical = format!("{:02}-{}", seq, sanitize_file_name(&name, "拖入文件"));
                match stage::write_bytes(&op.dir, &physical, &bytes) {
                    Ok(path) => {
                        staged_total = staged_total.saturating_add(bytes.len() as u64);
                        items.push(StagedItem::Staged {
                            path,
                            name: sanitize_file_name(&name, "拖入文件"),
                            size: bytes.len() as u64,
                            kind,
                            mime,
                            width,
                            height,
                        });
                    }
                    Err(e) => failures.push(PayloadFailure {
                        code: codes::DRAG_COMMIT_FAILED.into(),
                        scope: kind.as_str().into(),
                        format: Some(name),
                        reason: format!("暂存失败: {e}"),
                    }),
                }
            }
            Pending::Stream {
                name,
                declared,
                cookie,
            } => {
                let remaining = MAX_VIRTUAL_TOTAL_BYTES.saturating_sub(staged_total);
                if remaining == 0 {
                    // 不读取也必须撤销 cookie，否则这一条流会一直挂在 GIT 里。
                    revoke_cookie(cookie);
                    failures.push(PayloadFailure {
                        code: codes::DRAG_SIZE_LIMIT_EXCEEDED.into(),
                        scope: "virtual-file".into(),
                        format: Some(name),
                        reason: "单次拖入内容总量超过上限".into(),
                    });
                    continue;
                }
                match read_stream_to_file(
                    &op.dir,
                    &format!("{:02}-{}", seq, sanitize_file_name(&name, "附件")),
                    declared,
                    cookie,
                    remaining,
                    &op.consumed,
                ) {
                    Ok((path, size)) => {
                        staged_total = staged_total.saturating_add(size);
                        items.push(StagedItem::Staged {
                            path,
                            name: sanitize_file_name(&name, "附件"),
                            size,
                            kind: StagedKind::VirtualFile,
                            mime: mime_for(&name),
                            width: None,
                            height: None,
                        });
                    }
                    Err(code) => failures.push(PayloadFailure {
                        code: code.to_string(),
                        scope: "virtual-file".into(),
                        format: Some(name),
                        reason: codes::message(code).into(),
                    }),
                }
            }
        }
    }
    staged_total
}

/// 从 GIT 取回流并流式写入暂存文件（64KB 一块，超过上限立即中止并清理）。
pub(crate) fn read_stream_to_file(
    dir: &Path,
    name: &str,
    declared: Option<u64>,
    cookie: u32,
    hard_cap: u64,
    // 会话取消标记：`discard`/TTL/淘汰/提交会置位，读到一半也要立即停下并删 `.part`。
    cancel: &AtomicBool,
) -> Result<(PathBuf, u64), &'static str> {
    let git = git().ok_or(codes::DRAG_VIRTUAL_FILE_READ_FAILED)?;
    let mut raw: *mut std::ffi::c_void = std::ptr::null_mut();
    let got = unsafe { git.GetInterfaceFromGlobal(cookie, &IStream::IID, &mut raw) };
    // cookie 用完立刻撤销：无论成败都不留全局表项。
    let _ = unsafe { git.RevokeInterfaceFromGlobal(cookie) };
    if got.is_err() || raw.is_null() {
        return Err(codes::DRAG_VIRTUAL_FILE_READ_FAILED);
    }
    let stream = unsafe { IStream::from_raw(raw) };
    // cookie 已撤销、stream 即将释放；已经取消就直接返回，不创建任何临时文件。
    if cancel.load(Ordering::SeqCst) {
        return Err(codes::DRAG_OPERATION_EXPIRED);
    }

    let safe_name = sanitize_file_name(name, "附件");
    let (part, mut file) =
        stage::open_part(dir, &safe_name).map_err(|_| codes::DRAG_VIRTUAL_FILE_READ_FAILED)?;
    use std::io::Write;
    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    // 声明值只能收紧、不能放宽：来源声称 1KB 就最多写 1KB，
    // 声称未知则用「本批剩余额度」与单条上限中更小者兜底。
    let limit = declared
        .unwrap_or(hard_cap)
        .min(hard_cap)
        .min(MAX_VIRTUAL_FILE_BYTES);
    loop {
        // 每块都核对：一个 2GB 的流读几分钟，用户随时可能关闭面板/放弃。
        if cancel.load(Ordering::SeqCst) {
            stage::drop_part(&part);
            return Err(codes::DRAG_OPERATION_EXPIRED);
        }
        let mut read: u32 = 0;
        let hr = unsafe {
            stream.Read(
                buf.as_mut_ptr() as *mut _,
                buf.len() as u32,
                Some(&mut read),
            )
        };
        if hr.is_err() {
            stage::drop_part(&part);
            return Err(codes::DRAG_VIRTUAL_FILE_READ_FAILED);
        }
        if read == 0 {
            break;
        }
        total += u64::from(read);
        if total > limit || total > MAX_VIRTUAL_FILE_BYTES {
            stage::drop_part(&part);
            return Err(codes::DRAG_SIZE_LIMIT_EXCEEDED);
        }
        if file.write_all(&buf[..read as usize]).is_err() {
            stage::drop_part(&part);
            return Err(codes::DRAG_VIRTUAL_FILE_READ_FAILED);
        }
    }
    if file.sync_all().is_err() {
        stage::drop_part(&part);
        return Err(codes::DRAG_VIRTUAL_FILE_READ_FAILED);
    }
    drop(file);
    let dest = dir.join(&safe_name);
    stage::finalize(&part, &dest).map_err(|_| codes::DRAG_VIRTUAL_FILE_READ_FAILED)?;
    Ok((dest, total))
}

// ── 诊断辅助 ───────────────────────────────────────────────

/// 安装失败时写一条结构化诊断（只含错误文本，不含任何来源内容）。
///
/// 走 `diagnostics::emit`（全局入口）：诊断系统尚未初始化时只会被静默丢弃，
/// 不会反过来影响启动流程。
/// 部分接管时写一条结构化诊断：只含窗口计数，不含句柄与内容。
pub(crate) fn report_install_partial(report: &InstallReport) {
    use crate::diagnostics::{self, DiagLevel, DiagStatus};
    diagnostics::emit(
        diagnostics::event(
            DiagLevel::Warn,
            "dragdrop",
            "install-bridge",
            "native-drop-bridge",
        )
        .status(DiagStatus::Failed)
        .stage("setup")
        .operation("drag-bridge-install")
        .error_code(codes::DRAG_NATIVE_BRIDGE_PARTIAL)
        .error_category(codes::category(codes::DRAG_NATIVE_BRIDGE_PARTIAL))
        .message("部分窗口未能接管原生拖入接收")
        .metadata("total", serde_json::json!(report.total))
        .metadata("installed", serde_json::json!(report.installed))
        .metadata("failed", serde_json::json!(report.failed))
        .metadata("recovered", serde_json::json!(report.recovered))
        .metadata("topLevelOk", serde_json::json!(report.top_level_ok))
        .build(),
    );
}

pub fn report_install_failure(error: &str) {
    use crate::diagnostics::{self, DiagLevel, DiagStatus};
    diagnostics::emit(
        diagnostics::event(
            DiagLevel::Warn,
            "dragdrop",
            "install-bridge",
            "native-drop-bridge",
        )
        .status(DiagStatus::Failed)
        .stage("setup")
        .operation("drag-bridge-install")
        .error_code(codes::DRAG_NATIVE_BRIDGE_FAILED)
        .error_category(codes::category(codes::DRAG_NATIVE_BRIDGE_FAILED))
        .message(format!(
            "原生拖入接收桥安装失败，已退化为仅支持本地文件路径: {error}"
        ))
        .build(),
    );
}
