//! 多类型内容专属操作：图片另存 / OCR / 链接与路径（自 commands/clipboard.rs 284–559 行拆分）。

use super::*;

// ── 多类型内容专属操作（v0.7）：图片另存 / 链接打开 / 文件打开与定位 ──

/// 有界并发闸门（图片保存与路径状态检查共用）。
///
/// 满额直接返回可重试的 `Overloaded`，不排队、不新开线程；配额由 [`QuotaGuard`]
/// 在后台任务真正结束（成功、失败或 panic 展开）时归还，进程内后台任务数有上界。
pub(super) struct Quota {
    pub(super) active: &'static AtomicUsize,
    pub(super) limit: usize,
    pub(super) busy: &'static str,
}

impl Quota {
    pub(super) fn acquire(&'static self) -> AppResult<QuotaGuard> {
        self.active
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| {
                (n < self.limit).then_some(n + 1)
            })
            .map(|_| QuotaGuard {
                active: self.active,
            })
            .map_err(|_| AppError::Overloaded(self.busy.into()))
    }
}

/// 一个已占用的配额；移入后台闭包后随闭包结束归还，`Drop` 在 panic 展开时同样执行。
pub(super) struct QuotaGuard {
    pub(super) active: &'static AtomicUsize,
}

impl Drop for QuotaGuard {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
    }
}

/// 图片另存为：前端已有同步 in-flight 守卫，这里再加一道上限，即使绕过 UI 直接
/// 连发 IPC，也不会把阻塞线程池堆成无界的写盘队列。
const MAX_CONCURRENT_SAVES: usize = 2;
static ACTIVE_SAVES: AtomicUsize = AtomicUsize::new(0);
pub(super) static SAVE_QUOTA: Quota = Quota {
    active: &ACTIVE_SAVES,
    limit: MAX_CONCURRENT_SAVES,
    busy: "图片保存任务过多，请稍后重试",
};

/// 文件路径状态检查：网络盘/断连盘上的 `metadata` 可能长时间阻塞，限制同时存在的
/// 批量任务数，避免连发请求把阻塞线程池排满；超限同样直接拒绝。
const MAX_CONCURRENT_PATH_CHECKS: usize = 3;
static ACTIVE_PATH_CHECKS: AtomicUsize = AtomicUsize::new(0);
static PATH_STATUS_QUOTA: Quota = Quota {
    active: &ACTIVE_PATH_CHECKS,
    limit: MAX_CONCURRENT_PATH_CHECKS,
    busy: "文件状态检查任务过多，请稍后重试",
};

/// 本地 OCR：同一时刻只允许 1 个识别任务。第二张图直接得到 busy 反馈，
/// 不排队、不新开线程；前端加载态同时禁用按钮，重复点击不会重复启动。
const MAX_CONCURRENT_OCR: usize = 1;
static ACTIVE_OCR: AtomicUsize = AtomicUsize::new(0);
static OCR_QUOTA: Quota = Quota {
    active: &ACTIVE_OCR,
    limit: MAX_CONCURRENT_OCR,
    busy: "另一张图片正在识别，请稍后重试",
};

/// 加密现有剪贴板历史（正文 + 历史图片）：先做可核对备份，再迁移。
///
/// 安全约束：
/// - 备份校验失败直接中止，不写入任何密文；
/// - 与采集写入共用 `capture_gate` 临界区，迁移期间不接受新的资产/正文写入；
/// - 幂等：中断后可重跑，已加密的行/资产会被跳过；
/// - 全过程在阻塞线程池执行，不占用主线程。
#[tauri::command]
pub async fn clipboard_encrypt_history_migrate(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<crate::clipboard::secure_migration::MigrationOutcome> {
    // `runtime` 返回借用，后台任务需要 'static：先克隆 Arc 再移入阻塞线程。
    let rt = runtime(&state).clone();
    tauri::async_runtime::spawn_blocking(move || {
        let gate = rt
            .capture_gate
            .lock()
            .map_err(|_| AppError::Unavailable("剪贴板采集临界区不可用".into()))?;
        let outcome = crate::clipboard::secure_migration::encrypt_existing_history_with_backup(
            &rt.db, &rt.root,
        )?;
        drop(gate);
        Ok(outcome)
    })
    .await
    .map_err(|e| {
        AppError::Io(std::io::Error::other(format!(
            "剪贴板历史加密后台任务异常结束：{e}"
        )))
    })?
}

/// 图片另存为：把落盘的原始 PNG 写入用户选择的路径，返回写入的字节数。
///
/// **覆盖授权**：系统保存对话框只负责选路径，不构成可验证的覆盖授权。前端在目标
/// 已存在时先经应用内确认框取得授权，再把 `overwrite=true` 显式传入；后端不缓存、
/// 不复用授权，也绝不因冲突自行改走覆盖分支。
///
/// **执行**：资源定位（短小的本地查询）在命令线程完成；读取缓存 PNG 与写盘是阻塞
/// I/O，整体移入 Tauri 阻塞线程池，不在主线程/异步运行时等待。失败清理、排他创建
/// 与安全替换的边界都在 [`export::save_png_bytes`]：
/// - `overwrite=false` 时目标已存在返回「目标文件已存在，未覆盖」，绝不静默覆盖；
/// - `overwrite=true` 时用同目录临时文件 + rename 替换，失败不破坏原文件。
#[tauri::command]
pub async fn clipboard_save_image(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
    path: String,
    overwrite: bool,
) -> AppResult<u64> {
    let rt = runtime(&state);
    let abs = store::image_abs_path(&rt.db, &rt.root, &item_id)
        .ok_or_else(|| AppError::NotFound("图片缓存不存在或已被清理，无法保存".into()))?;
    let target = validate_save_path(&path)?;
    let slot = SAVE_QUOTA.acquire()?;
    tauri::async_runtime::spawn_blocking(move || -> AppResult<u64> {
        // 配额随闭包存活到后台任务真正结束（含 panic 展开），不会提前归还。
        let _slot = slot;
        let bytes = std::fs::read(&abs)?;
        export::save_png_bytes(&target, &bytes, overwrite)
    })
    .await
    .map_err(|e| {
        // JoinError 只说明后台任务异常结束（panic 或被取消）；如实上报，不伪装成功。
        AppError::Io(std::io::Error::other(format!(
            "图片保存后台任务异常结束：{e}"
        )))
    })?
}

/// 另存路径校验：绝对路径 + .png 扩展名（存储格式是 PNG，防止写出打不开的文件）。
pub(super) fn validate_save_path(path: &str) -> AppResult<std::path::PathBuf> {
    let target = std::path::PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err(AppError::Validation("保存路径为空".into()));
    }
    if !target.is_absolute() {
        return Err(AppError::Validation("保存路径必须是绝对路径".into()));
    }
    match target.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("png") => Ok(target),
        _ => Err(AppError::Validation(
            "保存路径必须以 .png 结尾（存储格式为 PNG）".into(),
        )),
    }
}

/// 图片文字识别（本地 Windows OCR）：入参只有已有条目 id，Rust 侧直接读图片缓存，
/// 不通过 IPC 传整张 PNG。识别在阻塞线程池执行，同一时刻最多 1 个任务。
///
/// 返回结构化状态而不是抛错：busy / unavailable / empty / cancelled 都是正常结果，
/// 前端据此恢复按钮并给出明确提示。`request_id` 由前端生成，用于精准取消当前任务。
#[tauri::command]
pub async fn clipboard_ocr(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
    request_id: String,
) -> AppResult<OcrReport> {
    let request_id = request_id.trim().to_string();
    if request_id.is_empty() || request_id.len() > 64 {
        return Err(AppError::Validation("识别请求标识无效".into()));
    }
    let rt = runtime(&state).clone();
    let slot = match OCR_QUOTA.acquire() {
        Ok(slot) => slot,
        // 并发上限：不排队、不报错，回结构化忙碌状态让前端恢复按钮。
        Err(_) => return Ok(OcrReport::busy("另一张图片正在识别，请稍后重试")),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        rt.ocr.recognize(&rt.db, &rt.root, &item_id, &request_id)
    })
    .await
    .map_err(|e| AppError::Io(std::io::Error::other(format!("识别后台任务异常结束：{e}"))))
}

/// 取消进行中的识别（只匹配同一个 `request_id`，切换条目后的旧取消不会误伤新请求）。
/// 返回是否真的命中当前任务；未命中不算错误。
#[tauri::command]
pub fn clipboard_ocr_cancel(
    state: State<'_, Arc<ClipboardRuntime>>,
    request_id: String,
) -> AppResult<bool> {
    Ok(runtime(&state).ocr.cancel(request_id.trim()))
}

/// 用系统默认浏览器打开链接条目。
///
/// URL 取自库内条目正文（不信任前端回传），复用导航模块的 URL 校验
/// （仅允许 http/https、长度与非法字符限制），打开委托给 opener 插件，
/// 结果是委派性质——不宣称浏览器已成功加载。
#[tauri::command]
pub fn clipboard_open_url(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    let item = store::get_item(&rt.db, &item_id)?;
    if item.kind != KIND_URL {
        return Err(AppError::Validation("该条目不是链接类型".into()));
    }
    crate::navigation::validate_url(&item.text)?;
    use tauri_plugin_opener::OpenerExt;
    rt.app
        .opener()
        .open_url(item.text.trim(), None::<&str>)
        .map_err(|e| AppError::Validation(format!("打开链接失败：{}", e)))
}

/// 用系统关联程序打开本地文件/目录：路径复用导航模块校验（绝对路径 + 必须存在）。
#[tauri::command]
pub fn clipboard_open_local_path(path: String, app: AppHandle) -> AppResult<()> {
    let p = crate::navigation::validate_local_path(&path)?;
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(p.to_string_lossy().as_ref(), None::<&str>)
        .map_err(|e| AppError::Validation(format!("打开失败：{}", e)))
}

/// 在资源管理器中定位文件（/select）。与导航 router 的 reveal 行为一致。
#[tauri::command]
pub fn clipboard_reveal_local_path(path: String) -> AppResult<()> {
    let p = crate::navigation::validate_local_path(&path)?;
    let arg = format!("/select,{}", p.display());
    std::process::Command::new("explorer.exe")
        .arg(&arg)
        .spawn()
        .map_err(|e| AppError::Validation(format!("资源管理器启动失败：{}", e)))?;
    Ok(())
}

/// 批量路径状态的执行体（纯函数，便于单测）：最多处理 200 条，保留输入顺序。
pub(super) fn path_states(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .take(200)
        .map(|p| match std::fs::metadata(p.trim()) {
            Ok(_) => "ok".into(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => "missing".into(),
            Err(_) => "inaccessible".into(),
        })
        .collect()
}

/// 批量查询文件路径状态：ok / missing / inaccessible。
///
/// 供详情页区分「已移动/删除」与「无权限」，上限 200 条防止滥用。
///
/// `metadata` 在机械盘、网络共享或断连盘上可能长时间阻塞；这里把整批查询放进
/// **一个**阻塞线程池任务（不按路径开线程），避免卡住 UI 线程。同时最多允许
/// [`MAX_CONCURRENT_PATH_CHECKS`] 个批量任务并行：超出立即以可重试的 `Overloaded`
/// 拒绝，不排无界队列。成功返回值与字段不变；后台任务异常结束时以错误拒绝，
/// 前端按「未知」处理，绝不把所有路径当成存在，也不把「繁忙」误当成文件丢失。
#[tauri::command]
pub async fn clipboard_path_status(paths: Vec<String>) -> AppResult<Vec<String>> {
    // 配额在进入线程池前获取：超限时立即拒绝，不形成等待队列。
    let slot = PATH_STATUS_QUOTA.acquire()?;
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Vec<String>> {
        // 配额随闭包存活到批量查询真正结束（含 panic 展开），不会提前归还。
        let _slot = slot;
        Ok(path_states(paths))
    })
    .await
    .map_err(|e| {
        AppError::Io(std::io::Error::other(format!(
            "路径状态检查后台任务异常结束：{e}"
        )))
    })?
}

