//! Agent 导出、审计、探测与文件剪贴板只读壳（自 commands/clipboard.rs 1573–1847 行拆分）。

use super::*;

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
pub(super) fn audit_export_outcome(db: &crate::db::Db, target_type: &str, outcome: &AppResult<ExportPackage>) {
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
pub(super) fn audit_export_denied(db: &crate::db::Db, target_type: &str, error: &AppError) {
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
pub(super) fn audit_purge_outcome(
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
/// `{ sequence, files, effect }`；`effect` 为 `cut` 或 `copy`（读 `Preferred DropEffect`）。
/// 文本/图片/标记跳过/占用一律返回 null，前端回落内部剪贴板。
/// 复用平台只读快照（尊重采集排除标记），无事件、无轮询；
/// 路径只随本响应返回，不写日志与审计。
#[derive(Debug, Clone, Serialize)]
pub struct ClipboardFilesForPaste {
    pub sequence: u32,
    pub files: Vec<String>,
    pub effect: &'static str,
}

#[tauri::command]
pub fn clipboard_read_files_for_paste() -> AppResult<Option<ClipboardFilesForPaste>> {
    Ok(platform::read_file_clipboard().map(|snapshot| ClipboardFilesForPaste {
        sequence: snapshot.sequence,
        files: snapshot.files,
        effect: if snapshot.cut { "cut" } else { "copy" },
    }))
}

