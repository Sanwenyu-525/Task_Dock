//! 智能剪贴板命令层：历史/分组/复制/逐项粘贴/任务关联/Agent 导出。
//!
//! 列表接口只返回预览（正文与 HTML 清空），完整内容通过 `clipboard_item` 单条获取，
//! 避免一次把数百条大文本/网页塞进前端内存。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::clipboard::agent_bridge::{self, AgentTargetsSnapshot, ExportPackage};
use crate::clipboard::export;
use crate::clipboard::export_gate;
use crate::clipboard::paste::{self, PasteStartReport};
use crate::clipboard::platform::{self, ClipboardPayload, TargetWindow};
use crate::clipboard::store::{self, ClipboardFilter, ClipboardTaskLink, PasteItemRow, PasteJob};
use crate::clipboard::{
    engine, ocr::OcrReport, CleanupReport, ClearReport, ClipboardGroup, ClipboardGroupItemPosition,
    ClipboardGroupPage, ClipboardItem, ClipboardRuntime, ClipboardStats, ClipboardView, CopyReport,
    DeleteReport, KIND_FILES, KIND_IMAGE, KIND_URL,
};
use crate::db::Settings;
use crate::error::{AppError, AppResult};
use crate::security_audit::{
    self, AuditEvent, CATEGORY_CLIPBOARD, EVENT_CLIPBOARD_EXPORT_FAILED,
    EVENT_CLIPBOARD_EXPORT_PURGED, EVENT_CLIPBOARD_EXPORT_SUCCEEDED, RESULT_FAILED, RESULT_OK,
};

/// 列表/分组压缩：正文与 HTML 不随列表下发，完整内容走 `clipboard_item` 单条取。
///
/// 语义按内容类型分别处理（图片不生成假正文），实现在 `engine::compact_item`：
/// 图片保留采集时真实存在的附带文本，`preview`（尺寸描述）独立保存。
fn compact(item: &ClipboardItem) -> ClipboardItem {
    engine::compact_item(item)
}

fn runtime<'a>(state: &'a State<'_, Arc<ClipboardRuntime>>) -> &'a Arc<ClipboardRuntime> {
    state.inner()
}

#[tauri::command]
pub fn clipboard_view(
    state: State<'_, Arc<ClipboardRuntime>>,
    filter: Option<ClipboardFilter>,
) -> AppResult<ClipboardView> {
    let rt = runtime(&state);
    let settings = Settings::load_clipboard(&rt.db).settings;
    let filter = filter.unwrap_or_default();
    let mut view = store::view(&rt.db, &filter, &settings)?;
    for item in &mut view.items {
        let compacted = compact(item);
        *item = compacted;
    }
    Ok(view)
}

#[tauri::command]
pub fn clipboard_sources(
    state: State<'_, Arc<ClipboardRuntime>>,
    limit: Option<i64>,
) -> AppResult<Vec<store::ClipboardSourceOption>> {
    store::list_source_apps(&runtime(&state).db, limit.unwrap_or(12))
}

#[tauri::command]
pub fn clipboard_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
) -> AppResult<ClipboardItem> {
    store::get_item(&runtime(&state).db, &item_id)
}

#[tauri::command]
pub fn clipboard_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let mut group = store::get_group(&rt.db, &group_id)?;
    for item in &mut group.items {
        let compacted = compact(item);
        *item = compacted;
    }
    Ok(group)
}

/// Lite 分组有界分页：SQL 阶段排序/筛选/LIMIT，不读正文与原图字节。
///
/// `imagesOnly=true` 时只返回图片条目；`limit` 超过 `store::GROUP_PAGE_MAX_LIMIT` 时
/// 按上限截断，实际生效值随响应返回。完整分组详情仍走 `clipboard_group`（行为不变）。
#[tauri::command]
pub fn clipboard_group_page(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
    images_only: Option<bool>,
) -> AppResult<ClipboardGroupPage> {
    store::get_group_page(
        &runtime(&state).db,
        &group_id,
        limit,
        offset,
        images_only.unwrap_or(false),
    )
}

/// Lite 原图预览的条目定位：返回条目在组内「图片序列」中的 0-based 序位与组版本。
///
/// 与 `clipboard_group_page` 同风格（同步命令、有界查询），供前端在组内容变化后按
/// 图片 ID 恢复当前预览。组不存在 → NotFound；条目不在组内或不是图片 → found=false。
#[tauri::command]
pub fn clipboard_group_item_position(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_id: String,
) -> AppResult<ClipboardGroupItemPosition> {
    store::get_group_item_position(&runtime(&state).db, &group_id, &item_id)
}

#[tauri::command]
pub fn clipboard_stats(state: State<'_, Arc<ClipboardRuntime>>) -> AppResult<ClipboardStats> {
    let rt = runtime(&state);
    let settings = Settings::load_clipboard(&rt.db).settings;
    store::stats(&rt.db, &settings)
}

#[tauri::command]
pub fn clipboard_thumb(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
) -> AppResult<Option<String>> {
    let rt = runtime(&state);
    store::thumb_data_url(&rt.db, &rt.root, &item_id)
}

/// 工作台大图预览（最长边 640px，按需生成并缓存）。
///
/// 与 `clipboard_thumb`（192px 列表缩略图）分开是**新增命令**而不是改签名：
/// 旧命令仍是列表与胶囊面板的稳定契约，卡片放大只多一条可失败的预览链路，
/// 老数据/旧前端调用不受影响。解码与缩放放在阻塞线程池，命令线程只做查询。
#[tauri::command]
pub async fn clipboard_preview(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
) -> AppResult<Option<String>> {
    let rt = Arc::clone(runtime(&state));
    tauri::async_runtime::spawn_blocking(move || {
        // 缓存是否必须加密由当前设置决定：开启历史加密时派生缓存也必须加密，
        // 密钥不可用时只返回内存预览、不落明文（见 store::preview_data_url）。
        let require_encryption = Settings::load_clipboard(&rt.db)
            .settings
            .clipboard_encrypt_history;
        store::preview_data_url(&rt.db, &rt.root, &item_id, require_encryption)
    })
    .await
    .map_err(|e| {
        AppError::Io(std::io::Error::other(format!(
            "预览图后台任务异常结束：{e}"
        )))
    })?
}

#[tauri::command]
pub fn clipboard_image(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
) -> AppResult<Option<String>> {
    let rt = runtime(&state);
    store::image_data_url(&rt.db, &rt.root, &item_id)
}

fn variant_mode(payload: &ClipboardPayload) -> &'static str {
    match payload {
        ClipboardPayload::Text { html: Some(_), .. } => "html",
        ClipboardPayload::Text { .. } => "text",
        ClipboardPayload::Image { .. } => "image",
        ClipboardPayload::Files { .. } => "files",
    }
}

fn payload_bytes(payload: &ClipboardPayload) -> i64 {
    match payload {
        ClipboardPayload::Text { text, html } => {
            (text.len() + html.as_ref().map(|h| h.len()).unwrap_or(0)) as i64
        }
        ClipboardPayload::Image { png, .. } => png.len() as i64,
        ClipboardPayload::Files { paths } => paths.iter().map(|p| p.len()).sum::<usize>() as i64,
    }
}

fn item_copy_warnings(item: &ClipboardItem) -> Vec<String> {
    if item.kind != KIND_FILES {
        return Vec::new();
    }
    let missing = item
        .file_paths
        .iter()
        .filter(|p| !std::path::Path::new(p).is_file())
        .count();
    if missing > 0 {
        vec![format!(
            "{missing} 个文件路径已不存在，粘贴到目标应用后可能缺失"
        )]
    } else {
        Vec::new()
    }
}

/// 单条复制（显式操作）：写入与自写登记在同一访问锁内完成，监听侧不会重复记录。
#[tauri::command]
pub fn clipboard_copy_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let item = store::get_item(&rt.db, &item_id)?;
    let payload = crate::clipboard::paste::payload_for_item(&rt.db, &rt.root, &item)?;
    let mode = variant_mode(&payload);
    let bytes = payload_bytes(&payload);
    let outcome = platform::write_payload_notifying_detailed(&payload, &rt.self_write)?;
    let (seq, degraded) = match outcome {
        platform::WriteOutcome::Written { seq, degraded, .. } => (seq, degraded),
        platform::WriteOutcome::SequenceChanged => {
            return Err(AppError::Validation("剪贴板状态已变化，写入已取消".into()));
        }
        platform::WriteOutcome::Unverifiable => {
            return Err(AppError::Validation(
                "无法验证剪贴板当前内容，写入已取消".into(),
            ));
        }
    };
    // 剪贴板写入成功即复制成功。使用次数只是附带统计：统计持久化失败不能把一次
    // 真实成功的复制改判为失败（用户会看到「复制失败」并重复复制）。失败时通过
    // warnings 让前端显示「部分成功」，且不本地累加次数（没落库的次数不能显示）；
    // 绝不为了补偿统计而重复写剪贴板，也不改变列表排序语义。
    let mut warnings = item_copy_warnings(&item);
    for fmt in &degraded {
        warnings.push(format!("{fmt} 格式未能写入系统剪贴板"));
    }
    let stats_recorded = match store::bump_copy(&rt.db, &item_id) {
        Ok(()) => true,
        Err(e) => {
            tracing::warn!("剪贴板使用次数记录失败：{e}");
            warnings.push("使用次数未能记录（统计写入失败），不影响本次复制".into());
            false
        }
    };
    let mut kind_counts = crate::clipboard::GroupKindCounts::default();
    kind_counts.add(&item.kind);
    let is_image = item.kind == KIND_IMAGE;
    let partial = !degraded.is_empty() || !stats_recorded || !warnings.is_empty();
    Ok(CopyReport {
        mode: mode.into(),
        bytes,
        warnings,
        notices: Vec::new(),
        sequence: seq,
        item_count: 1,
        stats_recorded,
        outcome: if partial { "partial" } else { "complete" }.into(),
        kind_counts,
        image_total: i64::from(is_image),
        image_copied: i64::from(is_image),
        image_failed: 0,
        degraded_formats: degraded,
        order_preserved: true,
    })
}

/// 通用文本写入（路径、目录、令牌等）：与单项复制共用同一条受控写入路径。
///
/// 必须走 Rust 端 `write_payload_notifying`：WebView 的 Clipboard API 写入
/// 无法登记自写序列号，监听线程会把它当成外部复制重新入库。
#[tauri::command]
pub fn clipboard_copy_text(state: State<'_, Arc<ClipboardRuntime>>, text: String) -> AppResult<()> {
    let rt = runtime(&state);
    let payload = ClipboardPayload::Text { text, html: None };
    platform::write_payload_notifying(&payload, &rt.self_write)?;
    Ok(())
}

// ── 多类型内容专属操作（v0.7）：图片另存 / 链接打开 / 文件打开与定位 ──

/// 有界并发闸门（图片保存与路径状态检查共用）。
///
/// 满额直接返回可重试的 `Overloaded`，不排队、不新开线程；配额由 [`QuotaGuard`]
/// 在后台任务真正结束（成功、失败或 panic 展开）时归还，进程内后台任务数有上界。
struct Quota {
    active: &'static AtomicUsize,
    limit: usize,
    busy: &'static str,
}

impl Quota {
    fn acquire(&'static self) -> AppResult<QuotaGuard> {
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
struct QuotaGuard {
    active: &'static AtomicUsize,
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
static SAVE_QUOTA: Quota = Quota {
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
fn validate_save_path(path: &str) -> AppResult<std::path::PathBuf> {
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
fn path_states(paths: Vec<String>) -> Vec<String> {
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

fn load_group_items(rt: &ClipboardRuntime, group_id: &str) -> AppResult<ClipboardGroup> {
    store::get_group(&rt.db, group_id)
}

/// 富文本批量复制共享实现（整组与任意多选共用）：
/// 统一 resolver 读取/校验/预算，manual_copy 负责 HTML/CF_HTML 输出与报告。
fn copy_rich_impl(
    rt: &ClipboardRuntime,
    group_id: &str,
    items: &[ClipboardItem],
) -> AppResult<CopyReport> {
    crate::clipboard::manual_copy::copy_rich(&rt.db, &rt.root, group_id, items, &rt.self_write)
}

/// 文件/图片扫描的纯逻辑结果：不触碰系统剪贴板，便于在临时文件/注入闭包下单测。
struct FilesScan {
    paths: Vec<String>,
    warnings: Vec<String>,
    skipped: bool,
    image_total: i64,
    image_copied: i64,
    kind_counts: crate::clipboard::GroupKindCounts,
}

/// 扫描待复制条目：文件条目取原始路径，图片条目经注入闭包解析本地缓存原图；
/// 其余类型（文字/链接/HTML 等）与缺失资产一律排除并记录 warning + `skipped`。
///
/// `resolve_image` 把图片条目解析为可写入 `CF_HDROP` 的绝对路径；生产闭包走
/// `store::image_abs_path`，测试闭包返回预置路径，避免依赖真实资产库与系统剪贴板。
fn scan_files_items<F>(items: &[ClipboardItem], resolve_image: F) -> FilesScan
where
    F: Fn(&ClipboardItem) -> Option<std::path::PathBuf>,
{
    let mut paths: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut kind_counts = crate::clipboard::GroupKindCounts::default();
    let mut image_total = 0i64;
    let mut image_copied = 0i64;
    let mut skipped = false;
    for (idx, item) in items.iter().enumerate() {
        kind_counts.add(&item.kind);
        match item.kind.as_str() {
            KIND_FILES => {
                if item.file_paths.is_empty() {
                    // 文件条目没有任何路径：必须记录跳过原因，不能静默排除。
                    skipped = true;
                    warnings.push(format!("第 {} 项文件条目没有有效文件路径", idx + 1));
                    continue;
                }
                for p in &item.file_paths {
                    if std::path::Path::new(p).is_file() {
                        paths.push(p.clone());
                    } else {
                        skipped = true;
                        warnings.push(format!("第 {} 项的文件已不存在：{}", idx + 1, p));
                    }
                }
            }
            KIND_IMAGE => {
                image_total += 1;
                match resolve_image(item) {
                    Some(p) => {
                        paths.push(p.to_string_lossy().into_owned());
                        image_copied += 1;
                    }
                    None => {
                        skipped = true;
                        warnings.push(format!("第 {} 项图片文件缺失，已跳过", idx + 1));
                    }
                }
            }
            other => {
                // 非文件/图片条目被排除：必须标记跳过，不能在 warnings 非空时仍报完全成功。
                skipped = true;
                warnings.push(format!(
                    "第 {} 项不是文件/图片（{}），未包含在文件复制中",
                    idx + 1,
                    other
                ));
            }
        }
    }
    FilesScan {
        paths,
        warnings,
        skipped,
        image_total,
        image_copied,
        kind_counts,
    }
}

/// 文件列表批量复制共享实现：文件条目取原始路径、图片条目取本地缓存原图。
fn copy_files_impl(rt: &ClipboardRuntime, items: &[ClipboardItem]) -> AppResult<CopyReport> {
    let scan = scan_files_items(items, |item| {
        store::image_abs_path(&rt.db, &rt.root, &item.id)
    });
    if scan.paths.is_empty() {
        return Err(AppError::Validation("没有可复制的文件或图片".into()));
    }
    let mut notices = Vec::new();
    if scan.image_copied > 0 {
        notices.push("图片使用 Task Dock 本地缓存路径，清理历史后该路径会失效".into());
    }
    let payload = ClipboardPayload::Files {
        paths: scan.paths.clone(),
    };
    let seq = platform::write_payload_notifying(&payload, &rt.self_write)?;
    // 兜底：只要发生过跳过或存在 warning（真实失败/缺失/降级），就不得报完全成功。
    let partial = scan.skipped || !scan.warnings.is_empty();
    Ok(CopyReport {
        mode: "files".into(),
        bytes: scan.paths.iter().map(|p| p.len()).sum::<usize>() as i64,
        warnings: scan.warnings,
        notices,
        sequence: seq,
        item_count: scan.paths.len() as i64,
        // 批量复制不累加单条使用次数，不存在统计失败。
        stats_recorded: true,
        outcome: if partial { "partial" } else { "complete" }.into(),
        kind_counts: scan.kind_counts,
        image_total: scan.image_total,
        image_copied: scan.image_copied,
        image_failed: scan.image_total - scan.image_copied,
        degraded_formats: Vec::new(),
        order_preserved: true,
    })
}

/// 整组富文本复制。
#[tauri::command]
pub fn clipboard_copy_group_rich(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let group = load_group_items(rt, &group_id)?;
    if group.items.is_empty() {
        return Err(AppError::Validation("分组为空，无可复制内容".into()));
    }
    copy_rich_impl(rt, &group.id, &group.items)
}

/// 任意多选批量富文本复制：按选择顺序整合，不创建永久分组。
#[tauri::command]
pub fn clipboard_copy_items_rich(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_ids: Vec<String>,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let items = store::get_items_by_ids(&rt.db, &item_ids)?;
    if items.is_empty() {
        return Err(AppError::Validation("所选条目不存在或已删除".into()));
    }
    copy_rich_impl(rt, "", &items)
}

/// 整组文件复制：把分组内的文件与图片原图作为文件列表写入剪贴板。
#[tauri::command]
pub fn clipboard_copy_group_files(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let group = load_group_items(rt, &group_id)?;
    copy_files_impl(rt, &group.items)
}

/// 任意多选批量文件复制：不把普通文字变成文件；缺失文件跳过并在警告中说明。
#[tauri::command]
pub fn clipboard_copy_items_files(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_ids: Vec<String>,
) -> AppResult<CopyReport> {
    let rt = runtime(&state);
    let items = store::get_items_by_ids(&rt.db, &item_ids)?;
    if items.is_empty() {
        return Err(AppError::Validation("所选条目不存在或已删除".into()));
    }
    copy_files_impl(rt, &items)
}

#[tauri::command]
pub fn clipboard_toggle_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
    flag: String,
) -> AppResult<ClipboardItem> {
    let rt = runtime(&state);
    let item = store::toggle_item_flag(&rt.db, &item_id, &flag)?;
    rt.emit_changed("toggle-item");
    Ok(item)
}

/// 编辑条目标题：非空设为手动标题（自动规则不再覆盖）；空串恢复自动生成。
#[tauri::command]
pub fn clipboard_rename_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    item_id: String,
    title: String,
) -> AppResult<ClipboardItem> {
    let rt = runtime(&state);
    let item = store::rename_item(&rt.db, &item_id, &title)?;
    // 标题影响列表与分组搜索结果，广播让已打开的列表静默刷新
    rt.emit_changed("rename-item");
    Ok(item)
}

#[tauri::command]
pub fn clipboard_toggle_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    flag: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::toggle_group_flag(&rt.db, &group_id, &flag)?;
    rt.emit_changed("toggle-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_close_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::close_group(&rt.db, &group_id)?;
    rt.emit_changed("close-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_delete_items(
    state: State<'_, Arc<ClipboardRuntime>>,
    ids: Vec<String>,
) -> AppResult<DeleteReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() {
        // 删除会连带删掉图片资产；粘贴队列按 id 逐项读取，
        // 资产先没了，后面的项只能以「图片文件缺失」跳过。
        return Err(AppError::Validation(
            "粘贴进行中，暂不删除剪贴板条目".into(),
        ));
    }
    let report = store::delete_items(&rt.db, &rt.root, &ids)?;
    // 只失效被删条目的 OCR 结果缓存，其余条目不受影响；确实删除了才推进代数。
    if report.deleted > 0 {
        rt.ocr.invalidate_items(&ids);
    }
    rt.emit_changed("delete-items");
    Ok(report)
}

#[tauri::command]
pub fn clipboard_delete_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    also_delete_items: bool,
) -> AppResult<DeleteReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() && also_delete_items {
        return Err(AppError::Validation(
            "粘贴进行中，暂不删除剪贴板条目".into(),
        ));
    }
    let report = store::delete_group(&rt.db, &rt.root, &group_id, also_delete_items)?;
    // 按「条目仍存在且内容哈希未变」校正缓存：删掉的随组失效，未删的保留；
    // 实际删除了条目时即使缓存为空也推进代数，避免在跑的旧任务回写已删条目。
    rt.ocr.retain_existing(&rt.db, report.deleted > 0);
    rt.emit_changed("delete-group");
    Ok(report)
}

/// 一键清空：删除全部普通历史条目（收藏/置顶豁免，报告含 `items_retained` 保留数），
/// 清空后变空的分组一并删除；解除被删条目的任务/现场关联，并在提交后清理失去
/// 引用的内部缓存。系统剪贴板与外部原始文件不受影响。
#[tauri::command]
pub fn clipboard_clear_history(state: State<'_, Arc<ClipboardRuntime>>) -> AppResult<ClearReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() {
        return Err(AppError::Validation(
            "粘贴进行中，暂不清空剪贴板历史".into(),
        ));
    }
    // 与入库线程互斥：先推进采集代数再删库，清空前产生的事件/排队内容
    // 不会在清空完成后把旧内容重新写回历史；清空期间新的外部复制仍会被记录。
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    // 记录清空时刻的剪贴板序列号：清空前入队、清空后才派发的旧事件
    // 即使拿到新代数，采集侧也会因「不晚于清空水位」把它丢弃。
    rt.clear_seq.store(
        crate::clipboard::platform::current_sequence(),
        Ordering::SeqCst,
    );
    rt.capture_epoch.fetch_add(1, Ordering::SeqCst);
    let report = store::clear_history(&rt.db, &rt.root)?;
    // 按保留条目校正缓存（收藏/置顶条目保留时其识别结果可复用）；实际删除了
    // 条目就推进代数，在跑的旧任务不会把已删条目的结果写回缓存。
    rt.ocr.retain_existing(&rt.db, report.items > 0);
    rt.emit_changed("clear-history");
    Ok(report)
}

#[tauri::command]
pub fn clipboard_create_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    name: String,
    item_ids: Vec<String>,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::create_manual_group(&rt.db, &name, &item_ids)?;
    rt.emit_changed("create-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_rename_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    name: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::rename_group(&rt.db, &group_id, &name)?;
    rt.emit_changed("rename-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_add_to_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_ids: Vec<String>,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::add_to_group(&rt.db, &group_id, &item_ids)?;
    rt.emit_changed("add-to-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_remove_group_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_id: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::remove_group_item(&rt.db, &group_id, &item_id)?;
    rt.emit_changed("remove-group-item");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_move_group_item(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_id: String,
    new_index: i64,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::move_group_item(&rt.db, &group_id, &item_id, new_index)?;
    rt.emit_changed("move-group-item");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_split_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    item_ids: Vec<String>,
    name: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::split_group(&rt.db, &group_id, &item_ids, &name)?;
    rt.emit_changed("split-group");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_merge_groups(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_ids: Vec<String>,
    name: String,
) -> AppResult<ClipboardGroup> {
    let rt = runtime(&state);
    let group = store::merge_groups(&rt.db, &group_ids, &name)?;
    rt.emit_changed("merge-groups");
    Ok(group)
}

#[tauri::command]
pub fn clipboard_link_task(
    state: State<'_, Arc<ClipboardRuntime>>,
    task_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<ClipboardTaskLink> {
    let rt = runtime(&state);
    let link = store::link_task(&rt.db, &task_id, &target_type, &target_id)?;
    rt.emit_changed("link-task");
    Ok(link)
}

#[tauri::command]
pub fn clipboard_unlink_task(
    state: State<'_, Arc<ClipboardRuntime>>,
    link_id: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::unlink_task(&rt.db, &link_id)?;
    rt.emit_changed("unlink-task");
    Ok(())
}

#[tauri::command]
pub fn clipboard_task_links(
    state: State<'_, Arc<ClipboardRuntime>>,
    task_id: String,
) -> AppResult<Vec<ClipboardTaskLink>> {
    store::task_links(&runtime(&state).db, &task_id)
}

#[tauri::command]
pub fn clipboard_link_project(
    state: State<'_, Arc<ClipboardRuntime>>,
    project_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<store::ClipboardProjectLink> {
    let rt = runtime(&state);
    let link = store::link_project(&rt.db, &project_id, &target_type, &target_id)?;
    rt.emit_changed("link-project");
    Ok(link)
}

#[tauri::command]
pub fn clipboard_unlink_project(
    state: State<'_, Arc<ClipboardRuntime>>,
    project_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::unlink_project(&rt.db, &project_id, &target_type, &target_id)?;
    rt.emit_changed("unlink-project");
    Ok(())
}

#[tauri::command]
pub fn clipboard_project_links(
    state: State<'_, Arc<ClipboardRuntime>>,
    target_type: String,
    target_id: String,
) -> AppResult<Vec<store::ClipboardProjectLink>> {
    store::project_links(&runtime(&state).db, &target_type, &target_id)
}

#[tauri::command]
pub fn clipboard_link_snapshot(
    state: State<'_, Arc<ClipboardRuntime>>,
    snapshot_id: String,
    target_type: String,
    target_id: String,
) -> AppResult<store::ClipboardSnapshotLink> {
    let rt = runtime(&state);
    let link = store::link_snapshot(&rt.db, &snapshot_id, &target_type, &target_id)?;
    rt.emit_changed("link-snapshot");
    Ok(link)
}

#[tauri::command]
pub fn clipboard_unlink_snapshot(
    state: State<'_, Arc<ClipboardRuntime>>,
    link_id: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::unlink_snapshot(&rt.db, &link_id)?;
    rt.emit_changed("unlink-snapshot");
    Ok(())
}

#[tauri::command]
pub fn clipboard_snapshot_links(
    state: State<'_, Arc<ClipboardRuntime>>,
    snapshot_id: String,
) -> AppResult<Vec<store::ClipboardSnapshotLink>> {
    store::snapshot_links(&runtime(&state).db, &snapshot_id)
}

#[tauri::command]
pub fn clipboard_visible_targets() -> Vec<TargetWindow> {
    platform::visible_targets()
}

/// 目标窗口图标提取：轻量但会读盘，限制同时解码的数量，避免多窗口刷新时堆积。
const MAX_CONCURRENT_ICON_EXTRACTS: usize = 2;
static ACTIVE_ICON_EXTRACTS: AtomicUsize = AtomicUsize::new(0);
static ICON_QUOTA: Quota = Quota {
    active: &ACTIVE_ICON_EXTRACTS,
    limit: MAX_CONCURRENT_ICON_EXTRACTS,
    busy: "图标提取任务过多，请稍后重试",
};

/// 目标窗口的真实应用图标：按当前窗口身份重新解析可执行路径（PID 必须与选中时
/// 一致，防止 HWND/PID 复用后显示成别的应用），在阻塞线程池中按 exe 路径提取。
/// 返回 `None` 表示无图标或任务被限流，前端统一回退到通用窗口图标。
#[tauri::command]
pub async fn clipboard_target_icon(hwnd: isize, expected_pid: Option<u32>) -> Option<String> {
    let slot = ICON_QUOTA.acquire().ok()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        let target = platform::window_target(hwnd)?;
        if let Some(pid) = expected_pid {
            if pid != target.pid {
                return None;
            }
        }
        if target.pid == std::process::id() {
            return None;
        }
        crate::navigation::app_icons::extract_icon_for_exe(&target.exe_path)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub fn clipboard_foreground_target() -> Option<TargetWindow> {
    platform::foreground_target()
}

#[tauri::command]
pub fn clipboard_paste_precheck(hwnd: isize, expected_pid: Option<u32>) -> AppResult<TargetWindow> {
    paste::precheck_target(hwnd, expected_pid)
}

/// 跳转到目标窗口：只激活并核实前台，不写入剪贴板、不发送按键。
///
/// 校验顺序：窗口存在 → PID 与选中时一致（防 HWND 复用）→ 非本应用 → 权限 →
/// `focus_window` 激活 → 再次核实身份与前台。任何一步失败都返回具体原因，
/// 绝不把「已请求切换」当成成功。
#[tauri::command]
pub fn clipboard_focus_target(hwnd: isize, expected_pid: Option<u32>) -> AppResult<TargetWindow> {
    use crate::navigation::window_manager::{focus_window, FocusError};

    let target = paste::precheck_target(hwnd, expected_pid)?;
    match focus_window(hwnd) {
        Ok(_) => {}
        Err(FocusError::WindowVanished) => {
            return Err(AppError::Validation(
                "目标窗口已关闭（句柄失效），请刷新后重新选择".into(),
            ))
        }
        Err(e) => {
            return Err(AppError::Validation(format!(
                "未能切换到目标窗口：{}",
                e.reason_cn()
            )))
        }
    }
    // 切换动画期间窗口可能关闭或句柄被复用：以最终身份与前台状态为准。
    let after = platform::window_target(hwnd)
        .ok_or_else(|| AppError::Validation("目标窗口已关闭".into()))?;
    if after.pid != target.pid {
        return Err(AppError::Validation(
            "目标窗口已被其他窗口复用，请刷新后重新选择".into(),
        ));
    }
    if !platform::is_foreground(hwnd) {
        return Err(AppError::Validation(
            "已请求切换，但目标窗口未确认位于前台".into(),
        ));
    }
    Ok(after)
}

#[tauri::command]
pub fn clipboard_paste_group(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: String,
    target_hwnd: isize,
    expected_pid: Option<u32>,
    item_ids: Option<Vec<String>>,
) -> AppResult<PasteStartReport> {
    let rt = runtime(&state);
    let ids = match item_ids.filter(|v| !v.is_empty()) {
        Some(v) => v,
        None => store::get_group(&rt.db, &group_id)?
            .items
            .into_iter()
            .map(|i| i.id)
            .collect(),
    };
    if ids.is_empty() {
        return Err(AppError::Validation("分组为空，无法逐项粘贴".into()));
    }
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    rt.paste.start(&group_id, target_hwnd, expected_pid, &ids)
}

/// 任意多选逐项粘贴：不依赖永久分组，按传入顺序逐条写入并发送按键。
/// 复用整组粘贴的 PasteManager（互斥、取消、恢复、Unverified 语义全部一致），
/// 审计记录的 group_id 为空串。
#[tauri::command]
pub fn clipboard_paste_items(
    state: State<'_, Arc<ClipboardRuntime>>,
    target_hwnd: isize,
    expected_pid: Option<u32>,
    item_ids: Vec<String>,
) -> AppResult<PasteStartReport> {
    let rt = runtime(&state);
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    let ids = store::prepare_paste_selection(&rt.db, &item_ids)?;
    rt.paste.start("", target_hwnd, expected_pid, &ids)
}

#[tauri::command]
pub fn clipboard_paste_cancel(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
) -> AppResult<()> {
    runtime(&state).paste.cancel(&job_id)
}

#[tauri::command]
pub fn clipboard_paste_resume(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
    target_hwnd: isize,
    expected_pid: Option<u32>,
) -> AppResult<PasteStartReport> {
    let rt = runtime(&state);
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    rt.paste.resume(&job_id, target_hwnd, expected_pid)
}

/// 用户显式处置「结果不确定」条目：`received` 确认已接收，`resend` 明确要求重发。
/// 不接受自动处置——不确定项自动变待处理就会造成重复粘贴。
#[tauri::command]
pub fn clipboard_paste_resolve_uncertain(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
    item_id: String,
    action: String,
) -> AppResult<()> {
    let rt = runtime(&state);
    store::resolve_uncertain_item(&rt.db, &job_id, &item_id, &action)
}

#[tauri::command]
pub fn clipboard_paste_job(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
) -> AppResult<PasteJob> {
    store::get_paste_job(&runtime(&state).db, &job_id)
}

/// 逐项状态：任务中断/暂停后，前端与验收脚本据此定位「第几项卡在哪一步」。
#[tauri::command]
pub fn clipboard_paste_item_states(
    state: State<'_, Arc<ClipboardRuntime>>,
    job_id: String,
) -> AppResult<Vec<PasteItemRow>> {
    store::list_paste_items(&runtime(&state).db, &job_id)
}

#[tauri::command]
pub fn clipboard_paste_active(state: State<'_, Arc<ClipboardRuntime>>) -> Option<String> {
    runtime(&state).paste.active_job()
}

/// 最近一个可继续的任务：页面切走、应用重启后仍能找回暂停/中断的任务。
/// 顺带把「发送阶段崩溃」的条目收敛成 uncertain，避免续跑时被当成待处理项重发。
#[tauri::command]
pub fn clipboard_paste_resumable_job(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<Option<PasteJob>> {
    let rt = runtime(&state);
    let job = store::latest_resumable_paste_job(&rt.db)?;
    if let Some(job) = &job {
        store::reconcile_dispatching_items(&rt.db, &job.id)?;
    }
    store::latest_resumable_paste_job(&rt.db)
}

/// 全部可继续的粘贴任务（按 `started_at DESC`），可按分组过滤。
///
/// 先对候选任务收敛崩溃锚点（`dispatching` → `uncertain`），再按新谓词返回列表；
/// 旧任务不会被更新的新任务静默覆盖。业务逻辑在 [`store::resumable_paste_jobs`]，
/// 本命令只取运行时、收敛、转发。
#[tauri::command]
pub fn clipboard_paste_resumable_jobs(
    state: State<'_, Arc<ClipboardRuntime>>,
    group_id: Option<String>,
) -> AppResult<Vec<PasteJob>> {
    let rt = runtime(&state);
    let candidates = store::resumable_paste_jobs(&rt.db, group_id.as_deref())?;
    for job in &candidates {
        store::reconcile_dispatching_items(&rt.db, &job.id)?;
    }
    store::resumable_paste_jobs(&rt.db, group_id.as_deref())
}

#[tauri::command]
pub fn clipboard_cleanup(state: State<'_, Arc<ClipboardRuntime>>) -> AppResult<CleanupReport> {
    let rt = runtime(&state);
    if rt.paste.is_active() {
        // 清理会删除条目与资产；粘贴队列按 id 逐项读取，删除会让后续项直接丢失。
        return Err(AppError::Validation(
            "粘贴进行中，暂不清理剪贴板历史".into(),
        ));
    }
    let config = Settings::load_clipboard(&rt.db);
    if let Some(error) = config.error.as_ref() {
        // 容量/保留参数不可靠时不得按错误上限清理历史数据。
        return Err(AppError::Validation(format!(
            "剪贴板配置异常，已停止清理：{}",
            error.message()
        )));
    }
    // 与采集入库/清空互斥：避免在“资产文件已写、条目未插库”之间删除新采集的图片。
    let _gate = rt.capture_gate.lock().unwrap_or_else(|e| e.into_inner());
    let report = store::cleanup(&rt.db, &rt.root, &config.settings)?;
    // 自动过期/超额清理后校正 OCR 缓存：已删除或内容变化的条目不再命中。
    rt.ocr.retain_existing(&rt.db, report.items_deleted > 0);
    rt.emit_changed("cleanup");
    Ok(report)
}

/// 采集状态机（与前端 `ClipboardMonitorState` 对齐）。未授权是独立根因态，
/// 不复用「已暂停」或「已停用」，也不允许显示为「监听中」。
fn capture_state(config: &crate::db::ClipboardConfig, monitoring: bool) -> &'static str {
    if !config.consent_granted() {
        "unauthorized"
    } else if config.error.is_some() {
        "config_error"
    } else if !config.settings.clipboard_enabled {
        "disabled"
    } else if config.settings.clipboard_paused {
        "paused"
    } else if monitoring {
        "active"
    } else {
        "not_running"
    }
}

fn consent_status_json(config: &crate::db::ClipboardConfig) -> serde_json::Value {
    use crate::clipboard::consent::{ConsentScopes, CONSENT_VERSION};
    match config.consent.as_ref() {
        Some(record) => serde_json::json!({
            "state": record.state.as_str(),
            "version": record.version,
            "requiredVersion": CONSENT_VERSION,
            "scopes": record.scopes,
            "decidedAt": record.decided_at,
            "source": record.source,
            "needsDecision": record.state.needs_decision(),
            "upgradeReview": record.state == crate::clipboard::consent::ConsentState::PendingUpgrade,
            "prior": record.prior,
        }),
        // 记录缺失/损坏：明确是「未授权」，不是「授权已通过」。
        None => serde_json::json!({
            "state": "invalid",
            "version": 0,
            "requiredVersion": CONSENT_VERSION,
            "scopes": ConsentScopes::default(),
            "decidedAt": null,
            "source": config.origin,
            "needsDecision": true,
            "upgradeReview": false,
            "prior": null,
        }),
    }
}

fn clipboard_status_value(rt: &Arc<ClipboardRuntime>) -> serde_json::Value {
    let config = Settings::load_clipboard(&rt.db);
    let monitoring = rt.monitoring();
    serde_json::json!({
        // 配置异常时对外如实报告「未启用 / 已暂停」，避免界面显示“监听中”。
        "enabled": config.error.is_none() && config.settings.clipboard_enabled,
        "paused": config.error.is_some() || config.settings.clipboard_paused,
        "monitoring": monitoring,
        // 维护线程（看门狗 + 过期清理）是否仍在运行：暂停后据此区分
        // 「已暂停」与「仍在收尾」，前端不得只凭 paused 文案冒充已释放资源。
        "maintenance": rt.maintenance_running(),
        // 采集实例是否正在异步回收（暂停不再阻塞 UI；回收完成前不算 paused）。
        "draining": rt.capture_draining(),
        "configError": config.error,
        "configOrigin": config.origin,
        "captureAllowed": config.capture_allowed(),
        // 未授权（含授权记录缺失/损坏）：采集被后端强制停止，粘贴与历史仍可用。
        "unauthorized": !config.consent_granted(),
        "captureState": capture_state(&config, monitoring),
        "consent": consent_status_json(&config),
        "activeJob": rt.paste.active_job(),
        "platform": std::env::consts::OS,
        "monitor": platform::monitor_stats(),
    })
}

#[tauri::command]
pub fn clipboard_status(state: State<'_, Arc<ClipboardRuntime>>) -> serde_json::Value {
    clipboard_status_value(runtime(&state))
}

/// 写入设置：事务内 UPSERT（授权决策与范围、启停必须原子生效）。
fn put_setting_tx(
    conn: &rusqlite::Connection,
    key: &str,
    value: serde_json::Value,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        rusqlite::params![key, serde_json::to_string(&value)?, now],
    )?;
    Ok(())
}

/// 隐私授权决策：`grant` / `decline` / `revoke` / `defer`。
///
/// 后端是唯一安全边界：本命令写入版本化授权记录并同步采集范围开关；
/// 未授权时无论设置页开关如何，监听都不会读取剪贴板正文或写入历史。
/// - `grant`：必须包含文本范围；`images/files/html` 由本次勾选决定。
///   - 全新/拒绝/撤回后授权：默认开启采集（`enable=false` 可只授权不启用）；
///   - 升级确认：沿用用户确认前的 enabled/paused 偏好，不静默改动其选择。
/// - `decline`/`revoke`：写入拒绝/撤回状态并关闭采集；**不删除任何历史**。
/// - `defer`（暂不开启）：保持待确认状态，只关闭采集，下次进入再引导。
#[tauri::command]
pub fn clipboard_consent_decide(
    state: State<'_, Arc<ClipboardRuntime>>,
    action: String,
    scopes: Option<crate::clipboard::consent::ConsentScopes>,
    enable: Option<bool>,
) -> AppResult<serde_json::Value> {
    use crate::clipboard::consent::{ConsentRecord, ConsentScopes, ConsentState, CONSENT_VERSION};

    let rt = Arc::clone(runtime(&state));
    let before = Settings::load_clipboard(&rt.db);
    let now = crate::agents::now_iso();
    let prior_record = before.consent.clone();
    let upgrade = prior_record
        .as_ref()
        .is_some_and(|r| r.state == ConsentState::PendingUpgrade);

    // 1) 目标状态与范围
    let (record, patch) = match action.as_str() {
        "grant" => {
            let chosen = scopes
                .or_else(|| prior_record.as_ref().map(|r| r.scopes))
                .unwrap_or_else(ConsentScopes::text_only);
            if !chosen.text {
                return Err(AppError::Validation(
                    "采集授权必须包含文本范围；图片/文件可在其基础上单独选择".into(),
                ));
            }
            if !chosen.any() {
                return Err(AppError::Validation("至少选择一个采集范围".into()));
            }
            let record = ConsentRecord {
                version: CONSENT_VERSION,
                state: ConsentState::Granted,
                scopes: chosen,
                decided_at: Some(now.clone()),
                source: "user".into(),
                prior: prior_record.as_ref().and_then(|r| r.prior),
            };
            // 升级确认：恢复确认前的采集偏好（含暂停），不把暂停改成采集。
            let (enabled, paused) = if upgrade {
                let prior = prior_record.as_ref().and_then(|r| r.prior);
                (
                    prior.map(|p| p.enabled).unwrap_or(true),
                    prior.map(|p| p.paused).unwrap_or(false),
                )
            } else {
                (enable.unwrap_or(true), false)
            };
            let patch = vec![
                ("clipboard_enabled", enabled),
                ("clipboard_paused", paused),
                ("clipboard_capture_images", chosen.images),
                ("clipboard_capture_files", chosen.files),
                ("clipboard_capture_html", chosen.html),
            ];
            (record, patch)
        }
        "decline" => {
            let record = ConsentRecord {
                version: CONSENT_VERSION,
                state: ConsentState::Declined,
                scopes: ConsentScopes::default(),
                decided_at: Some(now.clone()),
                source: "user".into(),
                prior: prior_record.as_ref().and_then(|r| r.prior),
            };
            (
                record,
                vec![("clipboard_enabled", false), ("clipboard_paused", false)],
            )
        }
        "revoke" => {
            let record = ConsentRecord {
                version: CONSENT_VERSION,
                state: ConsentState::Revoked,
                scopes: ConsentScopes::default(),
                decided_at: Some(now.clone()),
                source: "user".into(),
                prior: prior_record.as_ref().and_then(|r| r.prior),
            };
            (
                record,
                vec![("clipboard_enabled", false), ("clipboard_paused", false)],
            )
        }
        "defer" => {
            // 保持「待确认」，不伪造同意；只确保当前不采集。
            let mut record = prior_record.clone().unwrap_or_else(|| {
                crate::clipboard::consent::pending_record(
                    &before.settings,
                    before.origin.as_deref(),
                    None,
                )
            });
            if record.state.permits_capture() {
                // 已授权后选择「暂不开启」只是关闭模块，不改授权状态。
                record.state = ConsentState::Granted;
            }
            (
                record,
                vec![("clipboard_enabled", false), ("clipboard_paused", false)],
            )
        }
        other => {
            return Err(AppError::Validation(format!("未知的授权动作: {other}")));
        }
    };

    // 2) 原子写入：授权记录 + 采集范围 + 启停
    let record_for_write = record.clone();
    rt.db.with_transaction(|conn| {
        put_setting_tx(
            conn,
            crate::clipboard::consent::CONSENT_KEY,
            serde_json::to_value(&record_for_write)?,
            &now,
        )?;
        for (key, value) in &patch {
            put_setting_tx(conn, key, serde_json::json!(value), &now)?;
        }
        Ok(())
    })?;

    // 3) 运行时收敛 + 审计 + 事件（只记动作与范围，不含历史内容）
    let config = Settings::load_clipboard(&rt.db);
    rt.apply_config(
        config.capture_allowed(),
        config.settings.clipboard_enabled,
        config.settings.clipboard_paused,
    );
    tracing::info!(
        "剪贴板授权决策：action={} state={} scopes={}",
        action,
        record.state.as_str(),
        crate::clipboard::consent::describe(Some(&record))
    );
    let mut event = AuditEvent::new(
        CATEGORY_CLIPBOARD,
        crate::mobile_sync::audit_events::EVENT_CLIPBOARD_CONSENT_UPDATED,
        "consent",
        RESULT_OK,
    );
    event.reason_code = Some(format!(
        "action={action};state={};text={};images={};files={};html={}",
        record.state.as_str(),
        record.scopes.text,
        record.scopes.images,
        record.scopes.files,
        record.scopes.html
    ));
    security_audit::record(&rt.db, event, false);
    rt.emit_changed("consent");
    Ok(clipboard_status_value(&rt))
}

/// 加密状态自检（只读）：是否已有信封、能否被当前用户解封装、恢复材料是否已生成。
#[tauri::command]
pub fn clipboard_crypto_status(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<crate::clipboard::secure::CryptoSelfCheckReport> {
    crate::clipboard::secure::crypto_status(&runtime(&state).db)
}

/// 首次开启加密前的显式自检：创建/解封装信封并做一次往返校验。
/// 失败时前端必须保持开关关闭；后端也会在设置写入路径再校验一次。
#[tauri::command]
pub fn clipboard_crypto_self_check(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<crate::clipboard::secure::CryptoSelfCheckReport> {
    crate::clipboard::secure::self_check(&runtime(&state).db)
}

/// 确认「仅本机 DPAPI 保护、不做可迁移恢复材料」的风险（只记录确认时间）。
#[tauri::command]
pub fn clipboard_crypto_ack_no_recovery(
    state: State<'_, Arc<ClipboardRuntime>>,
) -> AppResult<crate::clipboard::secure::CryptoSelfCheckReport> {
    let db = &runtime(&state).db;
    crate::clipboard::secure::mark_recovery_risk_ack(db)?;
    crate::clipboard::secure::crypto_status(db)
}

/// 探测含注册表/安装路径/进程与窗口枚举，单次实测 17–28s；同步命令会冻结主线程，
/// 因此移入 spawn_blocking。前端默认收起面板时不调用；`refresh=true` 由用户「重新探测」触发。
/// 返回真实快照时间与是否命中缓存，前端不得把响应到达时间当作扫描时间。
#[tauri::command]
pub async fn clipboard_agent_targets(
    state: State<'_, Arc<ClipboardRuntime>>,
    refresh: Option<bool>,
) -> AppResult<AgentTargetsSnapshot> {
    let db = runtime(&state).db.clone();
    let force = refresh.unwrap_or(false);
    let snapshot = tauri::async_runtime::spawn_blocking(move || agent_bridge::targets(&db, force))
        .await
        .map_err(|e| AppError::Agent(format!("Agent 探测任务失败: {e}")))?;
    Ok(snapshot)
}

/// 导出审计：只记目标类型、条目数、图片数与错误码，**绝不写入目录、文件名、正文**。
/// 审计写失败由 `security_audit::record` 自行上报，不影响导出结果。
fn audit_export_outcome(db: &crate::db::Db, target_type: &str, outcome: &AppResult<ExportPackage>) {
    let event = match outcome {
        Ok(pkg) => {
            let images = pkg.files.len().saturating_sub(2);
            let mut event = AuditEvent::new(
                CATEGORY_CLIPBOARD,
                EVENT_CLIPBOARD_EXPORT_SUCCEEDED,
                "export_agent",
                RESULT_OK,
            );
            event.reason_code = Some(format!(
                "target={target_type};items={};images={images};confirmed=1",
                pkg.item_count
            ));
            event
        }
        Err(error) => {
            let mut event = AuditEvent::new(
                CATEGORY_CLIPBOARD,
                EVENT_CLIPBOARD_EXPORT_FAILED,
                "export_agent",
                RESULT_FAILED,
            );
            event.reason_code = Some(format!("target={target_type};code={}", error.code()));
            event
        }
    };
    // 明文导出属于高影响动作：审计写失败按 ERROR 告警。
    security_audit::record(db, event, true);
}

/// 拒绝导出审计：只记目标类型、拒绝来源与错误码，不写 token、目标 ID、路径或正文。
fn audit_export_denied(db: &crate::db::Db, target_type: &str, error: &AppError) {
    let mut event = AuditEvent::new(
        CATEGORY_CLIPBOARD,
        EVENT_CLIPBOARD_EXPORT_FAILED,
        "export_agent",
        RESULT_FAILED,
    );
    event.reason_code = Some(format!(
        "target={target_type};gate=denied;code={}",
        error.code()
    ));
    security_audit::record(db, event, true);
}

/// 清理审计：只记保留天数、计数与触发来源，不写具体导出目录。
fn audit_purge_outcome(
    db: &crate::db::Db,
    older_than_days: i64,
    outcome: &AppResult<agent_bridge::ExportPurgeReport>,
) {
    audit_purge_outcome_triggered(db, older_than_days, outcome, "manual");
}

/// 手动与启动自动清理共用；`trigger` 只允许调用方传入固定枚举值。
pub(crate) fn audit_purge_outcome_triggered(
    db: &crate::db::Db,
    older_than_days: i64,
    outcome: &AppResult<agent_bridge::ExportPurgeReport>,
    trigger: &str,
) {
    let mut event = AuditEvent::new(
        CATEGORY_CLIPBOARD,
        EVENT_CLIPBOARD_EXPORT_PURGED,
        "purge_agent_exports",
        match outcome {
            Ok(_) => RESULT_OK,
            Err(_) => RESULT_FAILED,
        },
    );
    event.reason_code = Some(match outcome {
        Ok(report) => format!(
            "retentionDays={older_than_days};removed={};failed={};skipped={};trigger={trigger}",
            report.removed, report.failed, report.skipped
        ),
        Err(error) => format!(
            "retentionDays={older_than_days};code={};trigger={trigger}",
            error.code()
        ),
    });
    security_audit::record(db, event, false);
}

/// 导出预览返回给前端的确认信息；token 单次、120 秒有效。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardExportPreview {
    pub items: i64,
    pub images: i64,
    pub bytes: i64,
    pub kinds: Vec<String>,
    pub includes_task_context: bool,
    pub confirmation_token: String,
    pub expires_in_seconds: u64,
}

/// 导出包需要复制/解码图片并写多个文件；大分组可能耗时，放到后台线程避免冻结主线程。
/// 只做线程迁移，导出格式与目录策略不变；前端关闭面板不会取消此任务，文件仍会保留。
///
/// 授权门槛：必须先经 `clipboard_export_preview` 预览并由用户确认；命令层消费一次性
/// token，并重新校验目标/任务/内容指纹，避免隐式直接导出或确认后内容悄悄变化。
#[tauri::command]
pub async fn clipboard_export_for_agent(
    app: AppHandle,
    state: State<'_, Arc<ClipboardRuntime>>,
    target_type: String,
    target_id: String,
    task_id: Option<String>,
    confirmation_token: String,
) -> AppResult<ExportPackage> {
    let rt = runtime(&state).clone();
    let snapshot =
        agent_bridge::preview_snapshot(&rt.db, &target_type, &target_id, task_id.as_deref())?;
    if let Err(error) = export_gate::consume(
        &confirmation_token,
        &target_type,
        &target_id,
        task_id.as_deref(),
        &snapshot.signature,
    ) {
        audit_export_denied(&rt.db, &target_type, &error);
        return Err(error);
    }
    let data_dir = crate::app_data_dir(&app);
    let audit_target = target_type.clone();
    let worker = rt.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        agent_bridge::export_package(
            &worker.db,
            &worker.root,
            &data_dir,
            &target_type,
            &target_id,
            task_id.as_deref(),
        )
    })
    .await
    .map_err(|e| AppError::Io(std::io::Error::other(format!("导出后台任务异常结束：{e}"))))?;
    audit_export_outcome(&rt.db, &audit_target, &outcome);
    let pkg = outcome?;
    rt.emit_changed("export-agent");
    Ok(pkg)
}

/// 清理过期的 Agent 导出目录（用户手动触发）；只删 `clipboard-exports/<uuid>/` 子目录，
/// 不触碰当前正在写入的目录、普通文件或符号链接。默认保留 7 天。
#[tauri::command]
pub async fn clipboard_purge_agent_exports(
    app: AppHandle,
    state: State<'_, Arc<ClipboardRuntime>>,
    older_than_days: Option<i64>,
) -> AppResult<agent_bridge::ExportPurgeReport> {
    let rt = runtime(&state).clone();
    let data_dir = crate::app_data_dir(&app);
    let days = older_than_days.unwrap_or(7);
    let outcome =
        tauri::async_runtime::spawn_blocking(move || agent_bridge::purge_exports(&data_dir, days))
            .await
            .map_err(|e| AppError::Agent(format!("导出清理后台任务异常结束：{e}")))?;
    audit_purge_outcome(&rt.db, days, &outcome);
    outcome
}

#[tauri::command]
pub fn clipboard_export_preview(
    state: State<'_, Arc<ClipboardRuntime>>,
    target_type: String,
    target_id: String,
    task_id: Option<String>,
) -> AppResult<ClipboardExportPreview> {
    let rt = runtime(&state);
    let snapshot =
        agent_bridge::preview_snapshot(&rt.db, &target_type, &target_id, task_id.as_deref())?;
    let (confirmation_token, expires_in_seconds) = export_gate::issue(
        &target_type,
        &target_id,
        task_id.as_deref(),
        &snapshot.signature,
    )?;
    Ok(ClipboardExportPreview {
        items: snapshot.preview.items,
        images: snapshot.preview.images,
        bytes: snapshot.preview.bytes,
        kinds: snapshot.preview.kinds,
        includes_task_context: snapshot.preview.includes_task_context,
        confirmation_token,
        expires_in_seconds,
    })
}

/// 读取能力探针（只返回类型/大小，不返回正文）。
///
/// 未授权时**不读取剪贴板**：这与采集路径同一条安全边界，诊断不能成为绕过
/// 授权读取正文的旁路。已授权但暂停/关闭时允许只读探测（不写库、不改变状态）。
#[tauri::command]
pub fn clipboard_probe(state: State<'_, Arc<ClipboardRuntime>>) -> serde_json::Value {
    let config = Settings::load_clipboard(&runtime(&state).db);
    if !config.consent_granted() {
        return serde_json::json!({
            "readable": false,
            "reason": "尚未授权采集，未读取剪贴板",
            "unauthorized": true,
        });
    }
    match platform::read_clipboard(true) {
        platform::ClipboardRead::Content { content: c, .. } => serde_json::json!({
            "readable": true,
            "kind": c.kind,
            "bytes": if c.kind == KIND_IMAGE {
                c.image.as_ref().map(|i| i.png.len()).unwrap_or(0)
            } else {
                c.text.len() + c.html.len()
            },
            "hasImage": c.image.is_some(),
            "fileCount": c.file_paths.len(),
        }),
        platform::ClipboardRead::Skip(reason) => {
            serde_json::json!({ "readable": false, "reason": reason })
        }
        platform::ClipboardRead::Empty(reason) => {
            serde_json::json!({ "readable": false, "reason": reason })
        }
    }
}

// ── 文件工作区双剪贴板互通（FW-FILE-005，架构 §2.5.1）────────────────────
// 两个只读薄壳：只在用户主动复制/粘贴时由前端调用；无事件、无轮询、诊断不记录路径。

/// 系统剪贴板当前序列号（GetClipboardSequenceNumber 元数据，不读内容、不打开剪贴板）。
/// 文件工作区 Ctrl+C/X 记录「复制时刻序列号」，粘贴时用于最近写入来源判断。
#[tauri::command]
pub fn clipboard_sequence_now() -> AppResult<u32> {
    Ok(platform::current_sequence())
}

/// 系统文件剪贴板读取（用户主动粘贴时调用）：仅当前载荷为 Files（CF_HDROP）时返回
/// `{ sequence, files }`；文本/图片/标记跳过/占用一律返回 null，前端回落内部剪贴板。
/// 复用 `platform::read_clipboard` 只读快照（尊重采集排除标记），无事件、无轮询；
/// 路径只随本响应返回，不写日志与审计。
#[derive(Debug, Clone, Serialize)]
pub struct ClipboardFilesForPaste {
    pub sequence: u32,
    pub files: Vec<String>,
}

#[tauri::command]
pub fn clipboard_read_files_for_paste() -> AppResult<Option<ClipboardFilesForPaste>> {
    match platform::read_clipboard(false) {
        platform::ClipboardRead::Content { sequence, content } if content.kind == KIND_FILES => {
            Ok(Some(ClipboardFilesForPaste {
                sequence,
                files: content.file_paths,
            }))
        }
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Barrier;

    use super::*;

    /// 独立临时目录：只清理本测试创建的这一份。
    struct TempDir {
        path: std::path::PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "task-dock-cmd-{}-{}-{}",
                tag,
                std::process::id(),
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&path).expect("创建测试临时目录");
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    fn save_slots_are_bounded_and_released_impl() {
        let first = SAVE_QUOTA.acquire().expect("第 1 个配额应可用");
        let second = SAVE_QUOTA.acquire().expect("第 2 个配额应可用");
        assert!(
            matches!(SAVE_QUOTA.acquire(), Err(AppError::Overloaded(_))),
            "超过上限必须返回可重试的 Overloaded，而不是排队或无界写入"
        );
        drop(first);
        let third = SAVE_QUOTA.acquire().expect("配额归还应允许再次获取");
        drop(second);
        drop(third);
        assert!(SAVE_QUOTA.acquire().is_ok(), "全部归还后必须恢复可获取");
    }

    #[test]
    fn save_path_accepts_absolute_png() {
        assert!(validate_save_path(r"D:\out\clip.png").is_ok());
        assert!(validate_save_path(r"  D:\out\CLIP.PNG  ").is_ok());
    }

    #[test]
    fn save_path_rejects_empty_relative_and_wrong_ext() {
        assert!(validate_save_path("").is_err());
        assert!(validate_save_path("   ").is_err());
        assert!(validate_save_path("clip.png").is_err());
        assert!(validate_save_path(r"D:\out\clip.jpg").is_err());
        assert!(validate_save_path(r"D:\out\clip").is_err());
    }

    #[test]
    fn save_slots_are_bounded_and_released() {
        save_slots_are_bounded_and_released_impl();
    }

    /// 并发抢占：配额上限是硬上界，超额请求全部收到 Overloaded，不会排队等待。
    #[test]
    fn quota_is_bounded_under_concurrent_acquire() {
        // 函数级 static：测试并行执行时也不会与其他用例共享计数器。
        static ACTIVE: AtomicUsize = AtomicUsize::new(0);
        static QUOTA: Quota = Quota {
            active: &ACTIVE,
            limit: 3,
            busy: "测试任务过多",
        };

        let held: Vec<QuotaGuard> = (0..3)
            .map(|_| QUOTA.acquire().expect("配额内应可用"))
            .collect();
        let barrier = Arc::new(Barrier::new(9)); // 8 个竞争线程 + 主线程
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    QUOTA.acquire().map(|_| ())
                })
            })
            .collect();
        barrier.wait();
        for handle in handles {
            let result = handle.join().expect("竞争线程不应 panic");
            assert!(
                matches!(result, Err(AppError::Overloaded(_))),
                "满额后并发请求必须被明确拒绝，实际: {result:?}"
            );
        }
        assert_eq!(ACTIVE.load(Ordering::SeqCst), 3, "拒绝不得改变已占用配额");

        drop(held);
        assert_eq!(ACTIVE.load(Ordering::SeqCst), 0, "全部归还后计数必须归零");
        assert!(QUOTA.acquire().is_ok(), "配额归还后必须恢复可获取");
    }

    /// 后台任务 panic 展开时，配额仍必须归还，不能永久占死。
    #[test]
    fn quota_is_released_when_holder_panics() {
        static ACTIVE: AtomicUsize = AtomicUsize::new(0);
        static QUOTA: Quota = Quota {
            active: &ACTIVE,
            limit: 1,
            busy: "测试任务过多",
        };

        let result = std::thread::spawn(|| {
            let _slot = QUOTA.acquire().expect("唯一配额应可用");
            panic!("模拟后台任务 panic");
        })
        .join();
        assert!(result.is_err(), "线程应因 panic 结束");
        assert_eq!(ACTIVE.load(Ordering::SeqCst), 0, "panic 展开后配额必须归还");
        assert!(QUOTA.acquire().is_ok(), "panic 后必须能重新获取配额");
    }

    /// 导出成功审计只含目标类型/条目数/图片数，不得写入目录、文件名或正文。
    #[test]
    fn export_audit_omits_paths_and_content() {
        let db = crate::db::Db::open_in_memory().unwrap();
        let pkg = ExportPackage {
            dir: r"C:\Users\secret\clipboard-exports\uuid".into(),
            markdown_path: r"C:\Users\secret\clipboard-exports\uuid\clipboard.md".into(),
            manifest_path: r"C:\Users\secret\clipboard-exports\uuid\manifest.json".into(),
            files: vec![
                r"C:\Users\secret\clipboard-exports\uuid\clipboard.md".into(),
                r"C:\Users\secret\clipboard-exports\uuid\manifest.json".into(),
                r"C:\Users\secret\clipboard-exports\uuid\image-01.png".into(),
            ],
            item_count: 3,
            summary: "secret clipboard text".into(),
            warnings: vec!["secret warning".into()],
        };
        audit_export_outcome(&db, "group", &Ok(pkg));

        let page = security_audit::list_page(
            &db,
            security_audit::AuditFilter {
                category: Some(CATEGORY_CLIPBOARD.into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 1);
        let item = &page.items[0];
        assert_eq!(item.event_type, EVENT_CLIPBOARD_EXPORT_SUCCEEDED);
        assert_eq!(item.result, RESULT_OK);
        assert_eq!(item.action, "export_agent");
        assert_eq!(
            item.reason_code.as_deref(),
            Some("target=group;items=3;images=1;confirmed=1")
        );
        let detail = item.reason_code.as_deref().unwrap_or_default();
        assert!(
            !detail.contains("secret") && !detail.contains("clipboard.md"),
            "审计明细不得包含路径/文件名/正文: {detail}"
        );
    }

    /// 拒绝导出也必须审计，但不得记录 token、目标 ID、路径或正文。
    #[test]
    fn denied_export_is_audited_without_token_or_target_id() {
        let db = crate::db::Db::open_in_memory().unwrap();
        audit_export_denied(
            &db,
            "group",
            &AppError::Validation("缺少有效的导出确认，请先预览再导出".into()),
        );
        let page = security_audit::list_page(
            &db,
            security_audit::AuditFilter {
                category: Some(CATEGORY_CLIPBOARD.into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 1);
        let item = &page.items[0];
        assert_eq!(item.event_type, EVENT_CLIPBOARD_EXPORT_FAILED);
        assert_eq!(item.result, RESULT_FAILED);
        let detail = item.reason_code.as_deref().unwrap_or_default();
        assert_eq!(detail, "target=group;gate=denied;code=VALIDATION_ERROR");
        assert!(!detail.contains("token"), "不得记录确认 token");
        assert!(!detail.contains("g1"), "不得记录目标 ID");
    }

    /// 失败与清理审计同样只保留错误码/计数，不写具体目录。
    #[test]
    fn export_and_purge_failure_audit_omit_paths() {
        let db = crate::db::Db::open_in_memory().unwrap();
        let failed: AppResult<ExportPackage> = Err(AppError::Agent(
            r"write failed: C:\Users\secret\clipboard-exports\uuid".into(),
        ));
        audit_export_outcome(&db, "item", &failed);
        audit_purge_outcome(
            &db,
            7,
            &Ok(agent_bridge::ExportPurgeReport {
                removed: 2,
                skipped: 1,
                failed: 1,
                bytes: 42,
            }),
        );

        let page = security_audit::list_page(
            &db,
            security_audit::AuditFilter {
                category: Some(CATEGORY_CLIPBOARD.into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 2);
        let details: Vec<&str> = page
            .items
            .iter()
            .filter_map(|i| i.reason_code.as_deref())
            .collect();
        assert!(details.iter().all(|d| !d.contains("secret")));
        assert!(details.iter().all(|d| !d.contains("clipboard-exports")));
        assert!(details
            .iter()
            .any(|d| d.starts_with("retentionDays=7;removed=2")));
        assert!(details.iter().any(|d| d.ends_with(";trigger=manual")));
    }

    /// 启动自动清理审计必须可与手动清理区分，且仍只含计数。
    #[test]
    fn startup_purge_audit_marks_trigger() {
        let db = crate::db::Db::open_in_memory().unwrap();
        audit_purge_outcome_triggered(
            &db,
            30,
            &Ok(agent_bridge::ExportPurgeReport {
                removed: 1,
                skipped: 0,
                failed: 0,
                bytes: 9,
            }),
            "startup",
        );
        let page = security_audit::list_page(
            &db,
            security_audit::AuditFilter {
                category: Some(CATEGORY_CLIPBOARD.into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(
            page.items[0].reason_code.as_deref(),
            Some("retentionDays=30;removed=1;failed=0;skipped=0;trigger=startup")
        );
    }

    /// 批量状态语义与 200 条上限：保留输入顺序，存在的报 ok、缺失的报 missing。
    #[test]
    fn path_states_keeps_order_and_truncates_to_200() {
        let dir = TempDir::new("path-status");
        let existing = dir.path.join("exists.png");
        std::fs::write(&existing, b"x").expect("写入测试文件");
        let existing = existing.display().to_string();
        let missing = dir.path.join("missing.png").display().to_string();

        let states = path_states(vec![
            format!("  {existing}  "), // 前后空白应被裁剪
            missing.clone(),
        ]);
        assert_eq!(states, vec!["ok".to_string(), "missing".to_string()]);

        // 超过 200 条只处理前 200 条（防止滥用），且前两条语义不变。
        let mut paths = vec![existing, missing];
        paths.extend((0..204).map(|i| format!(r"C:\definitely-missing-{i}.png")));
        assert_eq!(paths.len(), 206);
        let states = path_states(paths);
        assert_eq!(states.len(), 200, "超过上限必须截断到 200 条");
        assert_eq!(states[0], "ok");
        assert_eq!(states[1], "missing");
    }

    // ── 第三轮：copy_files_impl 扫描纯逻辑（不触碰系统剪贴板） ──

    fn test_item(kind: &str, file_paths: Vec<String>) -> ClipboardItem {
        ClipboardItem {
            id: format!("item-{}", kind),
            kind: kind.into(),
            text: String::new(),
            html: String::new(),
            preview: String::new(),
            title: String::new(),
            title_source: "none".into(),
            byte_size: 0,
            source_app: String::new(),
            source_title: String::new(),
            source_kind: String::new(),
            image_width: None,
            image_height: None,
            file_paths,
            favorite: false,
            pinned: false,
            copy_count: 0,
            created_at: String::new(),
            last_seen_at: String::new(),
            has_image: false,
            has_thumb: false,
        }
    }

    /// 图片解析闭包：按 item.id 命中白名单返回临时文件路径，其余视为缺失。
    fn image_resolver<'a>(
        dir: &'a std::path::Path,
        present: &'a [&'a str],
    ) -> impl Fn(&ClipboardItem) -> Option<std::path::PathBuf> + 'a {
        move |item| {
            present
                .iter()
                .find(|id| **id == item.id)
                .map(|_| dir.join(format!("{}.png", item.id)))
        }
    }

    #[test]
    fn files_scan_pure_files_all_exist_is_complete() {
        let dir = TempDir::new("files-ok");
        let a = dir.path.join("a.txt");
        let b = dir.path.join("b.pdf");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"y").unwrap();
        let items = vec![
            test_item(KIND_FILES, vec![a.display().to_string()]),
            test_item(KIND_FILES, vec![b.display().to_string()]),
        ];
        let scan = scan_files_items(&items, |_| None);
        assert_eq!(scan.paths.len(), 2);
        assert!(!scan.skipped);
        assert!(scan.warnings.is_empty());
        assert_eq!(scan.image_total, 0);
        assert_eq!(scan.image_copied, 0);
        assert_eq!((scan.image_total - scan.image_copied), 0);
    }

    #[test]
    fn files_scan_image_one_hit_one_missing_counts_failed() {
        let dir = TempDir::new("files-img-ok");
        std::fs::write(dir.path.join("item-image.png"), b"png").unwrap();
        let mut missing = test_item(KIND_IMAGE, vec![]);
        missing.id = "img-miss".into();
        let items = vec![test_item(KIND_IMAGE, vec![]), missing];
        // 第一条命中白名单，第二条 id 未命中按缺失处理；全部命中场景见下面的白名单用例。
        let scan = scan_files_items(&items, image_resolver(&dir.path, &["item-image"]));
        assert_eq!(scan.image_total, 2);
        assert_eq!(scan.image_copied, 1);
        assert_eq!((scan.image_total - scan.image_copied), 1);
        assert_eq!(scan.paths.len(), 1);
        assert!(scan.skipped);
        assert!(scan.warnings.iter().any(|w| w.contains("图片文件缺失")));
    }

    #[test]
    fn files_scan_image_all_hit_counts_copied() {
        let dir = TempDir::new("files-img-all");
        let mut items = Vec::new();
        for i in 0..2 {
            let mut it = test_item(KIND_IMAGE, vec![]);
            it.id = format!("img-{i}");
            std::fs::write(dir.path.join(format!("{}.png", it.id)), b"png").unwrap();
            items.push(it);
        }
        let scan = scan_files_items(&items, image_resolver(&dir.path, &["img-0", "img-1"]));
        assert_eq!(scan.image_total, 2);
        assert_eq!(scan.image_copied, 2);
        assert_eq!((scan.image_total - scan.image_copied), 0);
        assert_eq!(scan.paths.len(), 2);
        assert!(!scan.skipped);
        assert!(scan.warnings.is_empty());
    }

    #[test]
    fn files_scan_mixed_files_and_images_all_valid() {
        let dir = TempDir::new("files-mixed-ok");
        let f = dir.path.join("report.docx");
        std::fs::write(&f, b"x").unwrap();
        let mut img = test_item(KIND_IMAGE, vec![]);
        img.id = "img-1".into();
        std::fs::write(dir.path.join("img-1.png"), b"png").unwrap();
        let items = vec![test_item(KIND_FILES, vec![f.display().to_string()]), img];
        let scan = scan_files_items(&items, image_resolver(&dir.path, &["img-1"]));
        assert_eq!(scan.paths.len(), 2);
        assert_eq!(scan.image_copied, 1);
        assert_eq!((scan.image_total - scan.image_copied), 0);
        assert!(!scan.skipped);
        assert!(scan.warnings.is_empty());
    }

    #[test]
    fn files_scan_text_mixed_is_partial_and_skips_text() {
        let dir = TempDir::new("files-text-mix");
        let f = dir.path.join("a.txt");
        std::fs::write(&f, b"x").unwrap();
        let items = vec![
            test_item(KIND_FILES, vec![f.display().to_string()]),
            test_item("text", vec![]),
        ];
        let scan = scan_files_items(&items, |_| None);
        assert_eq!(scan.paths.len(), 1, "只有有效文件计入");
        assert!(scan.skipped);
        assert!(scan.warnings.iter().any(|w| w.contains("不是文件/图片")));
        let partial = scan.skipped || !scan.warnings.is_empty();
        assert!(partial, "文本被排除时必须部分成功");
    }

    #[test]
    fn files_scan_html_mixed_is_partial_and_skips_html() {
        let dir = TempDir::new("files-html-mix");
        let f = dir.path.join("a.txt");
        std::fs::write(&f, b"x").unwrap();
        let items = vec![
            test_item(KIND_FILES, vec![f.display().to_string()]),
            test_item("html", vec![]),
        ];
        let scan = scan_files_items(&items, |_| None);
        assert_eq!(scan.paths.len(), 1);
        assert!(scan.skipped);
        assert!(scan.warnings.iter().any(|w| w.contains("不是文件/图片")));
    }

    #[test]
    fn files_scan_partial_missing_paths_keep_valid() {
        let dir = TempDir::new("files-partial");
        let existing = dir.path.join("ok.txt");
        std::fs::write(&existing, b"x").unwrap();
        let missing = dir.path.join("gone.txt");
        let items = vec![test_item(
            KIND_FILES,
            vec![
                existing.display().to_string(),
                missing.display().to_string(),
            ],
        )];
        let scan = scan_files_items(&items, |_| None);
        assert_eq!(scan.paths.len(), 1, "保留有效路径");
        assert!(scan.skipped);
        assert!(scan.warnings.iter().any(|w| w.contains("已不存在")));
    }

    #[test]
    fn files_scan_empty_path_list_records_skip_reason() {
        let items = vec![test_item(KIND_FILES, vec![])];
        let scan = scan_files_items(&items, |_| None);
        assert!(scan.paths.is_empty());
        assert!(scan.skipped);
        assert!(scan.warnings.iter().any(|w| w.contains("没有有效文件路径")));
    }

    #[test]
    fn files_scan_all_invalid_returns_empty_for_err_branch() {
        let missing = r"C:\definitely-missing\no-such-file.dat";
        let items = vec![
            test_item(KIND_FILES, vec![missing.into()]),
            test_item(KIND_IMAGE, vec![]),
        ];
        let scan = scan_files_items(&items, |_| None);
        assert!(
            scan.paths.is_empty(),
            "全部无效时上层返回 Err，不产生 Report"
        );
        assert_eq!(scan.image_total, 1);
        assert_eq!(scan.image_copied, 0);
        assert_eq!((scan.image_total - scan.image_copied), 1);
    }

    #[test]
    fn files_scan_mixed_valid_and_invalid_counts_only_valid() {
        let dir = TempDir::new("files-mixed-bad");
        let f = dir.path.join("ok.txt");
        std::fs::write(&f, b"x").unwrap();
        let missing = dir.path.join("gone.txt");
        let mut img = test_item(KIND_IMAGE, vec![]);
        img.id = "img-miss".into();
        let items = vec![
            test_item(
                KIND_FILES,
                vec![f.display().to_string(), missing.display().to_string()],
            ),
            test_item("text", vec![]),
            img,
        ];
        let scan = scan_files_items(&items, image_resolver(&dir.path, &[]));
        assert_eq!(scan.paths.len(), 1, "只计入有效文件");
        assert_eq!(scan.image_total, 1);
        assert_eq!(scan.image_copied, 0);
        assert_eq!((scan.image_total - scan.image_copied), 1);
        assert!(scan.skipped);
        assert_eq!(scan.warnings.len(), 3, "缺失文件 / 文本 / 缺失图片各一条");
        let partial = scan.skipped || !scan.warnings.is_empty();
        assert!(partial);
    }
}
