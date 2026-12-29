use super::*;

/// 新建一个标签对应的子 WebView（必须从 async 命令调用，避免在主线程阻塞等待）。
pub async fn create_tab(
    app: AppHandle,
    state: Arc<BrowserState>,
    tab_id: String,
    url: String,
    bounds: Bounds,
    active: bool,
) -> AppResult<TabInfo> {
    validate_tab_id(&tab_id)?;
    let url = validate_http_url(&url)?;
    let window = app
        .get_window(WORKBENCH_WINDOW_LABEL)
        .ok_or_else(|| AppError::NotFound("工作台窗口不存在".into()))?;
    state.prune_stale(&app);
    let label = tab_label(&tab_id);
    if state.has_tab(&tab_id) || app.get_webview(&label).is_some() {
        return Err(AppError::Conflict("标签页已存在".into()));
    }
    if state.tab_count() >= MAX_TABS {
        return Err(AppError::Conflict(format!(
            "打开的标签页已达上限（{MAX_TABS}）"
        )));
    }
    let parsed = Url::parse(&url).map_err(|_| AppError::Validation("网址格式无效".into()))?;
    let b = bounds.sanitized();

    // 各回调共享状态与句柄（Arc 克隆）。
    let state_title = state.clone();
    let app_title = app.clone();
    let tab_title = tab_id.clone();

    let state_load = state.clone();
    let app_load = app.clone();
    let tab_load = tab_id.clone();

    // Google 账号登录在嵌入式 WebView 中会被 Google 拒绝（disallowed_useragent）：取消应用内导航，
    // 交给系统默认浏览器打开并通知前端提示用户。弹窗（window.open）同样处理。
    let app_navigation = app.clone();
    let tab_navigation = tab_id.clone();
    let app_popup = app.clone();
    let tab_popup = tab_id.clone();

    let builder: WebviewBuilder<Wry> = WebviewBuilder::new(
        label.clone(),
        WebviewUrl::External(parsed),
    )
    .devtools(true)
    .focused(false)
    .initialization_script(new_tab_bridge_script())
    .on_navigation(move |target| {
        if target.scheme() == NEW_TAB_SCHEME {
            return true;
        }
        if is_google_account_signin(target) {
            open_external_url(&app_navigation, &tab_navigation, target.as_str(), "google-signin");
            return false;
        }
        is_allowed_navigation(target.as_str())
    })
    .on_new_window(move |target, _features| {
        // 非 http(s)/about:blank 不放行；about:blank 由分流规则归入真实弹窗。
        if !is_allowed_navigation(target.as_str()) {
            return NewWindowResponse::Deny;
        }
        if is_google_account_signin(&target) {
            // Google 账号登录弹窗在 WebView2 里无法完成：交给系统默认浏览器，不打开应用内弹窗。
            open_external_url(&app_popup, &tab_popup, target.as_str(), "google-signin");
            return NewWindowResponse::Deny;
        }
        if classify_new_window(&target) == NewWindowTarget::Popup {
            // 交回 WebView2 开真实弹窗：Handled=false 时 WebView2 自己开窗并把 WindowProxy
            // 还给 opener 脚本，登录弹窗才能拿到 window.opener 回传凭据。
            return NewWindowResponse::Allow;
        }
        // 普通页面：拒绝真实窗口，由初始化脚本的 window.open 兜底转应用内新标签。
        NewWindowResponse::Deny
    })
    .on_document_title_changed(move |_webview, title| {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return;
        }
        let stored: String = trimmed.chars().take(MAX_TITLE_CHARS).collect();
        state_title.set_title(&tab_title, &stored);
        let app_for_history = app_title.clone();
        let title_for_history = stored.clone();
        let url_for_history = state_title.url_of(&tab_title);
        emit_payload(
            &app_title,
            TabUpdatedPayload {
                tab_id: tab_title.clone(),
                url: None,
                title: Some(stored),
                loading: None,
                can_go_back: None,
                can_go_forward: None,
                favicon: None,
                playing_audio: None,
                muted: None,
            },
        );
        let _ = tauri::async_runtime::spawn_blocking(move || {
            record_history_for_url(&app_for_history, &url_for_history, &title_for_history);
        });
    })
    .on_page_load(move |_webview, payload| {
        let url_now = payload.url().to_string();
        match payload.event() {
            PageLoadEvent::Started => {
                state_load.set_loading(&tab_load, true);
                state_load.set_url(&tab_load, &url_now);
                // 新导航开始：旧文档卸载后不再有音频播放；主动清空播放态，静音状态保持不变。
                let _ = state_load.update_audio_state(&tab_load, Some(false), None);
                emit_payload(
                    &app_load,
                    TabUpdatedPayload {
                        tab_id: tab_load.clone(),
                        url: Some(url_now),
                        title: None,
                        loading: Some(true),
                        can_go_back: None,
                        can_go_forward: None,
                        favicon: None,
                        playing_audio: Some(false),
                        muted: None,
                    },
                );
            }
            PageLoadEvent::Finished => {
                state_load.set_loading(&tab_load, false);
                state_load.set_url(&tab_load, &url_now);
                emit_payload(
                    &app_load,
                    TabUpdatedPayload {
                        tab_id: tab_load.clone(),
                        url: Some(url_now.clone()),
                        title: None,
                        loading: Some(false),
                        can_go_back: None,
                        can_go_forward: None,
                        favicon: None,
                        playing_audio: None,
                        muted: None,
                    },
                );
                // 回调运行在主线程：把历史状态查询与使用计数放到阻塞线程池；
                // 阻塞线程内按 label 重新取 WebView 句柄（不跨线程移动 Webview）。
                let app_for_task = app_load.clone();
                let tab_for_task = tab_load.clone();
                let title_for_history = state_load.title_of(&tab_load);
                let url_for_history = url_now.clone();
                schedule_blank_check(app_load.clone(), tab_load.clone(), url_now);
                // 后台标签（预热的恢复标签、加载中切走的标签）加载完成后重新登记延迟挂起：
                // 加载期间 WebView2 会拒绝 TrySuspend，加载完成后才挂起成功并释放渲染进程内存。
                schedule_suspend(&app_load, &state_load, &tab_load);
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    bump_use_for_url(&app_for_task, &url_for_history);
                    record_history_for_url(&app_for_task, &url_for_history, &title_for_history);
                    let (can_back, can_forward) = app_for_task
                        .get_webview(&tab_label(&tab_for_task))
                        .map(|webview| query_history_state(&webview))
                        .unwrap_or((false, false));
                    emit_payload(
                        &app_for_task,
                        TabUpdatedPayload {
                            tab_id: tab_for_task,
                            url: None,
                            title: None,
                            loading: None,
                            can_go_back: Some(can_back),
                            can_go_forward: Some(can_forward),
                            favicon: None,
                            playing_audio: None,
                            muted: None,
                        },
                    );
                });
            }
        }
    });

    let webview = window.add_child(
        builder,
        LogicalPosition::new(b.x, b.y),
        LogicalSize::new(b.width, b.height),
    )?;
    // 新窗口转标签、下载接管通过 WebView2 原生事件挂载（见 attach_webview_hooks）。
    attach_webview_hooks(&webview, app.clone(), state.clone(), tab_id.clone());
    state.insert_tab(&tab_id, &url);
    if active {
        // 新建即为活动标签：先隐藏其余标签的子 WebView，避免旧页盖在新页上；延迟去抖后挂起释放后台内存。
        for other in state.tab_ids() {
            if other == tab_id {
                continue;
            }
            if let Some(existing) = app.get_webview(&tab_label(&other)) {
                let _ = existing.hide();
                schedule_suspend(&app, &state, &other);
            }
        }
        state.mark_visible(&tab_id);
    } else {
        let _ = webview.hide();
        schedule_suspend(&app, &state, &tab_id);
    }
    Ok(TabInfo {
        tab_id,
        url,
        title: String::new(),
        loading: true,
        can_go_back: false,
        can_go_forward: false,
    })
}

pub fn close_tab(app: &AppHandle, state: &BrowserState, tab_id: &str) -> AppResult<()> {
    if let Some(webview) = app.get_webview(&tab_label(tab_id)) {
        let _ = webview.close();
    }
    state.remove_tab(tab_id);
    Ok(())
}

pub fn set_bounds(app: &AppHandle, tab_id: &str, bounds: Bounds) -> AppResult<()> {
    let Some(webview) = app.get_webview(&tab_label(tab_id)) else {
        return Ok(());
    };
    let b = bounds.sanitized();
    webview.set_position(LogicalPosition::new(b.x, b.y))?;
    webview.set_size(LogicalSize::new(b.width, b.height))?;
    Ok(())
}

/// 激活标签：隐藏其余标签并登记延迟去抖挂起，恢复并显示目标标签（空白标签只隐藏其余）。
pub fn activate_tab(
    app: &AppHandle,
    state: &Arc<BrowserState>,
    tab_id: &str,
    bounds: Bounds,
) -> AppResult<()> {
    state.mark_visible(tab_id);
    for other in state.tab_ids() {
        if other == tab_id {
            continue;
        }
        if let Some(webview) = app.get_webview(&tab_label(&other)) {
            let _ = webview.hide();
            schedule_suspend(app, state, &other);
        }
    }
    if let Some(webview) = app.get_webview(&tab_label(tab_id)) {
        let b = bounds.sanitized();
        resume_webview(&webview);
        let _ = webview.set_position(LogicalPosition::new(b.x, b.y));
        let _ = webview.set_size(LogicalSize::new(b.width, b.height));
        let _ = webview.show();
    }
    Ok(())
}

/// 隐藏全部子 WebView。`suspend` 为真时（离开浏览器模块、窗口不可见、回到空白起始页）清空可见标记，
/// 并为全部标签登记延迟去抖挂起（连活动标签一并挂起）；仅被全局弹层临时遮挡时为假，只隐藏、不改变挂起计划。
pub fn hide_all(app: &AppHandle, state: &Arc<BrowserState>, suspend: bool) {
    let tab_ids = state.tab_ids();
    for tab_id in &tab_ids {
        if let Some(webview) = app.get_webview(&tab_label(tab_id)) {
            let _ = webview.hide();
        }
    }
    if suspend {
        state.clear_visible();
        for tab_id in &tab_ids {
            schedule_suspend(app, state, tab_id);
        }
    }
}

pub(super) fn require_webview(app: &AppHandle, tab_id: &str) -> AppResult<Webview<Wry>> {
    validate_tab_id(tab_id)?;
    app.get_webview(&tab_label(tab_id))
        .ok_or_else(|| AppError::NotFound("标签页不存在或尚未创建".into()))
}

pub fn navigate(app: &AppHandle, _state: &BrowserState, tab_id: &str, url: &str) -> AppResult<()> {
    let validated = validate_http_url(url)?;
    let webview = require_webview(app, tab_id)?;
    let parsed = Url::parse(&validated).map_err(|_| AppError::Validation("网址格式无效".into()))?;
    webview.navigate(parsed)?;
    Ok(())
}

pub fn reload(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    webview.reload()?;
    Ok(())
}

pub fn back(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    go_back(&webview);
    Ok(())
}

pub fn forward(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    go_forward(&webview);
    Ok(())
}

pub fn stop(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    stop_loading(&webview);
    Ok(())
}

pub fn focus(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    let _ = webview.set_focus();
    Ok(())
}

pub fn open_devtools(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    webview.open_devtools();
    Ok(())
}

pub fn close_devtools(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    webview.close_devtools();
    Ok(())
}
