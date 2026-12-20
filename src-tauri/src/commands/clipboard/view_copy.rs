//! 列表视图与复制（含并发配额类型）（自 commands/clipboard.rs 30–283 行拆分）。

use super::*;

/// 列表/分组压缩：正文与 HTML 不随列表下发，完整内容走 `clipboard_item` 单条取。
///
/// 语义按内容类型分别处理（图片不生成假正文），实现在 `engine::compact_item`：
/// 图片保留采集时真实存在的附带文本，`preview`（尺寸描述）独立保存。
fn compact(item: &ClipboardItem) -> ClipboardItem {
    engine::compact_item(item)
}

pub(super) fn runtime<'a>(state: &'a State<'_, Arc<ClipboardRuntime>>) -> &'a Arc<ClipboardRuntime> {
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

