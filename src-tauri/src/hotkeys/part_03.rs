use super::*;

pub(crate) fn build_views(inner: &Inner) -> Vec<HotkeyBindingView> {
    inner
        .bindings
        .iter()
        .filter_map(|binding| {
            let def = find_def(&binding.action)?;
            let status = inner
                .statuses
                .get(&binding.action)
                .cloned()
                .unwrap_or_default();
            let state = if !binding.enabled {
                "disabled"
            } else if status.error_kind.as_deref() == Some("invalid") {
                "invalid"
            } else if binding.scope == HotkeyScope::SystemGlobal && !status.registered {
                // 已启用但当前没有注册成功：有失败原因时是冲突，否则是未注册。
                if status.error_kind.is_some() {
                    "conflict"
                } else {
                    "unavailable"
                }
            } else {
                "active"
            };
            Some(HotkeyBindingView {
                action: binding.action.clone(),
                label: def.label.to_string(),
                description: def.description.to_string(),
                scope: binding.scope,
                accelerator: binding.accelerator.clone(),
                default_accelerator: def.default_accelerator.to_string(),
                enabled: binding.enabled,
                is_default: binding.enabled && binding.accelerator == def.default_accelerator,
                state: state.to_string(),
                message: status.error,
            })
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn make_outcome(
    inner: &Inner,
    def: &ActionDef,
    binding: &HotkeyBinding,
    previous_accelerator: &str,
    ok: bool,
    persisted: bool,
    rolled_back: bool,
    rollback_ok: Option<bool>,
    error: Option<String>,
    error_kind: Option<&str>,
) -> HotkeyChangeOutcome {
    let status = inner
        .statuses
        .get(&binding.action)
        .cloned()
        .unwrap_or_default();
    let state = if !binding.enabled {
        "disabled"
    } else if status.error_kind.as_deref() == Some("invalid") {
        "invalid"
    } else if binding.scope == HotkeyScope::SystemGlobal && !status.registered {
        if status.error_kind.is_some() {
            "conflict"
        } else {
            "unavailable"
        }
    } else {
        "active"
    };
    HotkeyChangeOutcome {
        ok,
        action: binding.action.clone(),
        binding: HotkeyBindingView {
            action: binding.action.clone(),
            label: def.label.to_string(),
            description: def.description.to_string(),
            scope: binding.scope,
            accelerator: binding.accelerator.clone(),
            default_accelerator: def.default_accelerator.to_string(),
            enabled: binding.enabled,
            is_default: binding.enabled && binding.accelerator == def.default_accelerator,
            state: state.to_string(),
            message: status.error,
        },
        previous_accelerator: previous_accelerator.to_string(),
        persisted,
        rolled_back,
        rollback_ok,
        error,
        error_kind: error_kind.map(|s| s.to_string()),
    }
}

/// 应用启动时调用一次（setup 内）：构建管理器并注册系统级快捷键。
///
/// 幂等：重复调用直接返回。否则第二份管理器会再次注册同一组合，注册失败
/// 后又被单例写入丢弃，可能留下无人分发的系统级注册（按键被消费但无动作）。
pub fn init(app: &AppHandle, legacy_system_enabled: bool) {
    if MANAGER.get().is_some() {
        tracing::warn!("快捷键模块已初始化，忽略重复调用");
        return;
    }
    let store = Arc::new(store::FileHotkeyStore::new(
        crate::app_data_dir(app).join("hotkeys.json"),
    ));
    let registrar = Arc::new(registry::TauriRegistrar::new(app.clone()));
    let manager = Arc::new(HotkeysManager::new(store, registrar));
    manager.bootstrap(legacy_system_enabled);
    if let Some(error) = manager.snapshot().load_error {
        tracing::warn!("快捷键配置加载提示: {error}");
    }
    if MANAGER.set(manager).is_err() {
        tracing::warn!("快捷键模块重复初始化，忽略后一次调用");
    }
}

pub fn manager() -> Option<&'static Arc<HotkeysManager>> {
    MANAGER.get()
}

/// 从备份恢复快捷键（供恢复流程调用）。
///
/// - 管理器已初始化：注销旧组合 → 注册新组合 → 校验 → 原子落盘；
/// - 启动续跑阶段管理器尚未初始化：只把归一化后的配置写入 `hotkeys.json`，
///   由随后的 `init()` 统一注册，并明确返回「将在下次启动注册」的警告；
/// - 任何情况下都不修改任务数据库。
pub fn restore_from_bundle(data_dir: &Path, config: &HotkeyConfigFile) -> HotkeyRestoreReport {
    if let Some(manager) = manager() {
        return manager.apply_restored_config(data_dir, config);
    }
    restore_config_file_only(data_dir, config)
}

/// 管理器未初始化时的文件级恢复（也可在单元测试中直接验证）。
pub(crate) fn restore_config_file_only(
    data_dir: &Path,
    config: &HotkeyConfigFile,
) -> HotkeyRestoreReport {
    let (bindings, issues) = model::build_bindings(Some(config), None);
    let normalized = HotkeyConfigFile::from_bindings(&bindings);
    let mut warnings = issues.clone();
    let path = data_dir.join("hotkeys.json");
    match store::save_config_atomic(&path, &normalized) {
        Ok(()) => {
            warnings.push("快捷键模块尚未初始化：配置已写入，将在下次启动时注册并校验".to_string());
        }
        Err(error) => {
            warnings.push(format!("写入恢复后的快捷键配置失败：{error}"));
        }
    }
    let pending_saved = if issues.is_empty() {
        store::clear_pending_config(data_dir);
        false
    } else {
        match store::save_pending_config(data_dir, config) {
            Ok(()) => true,
            Err(error) => {
                warnings.push(format!("保存待解决快捷键原配置失败：{error}"));
                false
            }
        }
    };
    HotkeyRestoreReport {
        // 管理器未初始化时没有真正向系统注册，不能用“已应用条数”伪装成功。
        applied: 0,
        disabled: 0,
        warnings,
        pending_saved,
        persisted: path.exists(),
    }
}

/// global-shortcut 插件回调：匹配已注册的系统级动作并执行。
/// 返回 `true` 表示按键已消费；未知按键返回 `false`，不改变原有行为。
pub fn handle_shortcut(app: &AppHandle, shortcut: &tauri_plugin_global_shortcut::Shortcut) -> bool {
    let Some(manager) = manager() else {
        return false;
    };
    let action = manager.match_system_shortcut(shortcut);
    match action.as_deref() {
        Some("toggle_main_window") => {
            crate::toggle_main(app);
            true
        }
        Some("open_quick_capture") => {
            crate::quick_capture::toggle(app);
            true
        }
        Some("collect_to_shelf") => {
            // 全局热键回调线程不持有剪贴板锁：读取与入库都放独立线程，
            // 避免阻塞系统热键分发；完成后广播计数（不含正文/路径）并唤出主窗口。
            let app = app.clone();
            std::thread::spawn(move || {
                let Some(st) = app.try_state::<Arc<crate::shelf::ShelfState>>() else {
                    tracing::warn!("收集剪贴板失败：暂存架未就绪");
                    return;
                };
                let operation_id = uuid::Uuid::new_v4().to_string();
                let read = crate::clipboard::platform::read_clipboard(true);
                let intake = crate::shelf::ingest::ClipboardIntake::from_read(read);
                let outcome = crate::shelf::ingest::save(
                    &st.db,
                    &st.root,
                    intake,
                    crate::shelf::MODE_REFERENCE,
                    "clipboard",
                    None,
                );
                let payload = serde_json::json!({
                    "operationId": operation_id,
                    "source": "clipboard-current",
                    "contentKind": outcome.content_kind,
                    "success": !outcome.added.is_empty(),
                    "partial": !outcome.added.is_empty()
                        && (!outcome.failed.is_empty() || outcome.skipped > 0),
                    "added": outcome.added.len(),
                    "failed": outcome.failed.len(),
                    "skipped": outcome.skipped,
                    "duplicates": outcome.duplicates,
                    "code": outcome.failure_code,
                    "retryable": outcome.retryable,
                });
                let _ = app.emit(crate::shelf::ingest::EVENT_COLLECTED, payload);
                crate::project_workspace_window::navigate_workbench(
                    &app,
                    crate::project_workspace_window::WorkbenchNavTarget {
                        tab: "shelf".to_string(),
                        ..Default::default()
                    },
                );
            });
            true
        }
        Some("toggle_desktop_cabin") => {
            if let Err(error) = crate::desktop_layer::toggle_cabin(app, "hotkey") {
                tracing::warn!("桌面舱快捷键未执行: {error}");
            }
            true
        }
        Some(other) => {
            // 系统级动作尚未接执行器：明确告警，绝不伪装成功。
            tracing::warn!(action = other, "系统级快捷键缺少执行器");
            false
        }
        None => false,
    }
}

/// 修改后通知设置页刷新快照。
pub fn emit_changed(app: &AppHandle) {
    let _ = app.emit(EVENT_CHANGED, ());
}
